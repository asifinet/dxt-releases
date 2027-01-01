//! flyDive provider configuration + OS-level credential vault.
//!
//! Split of concerns:
//!   * NON-SECRET config (active provider, models, base URLs, single-model
//!     flag) is persisted to `provider-config.json` inside the app config
//!     directory (e.g. %APPDATA%/com.flydive.widget on Windows).
//!   * SECRET API keys are NEVER written to that file. They live in the OS
//!     credential vault:
//!       - Windows: Credential Manager (CredWriteW / CredReadW / CredDeleteW
//!         / CredEnumerateW via advapi32).
//!       - Other platforms: a 0600-permission JSON file under the user's
//!         home dir as a dev fallback.
//!
//! Credential entries are named `flydive:<provider-id>` of type
//! CRED_TYPE_GENERIC, persisted locally so they survive reboots.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

// ── Config shape ────────────────────────────────────────────────────────
//
// The wire shape is owned by the TypeScript side (src/providerConfig.ts):
// `providers` is an ARRAY of entries, each carrying its own `id` and an
// `active` flag. Both sides must stay in sync — changing one requires the
// other.

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderEntry {
    /// Provider id (matches the TS catalog / dxtcli config/providers.json).
    #[serde(default)]
    pub id: String,
    /// Display label for user-added (custom) providers. Empty/absent for
    /// catalog providers, whose label comes from the built-in catalogue.
    #[serde(default)]
    pub label: String,
    /// Base URL override; empty string = use the catalog default.
    #[serde(default)]
    pub base_url: String,
    /// Models offered by this provider (catalog defaults + custom entries).
    #[serde(default)]
    pub models: Vec<String>,
    /// Whether this provider is the currently active one.
    #[serde(default)]
    pub active: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub active_provider: String,
    #[serde(default)]
    pub single_model: bool,
    #[serde(default)]
    pub llm_model: String,
    #[serde(default)]
    pub tts_model: String,
    #[serde(default)]
    pub stt_model: String,
    /// Audio input source: "microphone", "system" (computer/speaker audio), or "both".
    #[serde(default)]
    pub mic_source: String,
    /// Selected TTS voice name.
    #[serde(default)]
    pub tts_voice: String,
    /// Optional TTS provider override (empty = use active provider).
    #[serde(default)]
    pub tts_provider: String,
    /// Optional STT provider override (empty = use active provider).
    #[serde(default)]
    pub stt_provider: String,
    /// Optional explicit TTS endpoint URI (used when no provider selected).
    #[serde(default)]
    pub tts_uri: String,
    /// Optional explicit STT endpoint URI (used when no provider selected).
    #[serde(default)]
    pub stt_uri: String,
    /// Per-provider non-secret overrides (base URL, model list).
    #[serde(default)]
    pub providers: Vec<ProviderEntry>,
    /// Catalog provider ids the user deleted — kept hidden on reload.
    #[serde(default)]
    pub removed_providers: Vec<String>,
    /// Custom orb avatar: animated GIF stored as a data URL.
    /// Empty string = use the built-in sunflower avatar.
    #[serde(default)]
    pub orb_gif: String,
    /// Language pinned for speech recognition (BCP-47, e.g. "ur", "en").
    /// Empty or "auto" = let the server detect.
    #[serde(default)]
    pub stt_language: String,
    /// Selected microphone device id ("" = system default).
    #[serde(default)]
    pub mic_device_id: String,
    /// Selected speaker/output device id ("" = system default).
    #[serde(default)]
    pub speaker_device_id: String,
    /// Provider id dedicated to vision ("" = fall back to the active provider).
    #[serde(default)]
    pub vision_provider: String,
    /// Selected vision model (empty = provider default).
    #[serde(default)]
    pub vision_model: String,
    /// Voice cloning enabled.
    #[serde(default)]
    pub voice_clone_enabled: bool,
    /// Human-readable name/label for the cloned voice.
    #[serde(default)]
    pub voice_clone_name: String,
    /// Reference audio sample for the cloned voice, stored as a data URL
    /// ("" = none).
    #[serde(default)]
    pub voice_clone_sample: String,
}

