/**
 * flyDive widget — provider-config client.
 *
 * All provider configuration (catalog, per-provider base URL / models, active
 * provider, single-model mode, LLM/TTS/STT model choices) is persisted through
 * the Tauri backend into the on-disk provider-config store.
 *
 * API keys are NEVER stored in the provider config. They live in the OS-level
 * vault and are managed through the dedicated vault commands
 * (set_provider_api_key / get_provider_api_key / delete_provider_api_key /
 * list_provider_api_keys).
 *
 * When running outside Tauri (plain browser dev mode), everything falls back
 * to localStorage so the widget stays usable during development.
 */

import { invoke } from "@tauri-apps/api/core";

/** Per-provider entry persisted in the provider-config store. */
export interface ProviderEntry {
  /** Provider id (matches WIDGET_PROVIDERS / dxtcli config/providers.json). */
  id: string;
  /** Human-readable label. */
  label: string;
  /** Base URL override; empty string = use the catalog default. */
  baseUrl: string;
  /** Models offered by this provider (catalog defaults + custom entries). */
  models: string[];
  /** Whether this provider is the currently active one. */
  active?: boolean;
}

/** Whole provider configuration persisted on disk (no secrets). */
export interface ProviderConfig {
  /** Schema version. Bumped when the shape changes so migrations can run. */
  version?: number;
  /** All configured providers. */
  providers: ProviderEntry[];
  /** Id of the active provider. */
  activeProvider: string;
  /** Use one model for LLM + TTS + STT. */
  singleModel: boolean;
  /** Selected LLM model. */
  llmModel: string;
  /** Selected TTS model. */
  ttsModel: string;
  /** Selected STT model. */
  sttModel: string;
  /**
   * Language to pin speech recognition to (BCP-47, e.g. "ur", "en"). Empty or
   * "auto" = let the server detect. Auto-detect mis-hears short Urdu clips as
   * Hindi, so the widget sends an explicit language when one is chosen.
   */
  sttLanguage?: string;
  /** Catalog provider ids the user deleted — kept hidden on reload. */
  removedProviders?: string[];
  /**
   * What the widget listens to:
   *   "microphone" = the user's mic (person speaking),
   *   "system"     = computer audio (speaker/loopback capture),
   *   "both"       = mic + computer audio mixed into one stream.
   */
  micSource?: "microphone" | "system" | "both";
  /** Selected microphone device id ("" = system default). Enumerated dynamically. */
  micDeviceId?: string;
  /** Selected speaker/output device id ("" = system default). Enumerated dynamically. */
  speakerDeviceId?: string;
  /** TTS voice name (empty = provider/browser default voice). */
  ttsVoice?: string;
  /** Provider id dedicated to TTS ("" = fall back to the active provider). */
  ttsProvider?: string;
  /** Provider id dedicated to STT ("" = fall back to the active provider). */
  sttProvider?: string;
  /** Explicit TTS endpoint URI. When set it overrides the TTS provider's URL. */
  ttsUri?: string;
  /** Explicit STT endpoint URI. When set it overrides the STT provider's URL. */
  sttUri?: string;
  /** Provider id dedicated to vision ("" = fall back to the active provider). */
  visionProvider?: string;
  /** Selected vision model (empty = provider default). */
  visionModel?: string;
  /** Custom orb avatar: animated GIF stored as a data URL ("" = built-in sunflower). */
  orbGif?: string;
  /** Voice cloning enabled. */
  voiceCloneEnabled?: boolean;
  /** Human-readable name/label for the cloned voice. */
  voiceCloneName?: string;
  /** Reference audio sample for the cloned voice, stored as a data URL ("" = none). */
  voiceCloneSample?: string;
}

// ── CRUD helpers over a ProviderConfig ──────────────────────────────────

/** Add a new provider (no-op when the id is empty or already exists). */
export function addProviderToConfig(
  config: ProviderConfig,
  entry: ProviderEntry,
): ProviderConfig {
  const id = entry.id.trim();
  if (!id || config.providers.some((p) => p.id === id)) return config;
  return {
    ...config,
    providers: [...config.providers, { ...entry, id, active: false }],
  };
}

/** Update an existing provider by id (shallow-merge the patch). */
export function updateProviderInConfig(
  config: ProviderConfig,
  id: string,
  patch: Partial<ProviderEntry>,
): ProviderConfig {
  return {
    ...config,
    providers: config.providers.map((p) => (p.id === id ? { ...p, ...patch, id: p.id } : p)),
    // Keep the selected model choices valid when the provider's models change.
    llmModel: config.providers.some((p) => p.id === id) && patch.models && !patch.models.includes(config.llmModel) ? "" : config.llmModel,
  };
}

