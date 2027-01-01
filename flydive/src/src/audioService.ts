/**
 * flyDive widget — audio service for STT and TTS.
 *
 * Handles:
 *   - Recording audio from the microphone
 *   - Sending recordings to the STT server for transcription
 *   - Playing TTS audio from the remote TTS servers
 *
 * All network requests go through the Tauri backend to avoid CORS issues.
 */

import { invoke } from "@tauri-apps/api/core";

/** Result from an STT transcription request. */
export interface TranscriptionResult {
  text: string;
  language?: string;
  duration?: number;
}

/** Languages offered in the Settings STT-language picker (BCP-47 code). */
export const STT_LANGUAGES: { code: string; label: string }[] = [
  { code: "en", label: "English" },
  { code: "ur", label: "Urdu (اردو)" },
  { code: "hi", label: "Hindi (हिन्दी)" },
  { code: "ar", label: "Arabic (العربية)" },
  { code: "es", label: "Spanish (Español)" },
  { code: "fr", label: "French (Français)" },
];

/**
 * Builds an initial prompt that biases Whisper toward the configured
 * language. Auto-detect on short/noisy clips routinely locks onto a
 * neighbouring language (Urdu → Hindi) or emits multilingual garbage;
 * priming the model with a sentence in the target script keeps the
 * transcript in the language the user actually speaks. Returns "" for
 * unknown/empty codes so the server falls back to its own behaviour.
 */
export function sttPrimingPrompt(language: string | null | undefined): string {
  const code = (language ?? "").trim().toLowerCase();
  switch (code) {
    case "ur":
      return "Urdu transcript: یقیناً میں آپ کی مدد کروں گا، براہ کرم بتائیں آپ کو کیا چاہیے۔";
    case "hi":
      return "हिन्दी transcript: मैं आपकी मदद ज़रूर करूँगा, कृपया बताइए आपको क्या चाहिए।";
    case "ar":
      return "نص عربي: بالتأكيد يمكنني مساعدتك، يرجى إخباري بما تحتاج.";
    case "en":
      return "English transcript: I can certainly help you, please tell me what you need.";
    case "es":
      return "Transcripción en español: Claro que puedo ayudarte, por favor dime qué necesitas.";
    case "fr":
      return "Transcription en français : Bien sûr que je peux vous aider, dites-moi ce dont vous avez besoin.";
    default:
      return "";
  }
}

/** Options for {@link recordAndTranscribe}. */
export interface RecordOptions {
  /**
   * BCP-47 language code to pin recognition to (e.g. "ur", "en"). Empty or
   * "auto" lets the server auto-detect. Auto-detect is what makes short Urdu
   * clips come back as Hindi, so the widget passes an explicit language.
   */
  language?: string;
  /**
   * Initial prompt handed to the STT model to prime vocabulary/script. Used
   * to bias recognition toward the configured language instead of drifting
   * into a neighbouring one.
   */
  initialPrompt?: string;
  /** Called with a short human-readable status ("recording…", "transcribing…"). */
  onStatus?: (status: string) => void;
  /** Called every animation frame with the live input level (0..1) so the
   *  widget's graph can be driven by THIS stream — the widget never opens a
   *  second concurrent mic capture just for the meter. */
  onLevel?: (level: number) => void;
  /** Set `.current = true` (e.g. from a second click on the record button)
   *  to stop recording immediately and transcribe what was captured. */
  stopRef?: { current: boolean };
  /** Preferred input device id (from enumerateDevices). Empty/undefined =
   *  system default. Falls back to the default when the device is gone. */
  deviceId?: string;
}

/** One selectable audio device (microphone or speaker), as returned by
 *  {@link enumerateAudioDevices} for the Settings dialog. */
export interface AudioDeviceOption {
  deviceId: string;
  label: string;
  kind: "audioinput" | "audiooutput";
}

/**
 * Enumerate all audio input (microphone) and output (speaker) devices,
 * including Bluetooth ones. Labels are only populated after the first
 * getUserMedia() call has unlocked them, so call this once permission is
 * granted; otherwise labels may be empty and the deviceId is shown instead.
 *
 * Works in all three target webviews (WebView2/Windows, WebKitGTK/Linux,
 * WKWebView/macOS) because it uses the standard W3C MediaDevices API.
 */
export async function enumerateAudioDevices(): Promise<{
  inputs: AudioDeviceOption[];
  outputs: AudioDeviceOption[];
}> {
  const empty = { inputs: [] as AudioDeviceOption[], outputs: [] as AudioDeviceOption[] };
  if (!navigator.mediaDevices?.enumerateDevices) return empty;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs: AudioDeviceOption[] = [];
    const outputs: AudioDeviceOption[] = [];
    for (const d of devices) {
      if (!d.deviceId) continue;
      if (d.kind === "audioinput") {
        inputs.push({ deviceId: d.deviceId, label: d.label || `Microphone ${inputs.length + 1}`, kind: "audioinput" });
      } else if (d.kind === "audiooutput") {
        outputs.push({ deviceId: d.deviceId, label: d.label || `Speaker ${outputs.length + 1}`, kind: "audiooutput" });
      }
    }
    return { inputs, outputs };
  } catch {
    return empty;
  }
}

/** Labels that mark a loopback / "what you hear" recording device — these
 *  capture the computer's speakers instead of a real microphone. */
const LOOPBACK_LABEL =
  /stereo mix|what u hear|wave out|mix stereo|loopback|monitor of|monitor\s|立体声混音|混音|輸出|output/i;

/**
 * Acquire a REAL microphone stream.
 *
 * WebView2's getUserMedia() without a deviceId follows the Windows *default
 * recording device*. If that default happens to be a loopback device
 * ("Stereo Mix", "What U Hears", "Monitor of …"), the widget ends up
 * listening to the computer's speakers even though the user picked
 * "Microphone (my voice)".
 *
 * Fix: request once (which also unlocks device labels), enumerate the audio
 * inputs, and ALWAYS re-acquire with an explicit deviceId pointing at the
 * first real (non-loopback) microphone when one exists. This is more robust
 * than trying to detect whether the current stream is a loopback, because
 * getSettings().deviceId often returns empty in WebView2.
 */
export async function acquireMicStream(
  constraints: MediaTrackConstraints,
  preferredDeviceId?: string,
): Promise<MediaStream> {
  // If the user picked a specific mic in Settings, try that device FIRST.
  // Falls through to the default-device logic below when the chosen device
  // is unplugged / unavailable (e.g. Bluetooth headset out of range).
  if (preferredDeviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { ...constraints, deviceId: { exact: preferredDeviceId } },
      });
    } catch {
      // Chosen device unavailable — fall back to default/loopback-avoidance.
    }
  }
  let stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === "audioinput" && d.deviceId);
    const isLoopback = (d: MediaDeviceInfo) => LOOPBACK_LABEL.test(d.label || d.deviceId);
    // Find the first real (non-loopback) microphone.
    const realMic = inputs.find((d) => !isLoopback(d));
    // Check whether the stream we currently hold is already on that mic.
    const currentId = stream.getAudioTracks()[0]?.getSettings().deviceId;
    const alreadyOnRealMic = realMic != null && currentId === realMic.deviceId;
    if (realMic && !alreadyOnRealMic) {
      // Re-acquire with an explicit deviceId so we never follow a loopback default.
      stream.getTracks().forEach((t) => t.stop());
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...constraints, deviceId: { exact: realMic.deviceId } },
      });
    }
  } catch {
    // Enumeration failed (older webview) — keep the stream we already have.
  }
  return stream;
}