const CONFIG_FILE: &str = "provider-config.json";

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("config dir unavailable: {e}"))?;
    Ok(dir.join(CONFIG_FILE))
}

// ── Tauri commands: config file ─────────────────────────────────────────

/// Read the persisted provider config.
///
/// Returns `Ok(None)` when no config file exists yet (first run). Returns
/// `Err(...)` when the file exists but cannot be parsed or read — the bad
/// file is preserved as `provider-config.json.corrupt` for manual recovery
/// instead of being silently replaced with defaults. The TS client surfaces
/// the error to the user; the widget never crashes on launch either way.
#[tauri::command]
pub fn load_provider_config(app: AppHandle) -> Result<Option<ProviderConfig>, String> {
    let path = match config_path(&app) {
        Ok(p) => p,
        Err(e) => return Err(format!("cannot resolve config path: {e}")),
    };
    if !path.exists() {
        return Ok(None); // first run — nothing saved yet.
    }
    let text = fs::read_to_string(&path)
        .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    match serde_json::from_str::<ProviderConfig>(&text) {
        Ok(cfg) => Ok(Some(cfg)),
        Err(e) => {
            // Corrupt file: preserve it for manual recovery instead of
            // silently replacing it with defaults (which would look like
            // "settings were lost").
            let corrupt = path.with_extension("json.corrupt");
            let _ = fs::rename(&path, &corrupt);
            Err(format!(
                "provider config is corrupt ({e}); the bad file was moved to {}",
                corrupt.display()
            ))
        }
    }
}

/// Schema version stamped into every persisted config. Must match
/// `CONFIG_VERSION` in src/providerConfig.ts.
pub const CONFIG_VERSION: u32 = 1;

/// Normalize a config before persisting — the server-side mirror of
/// `sanitizeProviderConfig` in TS. Guarantees the on-disk file is always
/// internally consistent even if an older client or a manual edit produced
/// something inconsistent:
///  - exactly the `activeProvider` entry carries `active: true`
///  - `micSource` is one of "microphone" / "system" / "both"
///  - `version` is stamped to the current schema version
pub fn normalize_config(mut config: ProviderConfig) -> ProviderConfig {
    // Repair: an active provider missing from the list entirely (first save,
    // stale config, manual edit) would make every later verification fail
    // forever. Re-add a minimal entry so the config stays internally
    // consistent — mirrors sanitizeProviderConfig in src/providerConfig.ts.
    if !config.active_provider.is_empty()
        && !config.providers.iter().any(|p| p.id == config.active_provider)
    {
        config.providers.push(ProviderEntry {
            id: config.active_provider.clone(),
            label: config.active_provider.clone(),
            base_url: String::new(),
            models: Vec::new(),
            active: true,
        });
    }
    let has_active_id = config
        .providers
        .iter()
        .any(|p| p.id == config.active_provider);
    for p in &mut config.providers {
        p.active = has_active_id && p.id == config.active_provider;
    }
    if config.mic_source != "system" && config.mic_source != "both" {
        config.mic_source = "microphone".to_string();
    }
    config.version = CONFIG_VERSION;
    config
}

/// Persist the full (non-secret) provider config atomically: write to a
/// `.tmp` sibling then rename, so a crash mid-write cannot corrupt the file.
/// The config is normalized first so the on-disk state is always consistent.
#[tauri::command]
pub fn save_provider_config(app: AppHandle, config: ProviderConfig) -> Result<(), String> {
    let config = normalize_config(config);
    let path = config_path(&app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("cannot create config dir: {e}"))?;
    }
    let text = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("cannot serialize config: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("cannot write config: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("cannot replace config: {e}"))?;
    Ok(())
}