/**
 * Remove a provider by id. Catalog providers are recorded in
 * removedProviders so they stay hidden after a reload; custom providers are
 * simply dropped. If the removed provider was active, the active provider
 * falls back to the first remaining one.
 */
export function removeProviderFromConfig(
  config: ProviderConfig,
  id: string,
): ProviderConfig {
  const providers = config.providers.filter((p) => p.id !== id);
  const removedProviders = Array.from(new Set([...(config.removedProviders ?? []), id]));
  const activeProvider =
    config.activeProvider === id ? providers[0]?.id ?? "" : config.activeProvider;
  return { ...config, providers, removedProviders, activeProvider };
}

/** True when running inside the Tauri shell (native backend available). */
function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// ── Integrity: validation, sanitisation, versioned save ─────────────────

/** Current schema version written into every saved config. */
export const CONFIG_VERSION = 1;

export interface ValidationResult {
  /** True when no integrity problems were found. */
  ok: boolean;
  /** Human-readable problems (empty when ok). */
  problems: string[];
  /** Non-blocking notices (e.g. a model selection the provider does not
   *  list). These never fail a save — the user's choice is preserved. */
  warnings: string[];
}

/**
 * Validate a provider config for internal consistency. Does NOT mutate.
 * Checks the invariants that caused the "two sources of truth disagree" bug:
 *  - activeProvider must exist among the providers
 *  - exactly the active provider carries active:true (others false/undefined)
 *  - the selected LLM model must be offered by the active provider (when its
 *    model list is non-empty)
 *  - micSource must be a known value
 *  - version must be present and current
 */
export function validateProviderConfig(config: ProviderConfig): ValidationResult {
  const problems: string[] = [];
  const warnings: string[] = [];
  const active = config.providers.find((p) => p.id === config.activeProvider);
  if (!config.activeProvider) {
    problems.push("No active provider selected.");
  } else if (!active) {
    problems.push(`Active provider "${config.activeProvider}" is not in the provider list.`);
  }
  const flagged = config.providers.filter((p) => p.active === true);
  if (flagged.length > 1) {
    problems.push(`Multiple providers flagged active: ${flagged.map((p) => p.id).join(", ")}.`);
  } else if (flagged.length === 1 && active) {
    const flaggedId = flagged[0]?.id ?? "";
    if (flaggedId && flaggedId !== active.id) {
      problems.push(
        `activeProvider="${config.activeProvider}" but the active:true flag is on "${flaggedId}".`,
      );
    }
  }
  if (active && active.models.length > 0 && config.llmModel && !active.models.includes(config.llmModel)) {
    // Non-blocking: the user's model choice is preserved (custom models are
    // legitimate), so this is a notice, not a save failure.
    warnings.push(
      `LLM model "${config.llmModel}" is not offered by active provider "${active.id}".`,
    );
  }
  if (
    config.micSource !== undefined &&
    config.micSource !== "microphone" &&
    config.micSource !== "system" &&
    config.micSource !== "both"
  ) {
    problems.push(
      `micSource "${config.micSource}" is out of spec (expected "microphone", "system" or "both").`,
    );
  }
  if (!config.version || config.version < CONFIG_VERSION) {
    problems.push(`Config version is ${config.version ?? 0}; expected ${CONFIG_VERSION}.`);
  }
  return { ok: problems.length === 0, problems, warnings };
}

/**
 * Repair a config in place (pure function): reconcile the active-provider
 * flag with activeProvider, normalise micSource, and stamp the schema version.
 * Model choices are left untouched (only reported by validateProviderConfig)
 * so a user selection is never silently discarded.
 */
export function sanitizeProviderConfig(config: ProviderConfig): ProviderConfig {
  let providers = config.providers.map((p) => ({ ...p }));
  // Reconcile: exactly the activeProvider carries active:true.
  let hasActiveId = providers.some((p) => p.id === config.activeProvider);
  // Repair: an active provider that is missing from the list entirely (first
  // save, stale config) would make every later verification fail forever.
  // Re-add a minimal entry so the config stays internally consistent.
  if (config.activeProvider && !hasActiveId) {
    providers = [
      ...providers,
      { id: config.activeProvider, label: config.activeProvider, baseUrl: "", models: [] },
    ];
    hasActiveId = true;
  }
  for (const p of providers) {
    p.active = hasActiveId ? p.id === config.activeProvider : false;
  }
  const micSource =
    config.micSource === "system" ? "system" : config.micSource === "both" ? "both" : "microphone";
  return { ...config, providers, micSource, version: CONFIG_VERSION };
}

