/**
 * flyDive widget — audio backend commands.
 *
 * Provides Tauri commands for:
 *   - Transcribing audio via the STT server
 *   - Synthesizing speech via the TTS server
 *   - Health checks for both services
 *
 * All network requests go through Rust to avoid CORS issues in the WebView.
 */

use base64::{engine::general_purpose, Engine as _};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// Detect the real audio container from the leading magic bytes.
///
/// The widget records `audio/webm;codecs=opus`, but the old code always
/// labelled the upload `audio.wav` / `audio.wav`. An STT server that trusts
/// the declared container (or a strict decoder) then fails to parse the
/// payload and transcription silently dies. Sniffing the bytes here means we
/// always send the container the server actually receives.
fn detect_audio_format(bytes: &[u8]) -> (&'static str, &'static str) {
    // (file extension, mime type)
    if bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        ("webm", "audio/webm") // Matroska / WebM (Chromium MediaRecorder default)
    } else if bytes.starts_with(b"OggS") {
        ("ogg", "audio/ogg")
    } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        ("wav", "audio/wav")
    } else if bytes.starts_with(b"fLaC") {
        ("flac", "audio/flac")
    } else if bytes.starts_with(b"ID3")
        || (bytes.len() > 1 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0)
    {
        ("mp3", "audio/mpeg")
    } else if bytes.starts_with(&[0x52, 0x49, 0x46, 0x46]) {
        ("avi", "video/x-msvideo")
    } else {
        ("bin", "application/octet-stream")
    }
}

/// Result from an STT transcription request.
#[derive(Debug, Serialize, Deserialize)]
pub struct TranscriptionResult {
    pub text: String,
    pub language: Option<String>,
    pub duration: Option<f64>,
}

/// Request body for TTS synthesis.
///
/// `model` and `response_format` are optional extras: OpenAI-compatible TTS
/// servers (and NeuTTS stacks that mirror the OpenAI schema) accept them and
/// honour `response_format: "wav"` by returning a RIFF container instead of
/// raw headerless PCM. Servers that don't know the fields ignore them.
///
/// `speaker` mirrors `voice`: VibeVoice-Realtime's `/tts` endpoint expects the
/// voice under the key `speaker`, not `voice`. Sending both is safe — servers
/// that don't know a field ignore it, and the one that needs it finds it.
///
/// `input` mirrors `text`: the OpenAI-compatible `/v1/audio/speech` route
/// (now served by VibeVoice-Realtime too) requires the text under `input` and
/// answers 422 "Field required: input" when only `text` is present. The
/// VoiceVibe `/tts` route expects `text`. Sending both keeps one request body
/// working on every route.
#[derive(Debug, Clone, Serialize)]
struct TtsRequest {
    text: String,
    input: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    voice: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    speaker: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    response_format: Option<String>,
}

/**
 * Transcribe audio using the STT server.
 *
 * # Arguments
 * * `stt_uri` - Base URI of the STT server (e.g. "http://192.168.100.8:9000")
 * * `audio_data` - Base64-encoded audio data
 *
 * # Returns
 * TranscriptionResult with the transcribed text.
 */
/// Whisper-style boilerplate that the model emits when it is handed silence or
/// background noise instead of speech. When a whole clip normalizes to one of
/// these it is dropped, so the widget never "hears" a sentence nobody said.
/// Matching is on the whitespace-stripped lowercase form, exact only — a
/// prefix match would delete legitimate short answers like "you" or "bye".
const HALLUCINATION_PATTERNS: &[&str] = &[
    "thankyouforwatching",
    "thanksforwatching",
    "pleasesubscribe",
    "subtitlesby",
    "subtitleby",
    "amaraorg",
    "transcribedby",
    "thankyou",
    "yousignlanguage",
    // Urdu / Hindi boilerplate seen on noise-only clips.
    "میںآپکودیکھنےکاشکریہ",
    "آپدیکھنےکاشکریہ",
    "دیکھنےکاشکریہ",
    "धन्यवाद",
    "देखनेकेलिएधन्यवाद",
    "सब्सक्राइबकरें",
];

/// True when `text` is a known silence/noise hallucination (or a single token
/// repeated enough to be noise rather than speech).
fn is_hallucinated(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return true;
    }
    let compact: String = trimmed
        .chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(|c| c.to_lowercase())
        .collect();
    if HALLUCINATION_PATTERNS.contains(&compact.as_str()) {
        return true;
    }
    // "ہاں ہاں ہاں ہاں ہاں" / "ok ok ok ok ok" — repetition is noise.
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.len() >= 4 && tokens.iter().all(|t| *t == tokens[0]) {
        return true;
    }
    false
}

