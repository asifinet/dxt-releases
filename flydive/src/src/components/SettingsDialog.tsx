/**
 * flyDive widget — Settings dialog.
 *
 * Shows engine connection status, provider selection (same providers as dxtcli),
 * dynamic model fetching for TTS/STT/LLM, and a checkbox for single-model mode.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, CSSProperties, ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { WIDGET_PROVIDERS } from "../providers";
import {
  fetchProviderModels,
  fetchProviderVoices,
  xttsCloneVoice,
  xttsRenameVoice,
  xttsDeleteVoice,
  xttsListClonedVoices,
  xttsTestConnection,
} from "../providerConfig";
import { checkSttHealth, checkTtsHealth, synthesizeAndPlay, setTtsTraceSink } from "../audioService";
import { convertToWavBlobForce, convertToWavDataUrl } from "../audioConvert";
import ProviderConfigModal from "./ProviderConfigModal";
import { useWidgetTheme, WIDGET_FONT_FAMILY } from "../widgetTheme";
import PersonaCard from "./PersonaCard";

/**
 * Human-readable names for Kokoro TTS voice IDs.
 * Pattern: {language}{gender}_{name}. Kept for the English voices; every other
 * voice is derived from its id below so the whole 54-voice catalogue shows a
 * name instead of a raw id.
 */
const KOKORO_VOICE_NAMES: Record<string, string> = {
  // American female
  af_alloy: "Alloy", af_aoede: "Aoede", af_bella: "Bella", af_heart: "Heart",
  af_jessica: "Jessica", af_kore: "Kore", af_nicole: "Nicole", af_nova: "Nova",
  af_river: "River", af_sarah: "Sarah", af_sky: "Sky",
  // American male
  am_adam: "Adam", am_echo: "Echo", am_eric: "Eric", am_fenrir: "Fenrir",
  am_liam: "Liam", am_michael: "Michael", am_onyx: "Onyx", am_puck: "Puck",
  am_santa: "Santa",
  // British female
  bf_alice: "Alice", bf_emma: "Emma", bf_isabella: "Isabella", bf_lily: "Lily",
  // British male
  bm_daniel: "Daniel", bm_fable: "Fable", bm_george: "George", bm_lewis: "Lewis",
};

/**
 * Language + gender for a Kokoro voice id prefix (the first three characters,
 * e.g. "af_", "jf_", "zm_"). Mirrors the catalogue in src/voice/Kokoro.ts so
 * the dropdown label matches the voice list the engine actually serves.
 */
const KOKORO_VOICE_GROUPS: Record<string, { language: string; gender: string }> = {
  af: { language: "American", gender: "Female" },
  am: { language: "American", gender: "Male" },
  bf: { language: "British", gender: "Female" },
  bm: { language: "British", gender: "Male" },
  ef: { language: "Spanish", gender: "Female" },
  em: { language: "Spanish", gender: "Male" },
  ff: { language: "French", gender: "Female" },
  hf: { language: "Hindi", gender: "Female" },
  hm: { language: "Hindi", gender: "Male" },
  if: { language: "Italian", gender: "Female" },
  im: { language: "Italian", gender: "Male" },
  jf: { language: "Japanese", gender: "Female" },
  jm: { language: "Japanese", gender: "Male" },
  pf: { language: "Portuguese", gender: "Female" },
  pm: { language: "Portuguese", gender: "Male" },
  zf: { language: "Chinese", gender: "Female" },
  zm: { language: "Chinese", gender: "Male" },
};

/** Format a Kokoro voice ID into a human-readable label. */
function formatVoiceLabel(voiceId: string): string {
  // Not a Kokoro id (no "{lang}{gender}_" prefix) — show it as-is.
  const group = KOKORO_VOICE_GROUPS[voiceId.slice(0, 2)];
  if (!group) return voiceId;
  // Name: explicit table first, then derived from the id suffix (af_heart ->
  // "Heart", jf_gongitsune -> "Gongitsune").
  const suffix = voiceId.slice(3);
  const name = KOKORO_VOICE_NAMES[voiceId]
    || (suffix ? suffix.charAt(0).toUpperCase() + suffix.slice(1).replace(/_/g, " ") : "");
  if (!name) return voiceId;
  return `${name} (${group.language} ${group.gender})`;
}

/**
 * A collapsible settings card: a clickable header row (chevron + title) that
 * toggles the body. Used so each settings section can be folded away, keeping
 * the dialog compact. `defaultOpen` controls the initial state only.
 */
function CollapsibleSection({
  title,
  defaultOpen = true,
  headerRight,
  containerStyle,
  children,
}: {
  title: ReactNode;
  defaultOpen?: boolean;
  /** Optional node rendered at the right of the header row (e.g. the ⚙ button). */
  headerRight?: ReactNode;
  /** Extra styles merged over the default card background (e.g. the coloured
   *  engine-status card). */
  containerStyle?: CSSProperties;
  children: ReactNode;
}) {
  const theme = useWidgetTheme();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div
      style={{
        marginBottom: 14,
        padding: "9px 12px",
        background: theme.chipBg,
        borderRadius: 8,
        border: `1px solid ${theme.cardBorder}`,
        ...containerStyle,
      }}
    >
      <div
        onClick={() => setOpen((o) => !o)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          cursor: "pointer",
          userSelect: "none",
        }}
      >
        <span
          style={{
            fontSize: 10,
            color: theme.textDim,
            transition: "transform 0.15s ease",
            transform: open ? "rotate(90deg)" : "none",
            flexShrink: 0,
          }}
        >
          ▶
        </span>
        <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: theme.text }}>
          {title}
        </span>
        {headerRight}
      </div>
      {open && <div style={{ marginTop: 8 }}>{children}</div>}
    </div>
  );
}

export interface Provider {
  id: string;
  label: string;
  baseUrl: string;
  models: string[];
}

export interface SettingsState {
  providerId: string;
  llmModel: string;
  ttsModel: string;
  sttModel: string;
  /** Language to pin STT to (BCP-47, "" = auto-detect). */
  sttLanguage: string;
  singleModel: boolean;
  /**
   * Which audio input the widget listens to: user mic (person speaking),
   * computer (speaker/loopback), or both mixed together.
   */
  micSource: "microphone" | "system" | "both";
  /** Selected microphone device id ("" = system default). Enumerated dynamically. */
  micDeviceId: string;
  /** Selected speaker/output device id ("" = system default). Enumerated dynamically. */
  speakerDeviceId: string;
  /** Selected TTS voice name ("" = provider/browser default). */
  ttsVoice: string;
  /** Provider dedicated to TTS ("" = use the main provider). */
  ttsProvider: string;
  /** Provider dedicated to STT ("" = use the main provider). */
  sttProvider: string;
  /** Explicit TTS endpoint URI — overrides the TTS provider's URL when set. */
  ttsUri: string;
  /** Explicit STT endpoint URI — overrides the STT provider's URL when set. */
  sttUri: string;
  /** Provider dedicated to the vision model ("" = use the main provider). */
  visionProvider: string;
  /** Vision model id selected for screenshot/screen understanding. */
  visionModel: string;
  /** Custom orb avatar: animated GIF stored as a data URL ("" = built-in sunflower). */
  orbGif: string;
  /** Voice cloning enabled ("" off). */
  voiceCloneEnabled: boolean;
  /** Human-readable name/label for the cloned voice ("" = unset). */
  voiceCloneName: string;
  /** Reference audio sample for the cloned voice, stored as a data URL ("" = none). */
  voiceCloneSample: string;
}

/** Engine-side provider profile (mirrors packages/protocol's ProviderProfile,
 *  redacted by the engine: apiKey is "" unless a key is actually set). */