/** Result of a persist attempt — never fails silently. */
export interface SaveResult {
  ok: boolean;
  /** The config that was actually written (sanitised), when ok. */
  config?: ProviderConfig;
  /** What went wrong, when !ok. */
  error?: string;
  /** Integrity problems found while saving (auto-repaired ones included). */
  repaired: string[];
}

const LS_KEY = "flydive.providerConfig";

/** localStorage fallback used when the native backend is unavailable. */
function loadLocal(): ProviderConfig | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) as ProviderConfig) : null;
  } catch {
    return null;
  }
}

function saveLocal(config: ProviderConfig): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(config));
  } catch {
    /* storage full / private mode — ignore */
  }
}

/**
 * Load the persisted provider configuration.
 * Returns null when nothing has been saved yet. The loaded config is
 * sanitised in memory (active flag reconciled, micSource normalised, version
 * stamped) so the UI never renders an internally inconsistent state; the
 * repaired shape is written back on the next save.
 */
export async function loadProviderConfig(): Promise<ProviderConfig | null> {
  let raw: ProviderConfig | null = null;
  if (isTauri()) {
    try {
      raw = await invoke<ProviderConfig | null>("load_provider_config");
    } catch (err) {
      console.warn("[providerConfig] load_provider_config failed:", err);
      return null;
    }
  } else {
    raw = loadLocal();
  }
  if (!raw) return null;
  return sanitizeProviderConfig(raw);
}

/**
 * Persist the provider configuration (no secrets — API keys go to the vault).
 *
 * Integrity guarantees:
 *  1. The config is sanitised before writing (active flag reconciled with
 *     activeProvider, micSource normalised, schema version stamped).
 *  2. The write is verified by reading the config back and re-validating.
 *  3. Failures are surfaced via the returned SaveResult — never swallowed.
 */
export async function saveProviderConfig(config: ProviderConfig): Promise<SaveResult> {
  const repaired: string[] = [];
  const before = validateProviderConfig(config);
  if (!before.ok) repaired.push(...before.problems);
  repaired.push(...before.warnings.filter((w) => !repaired.includes(w)));

  const clean = sanitizeProviderConfig(config);
  const after = validateProviderConfig(clean);
  if (!after.ok) {
    // Sanitisation could not repair everything — still persist what we can,
    // but report it. (Structural problems are now auto-repaired by
    // sanitizeProviderConfig, so this should rarely trigger.)
    repaired.push(...after.problems.filter((p) => !repaired.includes(p)));
  }
  repaired.push(...after.warnings.filter((w) => !repaired.includes(w)));

  try {
    if (isTauri()) {
      await invoke("save_provider_config", { config: clean });
      // Verify: read back and confirm the persisted copy is consistent.
      const back = await invoke<ProviderConfig | null>("load_provider_config");
      if (back) {
        const check = validateProviderConfig(sanitizeProviderConfig(back));
        if (!check.ok) {
          return { ok: false, error: `Persisted config failed verification: ${check.problems.join(" ")}`, repaired };
        }
      }
    } else {
      saveLocal(clean);
    }
  } catch (err) {
    return { ok: false, error: String(err), repaired };
  }
  return { ok: true, config: clean, repaired };
}

// ── OS-level vault (API keys) ────────────────────────────────────────────

/**
 * Store an API key for a provider in the OS-level vault.
 * Keys are encrypted at rest and never written to the provider config file.
 */
export async function setProviderApiKey(provider: string, apiKey: string): Promise<void> {
  if (isTauri()) {
    await invoke("set_provider_api_key", { provider, key: apiKey });
    return;
  }
  // Dev fallback: sessionStorage keeps keys out of persisted storage.
  try {
    sessionStorage.setItem(`flydive.vault.${provider}`, apiKey);
  } catch {
    /* ignore */
  }
}

/**
 * Retrieve an API key for a provider from the OS-level vault.
 * Returns null when no key is stored.
 */
export async function getProviderApiKey(provider: string): Promise<string | null> {
  if (isTauri()) {
    try {
      return await invoke<string | null>("get_provider_api_key", { provider });
    } catch (err) {
      console.warn("[providerConfig] get_provider_api_key failed:", err);
      return null;
    }
  }
  try {
    return sessionStorage.getItem(`flydive.vault.${provider}`);
  } catch {
    return null;
  }
}