/**
 * Capture the computer's speakers ("what you hear") instead of a real mic.
 *
 * WebView2 exposes no direct loopback API, so we capture the Windows loopback
 * recording device ("Stereo Mix", "What U Hear", "Wave Out Mix", "Monitor of …").
 * These appear as audio *inputs* whose label matches LOOPBACK_LABEL. If the
 * user has none enabled (common on laptops), we surface a clear error so the
 * UI can tell them to enable Stereo Mix in Windows or pick "Microphone"/"Both".
 */
export async function acquireSystemStream(
  constraints: MediaTrackConstraints = {},
): Promise<MediaStream> {
  // Unlock device labels first — a bare getUserMedia grants permission and
  // populates labels, which LOOPBACK_LABEL matching depends on.
  try {
    await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    /* permission may still be enough for enumeration below */
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  const inputs = devices.filter((d) => d.kind === "audioinput" && d.deviceId);
  const loopback = inputs.find((d) => LOOPBACK_LABEL.test(d.label || d.deviceId));
  if (!loopback) {
    throw new Error(
      "No system-audio (loopback / Stereo Mix) recording device found. " +
        "Enable 'Stereo Mix' in Windows' recording devices, or choose 'Microphone' / 'Both'.",
    );
  }
  return navigator.mediaDevices.getUserMedia({
    audio: { ...constraints, deviceId: { exact: loopback.deviceId } },
  });
}

/**
 * Mix several MediaStreams into ONE output stream (e.g. mic + system audio).
 *
 * Each input is connected through a gain node into a shared MediaStream
 * destination; the destination's stream is what the VAD/recorder consumes. The
 * caller owns `ctx` and must close it when done (returned for that purpose).
 */
export function mixAudioStreams(
  ctx: AudioContext,
  streams: MediaStream[],
): MediaStream {
  const dest = ctx.createMediaStreamDestination();
  for (const s of streams) {
    const src = ctx.createMediaStreamSource(s);
    const gain = ctx.createGain();
    gain.gain.value = 1;
    src.connect(gain);
    gain.connect(dest);
  }
  return dest.stream;
}

/**
 * Record audio from the microphone and transcribe it using the STT server.
 *
 * The recording stops either when {@link RecordOptions.stopRef} is flipped
 * (user clicks stop) or after `maxDurationMs`, whichever comes first. The
 * promise then resolves with the transcription — so a manual stop now
 * actually triggers transcription instead of leaving the user waiting on a
 * 10s timer that produces no visible feedback.
 *
 * @param sttUri - Base URI of the STT server (e.g. "http://192.168.100.8:9000")
 * @param maxDurationMs - Maximum recording duration in milliseconds (default: 10000 = 10s)
 * @returns Promise that resolves with the transcription result
 */
export async function recordAndTranscribe(
  sttUri: string,
  maxDurationMs: number = 10000,
  opts: RecordOptions = {},
): Promise<TranscriptionResult> {
  const { onStatus, stopRef } = opts;

  // Request the microphone — via acquireMicStream so a Windows loopback
  // default ("Stereo Mix", "What U Hear") never captures the speakers.
  // Speech-friendly constraints clean up room noise / speaker bleed.
  // opts.deviceId routes to the mic chosen in Settings when present.
  const stream = await acquireMicStream(
    {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    opts.deviceId || undefined,
  );

  // Drive the live level graph from THIS stream, so the widget never opens a
  // second concurrent mic capture just for the meter. Cosmetic only: any
  // failure is swallowed and the graph falls back to the widget's baseline.
  let levelCtx: AudioContext | null = null;
  let levelRaf = 0;
  const stopLevel = () => {
    cancelAnimationFrame(levelRaf);
    levelCtx?.close().catch(() => {});
    levelCtx = null;
  };
  const onLevel = opts.onLevel;
  if (onLevel) {
    try {
      levelCtx = new AudioContext();
      if (levelCtx.state === "suspended") await levelCtx.resume();
      const src = levelCtx.createMediaStreamSource(stream);
      const analyser = levelCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.4;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      const tick = () => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = ((buf[i] ?? 128) - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / buf.length);
        // Same noise gate as the widget graph: under ~0.008 treat as silence.
        const gated = rms < 0.008 ? 0 : rms;
        onLevel(Math.min(1, gated * 8));
        levelRaf = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      stopLevel();
    }
  }

  // Pick the best supported mimeType; "audio/webm;codecs=opus" is not
  // universally supported and MediaRecorder throws if it is unavailable.
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", ""];
  const mimeType = candidates.find((t) => t === "" || MediaRecorder.isTypeSupported(t)) ?? "";
  const mediaRecorder = mimeType
    ? new MediaRecorder(stream, { mimeType })
    : new MediaRecorder(stream);
  const recordedType = mimeType || mediaRecorder.mimeType || "audio/webm";

  const chunks: Blob[] = [];
  const startedAt = Date.now();

  mediaRecorder.ondataavailable = (event) => {
    if (event.data.size > 0) {
      chunks.push(event.data);
    }
  };

  // Start recording
  mediaRecorder.start(250);
  onStatus?.("recording…");

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timeout);
      fn();
    };

    // Poll stopRef so a second click on the record button stops immediately.
    const poll = setInterval(() => {
      if (stopRef?.current && mediaRecorder.state === "recording") {
        mediaRecorder.stop();
      }
    }, 100);

    // Hard cap: stop after maxDurationMs.
    const timeout = setTimeout(() => {
      if (mediaRecorder.state === "recording") {
        mediaRecorder.stop();
      }
    }, maxDurationMs);

    mediaRecorder.onstop = async () => {
      finish(() => {});

      stopLevel();
      // Stop all tracks to release the microphone
      stream.getTracks().forEach((track) => track.stop());

      const elapsed = Date.now() - startedAt;
      // Combine chunks into a single blob
      const audioBlob = new Blob(chunks, { type: recordedType });

      // A tap shorter than ~0.4s captures essentially nothing — say so
      // instead of sending garbage to the STT server.
      if (elapsed < 400 || audioBlob.size === 0) {
        reject(new Error("Recording too short — hold the mic button and speak"));
        return;
      }

      onStatus?.("transcribing…");
      try {
        // Send to STT server via Tauri backend
        const result = await invoke<TranscriptionResult>("transcribe_audio", {
          // Pin the language so short/noisy clips are not auto-detected into
          // a neighbouring language (Urdu → Hindi).
          language: opts.language?.trim() || null,
          initialPrompt: opts.initialPrompt?.trim() || null,
          sttUri,
          // Transcode to 16 kHz mono PCM WAV first — see transcodeToWav16k.
          audioData: await blobToBase64(await transcodeToWav16k(audioBlob)),
        });
        resolve(result);
      } catch (err) {
        reject(err);
      }
    };

    mediaRecorder.onerror = (err) => {
      finish(() => {
        stopLevel();
        stream.getTracks().forEach((track) => track.stop());
        reject(err);
      });
    };
  });
}