export interface EngineProfile {
  id: string;
  label: string;
  mode: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

/** Engine-side provider config (packages/protocol ProviderConfig). */
export interface EngineProviderConfig {
  version?: number;
  activeProfileId: string;
  profiles: EngineProfile[];
  failover?: unknown;
  defaults?: unknown;
}

interface Props {
  connected: boolean;
  providers: Provider[];
  /** Persisted settings from the previous run (localStorage / provider config).
   *  Used to pre-fill the dialog so the selection survives reopen/restart. */
  initialSettings?: SettingsState;
  onClose: () => void;
  /** Persist the settings. Resolves true on success, false on failure —
   *  the dialog stays open and shows the error when it returns false. */
  onSave: (settings: SettingsState) => Promise<boolean> | boolean;
  /** Called after the provider-config modal saves, so the parent can refresh
   *  the provider list (base URLs, models) and persist the active provider. */
  onProviderConfigSaved?: () => void;
  /** Engine-side provider config (fetched over WS with providers.list).
   *  null/undefined = not fetched yet or engine has no provider router. */
  engineConfig?: EngineProviderConfig | null;
  /** Switch the engine's active provider profile (WS provider.select). */
  onEngineProfileSelect?: (profileId: string) => void;
  /** Replace the engine's provider config, e.g. after a model edit
   *  (WS provider.update). */
  onEngineProviderUpdate?: (config: EngineProviderConfig) => void;
  /** Relay a log line to the engine log (voice tests, diagnostics) so the
   *  widget and engine share one audit trail. Optional — silently ignored
   *  when the parent has no WS connection. */
  onLog?: (message: string) => void;
}

// Full dxtcli provider catalogue (mirror of config/providers.json).
const DEFAULT_PROVIDERS: Provider[] = WIDGET_PROVIDERS;

const TTS_MODELS = [
  "tts-1",
  "tts-1-hd",
  "openai/tts-1",
  "google/tts",
  "local/kokoro",
  "local/coqui",
];

const STT_MODELS = [
  "whisper-1",
  "whisper-large-v3",
  "google/stt",
  "local/whisper",
  "local/faster-whisper",
];

export default function SettingsDialog({
  connected,
  providers,
  initialSettings,
  onClose,
  onSave,
  onProviderConfigSaved,
  engineConfig,
  onEngineProfileSelect,
  onEngineProviderUpdate,
  onLog,
}: Props) {
  const [settings, setSettings] = useState<SettingsState>(() => ({
    providerId: initialSettings?.providerId || providers[0]?.id || "ollama",
    llmModel: initialSettings?.llmModel ?? "",
    ttsModel: initialSettings?.ttsModel ?? "",
    sttModel: initialSettings?.sttModel ?? "",
    singleModel: initialSettings?.singleModel ?? false,
    micSource: initialSettings?.micSource ?? "microphone",
    micDeviceId: initialSettings?.micDeviceId ?? "",
    speakerDeviceId: initialSettings?.speakerDeviceId ?? "",
    ttsVoice: initialSettings?.ttsVoice ?? "",
    ttsProvider: initialSettings?.ttsProvider ?? "",
    sttProvider: initialSettings?.sttProvider ?? "",
    ttsUri: initialSettings?.ttsUri ?? "",
    sttUri: initialSettings?.sttUri ?? "",
    sttLanguage: initialSettings?.sttLanguage ?? "",
    visionProvider: initialSettings?.visionProvider ?? "",
    visionModel: initialSettings?.visionModel ?? "",
    orbGif: initialSettings?.orbGif ?? "",
    voiceCloneEnabled: initialSettings?.voiceCloneEnabled ?? false,
    voiceCloneName: initialSettings?.voiceCloneName ?? "",
    voiceCloneSample: initialSettings?.voiceCloneSample ?? "",
  }));
  const [loadingModels, setLoadingModels] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  // Voice lists — declared early so handleTtsTest (above) can tell a local
  // webview/SAPI voice (e.g. "Microsoft Zira") from a TTS-server voice.
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [remoteVoices, setRemoteVoices] = useState<string[]>([]);
  const [showProviderConfig, setShowProviderConfig] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // ── Settings tabs ───────────────────────────────────────────────────
  // "general" = the original settings sections; "persona" = the persona
  // picker (active persona, dropdown of every persona, delete, description).
  const [activeTab, setActiveTab] = useState<"general" | "persona">("general");

  // ── Screen-capture exclusion (runtime toggle) ───────────────────────
  // Lets the user flip WDA_EXCLUDEFROMCAPTURE / NSWindowSharingNone on and
  // off from the settings modal WITHOUT restarting the widget — handy for
  // testing whether the widget shows up in a screen recording, or for
  // temporarily making it visible in captures. `null` = not yet queried.
  const [captureExcl, setCaptureExcl] = useState<boolean | null>(null);
  const [captureExclBusy, setCaptureExclBusy] = useState(false);
  const [captureExclMsg, setCaptureExclMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  /** Ask the Rust side to set (or clear) capture exclusion and report back. */
  const applyCaptureExclusion = useCallback(async (exclude: boolean) => {
    if (captureExclBusy) return;
    setCaptureExclBusy(true);
    setCaptureExclMsg(null);
    try {
      const ok = await invoke<boolean>("set_capture_exclusion", { exclude });
      setCaptureExcl(exclude);
      setCaptureExclMsg({
        kind: ok ? "ok" : "err",
        text: ok
          ? exclude
            ? "Widget is now hidden from screen recordings and screenshots."
            : "Widget is now visible in screen recordings and screenshots."
          : "The OS refused the display-affinity change (older Windows build?).",
      });
    } catch (err) {
      setCaptureExclMsg({ kind: "err", text: `Capture exclusion failed: ${String(err)}` });
    } finally {
      setCaptureExclBusy(false);
    }
  }, [captureExclBusy]);

  // ── TTS test (voice output) ─────────────────────────────────────────
  // Plays a short sample through the SAME synthesis path the agent's live
  // replies use (synthesizeAndPlay → engine synthesize_speech), so the user
  // can verify the endpoint, selected voice and output device before saving.
  const [ttsTestBusy, setTtsTestBusy] = useState(false);
  const [ttsTestMsg, setTtsTestMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  /** Mirror of App.tsx resolveServiceUri for TTS: explicit custom URI wins,
   *  then the dedicated TTS provider, then the engine's active profile,
   *  then the dialog's selected provider. "" = nothing configured. */
  const resolveTtsUriForTest = useCallback((): string => {
    const custom = (settings.ttsUri ?? "").trim();
    if (custom) return custom;
    const baseOf = (id: string | null | undefined): string => {
      const key = (id ?? "").trim();
      if (!key) return "";
      const widgetBase = (providers.find((p) => p.id === key)?.baseUrl ?? "").trim();
      if (widgetBase) return widgetBase;
      const engineBase = (engineConfig?.profiles.find((p) => p.id === key)?.baseUrl ?? "").trim();
      return engineBase;
    };
    return (
      baseOf(settings.ttsProvider) ||
      baseOf(engineConfig?.activeProfileId) ||
      baseOf(settings.providerId) ||
      ""
    );
  }, [settings.ttsUri, settings.ttsProvider, settings.providerId, providers, engineConfig]);

  const handleTtsTest = useCallback(async () => {
    if (ttsTestBusy) return;
    setTtsTestBusy(true);
    setTtsTestMsg(null);
    const uri = resolveTtsUriForTest();
    const chosenVoice = (settings.ttsVoice ?? "").trim();
    // A voice that only exists in the webview's local speech engine (e.g.
    // "Microsoft Zira") is a SAPI voice — the TTS server does not know it and
    // rejects the request, which surfaced as "Failed to load because no
    // supported source was found". Test those voices through the local
    // speechSynthesis engine instead, which is what they belong to.
    const isLocalVoice =
      !!chosenVoice &&
      !remoteVoices.includes(chosenVoice) &&
      voices.some((v) => v.name === chosenVoice);
    // Log every voice test into the engine log (relayed over WS) so the whole
    // test — voice, path chosen, result — is auditable next to the engine's
    // own TTS output.
    onLog?.(
      `settings voice test: voice=${chosenVoice || "(default)"}, ` +
      `path=${isLocalVoice ? "local SAPI speech engine" : uri ? `remote endpoint ${uri}` : "none"}` +
      (settings.speakerDeviceId ? `, speaker=${settings.speakerDeviceId}` : ""),
    );
    if (isLocalVoice) {
      const synth = window.speechSynthesis;
      if (!synth) {
        onLog?.("settings voice test failed: this webview has no speech engine available");
        setTtsTestMsg({ kind: "err", text: "This webview has no speech engine available." });
        setTtsTestBusy(false);
        return;
      }
      const utter = new SpeechSynthesisUtterance(
        "This is a test of the text to speech voice output.",
      );
      const voice = synth.getVoices().find((v) => v.name === chosenVoice);
      if (voice) utter.voice = voice;
      utter.onend = () => {
        onLog?.(`settings voice test ok (local SAPI speech engine): ${chosenVoice}`);
        setTtsTestMsg({ kind: "ok", text: `Test voice played via local speech engine — ${chosenVoice}.` });
        setTtsTestBusy(false);
      };
      utter.onerror = (e) => {
        const errName = (e as SpeechSynthesisErrorEvent).error ?? "unknown error";
        onLog?.(`settings voice test failed (local SAPI speech engine): ${chosenVoice} — ${errName}`);
        setTtsTestMsg({ kind: "err", text: `Local speech test failed: ${errName}.` });
        setTtsTestBusy(false);
      };
      synth.cancel();
      synth.speak(utter);
      return;
    }
    if (!uri) {
      onLog?.("settings voice test skipped: no TTS endpoint configured");
      setTtsTestMsg({ kind: "err", text: "No TTS endpoint configured — set a custom URI or pick a TTS provider first." });
      setTtsTestBusy(false);
      return;
    }
    try {
      // Route every [tts-trace] line from the synthesis path into the engine
      // log so each step (backend call, byte decode, container sniff, sink,
      // play, end/error) is auditable line-by-line for this test.
      setTtsTraceSink((line) => onLog?.(line));
      await synthesizeAndPlay(
        uri,
        "This is a test of the text to speech voice output.",
        chosenVoice || undefined,
        settings.speakerDeviceId || undefined,
        settings.ttsModel || undefined,
      );
      onLog?.(`settings voice test ok: ${chosenVoice || "default voice"} via ${uri}`);
      setTtsTestMsg({ kind: "ok", text: "Test voice played — this is how the agent will sound." });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      onLog?.(`settings voice test failed: ${chosenVoice || "default voice"} via ${uri} — ${errMsg}`);
      // Provide helpful context based on the error
      let helpfulMsg = `TTS test failed: ${errMsg}`;
      if (errMsg.includes("404") || errMsg.includes("Not Found")) {
        helpfulMsg += "\n\nThe server doesn't have a TTS endpoint. Make sure you're using a TTS-compatible provider (like OpenAI) or a dedicated TTS server.";
      } else if (errMsg.includes("connection") || errMsg.includes("ECONNREFUSED")) {
        helpfulMsg += "\n\nCannot connect to the TTS server. Make sure the server is running and the URI is correct.";
      } else if (errMsg.includes("401") || errMsg.includes("403") || errMsg.includes("Unauthorized")) {
        helpfulMsg += "\n\nAuthentication failed. Check your API key or credentials.";
      }
      setTtsTestMsg({ kind: "err", text: helpfulMsg });
    } finally {
      setTtsTraceSink(null);
      setTtsTestBusy(false);
    }
  }, [ttsTestBusy, resolveTtsUriForTest, settings.ttsVoice, settings.speakerDeviceId, remoteVoices, voices, onLog]);

  // ── Custom orb avatar (animated GIF) ──────────────────────────────────
  // The chosen GIF is read as a data URL and stored in the settings, so it
  // persists across restarts along with everything else the user saves.
  const orbGifInputRef = useRef<HTMLInputElement>(null);
  const [orbGifError, setOrbGifError] = useState<string | null>(null);

  const onOrbGifFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file after a change
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setOrbGifError("GIF is too large — please keep it under 4 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setOrbGifError(null);
      setSettings((s) => ({ ...s, orbGif: String(reader.result ?? "") }));
    };
    reader.onerror = () => setOrbGifError("Could not read that file — try another GIF.");
    reader.readAsDataURL(file);
  };

  // ── Voice cloning reference sample ────────────────────────────────────
  // The chosen audio file is read as a data URL and stored in the settings,
  // so the cloned-voice sample persists across restarts with the rest of the
  // configuration. Mirrors the orb-GIF upload flow above.
  const voiceSampleInputRef = useRef<HTMLInputElement>(null);
  const [voiceSampleError, setVoiceSampleError] = useState<string | null>(null);

  const onVoiceSampleFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file after a change
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setVoiceSampleError("Sample is too large — please keep it under 10 MB.");
      return;
    }
    // Convert any decodable container — .m 4 a / AAC, MP3, OGG, FLAC, WEBM — to
    // 16-bit PCM mono WAV in the browser, so the preview player and the XTTS
    // clone upload both receive a format they handle natively. WAV passes
    // through untouched.
    setVoiceSampleError(null);
    convertToWavDataUrl(file)
      .then((dataUrl) => {
        setVoiceSampleError(null);
        setSettings((s) => ({ ...s, voiceCloneSample: dataUrl }));
      })
      .catch((err) =>
        setVoiceSampleError(
          err instanceof Error ? err.message : `Could not convert that file (${String(err)}).`,
        ),
      );
  };

  // Play the attached sample so the user can preview the cloned voice.
  // WebView2 (Tauri) blocks autoplay and rejects on unsupported codecs, so
  // we use a persistent <audio> element, mute-unlock it, and surface the
  // real DOMException code instead of a generic message.
  const voiceSampleAudioRef = useRef<HTMLAudioElement | null>(null);
  const voiceSampleBlobUrlRef = useRef<string | null>(null);
  const playVoiceSample = async () => {
    if (!settings.voiceCloneSample) return;
    try {
      // Convert the stored data URL to a blob URL for better WebView2
      // compatibility. Decode base64 directly instead of fetch() — some
      // WebView2 builds reject fetch() on large data: URLs, which surfaced
      // as "unknown error".
      let audioUrl = settings.voiceCloneSample;
      if (audioUrl.startsWith("data:")) {
        const comma = audioUrl.indexOf(",");
        const meta = audioUrl.slice(5, comma); // e.g. "audio/wav;base64"
        const isB64 = /;base64/i.test(meta);
        const mime = meta.split(";")[0] || "audio/wav";
        let blob: Blob;
        if (isB64) {
          const bin = atob(audioUrl.slice(comma + 1));
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          blob = new Blob([bytes], { type: mime });
        } else {
          blob = new Blob([decodeURIComponent(audioUrl.slice(comma + 1))], { type: mime });
        }
        // Always re-encode to a canonical 16-bit PCM WAV so the preview
        // player never rejects the source with NotSupportedError. A
        // pass-through .wav may still carry a non-PCM codec (float, ADPCM,
        // MP3-in-WAV) or an unusual bit depth, and stale samples saved before
        // the WAV-conversion fix may still be raw AAC/MP3 — both are handled
        // by decoding here and re-encoding to a WAV WebView 2 plays natively.
        // If the data cannot be decoded at all, fall back to the original
        // blob and let the <audio> element surface the real failure.
        try {
          blob = await convertToWavBlobForce(blob);
        } catch {
          /* undecodable — keep the original so playback reports the error */
        }
        audioUrl = URL.createObjectURL(blob);
      }

      // Revoke the previous blob URL before swapping the source.
      if (voiceSampleBlobUrlRef.current) {
        URL.revokeObjectURL(voiceSampleBlobUrlRef.current);
        voiceSampleBlobUrlRef.current = null;
      }

      if (!voiceSampleAudioRef.current) {
        const el = new Audio();
        el.preload = "auto";
        el.volume = 1;
        // Free the blob URL once playback finishes (or errors) so long samples
        // aren't cut off by a fixed timer.
        const release = () => {
          if (voiceSampleBlobUrlRef.current) {
            URL.revokeObjectURL(voiceSampleBlobUrlRef.current);
            voiceSampleBlobUrlRef.current = null;
          }
        };
        el.addEventListener("ended", release);
        el.addEventListener("error", release);
        voiceSampleAudioRef.current = el;
      }
      const el = voiceSampleAudioRef.current;
      el.src = audioUrl; // always assign the src (even on first play)
      if (audioUrl.startsWith("blob:")) voiceSampleBlobUrlRef.current = audioUrl;
      // WebView2 autoplay policy: a muted play() is always allowed; unmute
      // right after so the user still hears the sample.
      el.muted = true;
      await el.play();
      el.muted = false;
      setVoiceSampleError(null);
    } catch (err) {
      const code = err instanceof DOMException ? err.name : "";
      const msg =
        code === "NotSupportedError"
          ? "This audio format can't be played here (unsupported codec). Try re-attaching as WAV or MP3."
          : code === "NotAllowedError"
            ? "Playback was blocked by the browser policy. Click Preview again to unlock audio."
            : `Could not play the sample (${code || (err instanceof Error ? err.message : "unknown error")}).`;
      setVoiceSampleError(msg);
    }
  };