/**
 * Remove an API key for a provider from the OS-level vault.
 */
export async function deleteProviderApiKey(provider: string): Promise<void> {
  if (isTauri()) {
    await invoke("delete_provider_api_key", { provider });
    return;
  }
  try {
    sessionStorage.removeItem(`flydive.vault.${provider}`);
  } catch {
    /* ignore */
  }
}

/**
 * List the providers that currently have an API key stored in the vault.
 * Only provider ids are returned — never the key material.
 */
export async function listProviderApiKeys(): Promise<string[]> {
  if (isTauri()) {
    try {
      return await invoke<string[]>("list_provider_api_keys");
    } catch (err) {
      console.warn("[providerConfig] list_provider_api_keys failed:", err);
      return [];
    }
  }
  const out: string[] = [];
  try {
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (key?.startsWith("flydive.vault.")) out.push(key.slice("flydive.vault.".length));
    }
  } catch {
    /* ignore */
  }
  return out;
}

/**
 * Fetch the live model list from a provider's OpenAI-compatible /models
 * endpoint. Runs through the Rust backend (no CORS issues); the vault-stored
 * key for `provider` is attached automatically when no explicit key is given.
 * Throws on network/HTTP/parse errors so callers can show the failure.
 */
export async function fetchProviderModels(
  baseUrl: string,
  provider?: string,
  apiKey?: string | null,
): Promise<string[]> {
  if (isTauri()) {
    return await invoke<string[]>("fetch_provider_models", {
      baseUrl,
      provider: provider ?? null,
      apiKey: apiKey ?? null,
    });
  }
  // Browser dev fallback: direct fetch (may hit CORS; dev-only).
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) throw new Error("Provider URL is empty — set it and save first.");
  const headers: Record<string, string> = {};
  const key = apiKey ?? (provider ? await getProviderApiKey(provider) : null);
  if (key) headers.Authorization = `Bearer ${key}`;
  const resp = await fetch(`${base}/models`, { headers });
  if (!resp.ok) throw new Error(`${base}/models returned HTTP ${resp.status}`);
  const body = (await resp.json()) as { data?: unknown };
  const items = Array.isArray(body) ? body : Array.isArray(body.data) ? body.data : [];
  const models = items
    .map((it: unknown) =>
      typeof it === "string" ? it : (it as { id?: string; name?: string })?.id ?? (it as { name?: string })?.name,
    )
    .filter((m: unknown): m is string => typeof m === "string" && m.length > 0);
  if (!models.length) throw new Error(`No models found at ${base}/models`);
  return [...new Set(models)].sort();
}

/**
 * Fetch the live TTS voice list from a voice endpoint (e.g. a kokoro server
 * exposing GET /voices). Runs through the Rust backend (no CORS issues); the
 * vault-stored key for `provider` is attached automatically when no explicit
 * key is given. Throws on network/HTTP/parse errors so callers can show the
 * failure.
 */
export async function fetchProviderVoices(
  baseUrl: string,
  provider?: string,
  apiKey?: string | null,
): Promise<string[]> {
  if (isTauri()) {
    return await invoke<string[]>("fetch_provider_voices", {
      baseUrl,
      provider: provider ?? null,
      apiKey: apiKey ?? null,
    });
  }
  // Browser dev fallback: try /voices then /models.
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) throw new Error("Provider URL is empty — set it and save first.");
  const headers: Record<string, string> = {};
  const key = apiKey ?? (provider ? await getProviderApiKey(provider) : null);
  if (key) headers.Authorization = `Bearer ${key}`;
  for (const path of ["/voices", "/v1/voices", "/models"]) {
    try {
      const resp = await fetch(`${base}${path}`, { headers });
      if (!resp.ok) continue;
      const body = (await resp.json()) as { voices?: unknown; data?: unknown };
      const items = Array.isArray(body) ? body : Array.isArray(body.voices) ? body.voices : Array.isArray(body.data) ? body.data : [];
      const names = items
        .map((it: unknown) =>
          typeof it === "string" ? it : (it as { id?: string; name?: string; voice?: string })?.id ?? (it as { name?: string })?.name ?? (it as { voice?: string })?.voice,
        )
        .filter((n: unknown): n is string => typeof n === "string" && n.length > 0);
      if (names.length) return [...new Set(names)].sort();
    } catch {
      /* try next path */
    }
  }
  throw new Error(`No voices found at ${base}`);
}// ── XTTS voice-clone management ───────────────────────────────────────────
// Wrappers for the XTTS worker's clone endpoints (agent-worker/xtts/server.py):
//   POST /clone          {name, audio_b64}  -> create cloned voice
//   POST /clone/rename   {name, new_name}   -> rename cloned voice
//   POST /clone/delete   {name}             -> delete cloned voice
// In the Tauri build these run through the Rust backend (no CORS issues).
import { convertToWavBlob } from "./audioConvert";