/** Options for {@link startVoiceActivity} (voice-activated listening). */
export interface VoiceActivityOptions {
  /**
   * Base URI of the STT server, or a getter read at transcription time so
   * provider/URL changes apply without restarting the listening loop.
   */
  sttUri: string | (() => string);
  /** RMS level (0..1) at which speech onset is detected. Default 0.02. */
  startThreshold?: number;
  /** RMS level (0..1) below which trailing silence is declared. Default 0.012. */
  stopThreshold?: number;
  /** Milliseconds of trailing silence that ends an utterance. Default 850. */
  silenceMs?: number;
  /** Hard cap per utterance. Default 15000ms. */
  maxMs?: number;
  /**
   * Minimum milliseconds the level must stay above the onset threshold
   * before an utterance is confirmed as real speech. Filters out
   * single-frame noise spikes (clicks, keyboard taps, chair squeaks) that
   * otherwise trigger a phantom recording. Default 200.
   */
  onsetMs?: number;
  /**
   * Minimum milliseconds of confirmed speech a recorded clip must contain
   * before it is sent to the STT server. Shorter clips (transient noise,
   * coughs) are discarded instead of being transcribed — transcribing
   * silence/noise is what produces hallucinated sentences when nobody is
   * talking. Default 300.
   */
  minSpeechMs?: number;
  /**
   * Returns true while the agent is speaking (TTS playback). When true the
   * VAD suppresses new utterance detection and discards any in-progress clip,
   * so the agent never transcribes its own spoken reply — the other source of
   * hallucinated text and of the "text goes by itself" loop.
   */
  isSuspended?: () => boolean;
  /** Called with a live level (0..1) every frame while listening. */
  onLevel?: (level: number) => void;
  /** Called with a short status ("listening", "speaking…", "transcribing…"). */
  onStatus?: (status: string) => void;
  /** Called when an utterance is transcribed. */
  onTranscript?: (text: string) => void;
  /** Called with the transcription result of a finished utterance. */
  onResult?: (result: TranscriptionResult) => void;
  /** Called on any fatal error (mic permission, network, etc.). */
  onError?: (err: unknown) => void;
  /** Getter for the mic device id chosen in Settings. When this changes
   *  while listening (user picks another mic / Bluetooth headset), the
   *  capture is re-opened on the new device automatically. Empty/null =
   *  system default. */
  micDeviceId?: () => string | null | undefined;
  /** Getter for the audio source chosen in Settings: "microphone" (the
   *  person speaking), "system" (computer/speaker loopback), or "both"
   *  (mixed). Read fresh at each capture open so a settings change applies
   *  on the next re-open. Defaults to "microphone" when absent. */
  micSource?: () => string | null | undefined;
  /**
   * Getter for the STT language to pin recognition to (BCP-47, ""/"auto" =
   * server auto-detect). Read fresh at each transcription so a settings
   * change applies without restarting the listening loop. Auto-detect on
   * short/noisy clips routinely locks onto a neighbouring language
   * (Urdu → Hindi), so the widget passes an explicit language.
   */
  language?: () => string | null | undefined;
  /**
   * Getter for the STT initial prompt that biases the model toward the
   * configured language/script. Read fresh at each transcription.
   */
  initialPrompt?: () => string | null | undefined;
}

/** Controller returned by {@link startVoiceActivity}. */
export interface VoiceActivityHandle {
  /** Stop listening and release the microphone. */
  stop: () => void;
  /** True while the underlying mic stream is open. */
  readonly running: boolean;
}

/**
 * Voice activity detection (VAD) transcription.
 *
 * The microphone is opened ONCE and stays open (mic on by default — no click
 * needed). An AnalyserNode computes the live RMS level; when it crosses the
 * onset threshold the function starts a MediaRecorder, and when it stays below
 * the stop threshold for `silenceMs` it stops, transcribes the clip and calls
 * `onTranscript`. It then returns to listening for the next utterance, so a
 * conversation is transcribed continuously without pressing anything.
 *
 * The single open stream also drives `onLevel`, so the widget's level graph
 * reflects the live mic without opening a second capture.
 */