// ── OS credential vault ─────────────────────────────────────────────────

/// Vault entry naming convention. Kept here so both the Rust and TS sides
/// agree on the prefix.
pub const VAULT_PREFIX: &str = "flydive:";

fn vault_target(provider: &str) -> String {
    format!("{VAULT_PREFIX}{provider}")
}

#[cfg(target_os = "windows")]
mod win_vault {
    use std::ffi::c_void;
    use std::mem;

    #[repr(C)]
    pub struct CREDENTIALW {
        pub flags: u32,
        pub r#type: u32,
        pub target_name: *mut u16,
        pub comment: *mut u16,
        pub last_written: i64, // FILETIME (two DWORDs)
        pub credential_blob_size: u32,
        pub credential_blob: *mut c_void,
        pub persist: u32,
        pub attribute_count: u32,
        pub attributes: *mut c_void,
        pub target_alias: *mut u16,
        pub user_name: *mut u16,
    }

    #[link(name = "Advapi32")]
    extern "system" {
        fn CredWriteW(credential: *const CREDENTIALW, flags: u32) -> i32;
        fn CredReadW(
            target_name: *const u16,
            r#type: u32,
            flags: u32,
            credential: *mut *mut CREDENTIALW,
        ) -> i32;
        fn CredDeleteW(target_name: *const u16, r#type: u32, flags: u32) -> i32;
        fn CredEnumerateW(
            filter: *const u16,
            flags: u32,
            count: *mut u32,
            credentials: *mut *mut *mut CREDENTIALW,
        ) -> i32;
        fn CredFree(buffer: *mut c_void);
    }

    const CRED_TYPE_GENERIC: u32 = 1;
    const CRED_PERSIST_LOCAL_MACHINE: u32 = 2;

    /// Wide-string helper: UTF-8 -> null-terminated UTF-16.
    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn write(target: &str, secret: &str) -> Result<(), String> {
        let t = to_wide(target);
        let blob: Vec<u16> = secret.encode_utf16().collect();
        let cred = CREDENTIALW {
            flags: 0,
            r#type: CRED_TYPE_GENERIC,
            target_name: t.as_ptr() as *mut u16,
            comment: std::ptr::null_mut(),
            last_written: 0,
            credential_blob_size: (blob.len() as u32) * 2,
            credential_blob: blob.as_ptr() as *mut c_void,
            persist: CRED_PERSIST_LOCAL_MACHINE,
            attribute_count: 0,
            attributes: std::ptr::null_mut(),
            target_alias: std::ptr::null_mut(),
            user_name: std::ptr::null_mut(),
        };
        let ok = unsafe { CredWriteW(&cred, 0) }; // 0 = overwrite existing
        if ok != 0 {
            Ok(())
        } else {
            Err(format!(
                "CredWriteW failed (error {})",
                std::io::Error::last_os_error()
            ))
        }
    }

    pub fn read(target: &str) -> Result<Option<String>, String> {
        let t = to_wide(target);
        let mut cred: *mut CREDENTIALW = std::ptr::null_mut();
        let ok = unsafe { CredReadW(t.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) };
        if ok == 0 {
            // 1168 = ERROR_NOT_FOUND -> key simply not stored yet.
            return Ok(None);
        }
        // Success: copy the blob out, then free.
        let result = unsafe {
            let size = (*cred).credential_blob_size as usize;
            let bytes = std::slice::from_raw_parts(
                (*cred).credential_blob as *const u16,
                size / 2,
            );
            String::from_utf16_lossy(bytes)
        };
        unsafe { CredFree(cred as *mut c_void) };
        Ok(Some(result))
    }

    pub fn delete(target: &str) -> Result<(), String> {
        let t = to_wide(target);
        let ok = unsafe { CredDeleteW(t.as_ptr(), CRED_TYPE_GENERIC, 0) };
        if ok != 0 {
            Ok(())
        } else {
            let err = std::io::Error::last_os_error();
            // ERROR_NOT_FOUND is not an error for a delete request.
            if err.raw_os_error() == Some(1168) {
                Ok(())
            } else {
                Err(format!("CredDeleteW failed: {err}"))
            }
        }
    }

    /// Enumerate all generic credentials whose target starts with `prefix`.
    pub fn list(prefix: &str) -> Result<Vec<String>, String> {
        let filter = to_wide(prefix);
        let mut count: u32 = 0;
        let mut creds: *mut *mut CREDENTIALW = std::ptr::null_mut();
        let ok = unsafe { CredEnumerateW(filter.as_ptr(), 0, &mut count, &mut creds) };
        if ok == 0 {
            return Ok(Vec::new()); // no matches
        }
        let mut out = Vec::new();
        unsafe {
            for i in 0..count as usize {
                let cred = *creds.add(i);
                if !cred.is_null() {
                    // TargetName is a null-terminated wide string.
                    let mut len = 0usize;
                    let mut p = (*cred).target_name;
                    while !p.is_null() && *p != 0 {
                        len += 1;
                        p = p.add(1);
                    }
                    let s = String::from_utf16_lossy(std::slice::from_raw_parts(
                        (*cred).target_name,
                        len,
                    ));
                    out.push(s);
                }
            }
            CredFree(creds as *mut c_void);
        }
        Ok(out)
    }

    #[allow(dead_code)]
    const _SIZEOF_CHECK: () = {
        assert!(mem::size_of::<CREDENTIALW>() > 0);
    };
}

#[cfg(not(target_os = "windows"))]
mod file_vault {
    use std::fs;
    use std::path::PathBuf;