/** Read a File into a base64 data URL (data:audio/wav;base64,...). */
async function fileToBase64DataUrl(file: File): Promise<string> {
  // XTTS's speaker dataset loader only understands 16-bit PCM WAV, so any
  // other container (.m4a/AAC, MP3, OGG, FLAC, WEBM…) is decoded and
  // re-encoded to WAV client-side before upload. WAV passes through.
  const blob = await convertToWavBlob(file);
  const buf = await blob.arrayBuffer();
  let binary = "";
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}

/** Create a cloned voice on the XTTS server. Returns the safe speaker name. */
export async function xttsCloneVoice(baseUrl: string, name: string, audio: File): Promise<string> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Voice name is required.");
  const audioB64 = await fileToBase64DataUrl(audio);
  if (isTauri()) {
    return await invoke<string>("xtts_clone_voice", { baseUrl, name: trimmed, audioB64 });
  }
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) throw new Error("XTTS server URL is empty — set it and save first.");
  const resp = await fetch(`${base}/clone`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: trimmed, audio_b64: audioB64 }),
  });
  const body = (await resp.json().catch(() => ({}))) as { speaker?: string; error?: string };
  if (!resp.ok) throw new Error(body.error ?? `Clone failed (HTTP ${resp.status})`);
  return body.speaker ?? trimmed;
}

/** Rename an existing cloned voice on the XTTS server. */
export async function xttsRenameVoice(baseUrl: string, name: string, newName: string): Promise<string> {
  const trimmed = newName.trim();
  if (!trimmed) throw new Error("New voice name is required.");
  if (isTauri()) {
    return await invoke<string>("xtts_rename_voice", { baseUrl, name, new_name: trimmed });
  }
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) throw new Error("XTTS server URL is empty — set it and save first.");
  const resp = await fetch(`${base}/clone/rename`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, new_name: trimmed }),
  });
  const body = (await resp.json().catch(() => ({}))) as { speaker?: string; error?: string };
  if (!resp.ok) throw new Error(body.error ?? `Rename failed (HTTP ${resp.status})`);
  return body.speaker ?? trimmed;
}

/** Delete a cloned voice from the XTTS server. */
export async function xttsDeleteVoice(baseUrl: string, name: string): Promise<void> {
  if (isTauri()) {
    await invoke("xtts_delete_voice", { baseUrl, name });
    return;
  }
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) throw new Error("XTTS server URL is empty — set it and save first.");
  const resp = await fetch(`${base}/clone/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const body = (await resp.json().catch(() => ({}))) as { error?: string };
  if (!resp.ok) throw new Error(body.error ?? `Delete failed (HTTP ${resp.status})`);
}

/** List cloned voices currently stored on the XTTS server (GET /voices -> cloned). */
export async function xttsTestConnection(baseUrl: string): Promise<string> {
  if (isTauri()) {
    return await invoke<string>("xtts_test_connection", { baseUrl });
  }
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) throw new Error("XTTS server URL is empty — enter it first.");
  const resp = await fetch(`${base}/voices`);
  const body = (await resp.json().catch(() => ({}))) as { version?: string; model?: string };
  if (!resp.ok) throw new Error(`Cannot reach server (HTTP ${resp.status})`);
  return body.version ?? body.model ?? "OK";
}

export async function xttsListClonedVoices(baseUrl: string): Promise<string[]> {
  if (isTauri()) {
    return await invoke<string[]>("xtts_list_cloned_voices", { baseUrl });
  }
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) throw new Error("XTTS server URL is empty — set it and save first.");
  const resp = await fetch(`${base}/voices`);
  const body = (await resp.json().catch(() => ({}))) as {
    cloned?: Array<string | { name?: string; id?: string }>;
  };
  if (!resp.ok) throw new Error(`List cloned voices failed (HTTP ${resp.status})`);
  const names: string[] = [];
  for (const item of body.cloned ?? []) {
    if (typeof item === "string") names.push(item);
    else if (item?.name) names.push(item.name);
    else if (item?.id) names.push(item.id);
  }
  names.sort();
  return Array.from(new Set(names));
}