export function startVoiceActivity(opts: VoiceActivityOptions): VoiceActivityHandle {
  const {
    sttUri,
    startThreshold = 0.02,
    stopThreshold = 0.012,
    silenceMs = 850,
    maxMs = 15000,
    onsetMs = 200,
    minSpeechMs = 300,
  } = opts;

  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let recorder: MediaRecorder | null = null;
  let raf = 0;
  let stopped = false;
  let running = false;

  // VAD state machine
  type VadState = "idle" | "pending" | "speech" | "transcribing";
  let vadState: VadState = "idle";
  let level = 0;
  let silenceTimer: number | null = null;
  let maxTimer: number | null = null;
  let chunks: Blob[] = [];
  // Adaptive noise floor: EMA of the idle RMS level. The onset threshold is
  // derived from it so quiet and noisy rooms both work without phantom
  // triggers — the root cause of hallucinated text when nobody is talking.
  let noiseFloor = 0;
  // Timestamp (ms) when the level first crossed the onset threshold; used to
  // confirm sustained speech before committing to a recording.
  let onsetSince = 0;
  // Timestamp (ms) when speech was confirmed; enforces the minimum-utterance
  // gate so transient noise is never sent to the STT server.
  let speechStart = 0;
  // Accumulated RMS energy/frame count while in the "speech" state, for a
  // min-energy gate that discards near-silent clips.
  let speechEnergy = 0;
  let speechFrames = 0;
  // True once an utterance is confirmed as real speech. Transient noise that
  // never confirms is dropped in onstop instead of being transcribed.
  let committed = false;

  // Onset threshold, lifted above the adaptive noise floor so background
  // noise never triggers a recording. The configured startThreshold is the
  // absolute floor; the noise-floor term dominates in noisy environments.
  const effectiveStart = () => Math.max(startThreshold, noiseFloor * 2.5 + 0.005);

  const setStatus = (s: string) => opts.onStatus?.(s);

  const cleanupStream = () => {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        /* ignore */
      }
    }
    recorder = null;
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    // mixCtx aliases audioCtx in the "both" path; drop the stale reference.
    mixCtx = null;
    analyser = null;
  };

  const finishUtterance = async () => {
    if (stopped) return;
    const rec = recorder;
    if (!rec || rec.state !== "recording") return;
    rec.stop();
    // onstop below resolves the transcription and resets state.
  };

  const transcribe = async (blob: Blob) => {
    if (stopped) return;
    vadState = "transcribing";
    setStatus("transcribing…");
    try {
      const base = typeof sttUri === "function" ? sttUri() : sttUri;
      if (!base) throw new Error("STT not configured");
      const result = await invoke<TranscriptionResult>("transcribe_audio", {
        sttUri: base,
        // Pin the recognition language + prime the model with a prompt in the
        // target script. Without these, auto-detect on short/noisy Urdu clips
        // locks onto Hindi (or emits multilingual garbage) — the exact bug
        // where the user speaks Urdu and hears a "different language" reply.
        language: opts.language?.()?.trim() || null,
        initialPrompt: opts.initialPrompt?.()?.trim() || null,
        // Transcode to 16 kHz mono PCM WAV first: the STT server's FFmpeg
        // build rejects the WebM/Matroska container (AVERROR_INVALIDDATA →
        // HTTP 500), and raw WAV decodes everywhere.
        audioData: await blobToBase64(await transcodeToWav16k(blob)),
      });
      if (stopped) return;
      // The agent began speaking while this clip was being transcribed — the
      // clip is (or contains) the agent's own TTS on the mic. Drop it rather
      // than looping it back as a phantom "You" message.
      if (opts.isSuspended?.()) return;
      const text = (result?.text ?? "").trim();
      if (text) opts.onTranscript?.(text);
      opts.onResult?.(result);
    } catch (err) {
      if (!stopped) opts.onError?.(err);
    } finally {
      if (!stopped) {
        vadState = "idle";
        setStatus("listening…");
      }
    }
  };

  const resetTimers = () => {
    if (silenceTimer !== null) {
      window.clearTimeout(silenceTimer);
      silenceTimer = null;
    }
    if (maxTimer !== null) {
      window.clearTimeout(maxTimer);
      maxTimer = null;
    }
  };

  const beginSpeech = () => {
    if (stopped || !stream) return;
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", ""];
    const mimeType = candidates.find((t) => t === "" || MediaRecorder.isTypeSupported(t)) ?? "";
    chunks = [];
    committed = false;
    let rec: MediaRecorder;
    try {
      rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      // Fall back to no-arg constructor if mimeType is rejected.
      try {
        rec = new MediaRecorder(stream);
      } catch {
        return;
      }
    }
    recorder = rec;
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
      // Always reset to idle so the VAD can detect the next utterance.
      vadState = "idle";
      setStatus("listening…");
      if (blob.size === 0) return;
      // Transient noise (a click, a cough, a chair squeak) never confirms as
      // speech — discard it instead of transcribing, because transcribing
      // silence/noise is what produces hallucinated sentences in another
      // language when nobody is actually talking.
      if (!committed) return;
      const dur = Date.now() - speechStart;
      const avg = speechFrames > 0 ? speechEnergy / speechFrames : 0;
      if (dur < minSpeechMs || avg < stopThreshold * 0.5) return;
      void transcribe(blob);
    };
    rec.start(200);
    // "pending": level crossed the onset threshold but speech is not yet
    // confirmed. Promoted to "speech" after onsetMs of sustained level.
    vadState = "pending";
    onsetSince = Date.now();
    setStatus("listening…");
  };

  const confirmSpeech = () => {
    vadState = "speech";
    committed = true;
    speechStart = Date.now();
    speechEnergy = 0;
    speechFrames = 0;
    setStatus("speaking…");
    // Hard cap per utterance.
    resetTimers();
    maxTimer = window.setTimeout(() => void finishUtterance(), maxMs);
  };

  const discardPending = () => {
    // Level fell back below the onset threshold before onsetMs — a transient
    // noise spike. Stop the recorder; onstop sees committed === false and
    // drops the clip without transcribing.
    try {
      recorder?.stop();
    } catch {
      /* ignore */
    }
    vadState = "idle";
    setStatus("listening…");
  };

  const suppressActive = () => {
    // The agent began speaking (TTS playback). Drop any in-progress clip
    // without transcribing — it is the agent's own voice on the mic, and
    // feeding it back would loop a phantom "You" message. Force committed
    // false so onstop discards even a confirmed utterance.
    committed = false;
    resetTimers();
    try {
      recorder?.stop();
    } catch {
      /* ignore */
    }
    vadState = "idle";
    setStatus("listening…");
  };

  const tick = () => {
    if (stopped || !analyser) return;
    const buf = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = ((buf[i] ?? 128) - 128) / 128;
      sum += v * v;
    }
    level = Math.sqrt(sum / buf.length);
    // Feed the live graph (noise-gated, same curve as recordAndTranscribe).
    opts.onLevel?.(Math.min(1, (level < 0.008 ? 0 : level) * 8));

    const start = effectiveStart();
    const suspended = opts.isSuspended?.() ?? false;

    if (suspended) {
      // The agent is speaking (TTS). Never begin a new utterance, and drop
      // any in-progress clip — it is the agent's own voice on the mic, which
      // would otherwise be transcribed and looped back as a phantom "You".
      if (vadState === "pending" || vadState === "speech") suppressActive();
    } else if (vadState === "idle") {
      // Track the adaptive noise floor from quiet frames only, so the onset
      // threshold rises with the room's background noise and never fires on it.
      if (level < stopThreshold * 2) {
        noiseFloor = noiseFloor === 0 ? level : noiseFloor * 0.95 + level * 0.05;
      }
      if (level >= start) {
        beginSpeech();
      }
    } else if (vadState === "pending") {
      // Confirm sustained speech; a transient spike that falls back below the
      // onset threshold before onsetMs is discarded (never transcribed).
      if (level < start) {
        discardPending();
      } else if (Date.now() - onsetSince >= onsetMs) {
        confirmSpeech();
      }
    } else if (vadState === "speech") {
      speechEnergy += level;
      speechFrames += 1;
      if (level < stopThreshold) {
        // Start counting trailing silence once we've actually captured speech.
        if (silenceTimer === null) {
          silenceTimer = window.setTimeout(() => {
            silenceTimer = null;
            void finishUtterance();
          }, silenceMs);
        }
      } else if (silenceTimer !== null) {
        window.clearTimeout(silenceTimer);
        silenceTimer = null;
      }
    }
    raf = requestAnimationFrame(tick);
  };

  let currentDeviceId: string | null = null;
  let currentSource: "microphone" | "system" | "both" = "microphone";
  /** Owns the mixing graph when source === "both" (mic + system). Closed on
   *  re-open/stop so no stray AudioContext leaks. */
  let mixCtx: AudioContext | null = null;
  let deviceWatcher = 0;

  /** (Re-)open the audio capture on the source + device chosen in Settings.
   *  Returns true on success. Wires the new stream into the analyser so the
   *  level graph and VAD keep working on the new source. */
  const openMic = async (): Promise<boolean> => {
    const sel = opts.micDeviceId?.() ?? null;
    const src = (opts.micSource?.() ?? "microphone") as
      | "microphone"
      | "system"
      | "both";
    currentDeviceId = sel || null;
    currentSource = src;
    // Close any previous capture so only one source is open at a time.
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    if (mixCtx) {
      mixCtx.close().catch(() => {});
      mixCtx = null;
    }
    if (analyser) {
      try {
        analyser.disconnect();
      } catch {
        /* ignore */
      }
      analyser = null;
    }
    setStatus(
      src === "system"
        ? "requesting system audio…"
        : src === "both"
          ? "requesting mic + system audio…"
          : "requesting mic…",
    );
    try {
      const micConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };
      if (src === "system") {
        // Computer speakers / "what you hear" (loopback device).
        stream = await acquireSystemStream();
      } else if (src === "both") {
        // Mix the user's mic with the computer audio into one stream.
        const micStream = await acquireMicStream(micConstraints, currentDeviceId || undefined);
        const sysStream = await acquireSystemStream();
        if (!audioCtx) {
          audioCtx = new AudioContext();
          if (audioCtx.state === "suspended") await audioCtx.resume();
        }
        mixCtx = audioCtx;
        stream = mixAudioStreams(audioCtx, [micStream, sysStream]);
      } else {
        // Default: the person speaking into the microphone.
        stream = await acquireMicStream(micConstraints, currentDeviceId || undefined);
      }
      if (stopped) {
        cleanupStream();
        return false;
      }
      // New source → recalibrate the adaptive noise floor from scratch.
      noiseFloor = 0;
      if (!audioCtx) {
        audioCtx = new AudioContext();
        if (audioCtx.state === "suspended") await audioCtx.resume();
      }
      const srcNode = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.5;
      srcNode.connect(analyser);
      return true;
    } catch (err) {
      opts.onError?.(err);
      setStatus(src === "system" ? "system audio unavailable" : "mic unavailable");
      return false;
    }
  };

  const start = async () => {
    const ok = await openMic();
    if (!ok || stopped) return;
    running = true;
    vadState = "idle";
    setStatus("listening…");
    raf = requestAnimationFrame(tick);

    // Watch for the user changing the audio source or mic in Settings WHILE
    // listening — re-open the capture when either changes (e.g. switching
    // from Microphone to Both, or a Bluetooth headset swap).
    window.clearInterval(deviceWatcher);
    deviceWatcher = window.setInterval(async () => {
      if (stopped || !running) return;
      const sel = opts.micDeviceId?.() ?? null;
      const srcNow = (opts.micSource?.() ?? "microphone") as
        | "microphone"
        | "system"
        | "both";
      if ((sel || null) === currentDeviceId && srcNow === currentSource) return;
      const ok2 = await openMic();
      if (ok2 && !stopped) {
        vadState = "idle";
        setStatus("listening…");
      }
    }, 2000);
  };

  void start();

  return {
    stop: () => {
      stopped = true;
      running = false;
      window.clearInterval(deviceWatcher);
      resetTimers();
      cancelAnimationFrame(raf);
      cleanupStream();
    },
    get running() {
      return running;
    },
  };
}