    fn vault_path() -> PathBuf {
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
        PathBuf::from(home).join(".flydive").join("vault.json")
    }

    fn load() -> std::collections::HashMap<String, String> {
        fs::read_to_string(vault_path())
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default()
    }

    fn save(map: &std::collections::HashMap<String, String>) -> Result<(), String> {
        let path = vault_path();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let text = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
        fs::write(&path, text).map_err(|e| e.to_string())?;
        // Best-effort 0600 on unix-like systems.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    pub fn write(target: &str, secret: &str) -> Result<(), String> {
        let mut map = load();
        map.insert(target.to_string(), secret.to_string());
        save(&map)
    }

    pub fn read(target: &str) -> Result<Option<String>, String> {
        Ok(load().get(target).cloned())
    }

    pub fn delete(target: &str) -> Result<(), String> {
        let mut map = load();
        map.remove(target);
        save(&map)
    }

    pub fn list(prefix: &str) -> Result<Vec<String>, String> {
        Ok(load()
            .keys()
            .filter(|k| k.starts_with(prefix))
            .cloned()
            .collect())
    }
}

#[tauri::command]
pub fn set_provider_api_key(provider: String, key: String) -> Result<(), String> {
    let target = vault_target(&provider);
    #[cfg(target_os = "windows")]
    {
        win_vault::write(&target, &key)
    }
    #[cfg(not(target_os = "windows"))]
    {
        file_vault::write(&target, &key)
    }
}

/// Returns the stored key for a provider, or `null` when none is stored.
/// The key is ONLY ever delivered through this command — never persisted in
/// the config file.
#[tauri::command]
pub fn get_provider_api_key(provider: String) -> Result<Option<String>, String> {
    let target = vault_target(&provider);
    #[cfg(target_os = "windows")]
    {
        win_vault::read(&target)
    }
    #[cfg(not(target_os = "windows"))]
    {
        file_vault::read(&target)
    }
}

#[tauri::command]
pub fn delete_provider_api_key(provider: String) -> Result<(), String> {
    let target = vault_target(&provider);
    #[cfg(target_os = "windows")]
    {
        win_vault::delete(&target)
    }
    #[cfg(not(target_os = "windows"))]
    {
        file_vault::delete(&target)
    }
}

/// List provider ids that have a key stored in the vault. Returns the bare
/// provider ids (prefix stripped), never the secrets.
#[tauri::command]
pub fn list_provider_api_keys() -> Result<Vec<String>, String> {
    #[cfg(target_os = "windows")]
    let targets = win_vault::list(VAULT_PREFIX)?;
    #[cfg(not(target_os = "windows"))]
    let targets = file_vault::list(VAULT_PREFIX)?;

    Ok(targets
        .iter()
        .filter_map(|t| t.strip_prefix(VAULT_PREFIX))
        .map(|s| s.to_string())
        .collect())
}

/// Fetch the list of TTS voices from a voice endpoint.
///
/// Tries, in order: `{base}/voices` (kokoro-style servers), `{base}/v1/voices`,
/// and finally `{base}/models` filtered to voice-like names (OpenAI-compatible).
/// Accepts `{"voices":[...]}`, `{"data":[{"id":...}]}`, or a bare JSON array.
#[tauri::command]
pub async fn fetch_provider_voices(
    base_url: String,
    provider: Option<String>,
    api_key: Option<String>,
) -> Result<Vec<String>, String> {
    let base = base_url.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        return Err("Provider URL is empty — set it and save first.".into());
    }