#[tauri::command]
pub async fn transcribe_audio(
    stt_uri: String,
    audio_data: String,
    language: Option<String>,
    initial_prompt: Option<String>,
) -> Result<TranscriptionResult, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    // Decode base64 audio data
    let audio_bytes = general_purpose::STANDARD
        .decode(&audio_data)
        .map_err(|e| format!("Failed to decode base64 audio: {}", e))?;

    if audio_bytes.is_empty() {
        return Err("STT request rejected: empty audio payload".to_string());
    }

    // Sniff the real container so the server receives the format it actually
    // got (webm/opus from MediaRecorder — NOT a mislabelled .wav).
    let (ext, mime) = detect_audio_format(&audio_bytes);
    let file_name = format!("audio.{}", ext);

    // Send to STT server
    let url = format!("{}/transcribe", stt_uri.trim_end_matches('/'));
    let file_part = reqwest::multipart::Part::bytes(audio_bytes)
        .file_name(file_name)
        .mime_str(mime)
        .map_err(|e| format!("Failed to create multipart: {}", e))?;

    let mut form = reqwest::multipart::Form::new().part("file", file_part);

    // Pin the recognition language. Without this the server auto-detects per
    // clip, and on short or noisy Urdu audio Whisper routinely locks onto
    // Hindi instead — the user hears a "different language" reply. Sending an
    // explicit language (plus a prompt that primes Urdu script/vocabulary)
    // keeps the transcript in the language the user actually speaks.
    let lang = language
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "auto");
    if let Some(lang) = lang {
        form = form.text("language", lang.to_string());
    }
    let prompt = initial_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(prompt) = prompt {
        // Both names: Whisper.cpp reads `prompt`/`initial_prompt`, and the
        // OpenAI-compatible /transcriptions endpoint reads `prompt`.
        form = form.text("prompt", prompt.to_string());
        form = form.text("initial_prompt", prompt.to_string());
    }

    let response = client
        .post(&url)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("STT request failed (is {} reachable?): {}", stt_uri, e))?;

    if !response.status().is_success() {
        // Surface the server's own error body so the widget can show WHY it
        // failed instead of a bare status code.
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        let body = body.trim();
        let detail = if body.is_empty() {
            String::new()
        } else {
            let snippet: String = body.chars().take(200).collect();
            format!(" — {}", snippet)
        };
        return Err(format!("STT server returned HTTP {}{}", status, detail));
    }

    let result: TranscriptionResult = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse STT response: {}", e))?;

    // Drop silence/noise hallucinations before they reach the agent, so the
    // widget never acts on (or shows) a sentence nobody actually said.
    if is_hallucinated(&result.text) {
        return Err("no speech detected — clip was silence or background noise".to_string());
    }

    Ok(result)
}

/// True when the buffer starts with the magic bytes of a known audio
/// container (WAV/RIFF, MP3, OGG, WebM, FLAC). Raw PCM has no header, so
/// failing this check means the bytes need a WAV wrapper before playback.
fn has_audio_magic(bytes: &[u8]) -> bool {
    if bytes.len() < 4 {
        return false;
    }
    // RIFF....WAVE
    if bytes.starts_with(b"RIFF") && bytes.len() >= 12 && &bytes[8..12] == b"WAVE" {
        return true;
    }
    // MP3: ID3 tag, or MPEG frame sync (0xFF 0xEx)
    if bytes.starts_with(b"ID3") {
        return true;
    }
    if bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0 {
        return true;
    }
    // OGG: "OggS"
    if bytes.starts_with(b"OggS") {
        return true;
    }
    // WebM/Matroska: 0x1A45DFA3
    if bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        return true;
    }
    // FLAC: "fLaC"
    bytes.starts_with(b"fLaC")
}

/// Wrap raw little-endian PCM in a canonical WAV (RIFF) header so browsers
/// and WebViews can decode it. `sample_rate`, `channels` and `bits_per_sample`
/// describe the raw stream (Kokoro/VoiceVibe default: 24 kHz, mono, 16-bit).
fn wrap_pcm_as_wav(pcm: &[u8], sample_rate: u32, channels: u16, bits_per_sample: u16) -> Vec<u8> {
    let byte_rate = sample_rate * u32::from(channels) * u32::from(bits_per_sample) / 8;
    let block_align = channels * bits_per_sample / 8;
    let data_len = pcm.len() as u32;
    let mut out = Vec::with_capacity(44 + pcm.len());

    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    // fmt chunk (PCM = 1)
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // audio format: PCM
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits_per_sample.to_le_bytes());
    // data chunk
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(pcm);

    out
}