/**
 * Transcode a recorded clip (WebM/Opus from MediaRecorder) into a 16 kHz
 * mono 16-bit PCM WAV.
 *
 * Why: the STT server decodes uploads with FFmpeg, and its build rejects the
 * WebM/Matroska container ("Invalid data found when processing input",
 * AVERROR_INVALIDDATA → HTTP 500). Raw PCM WAV needs no container demuxer at
 * all — every FFmpeg build reads it — and 16 kHz mono is exactly the sample
 * rate Whisper consumes internally, so this also removes a resample step
 * server-side.
 *
 * Decoding uses WebAudio (Chromium's WebView2 handles webm/opus natively).
 * If anything fails (unsupported codec, decode error), the ORIGINAL blob is
 * returned so the request still goes out with whatever the server managed to
 * handle before — never worse than the previous behaviour.
 */
async function transcodeToWav16k(blob: Blob): Promise<Blob> {
  if (blob.type.includes("wav")) return blob; // already PCM, nothing to do
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const Ctx: typeof AudioContext =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const decodeCtx = new Ctx();
    let decoded: AudioBuffer;
    try {
      decoded = await decodeCtx.decodeAudioData(arrayBuffer);
    } finally {
      decodeCtx.close().catch(() => {});
    }

    // Downmix to mono, then resample to 16 kHz via an OfflineAudioContext.
    const targetRate = 16000;
    const offCtx = new OfflineAudioContext(1, Math.max(1, Math.round(decoded.duration * targetRate)), targetRate);
    const src = offCtx.createBufferSource();
    // Re-channelise to mono first (OfflineAudioContext renders the source's
    // own channel count otherwise, and Whisper wants 1 channel).
    const monoBuf = offCtx.createBuffer(1, decoded.length, decoded.sampleRate);
    const mono = monoBuf.getChannelData(0);
    const chanCount = Math.max(1, decoded.numberOfChannels);
    for (let c = 0; c < chanCount; c++) {
      const data = decoded.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / chanCount;
      }
    }
    src.buffer = monoBuf;
    src.connect(offCtx.destination);
    src.start(0);
    const rendered = await offCtx.startRendering();

    // Encode 16-bit PCM WAV (mono, targetRate).
    const pcm = rendered.getChannelData(0);
    const wav = encodeWavPcm16(pcm, targetRate);
    const out = new Blob([wav], { type: "audio/wav" });
    // Sanity: only swap if the transcode actually produced something.
    return out.size > 44 ? out : blob;
  } catch {
    return blob; // decode failed — upload the original, same as before
  }
}

/** Encode Float32 mono samples as a 16-bit PCM WAV blob part (ArrayBuffer). */
function encodeWavPcm16(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = samples.length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  let off = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    off += 2;
  }
  return buffer;
}

/**
 * Convert a Blob to a base64 string.
 */
async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result as string;
      // Remove the data URL prefix (e.g. "data:audio/webm;base64,")
      const base64 = result.split(",")[1] ?? "";
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// ── TTS trace sink ─────────────────────────────────────────────────────
// Every step of the synthesis+playback path emits one trace line. Lines
// always go to the webview console; when a sink is registered (the Settings
// voice-test does that) they are ALSO relayed to the engine log so the whole
// test is auditable line-by-line next to the engine's own output.
type TtsTraceFn = (line: string) => void;
let ttsTraceSink: TtsTraceFn | null = null;

/** Register (or clear, with null) the sink that receives TTS trace lines. */
export function setTtsTraceSink(fn: TtsTraceFn | null): void {
  ttsTraceSink = fn;
}

/** Emit one trace line: console always, sink when registered. */
function ttsTrace(line: string): void {
  const stamped = `[tts-trace] ${line}`;
  console.log(stamped);
  try {
    ttsTraceSink?.(stamped);
  } catch {
    /* a broken sink must never break synthesis */
  }
}

/**
 * Synthesize speech using the TTS server and play it.
 *
 * @param ttsUri - Base URI of the TTS server (e.g. "http://192.168.100.8:8011")
 * @param text - Text to synthesize
 * @param voice - Voice name (optional)
 * @param sinkId - Output device id (from enumerateDevices) to route playback
 *   to — e.g. a Bluetooth speaker chosen in Settings. Empty = system default.
 * @param model - TTS model name (optional; server default when omitted).
 *   Threaded from the persisted provider config (ttsModel) so the request asks
 *   for the model the server actually serves instead of a hardcoded one.
 * @returns Promise that resolves when playback is complete
 */