    let key: Option<String> = match api_key.filter(|k| !k.trim().is_empty()) {
        Some(k) => Some(k),
        None => match provider.as_deref() {
            Some(id) => {
                let target = vault_target(id);
                #[cfg(target_os = "windows")]
                {
                    win_vault::read(&target).ok().flatten()
                }
                #[cfg(not(target_os = "windows"))]
                {
                    file_vault::read(&target).ok().flatten()
                }
            }
            None => None,
        },
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let mut last_err = String::new();
    for path in ["/voices", "/v1/voices", "/models"] {
        let url = format!("{base}{path}");
        let mut req = client.get(&url);
        if let Some(k) = key.as_deref() {
            req = req.bearer_auth(k);
        }
        let resp = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("Request to {url} failed: {e}");
                continue;
            }
        };
        if !resp.status().is_success() {
            last_err = format!(
                "{url} returned HTTP {} {}",
                resp.status().as_u16(),
                resp.status().canonical_reason().unwrap_or("")
            );
            continue;
        }
        let body: serde_json::Value = match resp.json().await {
            Ok(b) => b,
            Err(e) => {
                last_err = format!("Invalid JSON from {url}: {e}");
                continue;
            }
        };

        let items = match &body {
            serde_json::Value::Object(map) => {
                // Fold server-side cloned voices (XTTS-style `cloned` array)
                // into the main list so user-made voices show up in the
                // widget's voice dropdown alongside the built-ins.
                let mut merged: Vec<serde_json::Value> = Vec::new();
                if let Some(arr) = map.get("voices").and_then(|v| v.as_array()) {
                    merged.extend(arr.iter().cloned());
                }
                if let Some(arr) = map.get("cloned").and_then(|v| v.as_array()) {
                    merged.extend(arr.iter().cloned());
                }
                if merged.is_empty() {
                    if let Some(arr) = map.get("data").and_then(|v| v.as_array()) {
                        merged.extend(arr.iter().cloned());
                    }
                }
                if merged.is_empty() {
                    body.clone()
                } else {
                    serde_json::Value::Array(merged)
                }
            }
            other => other.clone(),
        };