/// Try the known TTS routes in order and return the first non-404 response.
///
/// Returns `Err((message, transient))` only when a request fails at the
/// *send* level (server unreachable, connection refused/stalled) — those are
/// worth retrying. A 404 on one route simply moves to the next; any response
/// that is not a 404 (success or HTTP error) is returned to the caller, which
/// decides how to surface it.
async fn probe_tts_routes(
    client: &Client,
    base: &str,
    request: &TtsRequest,
) -> Result<reqwest::Response, (String, bool)> {
    // Route 1: OpenAI-compatible {base}/audio/speech
    let mut response = client
        .post(&format!("{}/audio/speech", base))
        .json(&request.clone())
        .send()
        .await
        .map_err(|e| {
            (
                format!("TTS request failed — is the server reachable at {}? {}", base, e),
                true, // send-level failure → transient, retryable
            )
        })?;

    if response.status() == reqwest::StatusCode::NOT_FOUND {
        // Route 2: root-mounted Kokoro {base}/v1/audio/speech
        response = client
            .post(&format!("{}/v1/audio/speech", base))
            .json(&request.clone())
            .send()
            .await
            .map_err(|e| {
                (
                    format!("TTS request failed — is the server reachable at {}? {}", base, e),
                    true,
                )
            })?;
    }

    if response.status() == reqwest::StatusCode::NOT_FOUND {
        // Route 3: VoiceVibe-style {base}/tts
        response = client
            .post(&format!("{}/tts", base))
            .json(&request.clone())
            .send()
            .await
            .map_err(|e| {
                (
                    format!("TTS request failed — is the server reachable at {}? {}", base, e),
                    true,
                )
            })?;
    }

    Ok(response)
}

/**
 * Synthesize speech using the TTS server.
 *
 * # Arguments
 * * `tts_uri` - Base URI of the TTS server (e.g. "http://192.168.100.8:8011")
 * * `text` - Text to synthesize
 * * `voice` - Optional voice name
 * * `model` - Optional TTS model name (falls back to "neutts-mini-1")
 *
 * # Returns
 * Base64-encoded audio data (WAV format).
 */