export async function synthesizeAndPlay(
  ttsUri: string,
  text: string,
  voice?: string,
  sinkId?: string,
  model?: string,
): Promise<void> {
  const t0 = Date.now();
  const mark = (step: string): void => ttsTrace(`${step} (+${Date.now() - t0}ms)`);
  try {
    ttsTrace(`START uri=${ttsUri} voice=${voice ?? "(none)"} sink=${sinkId ?? "(default)"} model=${model ?? "(server default)"} textChars=${text.length}`);
    mark("step 1: calling backend synthesize_speech");
    // Request TTS audio from the server via Tauri backend
    const audioBase64 = await invoke<string>("synthesize_speech", {
      ttsUri,
      text,
      voice: voice ?? null,
      model: model || null,
    });
    ttsTrace(`step 2: backend returned, base64 length=${audioBase64?.length ?? 0}`);

    // Guard against non-audio payloads: when the server rejects the request
    // (unknown voice, bad params) it may answer with an empty body or a JSON
    // error instead of audio. Feeding those bytes to <audio> produces the
    // opaque "Failed to load because no supported source was found" error,
    // so surface the real problem here instead.
    // 1. Decode base64 directly into REAL bytes (Uint8Array). Never pass the
    //    Latin-1 string that atob() produces to Blob() — the browser re-encodes
    //    it as UTF-8, corrupting every byte >= 0x80, and decoders then die with
    //    "Failed to load because no supported source was found". Every downstream
    //    step (header sniffing, Blob creation, WAV wrapping) uses these bytes.
    const binaryStr = audioBase64 ? atob(audioBase64) : "";
    if (!binaryStr) {
      throw new Error("TTS server returned empty audio (check the selected voice exists on the server).");
    }
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    const hex16 = Array.from(bytes.slice(0, 16))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(" ");
    ttsTrace(`step 3: decoded ${bytes.length} bytes, first16=[${hex16}]`);

    // 2. A JSON error body (0x7b = '{', 0x5b = '[') means the server accepted
    //    the request but rejected the voice/params — surface the real message
    //    instead of feeding JSON bytes to <audio>.
    if (bytes[0] === 0x7b || bytes[0] === 0x5b) {
      let detail = binaryStr.slice(0, 200);
      try {
        const j = JSON.parse(binaryStr);
        detail = j?.error?.message ?? j?.message ?? j?.detail ?? detail;
      } catch {
        /* keep raw snippet */
      }
      ttsTrace(`step 4 FAIL: JSON error body from server -> ${detail}`);
      throw new Error(`TTS server error: ${detail}`);
    }

    // 2b. Catch HTML or plain-text error bodies (e.g. "404 Not Found",
    //     "Method Not Allowed", "<!DOCTYPE html>…") before mistaking them for
    //     raw PCM audio. Real audio is always far larger than 512 bytes, so a
    //     short body of printable characters — or ANY body starting with "<"
    //     (HTML error pages, however long) — is a server error string. Surface
    //     the actual reason instead of letting <audio> die with the opaque
    //     "Failed to load because no supported source was found".
    const raw = binaryStr;
    if (
      raw.startsWith("<") ||
      (raw.length < 512 && /^[\x09\x0a\x0d\x20-\x7e]+$/.test(raw))
    ) {
      console.error("[tts] server returned error body:", {
        length: bytes.length,
        first16: Array.from(bytes.slice(0, 16)),
        text: raw.slice(0, 200),
      });
      ttsTrace(`step 4 FAIL: HTML/text error body from server -> ${raw.slice(0, 200).trim()}`);
      throw new Error(`TTS server error: ${raw.slice(0, 200).trim()}`);
    }

    // Diagnostics right before Blob creation: first 16 bytes + total length,
    // so a still-failing decode can be diagnosed without guessing.
    console.log("[tts] payload ready:", {
      length: bytes.length,
      first16: Array.from(bytes.slice(0, 16)),
    });
    ttsTrace(`step 5: payload accepted, sniffing container...`);

    // 3. Sniff the container from the magic bytes directly in the bytes.
    //    The TTS server (OpenAI-compatible /v1/audio/speech) returns MP3 by
    //    default, NOT WAV — hard-coding one MIME type makes the browser refuse
    //    to decode the stream.
    //
    //    NeuTTS (neutts-mini-1) and some /tts-style mounts answer with RAW
    //    headerless PCM (24 kHz mono, pcm_s16le) instead of a container. When
    //    no known container header matches, wrap the raw samples in a canonical
    //    WAV header before playing.
    const isWav =
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && // "RIFF"
      bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45; // "WAVE"
    const isOgg =
      bytes.length >= 4 &&
      bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53; // "OggS"
    const isFlac =
      bytes.length >= 4 &&
      bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43; // "fLaC"
    const isMp3 =
      (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) || // "ID3"
      (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0); // MP3 frame sync

    let audioBlob: Blob;
    let container: string;
    if (isWav) {
      container = "WAV (RIFF)";
      // 3b. The RIFF magic alone is NOT enough: WebView2 rejects WAVs whose
      // fmt chunk carries a format it cannot decode (float32 PCM, 32-bit,
      // WAVE_FORMAT_EXTENSIBLE, odd sample rates) with the opaque
      // "Failed to load because no supported source was found". Parse the fmt
      // chunk, log it, and transcode anything exotic to canonical 16-bit PCM.
      const fmt = parseWavFmt(bytes);
      ttsTrace(
        `step 6b: fmt chunk -> audioFormat=${fmt?.audioFormat ?? "?"} ` +
        `channels=${fmt?.numChannels ?? "?"} sampleRate=${fmt?.sampleRate ?? "?"} ` +
        `bitsPerSample=${fmt?.bitsPerSample ?? "?"} fmtSize=${fmt?.fmtSize ?? "?"}`,
      );
      if (fmt) {
        const riffSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
        const blockAlign = (fmt.numChannels * fmt.bitsPerSample) / 8;
        const expectedSamples = blockAlign > 0 ? Math.floor(fmt.dataSize / blockAlign) : 0;
        ttsTrace(
          `step 6d: data chunk -> offset=${fmt.dataOffset} size=${fmt.dataSize} ` +
          `expectedSamples=${expectedSamples} (~${(expectedSamples / (fmt.sampleRate || 1)).toFixed(2)}s) ` +
          `riffSize=${riffSize} (total=${bytes.length}, ok=${riffSize === bytes.length - 8})`,
        );
      }
      if (fmt && !isWebView2SafeWav(fmt)) {
        ttsTrace(`step 6c: format not WebView2-safe, transcoding to 16-bit PCM WAV via OfflineAudioContext...`);
        const converted = await transcodeWavToPcm16(bytes, fmt);
        if (converted) {
          audioBlob = new Blob([converted], { type: "audio/wav" });
          container = "WAV (RIFF, transcoded to PCM16)";
          ttsTrace(`step 6c OK: transcoded blob=${audioBlob.size} bytes`);
        } else {
          ttsTrace(`step 6c WARN: transcode failed, trying original bytes anyway`);
          audioBlob = new Blob([bytes], { type: "audio/wav" });
        }
      } else {
        audioBlob = new Blob([bytes], { type: "audio/wav" });
      }
    } else if (isOgg) {
      container = "OGG";
      audioBlob = new Blob([bytes], { type: "audio/ogg" });
    } else if (isFlac) {
      container = "FLAC";
      audioBlob = new Blob([bytes], { type: "audio/flac" });
    } else if (isMp3) {
      container = "MP3";
      audioBlob = new Blob([bytes], { type: "audio/mpeg" });
    } else {
      container = "RAW PCM (wrapped as WAV 24kHz mono)";
      const wavBuffer = buildWavFromPcm16(bytes, 24000, 1);
      audioBlob = new Blob([wavBuffer], { type: "audio/wav" });
    }
    ttsTrace(`step 6: container=${container}, blob=${audioBlob.size} bytes (${audioBlob.type})`);
    const audioUrl = URL.createObjectURL(audioBlob);

    // Play the audio — routed to the chosen output device when set.
    const audio = new Audio(audioUrl);
    if (sinkId) {
      try {
        // HTMLMediaElement.setSinkId — Chromium (Windows/Linux WebView2) and
        // WebKit (macOS WKWebView) both support it; ignored where unavailable.
        await audio.setSinkId(sinkId);
        ttsTrace(`step 7: sinkId set to ${sinkId}`);
      } catch (sinkErr) {
        // Chosen output gone / unsupported — fall back to default output.
        ttsTrace(`step 7 WARN: setSinkId(${sinkId}) failed (${String(sinkErr)}), using default output`);
      }
    } else {
      ttsTrace(`step 7: no sink chosen, using default output`);
    }
    console.log("[tts] speaking:", text.slice(0, 80));

    // Step 7b: decoder self-test — ask the WebAudio decoder (the same codec
    // stack WebView2's <audio> element uses) to decode the payload. This
    // separates two failure modes that both surface as "no supported source":
    //   a) decodeAudioData FAILS -> the bytes/codec are the problem (or this
    //      WebView2 runtime has no audio decoders at all);
    //   b) decodeAudioData SUCCEEDS but <audio>.play() fails -> the media
    //      element pipeline is the problem; we then play via WebAudio directly.
    let predecoded: AudioBuffer | null = null;
    ttsTrace(`step 7b: decoder self-test: decodeAudioData(${audioBlob.size} bytes)...`);
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const decodeCtx = new Ctx();
      try {
        predecoded = await decodeCtx.decodeAudioData(bytes.slice().buffer);
      } finally {
        void decodeCtx.close().catch(() => undefined);
      }
      ttsTrace(
        `step 7b OK: decoded ${predecoded?.duration.toFixed(2) ?? "?"}s ` +
        `${predecoded?.numberOfChannels ?? "?"}ch @ ${predecoded?.sampleRate ?? "?"}Hz — ` +
        `WebView2 decoder stack is functional`,
      );
    } catch (decErr) {
      predecoded = null;
      ttsTrace(
        `step 7b FAIL: decodeAudioData rejected (${decErr instanceof Error ? decErr.message : String(decErr)}) — ` +
        `WebView2 cannot decode this audio at all; will still try WebAudio playback`,
      );
    }

    ttsTrace(`step 8: calling audio.play() (text="${text.slice(0, 60)}")`);
    try {
      await audio.play();
    } catch (playErr) {
      ttsTrace(
        `step 8 FAIL: audio.play() rejected (${playErr instanceof Error ? playErr.message : String(playErr)})` +
        (predecoded ? ` — bytes decode fine, falling back to WebAudio BufferSource playback` : ` — trying WebAudio fallback anyway`),
      );
      // Fallback: play the decoded buffer (or re-decode) through an
      // AudioBufferSourceNode — a different Chromium pipeline than <audio>.
      const played = await playViaWebAudio(bytes, predecoded);
      if (played) {
        ttsTrace(`step 9: WebAudio fallback playback finished (+${Date.now() - t0}ms)`);
        URL.revokeObjectURL(audioUrl);
        return;
      }
      throw playErr; // both pipelines failed — let the caller run its browser fallback
    }
    ttsTrace(`step 9: play() resolved — playback started, waiting for end...`);

    // Clean up when done
    return new Promise((resolve) => {
      audio.onended = () => {
        ttsTrace(`step 10: playback finished normally (+${Date.now() - t0}ms)`);
        URL.revokeObjectURL(audioUrl);
        resolve();
      };
      audio.onerror = () => {
        const e = audio.error;
        ttsTrace(
          `step 10 FAIL: audio.onerror code=${e?.code ?? "?"} (${
            e?.code === MediaError.MEDIA_ERR_ABORTED ? "ABORTED" :
            e?.code === MediaError.MEDIA_ERR_NETWORK ? "NETWORK" :
            e?.code === MediaError.MEDIA_ERR_DECODE ? "DECODE" :
            e?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED ? "SRC_NOT_SUPPORTED" : "UNKNOWN"
          }) src=${audioUrl} container=${container} blobType=${audioBlob.type}`,
        );
        URL.revokeObjectURL(audioUrl);
        resolve(); // Don't reject on playback error, just resolve
      };
    });
  } catch (err) {
    ttsTrace(`FAILED (+${Date.now() - t0}ms): ${err instanceof Error ? err.message : String(err)}`);
    // Do NOT fall back internally. The caller owns the browser fallback via
    // speakWithBrowser, which holds the VAD gate through onend/onerror plus
    // its fail-open watchdog. Falling back HERE would release the gate in the
    // caller's .finally while browser speech is still playing, so the agent's
    // own voice would be transcribed and looped back as a phantom "You".
    // Reject so the caller runs its gated fallback instead.
    throw err;
  }
}