        let mut voices: Vec<String> = Vec::new();
        match items {
            serde_json::Value::Array(arr) => {
                for item in arr {
                    match item {
                        serde_json::Value::String(s) => voices.push(s),
                        serde_json::Value::Object(_) => {
                            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                                voices.push(id.to_string());
                            } else if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                                voices.push(name.to_string());
                            } else if let Some(v) = item.get("voice").and_then(|v| v.as_str()) {
                                voices.push(v.to_string());
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }

        voices.sort();
        voices.dedup();
        if !voices.is_empty() {
            return Ok(voices);
        }
        last_err = format!("No voices found at {url}");
    }

    Err(last_err)
}

/// Fetch the live model list from an OpenAI-compatible `/models` endpoint.
///
/// Runs in Rust so the webview never hits CORS restrictions. When `provider`
/// is given and no explicit `api_key` is passed, the vault-stored key for
/// that provider is attached automatically. Accepts both the OpenAI shape
/// (`{"data":[{"id":...}]}`) and a bare JSON array of strings/objects.
#[tauri::command]
pub async fn fetch_provider_models(
    base_url: String,
    provider: Option<String>,
    api_key: Option<String>,
) -> Result<Vec<String>, String> {
    let base = base_url.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        return Err("Provider URL is empty — set it and save first.".into());
    }

    // Resolve the auth key: explicit argument wins, otherwise the vault entry
    // for this provider id (if any).
    let key: Option<String> = match api_key.filter(|k| !k.trim().is_empty()) {
        Some(k) => Some(k),
        None => match provider.as_deref() {
            Some(id) => {
                let target = vault_target(id);
                #[cfg(target_os = "windows")]
                {
                    win_vault::read(&target).ok().flatten()
                }
                #[cfg(not(target_os = "windows"))]
                {
                    file_vault::read(&target).ok().flatten()
                }
            }
            None => None,
        },
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    // Try the standard OpenAI path first, then the /v1-prefixed variant some
    // servers expose. Only fail when every candidate path fails.
    let mut last_err = String::new();
    for path in ["/models", "/v1/models"] {
        let url = format!("{base}{path}");
        let mut req = client.get(&url);
        if let Some(k) = key.as_deref() {
            req = req.bearer_auth(k);
        }

        let resp = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("Request to {url} failed: {e}");
                continue;
            }
        };

        if !resp.status().is_success() {
            last_err = format!(
                "{url} returned HTTP {} {}",
                resp.status().as_u16(),
                resp.status().canonical_reason().unwrap_or("")
            );
            continue;
        }

        let body: serde_json::Value = match resp.json().await {
            Ok(b) => b,
            Err(e) => {
                last_err = format!("Invalid JSON from {url}: {e}");
                continue;
            }
        };

        // OpenAI shape: { "data": [ { "id": "..." }, ... ] }
        let items = match &body {
            serde_json::Value::Object(map) => map.get("data").cloned().unwrap_or(body.clone()),
            other => other.clone(),
        };

        let mut models: Vec<String> = Vec::new();
        match items {
            serde_json::Value::Array(arr) => {
                for item in arr {
                    match item {
                        serde_json::Value::String(s) => models.push(s),
                        serde_json::Value::Object(_) => {
                            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                                models.push(id.to_string());
                            } else if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                                models.push(name.to_string());
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }

        models.sort();
        models.dedup();
        if !models.is_empty() {
            return Ok(models);
        }
        last_err = format!("No models found at {url}");
    }

    Err(last_err)
}

// ── XTTS voice-clone management ─────────────────────────────────────────
// The XTTS worker (agent-worker/xtts/server.py) exposes:
//   POST /clone          {name, audio_b64}   -> create a cloned voice
//   POST /clone/rename   {name, new_name}    -> rename a cloned voice
//   POST /clone/delete   {name}              -> delete a cloned voice
//   GET  /voices         {voices[], cloned[]} -> list (clones folded in)
// These commands run in Rust so the webview never hits CORS restrictions.

/// POST a JSON body to an XTTS endpoint and return the parsed response.
/// Surfaces the server's own `error` field when it replies non-2xx.
async fn xtts_post_json(base_url: &str, path: &str, body: &serde_json::Value) -> Result<serde_json::Value, String> {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("XTTS server URL is empty — set it in Settings first.".into());
    }
    let url = format!("{base}{path}");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let resp = client
        .post(&url)
        .json(body)
        .send()
        .await
        .map_err(|e| format!("Request to {url} failed: {e}"))?;
    // Capture the status BEFORE `.json()` consumes the response.
    let status = resp.status();
    let parsed: serde_json::Value = resp
        .json()
        .await
        .unwrap_or_else(|_| serde_json::Value::String(String::new()));
    if !status.is_success() {
        let msg = parsed
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown error");
        return Err(format!(
            "{url} returned HTTP {} {}: {msg}",
            status.as_u16(),
            status.canonical_reason().unwrap_or("")
        ));
    }
    Ok(parsed)
}

/// Create a cloned voice on the XTTS server from a reference audio sample.
/// `audio_b64` may be a data URL or raw base64. Returns the safe speaker name.
#[tauri::command]
pub async fn xtts_clone_voice(
    base_url: String,
    name: String,
    audio_b64: String,
) -> Result<String, String> {
    let body = serde_json::json!({ "name": name, "audio_b64": audio_b64 });
    let out = xtts_post_json(&base_url, "/clone", &body).await?;
    Ok(out
        .get("speaker")
        .and_then(|v| v.as_str())
        .unwrap_or(name.trim())
        .to_string())
}

/// Rename an existing cloned voice on the XTTS server.
#[tauri::command]
pub async fn xtts_rename_voice(
    base_url: String,
    name: String,
    new_name: String,
) -> Result<String, String> {
    let body = serde_json::json!({ "name": name, "new_name": new_name });
    let out = xtts_post_json(&base_url, "/clone/rename", &body).await?;
    Ok(out
        .get("speaker")
        .and_then(|v| v.as_str())
        .unwrap_or(new_name.trim())
        .to_string())
}

/// Probe the XTTS server connectivity — GET /voices with a short timeout.
/// Returns Ok(server_version_label) on success, Err(msg) otherwise.
#[tauri::command]
pub async fn xtts_test_connection(base_url: String) -> Result<String, String> {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("XTTS server URL is empty — enter it first.".into());
    }
    let url = format!("{base}/voices");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Cannot reach {url}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "{url} returned HTTP {} {}",
            resp.status().as_u16(),
            resp.status().canonical_reason().unwrap_or("")
        ));
    }
    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON from {url}: {e}"))?;
    // Try to surface a version or model label; fall back to "OK".
    let label = body
        .get("version")
        .and_then(|v| v.as_str())
        .or_else(|| body.get("model").and_then(|v| v.as_str()))
        .unwrap_or("OK");
    Ok(label.to_string())
}