  // ── Audio device enumeration (mic + speakers, dynamic) ────────────────
  // Lists every input/output device the OS exposes (Bluetooth included) so
  // the user can route the widget's mic and TTS playback to any of them.
  // Works on Windows, macOS and Linux through the webview's getUserMedia
  // permission model.
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceListError, setDeviceListError] = useState<string | null>(null);

  const refreshAudioDevices = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) {
        setDeviceListError("This webview does not expose device enumeration.");
        return;
      }
      // A one-frame silent mic request unlocks device labels on Chromium
      // (labels are empty until the user grants mic access at least once).
      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        // Denied/unavailable: still enumerate — labels may be empty but ids work.
      } finally {
        stream?.getTracks().forEach((t) => t.stop());
      }
      const all = await navigator.mediaDevices.enumerateDevices();
      setAudioDevices(all.filter((d) => d.kind === "audioinput" || d.kind === "audiooutput"));
      setDeviceListError(null);
    } catch (err) {
      setDeviceListError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  // Enumerate when the dialog opens, and re-enumerate when a device is
  // plugged/unplugged (e.g. Bluetooth headset connecting) so the lists stay live.
  useEffect(() => {
    void refreshAudioDevices();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => void refreshAudioDevices();
    md.addEventListener("devicechange", onChange);
    return () => md.removeEventListener("devicechange", onChange);
  }, [refreshAudioDevices]);

  const micDevices = useMemo(
    () => audioDevices.filter((d) => d.kind === "audioinput"),
    [audioDevices],
  );
  const speakerDevices = useMemo(
    () => audioDevices.filter((d) => d.kind === "audiooutput"),
    [audioDevices],
  );

  // ── Engine start/stop control ─────────────────────────────────────────
  const [engineRunning, setEngineRunning] = useState(false);
  const [engineBusy, setEngineBusy] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  // ── Service test (Test button) — verifies the engine is actually up ────
  const [engineTesting, setEngineTesting] = useState(false);
  const [engineTestResult, setEngineTestResult] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);

  // ── Engine AI provider control ─────────────────────────────────────────
  const [engineModelDraft, setEngineModelDraft] = useState("");
  const [engineProviderBusy, setEngineProviderBusy] = useState(false);
  const [engineProviderMsg, setEngineProviderMsg] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);
  // Dynamically fetched model list for the active engine profile's provider.
  const [engineAvailableModels, setEngineAvailableModels] = useState<string[]>([]);
  const [engineModelsLoading, setEngineModelsLoading] = useState(false);
  const [engineModelsError, setEngineModelsError] = useState<string | null>(null);

  const engineActiveProfile = useMemo(() => {
    if (!engineConfig?.profiles?.length) return null;
    return (
      engineConfig.profiles.find((p) => p.id === engineConfig.activeProfileId) ??
      engineConfig.profiles[0]
    );
  }, [engineConfig]);

  // Keep the model draft in sync with the engine's active profile model.
  // Runs on every engine config broadcast (new object each time), which also
  // clears the busy flag once the engine confirms an update.
  useEffect(() => {
    setEngineModelDraft(engineActiveProfile?.model ?? "");
    setEngineProviderMsg(null);
    setEngineProviderBusy(false);
  }, [engineConfig, engineActiveProfile]);

  // Fetch live models from the active engine profile's provider endpoint,
  // same as the Provider section below does for the widget provider.
  useEffect(() => {
    const profile = engineActiveProfile;
    if (!profile?.baseUrl) {
      setEngineAvailableModels([]);
      setEngineModelsError(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setEngineModelsLoading(true);
      setEngineModelsError(null);
      try {
        const models = await fetchProviderModels(profile.baseUrl, profile.id);
        if (!cancelled) setEngineAvailableModels(models);
      } catch {
        if (!cancelled) {
          setEngineAvailableModels([]);
          setEngineModelsError("Could not reach provider to list models.");
        }
      } finally {
        if (!cancelled) setEngineModelsLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineActiveProfile?.id, engineActiveProfile?.baseUrl]);

  const handleEngineModelApply = () => {
    if (!engineConfig || !engineActiveProfile) return;
    const model = engineModelDraft.trim();
    if (!model) {
      setEngineProviderMsg({ kind: "err", text: "Model name cannot be empty." });
      return;
    }
    setEngineProviderBusy(true);
    onEngineProviderUpdate?.({
      ...engineConfig,
      profiles: engineConfig.profiles.map((p) =>
        p.id === engineActiveProfile.id ? { ...p, model } : p,
      ),
    });
  };

  const refreshEngine = useCallback(async () => {
    try {
      const st = await invoke<{ running: boolean; managed: boolean; lastError: string | null }>(
        "engine_status",
      );
      setEngineRunning(st.running);
      setEngineError(st.lastError);
    } catch {
      // Not running inside Tauri (e.g. dev in a browser) — ignore.
    }
  }, []);

  useEffect(() => {
    refreshEngine();
    const t = setInterval(refreshEngine, 5000);
    return () => clearInterval(t);
  }, [refreshEngine]);

  const handleEngineStart = async () => {
    setEngineBusy(true);
    setEngineError(null);
    try {
      await invoke("engine_start");
    } catch (e) {
      setEngineError(String(e));
    }
    await refreshEngine();
    setEngineBusy(false);
  };

  const handleEngineStop = async () => {
    setEngineBusy(true);
    setEngineError(null);
    try {
      await invoke("engine_stop");
    } catch (e) {
      setEngineError(String(e));
    }
    await refreshEngine();
    setEngineBusy(false);
  };

  // ── Test button: verify the engine service is actually running ─────────
  // Queries engine_status directly (not the cached poll) and reports a clear
  // success or error message so the user knows exactly what to fix.
  const handleEngineTest = async () => {
    setEngineTesting(true);
    setEngineTestResult(null);
    try {
      const st = await invoke<{ running: boolean; managed: boolean; lastError: string | null }>(
        "engine_status",
      );
      setEngineRunning(st.running);
      setEngineError(st.lastError);
      if (st.running) {
        setEngineTestResult({
          kind: "ok",
          text: "Service is running — the engine is up and reachable.",
        });
      } else {
        const detail = st.lastError ? `\nLast error: ${st.lastError}` : "";
        setEngineTestResult({
          kind: "err",
          text: `Service is NOT running. Click Start to launch it.${detail}`,
        });
      }
    } catch (e) {
      setEngineTestResult({
        kind: "err",
        text: `Could not check the service: ${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      setEngineTesting(false);
    }
  };

  // ── Test button for the Speech Engines section: probe the resolved TTS and
  // STT endpoints and report which ones are reachable, with a clear fix hint
  // when one fails.
  const handleSpeechTest = async () => {
    setSpeechTesting(true);
    setSpeechTestResult(null);
    const lines: string[] = [];
    let allOk = true;
    const ttsBase = ttsEndpoint.trim();
    const sttBase = sttEndpoint.trim();
    if (!ttsBase && !sttBase) {
      setSpeechTestResult({
        kind: "err",
        text: "No TTS or STT endpoint configured. Pick a provider or type a URL first.",
      });
      setSpeechTesting(false);
      return;
    }
    if (ttsBase) {
      try {
        const ok = await checkTtsHealth(ttsBase);
        lines.push(`TTS ${ttsBase}: ${ok ? "reachable ✓" : "NOT reachable ✗"}`);
        if (!ok) allOk = false;
      } catch (e) {
        allOk = false;
        lines.push(`TTS ${ttsBase}: error — ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (sttBase) {
      try {
        const ok = await checkSttHealth(sttBase);
        lines.push(`STT ${sttBase}: ${ok ? "reachable ✓" : "NOT reachable ✗"}`);
        if (!ok) allOk = false;
      } catch (e) {
        allOk = false;
        lines.push(`STT ${sttBase}: error — ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setSpeechTestResult({
      kind: allOk ? "ok" : "err",
      text: allOk
        ? `All speech endpoints are up.\n${lines.join("\n")}`
        : `Some speech endpoints failed. Check the provider URL / API key, then test again.\n${lines.join("\n")}`,
    });
    setSpeechTesting(false);
  };

  const [refreshKey, setRefreshKey] = useState(0);
  const [voicesLoading, setVoicesLoading] = useState(false);
  const [voicesError, setVoicesError] = useState<string | null>(null);
  // Live model lists discovered on the TTS / STT endpoints (merged with the
  // built-in lists in the dropdowns below).
  const [ttsRemoteModels, setTtsRemoteModels] = useState<string[]>([]);
  const [sttRemoteModels, setSttRemoteModels] = useState<string[]>([]);
  const [speechModelsLoading, setSpeechModelsLoading] = useState(false);
  const [speechModelsError, setSpeechModelsError] = useState<string | null>(null);
  // ── Speech engines test: verify TTS/STT endpoints are reachable ────────
  const [speechTesting, setSpeechTesting] = useState(false);
  const [speechTestResult, setSpeechTestResult] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);
  const theme = useWidgetTheme();

  const providerList = providers.length > 0 ? providers : DEFAULT_PROVIDERS;
  const activeProvider = providerList.find((p) => p.id === settings.providerId) ?? providerList[0];

  // The Engine AI Provider section mirrors the widget's Provider dropdown
  // below: same dynamic provider list (engine profiles first, then any widget
  // providers the engine doesn't have yet) so names/URLs match everywhere.
  const engineProfileList = useMemo(() => {
    const fromEngine = (engineConfig?.profiles ?? []).map((p) => ({
      id: p.id,
      label: p.label,
      baseUrl: p.baseUrl,
    }));
    const engineIds = new Set(fromEngine.map((p) => p.id));
    const fromWidget = providerList
      .filter((p) => !engineIds.has(p.id))
      .map((p) => ({ id: p.id, label: p.label, baseUrl: p.baseUrl }));
    return [...fromEngine, ...fromWidget];
  }, [engineConfig, providerList]);

  // Resolve the effective TTS endpoint: explicit TTS URI wins, otherwise the
  // TTS-dedicated provider's URL, otherwise the active provider's URL.
  const ttsEndpoint = (() => {
    const explicit = settings.ttsUri.trim();
    if (explicit) return explicit;
    if (settings.ttsProvider) {
      const p = providerList.find((x) => x.id === settings.ttsProvider);
      if (p?.baseUrl) return p.baseUrl;
    }
    return providerList.find((p) => p.id === settings.providerId)?.baseUrl ?? "";
  })();

  // Same resolution for the STT endpoint.
  const sttEndpoint = (() => {
    const explicit = settings.sttUri.trim();
    if (explicit) return explicit;
    if (settings.sttProvider) {
      const p = providerList.find((x) => x.id === settings.sttProvider);
      if (p?.baseUrl) return p.baseUrl;
    }
    return providerList.find((p) => p.id === settings.providerId)?.baseUrl ?? "";
  })();

  // Provider id used for vault key lookup when probing the speech endpoints.
  const ttsProviderId = settings.ttsProvider || settings.providerId || undefined;
  const sttProviderId = settings.sttProvider || settings.providerId || undefined;

  // ── Vision model ────────────────────────────────────────────────────────
  // Same resolution as TTS/STT: a vision-dedicated provider's URL, otherwise
  // the main provider's URL. The model list is fetched live from that
  // endpoint's /models route, exactly like the engine section does.
  const visionEndpoint = (() => {
    if (settings.visionProvider) {
      const p = providerList.find((x) => x.id === settings.visionProvider);
      if (p?.baseUrl) return p.baseUrl;
    }
    return providerList.find((p) => p.id === settings.providerId)?.baseUrl ?? "";
  })();
  const visionProviderId = settings.visionProvider || settings.providerId || undefined;
  const [visionRemoteModels, setVisionRemoteModels] = useState<string[]>([]);
  const [visionModelsLoading, setVisionModelsLoading] = useState(false);
  const [visionModelsError, setVisionModelsError] = useState<string | null>(null);

  useEffect(() => {
    const base = visionEndpoint.trim();
    if (!base) {
      setVisionRemoteModels([]);
      setVisionModelsError(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setVisionModelsLoading(true);
      setVisionModelsError(null);
      try {
        const models = await fetchProviderModels(base, visionProviderId);
        if (!cancelled) setVisionRemoteModels(models);
      } catch {
        if (!cancelled) {
          setVisionRemoteModels([]);
          setVisionModelsError("Could not reach the provider to list models.");
        }
      } finally {
        if (!cancelled) setVisionModelsLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [visionEndpoint, visionProviderId, refreshKey]);

  // Dynamically discover TTS/STT models on the configured speech endpoints.
  // Servers that expose an OpenAI-compatible /models endpoint contribute their
  // live model list; servers without one (e.g. kokoro-only) simply fall back
  // to the built-in lists + saved values in the dropdowns.
  useEffect(() => {
    let cancelled = false;
    const probe = async (
      endpoint: string,
      provider: string | undefined,
      set: (models: string[]) => void,
    ) => {
      const base = endpoint.trim();
      if (!base) {
        set([]);
        return;
      }
      try {
        const models = await fetchProviderModels(base, provider);
        if (!cancelled) set(models);
      } catch {
        if (!cancelled) set([]);
      }
    };
    const load = async () => {
      setSpeechModelsLoading(true);
      setSpeechModelsError(null);
      const [ttsBase, sttBase] = [ttsEndpoint.trim(), sttEndpoint.trim()];
      if (!ttsBase && !sttBase) {
        setTtsRemoteModels([]);
        setSttRemoteModels([]);
        setSpeechModelsLoading(false);
        return;
      }
      // Probe both endpoints; report an error only when BOTH fail so a
      // TTS-only server (no STT) doesn't show a misleading error.
      const results = await Promise.allSettled([
        probe(ttsEndpoint, ttsProviderId, setTtsRemoteModels),
        probe(sttEndpoint, sttProviderId, setSttRemoteModels),
      ]);
      if (!cancelled && results.every((r) => r.status === "rejected")) {
        setSpeechModelsError("Could not reach the TTS/STT endpoints to list models.");
      }
      if (!cancelled) setSpeechModelsLoading(false);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [ttsEndpoint, sttEndpoint, ttsProviderId, sttProviderId, refreshKey]);

  // ── XTTS server-side voice cloning ───────────────────────────────
  // The XTTS worker (agent-worker/xtts/server.py) exposes clone endpoints:
  //   POST /clone        {name, audio_b64} -> create a cloned voice
  //   POST /clone/rename {name, new_name}  -> rename it
  //   POST /clone/delete {name}            -> delete it
  //   GET  /voices       -> lists the cloned voices under `cloned`
  // Newly created clones are merged into the voice dropdown by
  // fetch_provider_voices, so they become usable as `settings.ttsVoice`.
  const cloneFileInputRef = useRef<HTMLInputElement>(null);
  const [clonedVoices, setClonedVoices] = useState<string[]>([]);
  const [clonedVoicesLoading, setClonedVoicesLoading] = useState(false);
  const [cloneBusy, setCloneBusy] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const [newCloneName, setNewCloneName] = useState("");
  // Optional override for the XTTS clone server URL. Empty = use the TTS
  // endpoint of the selected provider. The Test button probes GET /voices.
  const [cloneUrl, setCloneUrl] = useState("");
  const [connTesting, setConnTesting] = useState(false);
  const [connTestResult, setConnTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const cloneBase = (cloneUrl.trim() || ttsEndpoint.trim()).replace(/\/+$/, "");

  const onTestConnection = useCallback(async () => {
    if (!cloneBase) {
      setConnTestResult({ ok: false, msg: "Enter a server URL first." });
      return;
    }
    setConnTesting(true);
    setConnTestResult(null);
    try {
      const label = await xttsTestConnection(cloneBase);
      setConnTestResult({ ok: true, msg: `Connected (${label})` });
    } catch (err) {
      setConnTestResult({ ok: false, msg: String(err instanceof Error ? err.message : err) });
    } finally {
      setConnTesting(false);
    }
  }, [cloneBase]);

  // Load cloned voices from the XTTS server whenever cloning is enabled,
  // the endpoint changes, or the user hits refresh.
  useEffect(() => {
    if (!settings.voiceCloneEnabled) {
      setClonedVoices([]);
      return;
    }
    const base = cloneBase;
    if (!base) {
      setClonedVoices([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setClonedVoicesLoading(true);
      try {
        const list = await xttsListClonedVoices(base);
        if (!cancelled) {
          setClonedVoices(list);
          setCloneError(null);
        }
      } catch (err) {
        if (!cancelled) setCloneError(String(err instanceof Error ? err.message : err));
      } finally {
        if (!cancelled) setClonedVoicesLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [settings.voiceCloneEnabled, cloneBase, refreshKey]);

  /** Upload a reference recording and create a cloned voice on the server. */
  const onCloneFileSelected = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      const name = newCloneName.trim() || file.name.replace(/\.[^.]+$/, "");
      if (!name) {
        setCloneError("Give the clone a name (or pick a file with a usable name).");
        return;
      }
      setCloneBusy(true);
      setCloneError(null);
      try {
        const speaker = await xttsCloneVoice(cloneBase, name, file);
        // The clone now lives on the server: refresh the lists so it shows
        // up both in the clone manager and in the voice dropdown.
        setNewCloneName("");
        const list = await xttsListClonedVoices(cloneBase);
        setClonedVoices(list);
        setRefreshKey((k) => k + 1);
        // Make the new clone the active voice for speech output right away.
        setSettings((s) => ({ ...s, voiceCloneEnabled: true, ttsVoice: speaker }));
      } catch (err) {
        setCloneError(String(err instanceof Error ? err.message : err));
      } finally {
        setCloneBusy(false);
      }
    },
    [newCloneName, cloneBase]
  );

  /** Rename a cloned voice on the server. */
  const onRenameClonedVoice = useCallback(
    async (name: string) => {
      const next = window.prompt(`Rename cloned voice "${name}" to:`, name)?.trim();
      if (!next || next === name) return;
      setCloneBusy(true);
      setCloneError(null);
      try {
        const speaker = await xttsRenameVoice(cloneBase, name, next);
        const list = await xttsListClonedVoices(cloneBase);
        setClonedVoices(list);
        setRefreshKey((k) => k + 1);
        // Keep the active selection pointing at the renamed voice.
        setSettings((s) => (s.ttsVoice === name ? { ...s, ttsVoice: speaker } : s));
      } catch (err) {
        setCloneError(String(err instanceof Error ? err.message : err));
      } finally {
        setCloneBusy(false);
      }
    },
    [cloneBase]
  );

  /** Delete a cloned voice from the server. */
  const onDeleteClonedVoice = useCallback(
    async (name: string) => {
      if (!window.confirm(`Delete cloned voice "${name}" from the XTTS server?`)) return;
      setCloneBusy(true);
      setCloneError(null);
      try {
        await xttsDeleteVoice(cloneBase, name);
        const list = await xttsListClonedVoices(cloneBase);
        setClonedVoices(list);
        setRefreshKey((k) => k + 1);
        // If the deleted voice was active, fall back to the provider default.
        setSettings((s) => (s.ttsVoice === name ? { ...s, ttsVoice: "" } : s));
      } catch (err) {
        setCloneError(String(err instanceof Error ? err.message : err));
      } finally {
        setCloneBusy(false);
      }
    },
    [cloneBase]
  );

  // Fetch live voices from the configured TTS endpoint (kokoro-style servers
  // expose GET /voices). Runs whenever the endpoint changes.
  useEffect(() => {
    const base = ttsEndpoint.trim();
    if (!base) {
      setRemoteVoices([]);
      setVoicesError(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setVoicesLoading(true);
      setVoicesError(null);
      try {
        const list = await fetchProviderVoices(base, settings.providerId || undefined);
        if (!cancelled) setRemoteVoices(list);
      } catch (err) {
        if (!cancelled) {
          setRemoteVoices([]);
          setVoicesError(String(err));
        }
      } finally {
        if (!cancelled) setVoicesLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [ttsEndpoint, settings.providerId, refreshKey]);

  // Load TTS voices from the webview's speech engine. Voices load
  // asynchronously in some engines, so also listen for `voiceschanged`.
  useEffect(() => {
    const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (!synth) return;
    const load = () => setVoices(synth.getVoices());
    load();
    synth.addEventListener?.("voiceschanged", load);
    return () => synth.removeEventListener?.("voiceschanged", load);
  }, []);

  // Fetch models live from the provider's /models endpoint whenever the
  // selected provider (or its base URL) changes — e.g. right after the user
  // edits the URL in the provider-config modal and saves.
  const providerId = activeProvider?.id;
  const providerBaseUrl = activeProvider?.baseUrl ?? "";
  useEffect(() => {
    if (!providerId) return;
    let cancelled = false;
    const load = async () => {
      setLoadingModels(true);
      try {
        const models = await fetchProviderModels(providerBaseUrl, providerId);
        if (cancelled) return;
        setAvailableModels(models);
        // Auto-populate: if the currently selected model isn't in the freshly
        // fetched list (e.g. stale "local-model" after editing the URL), pick
        // the first live model so the dropdown reflects reality.
        setSettings((s) =>
          models.includes(s.llmModel) ? s : { ...s, llmModel: models[0] ?? "" },
        );
      } catch (err) {
        console.warn(`[SettingsDialog] live model fetch failed for ${providerId}:`, err);
        // Fall back to the catalogue defaults so the dropdown is never empty.
        if (!cancelled) {
          const fallback = providerList.find((p) => p.id === providerId)?.models ?? [];
          setAvailableModels(fallback);
        }
      } finally {
        if (!cancelled) setLoadingModels(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId, providerBaseUrl, refreshKey]);

  // When single model is checked, use the same model for all three
  useEffect(() => {
    if (settings.singleModel && settings.llmModel) {
      setSettings((s) => ({ ...s, ttsModel: s.llmModel, sttModel: s.llmModel }));
    }
  }, [settings.singleModel, settings.llmModel]);

  // ── Header drag: click & hold the title, move the mouse to reposition ──
  // Window-level listeners (same pattern as the widget orb drag) so the
  // drag survives re-renders; the dialog card is translated by the offset.
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const headerDragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null);

  const onHeaderPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    headerDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      baseX: dragOffset.x,
      baseY: dragOffset.y,
    };
    const onMove = (ev: PointerEvent) => {
      const d = headerDragRef.current;
      if (!d) return;
      setDragOffset({ x: d.baseX + ev.clientX - d.startX, y: d.baseY + ev.clientY - d.startY });
    };
    const onUp = () => {
      headerDragRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, [dragOffset]);

  return (
    <div
      style={{
        position: "fixed", inset: 0, background: "transparent",
        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000,
      }}
      onClick={onClose}
    >
      <div
        className="fd-selectable"
        onClick={(e) => e.stopPropagation()}
        style={{
          // Opaque card (white in light scheme, dark in dark scheme) so the
          // dialog is always readable. Colours follow the OS light/dark scheme.
          background: theme.cardBg,
          backdropFilter: "blur(14px)",
          WebkitBackdropFilter: "blur(14px)",
          border: `1px solid ${theme.cardBorder}`,
          borderRadius: 16,
          padding: 0,
          width: 380,
          // Header drag moves the whole dialog via this translate offset.
          transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)`,
          // The widget window is only 440x560, so cap the card to the window
          // height (minus margin) instead of 80vh of a larger viewport.
          maxHeight: 520,
          // Column layout: the Settings header stays pinned at the top and the
          // body below scrolls, so the title + close button are always visible.
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          color: theme.text,
          fontFamily: WIDGET_FONT_FAMILY,
          boxShadow: theme.dark
            ? "0 12px 40px rgba(0,0,0,0.45)"
            : "0 12px 40px rgba(0,0,0,0.18)",
        }}
      >
        {/* Fixed header — always visible, never scrolls.
            Click & hold anywhere on the header to drag the dialog around. */}
        <div
          onPointerDown={onHeaderPointerDown}
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "16px 20px 12px",
            borderBottom: `1px solid ${theme.cardBorder}`,
            flexShrink: 0,
            cursor: "grab",
            touchAction: "none",
          }}
        >
          <div style={{ fontSize: 19, fontWeight: 700, color: theme.text }}>Settings</div>
          <button
            onClick={onClose}
            style={{
              background: "transparent",
              border: "none",
              color: theme.textDim,
              cursor: "pointer",
              fontSize: 22,
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>

        {/* ── Tab bar: General | Persona ─────────────────────────────── */}
        <div
          style={{
            display: "flex",
            gap: 6,
            padding: "10px 20px 0",
            flexShrink: 0,
          }}
        >
          {(
            [
              ["general", "General"],
              ["persona", "Persona"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              style={{
                flex: 1,
                padding: "7px 10px",
                fontSize: 12,
                fontWeight: 700,
                fontFamily: WIDGET_FONT_FAMILY,
                borderRadius: 8,
                cursor: "pointer",
                border: `1px solid ${activeTab === id ? theme.accent : theme.cardBorder}`,
                background: activeTab === id ? `${theme.accent}33` : "transparent",
                color: activeTab === id ? theme.text : theme.textDim,
              }}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Scrollable body — all the collapsible cards live here */}
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "14px 20px 20px" }}>

        {activeTab === "persona" ? (
          /* ── Persona tab — the persona picker lives here ─────────────── */
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div
              style={{
                border: `1px solid ${theme.cardBorder}`,
                borderRadius: 12,
                padding: "12px 14px",
                background: theme.inputBg,
              }}
            >
              <PersonaCard />
            </div>
          </div>
        ) : (
          <>
        {/* Engine status + start/stop control — pinned at the top */}
        <CollapsibleSection
          title={
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: "50%",
                  background: connected ? theme.ok : theme.err,
                  boxShadow: `0 0 6px ${connected ? theme.ok : theme.err}`,
                  flexShrink: 0,
                }}
              />
              <span style={{ fontSize: 13, fontWeight: 600, color: theme.text }}>
                {connected ? "Engine Connected" : "Engine Offline"}
              </span>
            </span>
          }
          headerRight={
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                disabled={engineTesting}
                onClick={handleEngineTest}
                title="Check whether the engine service is running"
                style={{
                  padding: "4px 12px",
                  fontSize: 12,
                  fontWeight: 600,
                  borderRadius: 6,
                  cursor: engineTesting ? "default" : "pointer",
                  border: `1px solid ${theme.accent}88`,
                  background: `${theme.accent}33`,
                  color: theme.text,
                  opacity: engineTesting ? 0.6 : 1,
                }}
              >
                {engineTesting ? "Testing…" : "Test"}
              </button>
              <button
                disabled={engineBusy || engineRunning}
                onClick={handleEngineStart}
                title="Start the flyDive engine (bun)"
                style={{
                  padding: "4px 12px",
                  fontSize: 12,
                  fontWeight: 600,
                  borderRadius: 6,
                  cursor: engineBusy || engineRunning ? "default" : "pointer",
                  border: `1px solid ${theme.ok}88`,
                  background: engineRunning ? "transparent" : `${theme.ok}33`,
                  color: theme.text,
                  opacity: engineRunning ? 0.5 : 1,
                }}
              >
                {engineBusy && !engineRunning ? "Starting…" : "Start"}
              </button>
              <button
                disabled={engineBusy || (!engineRunning && !connected)}
                onClick={handleEngineStop}
                title="Stop the flyDive engine (bun)"
                style={{
                  padding: "4px 12px",
                  fontSize: 12,
                  fontWeight: 600,
                  borderRadius: 6,
                  cursor: engineBusy || (!engineRunning && !connected) ? "default" : "pointer",
                  border: `1px solid ${theme.err}88`,
                  background: !engineRunning && !connected ? "transparent" : `${theme.err}33`,
                  color: theme.text,
                  opacity: !engineRunning && !connected ? 0.5 : 1,
                }}
              >
                {engineBusy && engineRunning ? "Stopping…" : "Stop"}
              </button>
            </span>
          }
          containerStyle={{
            background: connected ? `${theme.ok}22` : `${theme.err}22`,
            border: `1px solid ${connected ? theme.ok : theme.err}55`,
          }}
        >
          {engineTestResult && (
            <div
              style={{
                marginTop: 8,
                padding: "6px 8px",
                borderRadius: 6,
                background: `${engineTestResult.kind === "ok" ? theme.ok : theme.err}22`,
                border: `1px solid ${engineTestResult.kind === "ok" ? theme.ok : theme.err}55`,
                color: engineTestResult.kind === "ok" ? theme.ok : theme.err,
                fontSize: 12,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {engineTestResult.text}
            </div>
          )}
          {engineError && (
            <div
              style={{
                marginTop: 8,
                padding: "6px 8px",
                borderRadius: 6,
                background: `${theme.err}22`,
                border: `1px solid ${theme.err}55`,
                color: theme.err,
                fontSize: 12,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {engineError}
            </div>
          )}
        </CollapsibleSection>

        {/* Orb avatar — first card, collapsible, open by default */}
        <CollapsibleSection title="Orb Avatar (animated GIF)" defaultOpen>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {/* live preview inside a mini orb */}
            <div
              style={{
                width: 56,
                height: 56,
                borderRadius: "50%",
                border: `2px solid ${theme.inputBorder}`,
                overflow: "hidden",
                flexShrink: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: theme.inputBg,
              }}
            >
              {settings.orbGif ? (
                <img
                  src={settings.orbGif}
                  alt="orb preview"
                  style={{ width: "100%", height: "100%", objectFit: "cover" }}
                />
              ) : (
                <span style={{ fontSize: 22 }} role="img" aria-label="sunflower">
                  🌻
                </span>
              )}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  onClick={() => orbGifInputRef.current?.click()}
                  style={{
                    padding: "8px 12px",
                    background: theme.inputBg,
                    color: theme.text,
                    border: `1px solid ${theme.inputBorder}`,
                    borderRadius: 8,
                    fontSize: 12,
                    cursor: "pointer",
                    fontFamily: WIDGET_FONT_FAMILY,
                  }}
                >
                  {settings.orbGif ? "Change GIF…" : "Attach GIF…"}
                </button>
                {settings.orbGif && (
                  <button
                    type="button"
                    onClick={() => {
                      setSettings((s) => ({ ...s, orbGif: "" }));
                      setOrbGifError(null);
                    }}
                    style={{
                      padding: "8px 12px",
                      background: "transparent",
                      color: "#f87171",
                      border: "1px solid #f87171",
                      borderRadius: 8,
                      fontSize: 12,
                      cursor: "pointer",
                      fontFamily: WIDGET_FONT_FAMILY,
                    }}
                  >
                    Remove
                  </button>
                )}
              </div>
              <input
                ref={orbGifInputRef}
                type="file"
                accept="image/gif"
                style={{ display: "none" }}
                onChange={onOrbGifFile}
              />
              <div style={{ fontSize: 11, color: theme.textDim, marginTop: 6, lineHeight: 1.5 }}>
                Attach an animated GIF to play inside the orb instead of the built-in
                sunflower. It is saved with your settings and stays for the next run.
                Max 4 MB.
              </div>
              {orbGifError && (
                <div style={{ fontSize: 11, color: "#f87171", marginTop: 4 }}>{orbGifError}</div>
              )}
            </div>
          </div>
        </CollapsibleSection>

        {/* Engine AI provider — the engine's own LLM routing (separate from
            the widget's voice provider). Lets the user pick the engine's
            default active profile and change its model. */}
        <CollapsibleSection
          title="Engine AI Provider"
          headerRight={
            <button
              onClick={() => setShowProviderConfig(true)}
              title="Configure Providers… (add / edit / delete)"
              aria-label="Configure Providers… (add / edit / delete)"
              style={{
                flexShrink: 0,
                width: 26,
                height: 26,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: theme.chipBg,
                color: theme.accent,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 6,
                fontSize: 14,
                cursor: "pointer",
                fontFamily: WIDGET_FONT_FAMILY,
                lineHeight: 1,
              }}
            >
              ⚙
            </button>
          }
        >
          {!connected || !engineConfig ? (
            <div style={{ fontSize: 12, color: theme.textDim }}>
              {connected
                ? "Engine provider config unavailable."
                : "Connect to the engine to manage its AI provider."}
            </div>
          ) : (
            <>
              <label style={{ display: "block", fontSize: 12, color: theme.textDim, marginBottom: 4 }}>
                Active profile
              </label>
              <select
                value={engineConfig.activeProfileId}
                disabled={engineProviderBusy || !onEngineProfileSelect}
                onChange={(e) => {
                  setEngineProviderMsg(null);
                  setEngineProviderBusy(true);
                  onEngineProfileSelect?.(e.target.value);
                }}
                style={{
                  width: "100%",
                  padding: "6px 8px",
                  fontSize: 12,
                  borderRadius: 6,
                  border: `1px solid ${theme.inputBorder}`,
                  background: theme.inputBg,
                  color: theme.text,
                  marginBottom: 8,
                }}
              >
                {/* Same dynamic provider list as the Provider dropdown below
                    (engine profiles first, then any widget providers the engine
                    doesn't have yet), so the names/URLs match everywhere. */}
                {engineProfileList.map((p) => (
                  <option
                    key={p.id}
                    value={p.id}
                    // WebView2 renders <option> popups with the OS default
                    // (white) background, so force theme colours here or the
                    // light text becomes invisible on the white popup.
                    style={{
                      background: theme.dark ? "#1a1a22" : "#ffffff",
                      color: theme.dark ? "#e8e8ec" : "#1c1c22",
                    }}
                  >
                    {p.label} ({p.id})
                    {p.id === engineConfig.activeProfileId ? " — active" : ""}
                  </option>
                ))}
              </select>
              {engineActiveProfile && (
                <>
                  <div style={{ fontSize: 11, color: theme.textDim, marginBottom: 6 }}>
                    {engineActiveProfile.mode === "local" ? "local" : engineActiveProfile.baseUrl || "remote"}
                    {" · "}
                    {engineActiveProfile.apiKey ? "API key set" : "no API key"}
                  </div>
                  <label style={{ display: "block", fontSize: 12, color: theme.textDim, marginBottom: 4 }}>
                    Model
                    {engineModelsLoading && (
                      <span style={{ marginLeft: 6, fontSize: 10, color: theme.textDim }}>
                        (loading…)
                      </span>
                    )}
                    {engineModelsError && !engineModelsLoading && (
                      <span style={{ marginLeft: 6, fontSize: 10, color: theme.err }}>
                        ({engineModelsError})
                      </span>
                    )}
                  </label>
                  {/* Dropdown populated from the provider's live /models endpoint.
                      Falls back to a text input when the fetch fails or returns
                      nothing, so the user can still type a model id manually. */}
                  {engineAvailableModels.length > 0 ? (
                    <select
                      value={engineModelDraft}
                      disabled={engineProviderBusy}
                      onChange={(e) => setEngineModelDraft(e.target.value)}
                      style={{
                        width: "100%",
                        padding: "6px 8px",
                        fontSize: 12,
                        borderRadius: 6,
                        border: `1px solid ${theme.inputBorder}`,
                        background: theme.inputBg,
                        color: theme.text,
                        marginBottom: 6,
                      }}
                    >
                      {/* Keep the current model visible even if the live list
                          hasn't picked it up yet (e.g. stale cache). */}
                      {engineModelDraft && !engineAvailableModels.includes(engineModelDraft) && (
                        <option value={engineModelDraft}>
                          {engineModelDraft} (current)
                        </option>
                      )}
                      {engineAvailableModels.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={engineModelDraft}
                      onChange={(e) => setEngineModelDraft(e.target.value)}
                      placeholder="model id"
                      style={{
                        width: "100%",
                        padding: "6px 8px",
                        fontSize: 12,
                        borderRadius: 6,
                        border: `1px solid ${theme.inputBorder}`,
                        background: theme.inputBg,
                        color: theme.text,
                        marginBottom: 6,
                        boxSizing: "border-box",
                      }}
                    />
                  )}
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      disabled={engineProviderBusy || !onEngineProviderUpdate}
                      onClick={handleEngineModelApply}
                      style={{
                        padding: "6px 12px",
                        fontSize: 12,
                        fontWeight: 600,
                        borderRadius: 6,
                        cursor: engineProviderBusy ? "default" : "pointer",
                        border: `1px solid ${theme.ok}88`,
                        background: `${theme.ok}33`,
                        color: theme.text,
                        opacity: engineProviderBusy ? 0.5 : 1,
                      }}
                    >
                      {engineProviderBusy ? "Applying…" : "Apply"}
                    </button>
                  </div>
                </>
              )}
              {engineProviderMsg && (
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 11,
                    color: engineProviderMsg.kind === "ok" ? theme.ok : theme.err,
                  }}
                >
                  {engineProviderMsg.text}
                </div>
              )}
            </>
          )}
        </CollapsibleSection>

        {/* ── Vision Model ─────────────────────────────────────────────── */}
        <CollapsibleSection title="Vision Model">
          {/* Provider dropdown — same dynamic provider list as the Engine
              section above (engine profiles first, then widget providers). */}
          <label style={{ display: "block", fontSize: 13, color: theme.textDim, marginBottom: 4 }}>
            Provider
          </label>
          <select
            value={settings.visionProvider}
            onChange={(e) => setSettings((s) => ({ ...s, visionProvider: e.target.value }))}
            style={{
              width: "100%",
              padding: "6px 8px",
              fontSize: 12,
              borderRadius: 6,
              border: `1px solid ${theme.inputBorder}`,
              background: theme.inputBg,
              color: theme.text,
              marginBottom: 8,
            }}
          >
            <option value="">Main provider (default)</option>
            {engineProfileList.map((p) => (
              <option
                key={p.id}
                value={p.id}
                // WebView2 renders <option> popups with the OS default
                // (white) background, so force theme colours here or the
                // light text becomes invisible on the white popup.
                style={{
                  background: theme.dark ? "#1a1a22" : "#ffffff",
                  color: theme.dark ? "#e8e8ec" : "#1c1c22",
                }}
              >
                {p.label} ({p.id})
              </option>
            ))}
          </select>

          <label style={{ display: "block", fontSize: 12, color: theme.textDim, marginBottom: 4 }}>
            Model
            {visionModelsLoading && (
              <span style={{ marginLeft: 6, fontSize: 10, color: theme.textDim }}>
                (loading…)
              </span>
            )}
            {visionModelsError && !visionModelsLoading && (
              <span style={{ marginLeft: 6, fontSize: 10, color: theme.err }}>
                ({visionModelsError})
              </span>
            )}
          </label>
          {/* Dropdown populated from the provider's live /models endpoint,
              same as the Engine section. Falls back to a text input when the
              fetch fails or returns nothing, so a model id can still be typed. */}
          {visionRemoteModels.length > 0 ? (
            <select
              value={settings.visionModel}
              onChange={(e) => setSettings((s) => ({ ...s, visionModel: e.target.value }))}
              style={{
                width: "100%",
                padding: "6px 8px",
                fontSize: 12,
                borderRadius: 6,
                border: `1px solid ${theme.inputBorder}`,
                background: theme.inputBg,
                color: theme.text,
                marginBottom: 6,
              }}
            >
              {/* Keep the current model visible even if the live list hasn't
                  picked it up yet (e.g. stale cache). */}
              {settings.visionModel && !visionRemoteModels.includes(settings.visionModel) && (
                <option value={settings.visionModel}>
                  {settings.visionModel} (current)
                </option>
              )}
              {visionRemoteModels.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          ) : (
            <input
              value={settings.visionModel}
              onChange={(e) => setSettings((s) => ({ ...s, visionModel: e.target.value }))}
              placeholder="vision model id"
              style={{
                width: "100%",
                padding: "6px 8px",
                fontSize: 12,
                borderRadius: 6,
                border: `1px solid ${theme.inputBorder}`,
                background: theme.inputBg,
                color: theme.text,
                marginBottom: 6,
                boxSizing: "border-box",
              }}
            />
          )}
        </CollapsibleSection>

        {/* ── Voice & Audio ─────────────────────────────────────────────── */}
        <CollapsibleSection title="Voice & Audio">
          {/* Mic source: user microphone vs computer (loopback) audio */}
          <label style={{ display: "block", fontSize: 13, color: theme.textDim, marginBottom: 4 }}>
            Listen to (input)
          </label>
          <select
            value={settings.micSource}
            onChange={(e) =>
              setSettings((s) => ({ ...s, micSource: e.target.value as SettingsState["micSource"] }))
            }
            style={{
              width: "100%",
              padding: "9px 10px",
              borderRadius: 8,
              border: `1px solid ${theme.inputBorder}`,
              background: theme.inputBg,
              color: theme.text,
              fontSize: 13,
              outline: "none",
              boxSizing: "border-box",
              fontFamily: WIDGET_FONT_FAMILY,
            }}
          >
            <option value="microphone">🎤 Microphone (my voice)</option>
            <option value="system">🖥️ Computer audio (speakers)</option>
            <option value="both">🎤🖥️ Both (mic + computer audio)</option>
          </select>

          {/* ── Audio devices: dynamic mic + speaker routing ─────────────── */}
          <div
            style={{
              marginTop: 10,
              padding: "10px 12px",
              borderRadius: 10,
              border: `1px solid ${theme.inputBorder}`,
              background: theme.panelBg ?? "rgba(255,255,255,0.03)",
            }}
          >
            <div
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between",
                marginBottom: 8,
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 700, color: theme.text }}>
                🎧 Audio devices
              </span>
              <button
                type="button"
                onClick={() => void refreshAudioDevices()}
                title="Re-scan devices (e.g. after connecting Bluetooth)"
                style={{
                  fontSize: 11, padding: "3px 10px", borderRadius: 6,
                  border: `1px solid ${theme.inputBorder}`,
                  background: theme.inputBg, color: theme.textDim,
                  cursor: "pointer", fontFamily: WIDGET_FONT_FAMILY,
                }}
              >
                ↻ Refresh
              </button>
            </div>

            {deviceListError && (
              <div style={{ fontSize: 11, color: "#f87171", marginBottom: 6 }}>
                {deviceListError}
              </div>
            )}

            {/* Microphone picker */}
            <label style={{ display: "block", fontSize: 12, color: theme.textDim, marginBottom: 3 }}>
              Microphone (capture my voice from)
            </label>
            <select
              value={settings.micDeviceId}
              onChange={(e) => setSettings((s) => ({ ...s, micDeviceId: e.target.value }))}
              style={{
                width: "100%", padding: "8px 10px", borderRadius: 8,
                border: `1px solid ${theme.inputBorder}`,
                background: theme.inputBg, color: theme.text,
                fontSize: 12, outline: "none", boxSizing: "border-box",
                marginBottom: 8, fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              <option value="">System default microphone</option>
              {micDevices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Microphone ${i + 1}`}
                </option>
              ))}
            </select>

            {/* Speaker picker */}
            <label style={{ display: "block", fontSize: 12, color: theme.textDim, marginBottom: 3 }}>
              Speaker (play the agent's voice through)
            </label>
            <select
              value={settings.speakerDeviceId}
              onChange={(e) => setSettings((s) => ({ ...s, speakerDeviceId: e.target.value }))}
              style={{
                width: "100%", padding: "8px 10px", borderRadius: 8,
                border: `1px solid ${theme.inputBorder}`,
                background: theme.inputBg, color: theme.text,
                fontSize: 12, outline: "none", boxSizing: "border-box",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              <option value="">System default speaker</option>
              {speakerDevices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Speaker ${i + 1}`}
                </option>
              ))}
            </select>

            <div style={{ fontSize: 10.5, color: theme.textDim, marginTop: 6, lineHeight: 1.4 }}>
              Bluetooth headsets/speakers appear here as soon as they connect to the
              system — hit ↻ Refresh if a new device doesn't show up. Changes apply
              immediately after saving (mic for listening, speaker for voice playback).
            </div>
          </div>

        </CollapsibleSection>

        {/* Single model checkbox — sits directly below Voice & Audio, above Provider */}
        <div style={{ marginBottom: 14 }}>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: 14,
              color: theme.text,
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={settings.singleModel}
              onChange={(e) => setSettings((s) => ({ ...s, singleModel: e.target.checked }))}
              style={{ width: 17, height: 17, accentColor: theme.accent }}
            />
            <span>Use single model for LLM, TTS, and STT</span>
          </label>
        </div>

        {/* Provider selection — below Voice & Audio (the Configure Providers
            gear now lives in the Engine AI Provider card header) */}
        <div style={{ marginBottom: 14 }}>
          <label style={{ display: "block", fontSize: 13, color: theme.textDim, marginBottom: 5 }}>
            Provider
          </label>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <select
              value={settings.providerId}
              onChange={(e) => setSettings((s) => ({ ...s, providerId: e.target.value }))}
              style={{
                flex: 1,
                minWidth: 0,
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
                padding: "9px 10px",
                fontSize: 14,
                outline: "none",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              {providerList.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* LLM model */}
        <div style={{ marginBottom: 14 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 4,
            }}
          >
            <label style={{ fontSize: 13, color: theme.textDim }}>LLM Model</label>
            <button
              onClick={() => setRefreshKey((k) => k + 1)}
              disabled={loadingModels}
              title="Re-fetch models from the provider"
              style={{
                background: "transparent",
                border: "none",
                color: theme.accent,
                cursor: loadingModels ? "default" : "pointer",
                fontSize: 13,
                fontWeight: 600,
                padding: 0,
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              {loadingModels ? "Loading…" : "↻ Refresh"}
            </button>
          </div>
          {loadingModels ? (
            <div style={{ fontSize: 13, color: theme.textDim }}>Loading models…</div>
          ) : availableModels.length === 0 ? (
            // No models discovered yet. Models are auto-fetched from the
            // provider's /models endpoint — there is no manual model field.
            // Prompt the user to check the URL / connection and refresh.
            <div
              style={{
                fontSize: 13,
                color: theme.textDim,
                padding: "9px 10px",
                background: theme.chipBg,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
              }}
            >
              No models found. Check the provider URL &amp; connection, then press ↻ Refresh.
            </div>
          ) : (
            <select
              value={settings.llmModel}
              onChange={(e) => setSettings((s) => ({ ...s, llmModel: e.target.value }))}
              style={{
                width: "100%",
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
                padding: "9px 10px",
                fontSize: 14,
                outline: "none",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              <option value="">Select model…</option>
              {/* Keep a persisted model visible even if it is not in the fetched list */}
              {settings.llmModel && !availableModels.includes(settings.llmModel) && (
                <option value={settings.llmModel}>{settings.llmModel} (saved)</option>
              )}
              {availableModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* ── Speech engines: TTS & STT (provider + model + endpoint URI) ──
            Endpoint resolution order:
              1. A TTS/STT provider is selected  → use that provider's base URL.
              2. No provider selected, URI typed → use the typed URI.
              3. Neither                        → fall back to the main provider.
            A typed URI always wins when present (explicit override). */}
        {!settings.singleModel && (
          <CollapsibleSection
            title="Speech Engines (TTS / STT)"
            headerRight={
              <button
                disabled={speechTesting}
                onClick={handleSpeechTest}
                title="Check whether the TTS / STT services are running"
                style={{
                  padding: "4px 12px",
                  fontSize: 12,
                  fontWeight: 600,
                  borderRadius: 6,
                  cursor: speechTesting ? "default" : "pointer",
                  border: `1px solid ${theme.accent}88`,
                  background: `${theme.accent}33`,
                  color: theme.text,
                  opacity: speechTesting ? 0.6 : 1,
                }}
              >
                {speechTesting ? "Testing…" : "Test"}
              </button>
            }
          >
            {speechTestResult && (
              <div
                style={{
                  marginBottom: 10,
                  padding: "6px 8px",
                  borderRadius: 6,
                  background: `${speechTestResult.kind === "ok" ? theme.ok : theme.err}22`,
                  border: `1px solid ${speechTestResult.kind === "ok" ? theme.ok : theme.err}55`,
                  color: speechTestResult.kind === "ok" ? theme.ok : theme.err,
                  fontSize: 12,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                }}
              >
                {speechTestResult.text}
              </div>
            )}

            {/* STT provider */}
            <label style={{ display: "block", fontSize: 13, color: theme.textDim, marginBottom: 4 }}>
              STT provider
            </label>
            <select
              value={settings.sttProvider}
              onChange={(e) => setSettings((s) => ({ ...s, sttProvider: e.target.value }))}
              style={{
                width: "100%",
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
                padding: "9px 10px",
                fontSize: 14,
                outline: "none",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              <option value="">Use main provider</option>
              {providerList.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>

            {/* STT model */}
            <label style={{ display: "block", fontSize: 13, color: theme.textDim, margin: "8px 0 4px" }}>
              STT model
            </label>
            <select
              value={settings.sttModel}
              onChange={(e) => setSettings((s) => ({ ...s, sttModel: e.target.value }))}
              style={{
                width: "100%",
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
                padding: "9px 10px",
                fontSize: 14,
                outline: "none",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              <option value="">Select STT model…</option>
              {/* Live models discovered on the STT endpoint first, then the
                  built-in list, then any saved value not covered by either. */}
              {sttRemoteModels.map((m) => (
                <option key={`live-${m}`} value={m}>
                  {m} (server)
                </option>
              ))}
              {settings.sttModel &&
                !STT_MODELS.includes(settings.sttModel) &&
                !sttRemoteModels.includes(settings.sttModel) && (
                  <option value={settings.sttModel}>{settings.sttModel} (saved)</option>
                )}
              {STT_MODELS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            {speechModelsLoading && (
              <p style={{ fontSize: 11, color: theme.textDim, margin: "4px 0 0" }}>
                Checking server for available models…
              </p>
            )}
            {speechModelsError && !sttRemoteModels.length && (
              <p style={{ fontSize: 11, color: "#f87171", margin: "4px 0 0" }}>
                {speechModelsError} — showing built-in models.
              </p>
            )}

            {/* STT endpoint URI override */}
            <label style={{ display: "block", fontSize: 13, color: theme.textDim, margin: "8px 0 4px" }}>
              STT URI (optional)
            </label>
            <input
              type="text"
              value={settings.sttUri}
              onChange={(e) => setSettings((s) => ({ ...s, sttUri: e.target.value }))}
              placeholder="https://… (overrides STT provider URL)"
              spellCheck={false}
              style={{
                width: "100%",
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
                padding: "9px 10px",
                fontSize: 13,
                outline: "none",
                boxSizing: "border-box",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            />

            {/* STT language pin — auto-detect on short/noisy clips locks onto
                a neighbouring language (Urdu → Hindi), so let the user pin it. */}
            <label style={{ display: "block", fontSize: 13, color: theme.textDim, margin: "8px 0 4px" }}>
              Recognition language
            </label>
            <select
              value={settings.sttLanguage}
              onChange={(e) => setSettings((s) => ({ ...s, sttLanguage: e.target.value }))}
              style={{
                width: "100%",
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
                padding: "9px 10px",
                fontSize: 14,
                outline: "none",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              <option value="">Auto-detect (default)</option>
              <option value="ur">Urdu (اردو)</option>
              <option value="hi">Hindi (हिन्दी)</option>
              <option value="ar">Arabic (العربية)</option>
              <option value="en">English</option>
              <option value="es">Spanish (Español)</option>
              <option value="fr">French (Français)</option>
            </select>
            <p style={{ fontSize: 11, color: theme.textDim, margin: "4px 0 0" }}>
              Pin the language if auto-detect keeps transcribing your speech into the wrong language.
            </p>

            {/* TTS provider */}
            <label style={{ display: "block", fontSize: 13, color: theme.textDim, margin: "10px 0 4px" }}>
              TTS provider
            </label>
            <select
              value={settings.ttsProvider}
              onChange={(e) => setSettings((s) => ({ ...s, ttsProvider: e.target.value }))}
              style={{
                width: "100%",
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
                padding: "9px 10px",
                fontSize: 14,
                outline: "none",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              <option value="">Use main provider</option>
              {providerList.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>

            {/* TTS model */}
            <label style={{ display: "block", fontSize: 13, color: theme.textDim, margin: "8px 0 4px" }}>
              TTS model
            </label>
            <select
              value={settings.ttsModel}
              onChange={(e) => setSettings((s) => ({ ...s, ttsModel: e.target.value }))}
              style={{
                width: "100%",
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
                padding: "9px 10px",
                fontSize: 14,
                outline: "none",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              <option value="">Select TTS model…</option>
              {/* Live models discovered on the TTS endpoint first, then the
                  built-in list, then any saved value not covered by either. */}
              {ttsRemoteModels.map((m) => (
                <option key={`live-${m}`} value={m}>
                  {m} (server)
                </option>
              ))}
              {settings.ttsModel &&
                !TTS_MODELS.includes(settings.ttsModel) &&
                !ttsRemoteModels.includes(settings.ttsModel) && (
                  <option value={settings.ttsModel}>{settings.ttsModel} (saved)</option>
                )}
              {TTS_MODELS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            {speechModelsLoading && (
              <p style={{ fontSize: 11, color: theme.textDim, margin: "4px 0 0" }}>
                Checking server for available models…
              </p>
            )}
            {speechModelsError && !ttsRemoteModels.length && (
              <p style={{ fontSize: 11, color: "#f87171", margin: "4px 0 0" }}>
                {speechModelsError} — showing built-in models.
              </p>
            )}

            {/* TTS endpoint URI override */}
            <label style={{ display: "block", fontSize: 13, color: theme.textDim, margin: "8px 0 4px" }}>
              TTS URI (optional)
            </label>
            <input
              type="text"
              value={settings.ttsUri}
              onChange={(e) => setSettings((s) => ({ ...s, ttsUri: e.target.value }))}
              placeholder="https://… (overrides TTS provider URL)"
              spellCheck={false}
              style={{
                width: "100%",
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
                padding: "9px 10px",
                fontSize: 13,
                outline: "none",
                boxSizing: "border-box",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            />

            {/* ── TTS Voice (Output) ──────────────────────────────────────── */}
            <CollapsibleSection title="TTS Voice (Output)">
              {/* TTS voice: voices exposed by the webview speech engine */}
              <label style={{ display: "block", fontSize: 13, color: theme.textDim, margin: "0 0 4px" }}>
                TTS voice (output)
              </label>
              <select
                value={settings.ttsVoice}
                onChange={(e) => setSettings((s) => ({ ...s, ttsVoice: e.target.value }))}
                style={{
                  width: "100%",
                  padding: "9px 10px",
                  borderRadius: 8,
                  border: `1px solid ${theme.inputBorder}`,
                  background: theme.inputBg,
                  color: theme.text,
                  fontSize: 13,
                  outline: "none",
                  boxSizing: "border-box",
                  fontFamily: WIDGET_FONT_FAMILY,
                }}
              >
                <option value="">Default voice</option>
                {/* Live voices from the configured TTS endpoint (e.g. kokoro server) */}
                {remoteVoices.map((v) => (
                  <option key={`remote|${v}`} value={v}>
                    {formatVoiceLabel(v)}
                  </option>
                ))}
                {voices.map((v) => (
                  <option key={`${v.name}|${v.lang}`} value={v.name}>
                    {v.name} ({v.lang})
                  </option>
                ))}
                {/* Keep a saved voice visible even if the engine hasn't listed it yet */}
                {settings.ttsVoice && !remoteVoices.includes(settings.ttsVoice) && !voices.some((v) => v.name === settings.ttsVoice) && (
                  <option value={settings.ttsVoice}>{settings.ttsVoice} (saved)</option>
                )}
              </select>
              {voicesLoading && (
                <div style={{ fontSize: 11, color: theme.textDim, marginTop: 3 }}>
                  Loading voices from {ttsEndpoint}…
                </div>
              )}
              {!voicesLoading && voicesError && (
                <div style={{ fontSize: 11, color: "#e05555", marginTop: 3 }}>
                  Could not load voices from {ttsEndpoint}: {voicesError}
                </div>
              )}
              {!voicesLoading && !voicesError && remoteVoices.length === 0 && voices.length === 0 && (
                <div style={{ fontSize: 11, color: theme.textDim, marginTop: 3 }}>
                  No voices detected — the provider default will be used.
                </div>
              )}
              {/* Test button — plays a sample through the configured TTS endpoint
                  with the selected voice and output device, same path as live
                  agent replies. */}
              <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                <button
                  disabled={ttsTestBusy}
                  onClick={handleTtsTest}
                  style={{
                    padding: "6px 12px",
                    fontSize: 12,
                    fontWeight: 600,
                    borderRadius: 6,
                    cursor: ttsTestBusy ? "default" : "pointer",
                    border: `1px solid ${theme.ok}88`,
                    background: `${theme.ok}33`,
                    color: theme.text,
                    opacity: ttsTestBusy ? 0.5 : 1,
                  }}
                >
                  {ttsTestBusy ? "Testing…" : "Test"}
                </button>
              </div>
              {ttsTestMsg && (
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 11,
                    color: ttsTestMsg.kind === "ok" ? theme.ok : theme.err,
                  }}
                >
                  {ttsTestMsg.text}
                </div>
              )}
            </CollapsibleSection>

            {/* Resolution hint */}
            <div style={{ fontSize: 11, color: theme.textDim, marginTop: 6, lineHeight: 1.5 }}>
              Endpoint used: selected provider's URL → custom URI if no provider is selected →
              main provider as last resort. A typed URI always overrides the provider URL.
            </div>
          </CollapsibleSection>
        )}

        {/* Voice cloning — last card, before the save button. Lets the user
            attach a short reference recording of a voice and label it, so the
            widget can use a cloned voice for TTS. The sample is persisted as a
            data URL with the rest of the settings. */}
        <CollapsibleSection title="Voice Cloning">
          {/* Enable toggle */}
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: 13,
              color: theme.text,
              cursor: "pointer",
              userSelect: "none",
            }}
          >
            <input
              type="checkbox"
              checked={settings.voiceCloneEnabled}
              onChange={(e) =>
                setSettings((s) => ({ ...s, voiceCloneEnabled: e.target.checked }))
              }
              style={{ width: 15, height: 15, accentColor: theme.accent, cursor: "pointer" }}
            />
            Use a cloned voice for speech output
          </label>

          {/* Voice name */}
          <label style={{ display: "block", fontSize: 13, color: theme.textDim, margin: "12px 0 4px" }}>
            Voice name
          </label>
          <input
            type="text"
            value={settings.voiceCloneName}
            onChange={(e) => setSettings((s) => ({ ...s, voiceCloneName: e.target.value }))}
            placeholder="e.g. My voice"
            spellCheck={false}
            disabled={!settings.voiceCloneEnabled}
            style={{
              width: "100%",
              background: theme.inputBg,
              color: theme.text,
              border: `1px solid ${theme.inputBorder}`,
              borderRadius: 8,
              padding: "9px 10px",
              fontSize: 14,
              outline: "none",
              boxSizing: "border-box",
              fontFamily: WIDGET_FONT_FAMILY,
              opacity: settings.voiceCloneEnabled ? 1 : 0.5,
            }}
          />

          {/* Reference sample */}
          <label style={{ display: "block", fontSize: 13, color: theme.textDim, margin: "12px 0 4px" }}>
            Reference sample (audio)
          </label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => voiceSampleInputRef.current?.click()}
              disabled={!settings.voiceCloneEnabled}
              style={{
                padding: "8px 12px",
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 8,
                fontSize: 12,
                cursor: settings.voiceCloneEnabled ? "pointer" : "not-allowed",
                opacity: settings.voiceCloneEnabled ? 1 : 0.5,
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              {settings.voiceCloneSample ? "Change sample…" : "Attach sample…"}
            </button>
            {settings.voiceCloneSample && (
              <button
                type="button"
                onClick={playVoiceSample}
                disabled={!settings.voiceCloneEnabled}
                style={{
                  padding: "8px 12px",
                  background: theme.inputBg,
                  color: theme.text,
                  border: `1px solid ${theme.inputBorder}`,
                  borderRadius: 8,
                  fontSize: 12,
                  cursor: settings.voiceCloneEnabled ? "pointer" : "not-allowed",
                  opacity: settings.voiceCloneEnabled ? 1 : 0.5,
                  fontFamily: WIDGET_FONT_FAMILY,
                }}
              >
                ▶ Preview
              </button>
            )}
            {settings.voiceCloneSample && (
              <button
                type="button"
                onClick={() => {
                  setSettings((s) => ({ ...s, voiceCloneSample: "" }));
                  setVoiceSampleError(null);
                }}
                disabled={!settings.voiceCloneEnabled}
                style={{
                  padding: "8px 12px",
                  background: "transparent",
                  color: "#f87171",
                  border: "1px solid #f87171",
                  borderRadius: 8,
                  fontSize: 12,
                  cursor: settings.voiceCloneEnabled ? "pointer" : "not-allowed",
                  opacity: settings.voiceCloneEnabled ? 1 : 0.5,
                  fontFamily: WIDGET_FONT_FAMILY,
                }}
              >
                Remove
              </button>
            )}
          </div>
          <input
            ref={voiceSampleInputRef}
            type="file"
            accept="audio/*,.m4a,.mp4,.m4b,.aac,.mp3,.wav,.ogg,.opus,.webm,.flac"
            style={{ display: "none" }}
            onChange={onVoiceSampleFile}
          />
          <div style={{ fontSize: 11, color: theme.textDim, marginTop: 6, lineHeight: 1.5 }}>
            Attach a short, clear recording of the voice to clone. It is saved with your
            settings and used for speech output when enabled. Max 10 MB.
          </div>
          {voiceSampleError && (
            <div style={{ fontSize: 11, color: "#f87171", marginTop: 4 }}>{voiceSampleError}</div>
          )}

          {/* XTTS server-side voice cloning: create / rename / delete cloned
              voices on the XTTS server. Newly created clones are picked up by
              the voice dropdown automatically (they are merged into the
              provider voices list). */}
          <div style={{ marginTop: 12, borderTop: `1px solid ${theme.cardBorder}`, paddingTop: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: theme.text, marginBottom: 6 }}>
              Clone a voice on the XTTS server
            </div>
            <div style={{ fontSize: 11, color: theme.textDim, marginBottom: 6, lineHeight: 1.5 }}>
              Upload a short clear recording (10-30 s). The XTTS server creates a cloned voice and
              lists it below and in the Voice dropdown.
            </div>
            {/* Clone server URL override + reachability test. Empty = use the
                TTS endpoint of the selected provider. */}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 6 }}>
              <input
                value={cloneUrl}
                onChange={(e) => {
                  setCloneUrl(e.target.value);
                  setConnTestResult(null);
                }}
                placeholder={ttsEndpoint.trim() ? `Clone server URL (default: ${ttsEndpoint.trim()})` : "Clone server URL (e.g. http://host:5005)"}
                aria-label="XTTS clone server URL"
                style={{
                  flex: "2 1 220px",
                  minWidth: 180,
                  padding: "6px 8px",
                  borderRadius: 6,
                  border: `1px solid ${theme.cardBorder}`,
                  background: theme.inputBg ?? "transparent",
                  color: theme.text,
                  fontSize: 12,
                }}
              />
              <button
                disabled={connTesting || cloneBusy}
                onClick={onTestConnection}
                style={{
                  padding: "6px 10px",
                  borderRadius: 6,
                  border: `1px solid ${theme.cardBorder}`,
                  background: theme.inputBg,
                  color: theme.text,
                  fontSize: 12,
                  cursor: connTesting || cloneBusy ? "default" : "pointer",
                  opacity: connTesting || cloneBusy ? 0.6 : 1,
                }}
              >
                {connTesting ? "Testing…" : "Test"}
              </button>
            </div>
            {connTestResult && (
              <div style={{ fontSize: 11, color: connTestResult.ok ? "#4ade80" : "#f87171", marginBottom: 6 }}>
                {connTestResult.ok ? "✓ " : "✗ "}
                {connTestResult.msg}
              </div>
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <input
                value={newCloneName}
                onChange={(e) => setNewCloneName(e.target.value)}
                placeholder="New voice name (optional)"
                aria-label="New cloned voice name"
                style={{
                  flex: "1 1 160px",
                  minWidth: 140,
                  padding: "6px 8px",
                  borderRadius: 6,
                  border: `1px solid ${theme.cardBorder}`,
                  background: theme.inputBg ?? "transparent",
                  color: theme.text,
                  fontSize: 12,
                }}
              />
              <input
                ref={cloneFileInputRef}
                type="file"
                accept="audio/*,.m4a,.mp4,.m4b,.aac,.mp3,.wav,.ogg,.opus,.webm,.flac"
                style={{ display: "none" }}
                onChange={onCloneFileSelected}
              />
              <button
                disabled={cloneBusy}
                onClick={() => cloneFileInputRef.current?.click()}
                style={{
                  padding: "6px 10px",
                  borderRadius: 6,
                  border: `1px solid ${theme.cardBorder}`,
                  background: theme.inputBg,
                  color: theme.text,
                  fontSize: 12,
                  cursor: cloneBusy ? "default" : "pointer",
                  opacity: cloneBusy ? 0.6 : 1,
                }}
              >
                {cloneBusy ? "Cloning…" : "Upload & clone"}
              </button>
            </div>
            {cloneError && (
              <div style={{ fontSize: 11, color: "#f87171", marginTop: 6 }}>{cloneError}</div>
            )}
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: 11, color: theme.textDim, marginBottom: 4 }}>
                Cloned voices on server{clonedVoicesLoading ? " (loading…)" : ""}
              </div>
              {clonedVoices.length === 0 ? (
                <div style={{ fontSize: 11, color: theme.textDim }}>
                  No cloned voices yet — upload a recording to create one.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {clonedVoices.map((name) => (
                    <div
                      key={name}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "4px 8px",
                        borderRadius: 6,
                        border: `1px solid ${theme.cardBorder}`,
                        fontSize: 12,
                        color: theme.text,
                      }}
                    >
                      <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>
                        {name}
                        {settings.ttsVoice === name ? " · in use" : ""}
                      </span>
                      <button
                        disabled={cloneBusy}
                        onClick={() => void onRenameClonedVoice(name)}
                        style={{
                          padding: "2px 8px",
                          borderRadius: 4,
                          border: `1px solid ${theme.cardBorder}`,
                          background: "transparent",
                          color: theme.text,
                          fontSize: 11,
                          cursor: cloneBusy ? "default" : "pointer",
                        }}
                      >
                        Rename
                      </button>
                      <button
                        disabled={cloneBusy}
                        onClick={() => void onDeleteClonedVoice(name)}
                        style={{
                          padding: "2px 8px",
                          borderRadius: 4,
                          border: "1px solid #f87171",
                          background: "transparent",
                          color: "#f87171",
                          fontSize: 11,
                          cursor: cloneBusy ? "default" : "pointer",
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </CollapsibleSection>

        {/* Screen capture exclusion — runtime toggle so the user can test
            whether the widget appears in screen recordings/screenshots at any
            time, without rebuilding or restarting the widget. */}
        <CollapsibleSection title="Screen Capture">
          <div style={{ fontSize: 12, color: theme.textDim, lineHeight: 1.5, marginBottom: 10 }}>
            The widget is hidden from screen recordings and screenshots by default
            (Windows <code>WDA_EXCLUDEFROMCAPTURE</code> / macOS
            <code> NSWindowSharingNone</code>). Use the buttons below to flip that
            at runtime — e.g. turn exclusion OFF to verify the widget shows up in
            a recording, then turn it back ON.
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => void applyCaptureExclusion(true)}
              disabled={captureExclBusy}
              style={{
                padding: "7px 14px",
                borderRadius: 8,
                border: `1px solid ${theme.accent}`,
                background: captureExcl === true ? theme.accent : "transparent",
                color: captureExcl === true ? "#fff" : theme.accent,
                fontSize: 13,
                cursor: captureExclBusy ? "default" : "pointer",
                opacity: captureExclBusy ? 0.6 : 1,
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              {captureExcl === true ? "Excluded from capture ✓" : "Exclude from capture"}
            </button>
            <button
              type="button"
              onClick={() => void applyCaptureExclusion(false)}
              disabled={captureExclBusy}
              style={{
                padding: "7px 14px",
                borderRadius: 8,
                border: `1px solid ${theme.inputBorder}`,
                background: captureExcl === false ? theme.accent : "transparent",
                color: captureExcl === false ? "#fff" : theme.text,
                fontSize: 13,
                cursor: captureExclBusy ? "default" : "pointer",
                opacity: captureExclBusy ? 0.6 : 1,
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              {captureExcl === false ? "Visible in capture ✓" : "Include in capture"}
            </button>
          </div>
          {captureExclMsg && (
            <div
              style={{
                marginTop: 8,
                fontSize: 11,
                color: captureExclMsg.kind === "ok" ? theme.ok : theme.err,
              }}
            >
              {captureExclMsg.text}
            </div>
          )}
        </CollapsibleSection>

        {/* Save button — persists the settings AND closes the modal, returning
            the user to the previous view (the widget). The modal only closes
            when persistence actually succeeded; failures keep the dialog open
            with the error shown so the user can retry. */}
        {saveError && (
          <div
            style={{
              fontSize: 12,
              color: "#f87171",
              marginTop: 8,
              textAlign: "center",
              lineHeight: 1.4,
            }}
          >
            {saveError}
          </div>
        )}
        <button
          disabled={saving}
          onClick={async () => {
            if (saving) return;
            setSaving(true);
            setSaveError(null);
            try {
              const ok = await onSave(settings);
              if (ok) {
                onClose();
              } else {
                setSaveError("Settings could not be saved — see the log for details. Your changes were NOT persisted.");
              }
            } catch (err) {
              setSaveError(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
            } finally {
              setSaving(false);
            }
          }}
          style={{
            width: "100%",
            padding: "11px 16px",
            background: theme.accent,
            color: theme.accentText,
            border: "none",
            borderRadius: 10,
            fontSize: 15,
            fontWeight: 700,
            cursor: saving ? "wait" : "pointer",
            opacity: saving ? 0.7 : 1,
            marginTop: 8,
            fontFamily: WIDGET_FONT_FAMILY,
          }}
        >
          {saving ? "Saving…" : "Save Settings"}
        </button>
          </>
        )}
        </div>
      </div>

      {showProviderConfig && (
        <ProviderConfigModal
          initialProviderId={settings.providerId}
          onClose={() => setShowProviderConfig(false)}
          onSaved={onProviderConfigSaved}
        />
      )}
    </div>
  );
}