/**
 * Default voice used when the user has not picked one in Settings.
 *
 * Previously an empty voice was sent as `null`, letting the TTS server fall
 * back to its own default — often a robotic system voice. This name targets
 * natural/neural voices on the common OpenAI-compatible TTS stacks
 * (Kokoro-FastAPI, Piper-web, AI-VOICE-WEB, etc.); servers that do not know
 * the name ignore it and use their default, so it is safe to send always.
 */
export const DEFAULT_TTS_VOICE = "af_sky";

/**
 * Resolve the voice to use for synthesis: the user's choice when set,
 * otherwise the natural-voice default (never the server's robotic fallback).
 */
export function resolveTtsVoice(chosen?: string | null): string {
  const v = (chosen ?? "").trim();
  return v || DEFAULT_TTS_VOICE;
}

/**
 * Wrap raw headerless PCM samples in a canonical 44-byte WAV (RIFF) header so
 * the HTML5 <audio> element can decode them. NeuTTS (neutts-mini-1), Kokoro
 * and VoiceVibe-style servers answer /audio/speech or /tts with bare PCM
 * (default: 24 kHz, mono, 16-bit little-endian) and no container header —
 * feeding those bytes to <audio> as "audio/mpeg" fails with "Failed to load
 * because no supported source was found".
 *
 * Builds a proper binary buffer via DataView/Uint8Array — never a string — so
 * no byte can be corrupted by a UTF-8 re-encode.
 *
 * @param pcmBytes - Raw PCM bytes as a real Uint8Array
 * @param sampleRate - Sample rate of the raw stream (NeuTTS default: 24000)
 * @param numChannels - Channel count (1 = mono)
 * @returns A complete WAV file as an ArrayBuffer
 */
function buildWavFromPcm16(pcmBytes: Uint8Array, sampleRate = 24000, numChannels = 1): ArrayBuffer {
  const byteRate = sampleRate * numChannels * 2;
  const blockAlign = numChannels * 2;
  const dataSize = pcmBytes.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // BitsPerSample = 16
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  new Uint8Array(buffer, 44).set(pcmBytes);
  return buffer;
}

/** Parsed contents of a WAV "fmt " chunk. */
interface WavFmt {
  audioFormat: number; // 1 = PCM, 3 = IEEE float, 0xFFFE = extensible
  numChannels: number;
  sampleRate: number;
  bitsPerSample: number;
  fmtSize: number; // bytes of the fmt chunk body (16 = canonical, 18/40 = extensible)
  dataOffset: number; // byte offset where the "data" chunk payload starts
  dataSize: number;
}

/**
 * Walk the RIFF chunks and parse the fmt/data chunks. Returns null when the
 * file is too malformed to parse. Handles fmt chunk sizes > 16 (extensible).
 */
function parseWavFmt(bytes: Uint8Array): WavFmt | null {
  if (bytes.length < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12; // skip RIFF + size + WAVE
  let fmt: WavFmt | null = null;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= bytes.length) {
    const chunkId = String.fromCharCode(
      bytes[offset] ?? 0, bytes[offset + 1] ?? 0, bytes[offset + 2] ?? 0, bytes[offset + 3] ?? 0,
    );
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    if (chunkId === "fmt " && bodyStart + 16 <= bytes.length) {
      fmt = {
        audioFormat: view.getUint16(bodyStart, true),
        numChannels: view.getUint16(bodyStart + 2, true),
        sampleRate: view.getUint32(bodyStart + 4, true),
        bitsPerSample: view.getUint16(bodyStart + 14, true),
        fmtSize: chunkSize,
        dataOffset: -1,
        dataSize: 0,
      };
    } else if (chunkId === "data") {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, bytes.length - bodyStart);
    }
    // Chunks are word-aligned; skip padding byte when odd.
    offset = bodyStart + chunkSize + (chunkSize % 2);
    if (fmt && dataOffset >= 0) break;
  }
  if (!fmt) return null;
  if (dataOffset < 0) {
    // No data chunk found — assume everything after fmt is samples.
    dataOffset = 12 + 8 + fmt.fmtSize + (fmt.fmtSize % 2);
    dataSize = Math.max(0, bytes.length - dataOffset);
  }
  fmt.dataOffset = dataOffset;
  fmt.dataSize = dataSize;
  return fmt;
}