/// Delete a cloned voice from the XTTS server.
#[tauri::command]
pub async fn xtts_delete_voice(base_url: String, name: String) -> Result<(), String> {
    let body = serde_json::json!({ "name": name });
    xtts_post_json(&base_url, "/clone/delete", &body).await?;
    Ok(())
}

/// List the cloned voices currently stored on the XTTS server
/// (GET /voices -> `cloned` array of speaker names).
#[tauri::command]
pub async fn xtts_list_cloned_voices(base_url: String) -> Result<Vec<String>, String> {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("XTTS server URL is empty — set it in Settings first.".into());
    }
    let url = format!("{base}/voices");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Request to {url} failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "{url} returned HTTP {} {}",
            resp.status().as_u16(),
            resp.status().canonical_reason().unwrap_or("")
        ));
    }
    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON from {url}: {e}"))?;
    let mut names: Vec<String> = Vec::new();
    if let Some(arr) = body.get("cloned").and_then(|v| v.as_array()) {
        for item in arr {
            match item {
                serde_json::Value::String(s) => names.push(s.clone()),
                serde_json::Value::Object(_) => {
                    if let Some(n) = item.get("name").and_then(|v| v.as_str()) {
                        names.push(n.to_string());
                    } else if let Some(n) = item.get("id").and_then(|v| v.as_str()) {
                        names.push(n.to_string());
                    }
                }
                _ => {}
            }
        }
    }
    names.sort();
    names.dedup();
    Ok(names)
}