#[tauri::command]
pub async fn synthesize_speech(
    tts_uri: String,
    text: String,
    voice: Option<String>,
    model: Option<String>,
) -> Result<String, String> {
    // Two-tier timeouts: a short connect timeout (server down = fail fast) and
    // a generous total timeout (TTS generation for long text or a cold voice
    // load can easily exceed 30 s — the old single 30 s cap killed requests
    // that would have succeeded, surfacing as "error sending request").
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    // Try the OpenAI-compatible routes first, then the VoiceVibe-style /tts.
    // Different TTS stacks expose different routes:
    //   - OpenAI / Kokoro-FastAPI / Piper-web: POST {base}/audio/speech
    //     (base usually ends in /v1)
    //   - Kokoro servers mounted at the origin root (e.g. DXT Kokoro-82M):
    //     POST {base}/v1/audio/speech
    //   - VoiceVibe (vibevoice-realtime): POST {base}/tts, body {text, voice}
    // The body shape is identical, so only the path changes. Without the
    // /v1 attempt, a root-mounted Kokoro server answers 404 on /audio/speech,
    // the /tts fallback then returns raw PCM (audio/pcm) which the WebView
    // cannot decode — playback dies with "no supported source was found".
    let base = tts_uri.trim_end_matches('/');
    // Ask explicitly for a WAV container and pin the model. NeuTTS stacks
    // (neutts-mini-1) default to raw headerless PCM, which <audio> cannot
    // decode — "response_format": "wav" makes the server emit RIFF instead.
    // Servers that don't recognise the fields simply ignore them; the
    // PCM-wrap fallback below still covers the rest.
    let request = TtsRequest {
        input: text.clone(),
        text,
        voice: voice.clone(),
        speaker: voice,
        // Use the model the user configured (persisted ttsModel), falling back
        // to the NeuTTS Mini 1 default when unset. Hardcoding here ignored the
        // configured provider's model and produced 404 "Model 'neutts-mini-1'
        // not found" on servers that serve a different model.
        model: Some(model.unwrap_or_else(|| "neutts-mini-1".to_string())),
        response_format: Some("wav".to_string()),
    };    // Transient-failure retry: a busy TTS server (still synthesizing a
    // previous request, cold-loading a voice, or briefly unreachable) can
    // refuse or stall the connection for tens of seconds. Retry the whole
    // route sequence up to 2 extra times with backoff before giving up.
    // Definitive outcomes (a successful response, or an HTTP error with a
    // body the caller can act on) are never retried — only send-level
    // failures ("error sending request ...").
    const MAX_ATTEMPTS: u32 = 3;
    let mut response = None;

    for attempt in 1..=MAX_ATTEMPTS {
        match probe_tts_routes(&client, base, &request).await {
            Ok(resp) => {
                response = Some(resp);
                break;
            }
            Err((msg, transient)) => {
                if !transient || attempt == MAX_ATTEMPTS {
                    return Err(msg);
                }
                let backoff = Duration::from_secs(2u64.pow(attempt)); // 2 s, 4 s
                tokio::time::sleep(backoff).await;
            }
        }
    }

    let response = response.expect("loop either breaks with Some or returns Err");

    if !response.status().is_success() {
        // Surface the server's own error body so the widget can show WHY it
        // failed (unknown voice, bad model, etc.) instead of a bare status.
        let status = response.status();
        let detail = response.text().await.unwrap_or_default();
        let detail: String = detail.chars().take(200).collect();
        let detail = detail.trim();
        if detail.is_empty() {
            return Err(format!("TTS server error: HTTP {} (empty error body)", status));
        }
        return Err(format!("TTS server error: HTTP {} — {}", status, detail));
    }

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();    let mut audio_bytes: Vec<u8> = response
        .bytes()
        .await
        .map_err(|e| format!("Failed to read TTS response: {}", e))?
        .to_vec();

    // A 200 OK with a zero-byte body means the server accepted the request but
    // produced no audio (unknown voice, failed model load, silent stream).
    // Passing empty bytes to <audio> yields the opaque frontend error "Failed
    // to load because no supported source was found" — fail here instead with
    // the real reason.
    if audio_bytes.is_empty() {
        return Err(format!(
            "TTS server returned 0 bytes (content-type: {}) — check the selected voice exists on {}",
            if content_type.is_empty() { "none" } else { &content_type },
            base
        ));
    }    // Validate the container before handing bytes to the WebView:
    //   - Already a known container (RIFF/WAVE, MP3, OGG, WebM, FLAC)? Pass
    //     through untouched — the frontend sniffs the same magic bytes.
    //   - Otherwise (raw PCM, e.g. VoiceVibe /tts or a bare /v1/audio/speech
    //     mount answering audio/pcm) the headerless stream cannot be decoded
    //     by <audio> and playback dies with "no supported source was found",
    //     so wrap it in a canonical WAV header (24 kHz / mono / 16-bit — the
    //     NeuTTS Mini 1, Kokoro and VoiceVibe defaults).
    if !has_audio_magic(&audio_bytes) || content_type.contains("pcm") {
        audio_bytes = wrap_pcm_as_wav(&audio_bytes, 24_000, 1, 16);
    }

    // Encode as base64
    let audio_base64 = general_purpose::STANDARD.encode(audio_bytes);

    Ok(audio_base64)
}

/**
 * Check if the STT server is healthy.
 *
 * # Arguments
 * * `stt_uri` - Base URI of the STT server
 *
 * # Returns
 * true if the server is healthy, false otherwise.
 */
#[tauri::command]
pub async fn check_stt_health(stt_uri: String) -> Result<bool, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    let url = format!("{}/health", stt_uri.trim_end_matches('/'));

    match client.get(&url).send().await {
        Ok(response) if response.status().is_success() => Ok(true),
        _ => Ok(false),
    }
}

/**
 * Check if the TTS server is healthy.
 *
 * # Arguments
 * * `tts_uri` - Base URI of the TTS server
 *
 * # Returns
 * true if the server is healthy, false otherwise.
 */
#[tauri::command]
pub async fn check_tts_health(tts_uri: String) -> Result<bool, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    let url = format!("{}/health", tts_uri.trim_end_matches('/'));

    match client.get(&url).send().await {
        Ok(response) if response.status().is_success() => Ok(true),
        _ => Ok(false),
    }
}