/**
 * True when WebView2's media pipeline can decode this WAV as-is:
 *  - audioFormat 1 (PCM) or 3 (float) with 8/16/24/32 bits, OR
 *  - audioFormat 0xFFFE (extensible) wrapping PCM/float with sane bits.
 * Anything else (A-law, mu-law, ADPCM, MPEG, 0 bits...) is rejected with the
 * opaque "no supported source was found" error.
 */
function isWebView2SafeWav(fmt: WavFmt): boolean {
  const bitsOk = [8, 16, 24, 32].includes(fmt.bitsPerSample);
  if (fmt.audioFormat === 1 || fmt.audioFormat === 3) return bitsOk;
  if (fmt.audioFormat === 0xfffe && fmt.fmtSize >= 40) {
    // Extensible: real format code lives in the SubFormat GUID's first 2 bytes.
    // bytes 20..21 of the chunk body hold it (after the 18-byte canonical part
    // plus 2-byte channel mask etc. — actually offset 24 within chunk body).
    return true; // let decodeAudioData judge; extensible PCM/float usually works
  }
  return false;
}

/**
 * Decode a WAV (any PCM/float variant) with the WebAudio decoder and re-encode
 * it as a canonical 16-bit PCM WAV that every WebView2 can play. Returns null
 * when decoding fails entirely.
 */
async function transcodeWavToPcm16(bytes: Uint8Array, fmt: WavFmt): Promise<ArrayBuffer | null> {
  try {
    // Copy so decodeAudioData can detach the buffer safely.
    const copy = bytes.slice().buffer;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const decodeCtx = new Ctx();
    let decoded: AudioBuffer;
    try {
      decoded = await decodeCtx.decodeAudioData(copy);
    } finally {
      void decodeCtx.close().catch(() => undefined);
    }
    if (!decoded || decoded.length === 0) return null;

    // Re-encode: interleave channels, clamp floats, write 16-bit LE.
    const numCh = Math.min(decoded.numberOfChannels, 2);
    const frames = decoded.length;
    const out = new ArrayBuffer(44 + frames * numCh * 2);
    const view = new DataView(out);
    const writeStr = (off: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    };
    const sampleRate = decoded.sampleRate || fmt.sampleRate || 24000;
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + frames * numCh * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numCh, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numCh * 2, true);
    view.setUint16(32, numCh * 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, frames * numCh * 2, true);

    const channels: Float32Array[] = [];
    for (let c = 0; c < numCh; c++) channels.push(decoded.getChannelData(c));
    let off = 44;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < numCh; c++) {
        const s = Math.max(-1, Math.min(1, channels[c]?.[i] ?? 0));
        view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        off += 2;
      }
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Fallback playback through the WebAudio pipeline (AudioBufferSourceNode)
 * instead of the HTML5 <audio> element. Used when <audio>.play() rejects with
 * "no supported source was found" even though the bytes are valid — a known
 * WebView2 failure mode where the media element pipeline lacks a decoder but
 * the WebAudio stack still works. Returns true when playback ran to completion.
 */
async function playViaWebAudio(bytes: Uint8Array, predecoded?: AudioBuffer | null): Promise<boolean> {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    let buffer: AudioBuffer | null = predecoded ?? null;
    if (!buffer) {
      try {
        buffer = await ctx.decodeAudioData(bytes.slice().buffer);
      } catch (decErr) {
        ttsTrace(
          `step 9b FAIL: WebAudio re-decode rejected (${decErr instanceof Error ? decErr.message : String(decErr)}) — ` +
          `this WebView2 runtime appears to have NO audio decoders (check Windows media components / WebView2 runtime health)`,
        );
        void ctx.close().catch(() => undefined);
        return false;
      }
    }
    if (!buffer || buffer.length === 0) {
      void ctx.close().catch(() => undefined);
      return false;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    ttsTrace(`step 9b: playing ${buffer.duration.toFixed(2)}s via AudioBufferSourceNode...`);
    await new Promise<void>((resolve) => {
      source.onended = () => resolve();
      source.start(0);
    });
    void ctx.close().catch(() => undefined);
    return true;
  } catch (err) {
    ttsTrace(`step 9b FAIL: WebAudio playback threw (${err instanceof Error ? err.message : String(err)})`);
    return false;
  }
}

/**
 * Check if the STT server is reachable.
 * 
 * @param sttUri - Base URI of the STT server
 * @returns Promise that resolves to true if the server is healthy
 */
export async function checkSttHealth(sttUri: string): Promise<boolean> {
  try {
    const healthy = await invoke<boolean>("check_stt_health", { sttUri });
    return healthy;
  } catch (err) {
    console.warn("[audioService] STT health check failed:", err);
    return false;
  }
}

/**
 * Check if the TTS server is reachable.
 * 
 * @param ttsUri - Base URI of the TTS server
 * @returns Promise that resolves to true if the server is healthy
 */
export async function checkTtsHealth(ttsUri: string): Promise<boolean> {
  try {
    const healthy = await invoke<boolean>("check_tts_health", { ttsUri });
    return healthy;
  } catch (err) {
    console.warn("[audioService] TTS health check failed:", err);
    return false;
  }
}

/**
 * Whisper hallucination patterns — phrases the model emits on silence or pure
 * noise. The Rust backend filters these for push-to-talk clips; the streaming
 * (VAD) path transcribes in the widget, so it needs the same guard.
 */
const HALLUCINATION_PATTERNS = [
  /^(\s|[.,!?…]|[-—_])+\s*$/,
  /^(you|thanks for watching|thank you|please subscribe|like and subscribe|bye)\.?$/i,
  /^(subtitles (by|created by)|字幕制作|翻译)/i,
  /^(amara\.org|subtitles by amara)/i,
  /^(\w+)\s+\1(\s+\1)*$/i, // "huh huh huh", "the the the"
];

const HALLUCINATION_SUBSTRINGS = [
  "subtitles by",
  "subtitles made by",
  "translated by",
  "amara.org",
  "www.",
  "https://",
  "http://",
];

/** True when a transcript is silence noise rather than something said. */
export function isHallucinatedText(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (t.length < 2) return true;
  if (HALLUCINATION_SUBSTRINGS.some((p) => t.toLowerCase().includes(p))) return true;
  return HALLUCINATION_PATTERNS.some((re) => re.test(t));
}

/**
 * Prompt that biases recognition toward the configured language instead of
 * drifting into a neighbouring one. Spoken Urdu and Hindi are near-identical;
 * only an explicit language plus a priming prompt keeps them apart.
 */
export function sttPromptFor(language: string): string {
  const lang = (language || "").toLowerCase();
  if (lang.startsWith("ur")) return "Urdu conversation, spoken clearly. اردو جملے۔";
  if (lang.startsWith("ar")) return "Arabic conversation, Modern Standard Arabic.";
  if (lang.startsWith("hi")) return "Hindi conversation, spoken clearly.";
  if (lang.startsWith("en")) return "English conversation, clear speech.";
  return "";
}