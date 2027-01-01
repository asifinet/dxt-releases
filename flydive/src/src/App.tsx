/**
 * flyDive widget — draggable sunflower-orb HUD.
 *
 * Speaks the bun-engine wire protocol (see apps/bun-engine/ws-server.ts):
 *   ws://<HOST>:<PORT>/ws?token=<SECRET>
 *   -> { type: "hello" }
 *   <- { type: "hello", ok, version, devices }
 *   -> { type: "session.start", deviceId, goal, maxSteps }
 *   <- { type: "session.started", sessionId }
 *   <- { type: "session.event", sessionId, event }
 *   <- { type: "session.frame", sessionId, jpeg, width, height }
 *   <- { type: "approval", sessionId, requestId, action, risk }
 *   -> { type: "session.approve", sessionId, requestId, approved }
 *   -> { type: "session.stop", sessionId }
 *
 * UI layout (per spec):
 *   - Sunflower orb (click to expand), status dot green/red, X to close.
 *   - Mic glyph below the orb with live level signal + mute toggle.
 *   - Gear glyph opens the device-selection menu (no more inline <select>).
 *   - Record glyph opens a small horizontal record strip under the orb.
 *   - NightRider scanner strip buzzes fast while the agent is working.
 *   - Whole widget is draggable and clamps to the viewport (any corner).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import SunflowerOrb from "./components/SunflowerOrb";
import MicControl from "./components/MicControl";
import SpeakerControl from "./components/SpeakerControl";
import GearMenu from "./components/GearMenu";
import RecordStrip from "./components/RecordStrip";
import NightRider from "./components/NightRider";
import LogsDialog, { type LogEntry, type LogCategory } from "./components/LogsDialog";
import ChatPanel, { CHAT_W, CHAT_H, type ChatMessage } from "./components/ChatPanel";
import SettingsDialog, {
  type Provider,
  type SettingsState,
  type EngineProviderConfig,
} from "./components/SettingsDialog";
import { WIDGET_PROVIDERS } from "./providers";
import { loadProviderConfig, saveProviderConfig, type ProviderConfig } from "./providerConfig";
import { recordAndTranscribe, synthesizeAndPlay, checkSttHealth, checkTtsHealth, startVoiceActivity, resolveTtsVoice, sttPrimingPrompt, type VoiceActivityHandle } from "./audioService";

/** Merge the persisted provider config over the static catalog so saved
 *  base URLs, custom models, and removed providers are honored everywhere. */
function buildProviderList(saved: ProviderConfig | null): Provider[] {
  const removed = new Set(saved?.removedProviders ?? []);
  const catalog = WIDGET_PROVIDERS.filter((p) => !removed.has(p.id));
  if (!saved) return catalog;
  const byId = new Map(catalog.map((p) => [p.id, { ...p }]));
  for (const entry of saved.providers) {
    const existing = byId.get(entry.id);
    byId.set(entry.id, {
      id: entry.id,
      label: entry.label || existing?.label || entry.id,
      baseUrl: entry.baseUrl || existing?.baseUrl || "",
      models: entry.models && entry.models.length > 0 ? entry.models : existing?.models ?? [],
    });
  }
  return Array.from(byId.values());
}

/**
 * Resolve the base URI for a service (STT / TTS) — NO hardcoded endpoints.
 *
 * Precedence:
 *   1. Explicit custom URI (settings `sttUri` / `ttsUri`) — takes precedence.
 *   2. Base URL of the dedicated provider (`sttProvider` / `ttsProvider`).
 *   3. Base URL of the active provider (`widgetSettings.providerId`).
 *   4. "" — unconfigured; callers must surface that instead of guessing a
 *      default server.
 */
function resolveServiceUri(
  explicitUri: string | null | undefined,
  providerId: string | null | undefined,
  activeProviderId: string | null | undefined,
  providers: Provider[],
): string {
  const custom = (explicitUri ?? "").trim();
  if (custom) return custom;
  const baseOf = (id: string | null | undefined) =>
    (providers.find((p) => p.id === id)?.baseUrl ?? "").trim();
  return baseOf(providerId) || baseOf(activeProviderId) || "";
}

export interface DeviceInfo {
  id: string;
  kind: string;
  platform?: string;
  label: string;
  ready?: boolean;
}

export interface SafetyRequest {
  sessionId: string;
  requestId: string;
  action: string;
  detail?: string;
  risk: string;
}

interface EngineState {
  connected: boolean;
  devices: DeviceInfo[];
  activeDevice: string;
  sessionId: string | null;
  safety: SafetyRequest | null;
  framePreview: string | null;
  events: string[];
}

const HOST = import.meta.env.VITE_ENGINE_HOST ?? "127.0.0.1";
const PORT = import.meta.env.VITE_ENGINE_PORT ?? "3001";
const TOKEN = import.meta.env.VITE_ENGINE_TOKEN ?? "flydive";
const WS_URL = `ws://${HOST}:${PORT}/ws?token=${encodeURIComponent(TOKEN)}`;

const ORB_SIZE = 96;
const MARGIN = 12;
/** Horizontal gap between the widget's right edge and the chat panel's left edge. */
const CHAT_GAP = 12;
/** Reopen dot shown after pressing X (aura ring extends ~8px beyond it). */
const DOT_SIZE = 30;
const DOT_BOX = DOT_SIZE + 16;
/** Docked pill dimensions (horizontal minimized orb stuck to a screen edge). */
const DOCK_H = 54;
const DOCK_W = 236;

/** Max width of the transcript cards (user speech + agent reply). Elastic:
 *  the card grows with content up to this width, then wraps. Wide enough to
 *  show a full sentence of a live two-way conversation on one line pair —
 *  the Tauri window is full-screen at launch, so only the monitor width
 *  bounds this, never the 440px config default. */
const TRANSCRIPT_MAX_W = 760;

/** Horizontal offset (relative to the widget root) that centers a card on
 *  the orb while clamping it fully on screen — near a screen edge the card
 *  slides inward instead of being clipped. */
function transcriptOffsetX(widgetX: number, cardW: number) {
  const rootW = ORB_SIZE + 24; // collapsed visible content width
  const ideal = widgetX + (rootW - cardW) / 2;
  const clamped = Math.min(
    Math.max(MARGIN, ideal),
    Math.max(MARGIN, window.innerWidth - cardW - MARGIN),
  );
  return clamped - widgetX;
}

/**
 * Visible content box of the widget for the current mode — used by BOTH the
 * drag clamp and the native hit-area reporter so they never disagree.
 */
function contentSize(closed: boolean, docked: boolean, expanded: boolean) {
  if (closed) return { w: DOT_BOX, h: DOT_BOX };
  if (docked) return { w: DOCK_W, h: DOCK_H };
  return { w: expanded ? 300 : ORB_SIZE + 24, h: expanded ? 460 : ORB_SIZE + 120 };
}

/** Clamp a position so the content box stays fully on screen. */
function clampPos(x: number, y: number, w: number, h: number) {
  return {
    x: Math.min(Math.max(MARGIN, x), Math.max(MARGIN, window.innerWidth - w - MARGIN)),
    y: Math.min(Math.max(MARGIN, y), Math.max(MARGIN, window.innerHeight - h - MARGIN)),
  };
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
async function acquireMicStream(constraints: MediaTrackConstraints): Promise<MediaStream> {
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

export default function App() {
  const [state, setState] = useState<EngineState>({
    connected: false,
    devices: [],
    activeDevice: "",
    sessionId: null,
    safety: null,
    framePreview: null,
    events: [],
  });
  const [goal, setGoal] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [closed, setClosed] = useState(false);
  const [gearOpen, setGearOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  /** Live status line shown under the widget (recording… / transcribing… / errors). */
  const [sttStatus, setSttStatus] = useState<string | null>(null);
  /** The agent's latest reply text, shown under the widget while TTS speaks it. */
  const [agentReply, setAgentReply] = useState<string | null>(null);
  /** The user's latest recognized speech, shown under the widget so the
      transcript is visible without expanding the panel. */
  const [userTranscript, setUserTranscript] = useState<string | null>(null);
  /** Transient feedback for the transcript Copy / Share buttons. */
  const [copiedNote, setCopiedNote] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  /** Flipped by the second click on the record button to stop recording now. */
  const sttStopRef = useRef(false);
  const [micMuted, setMicMuted] = useState(false);
  /** Mutes the agent's spoken replies (TTS). Mirrored into a ref so the
   *  session-event handler (created once) always sees the latest value. */
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const speakerMutedRef = useRef(false);
  speakerMutedRef.current = speakerMuted;
  const [micLevel, setMicLevel] = useState(0);
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  /** True while the agent's reply is being spoken (TTS playback or browser
   *  speech). Gates the always-on VAD so the mic never transcribes the
   *  agent's own voice and loops it back as a phantom "You" message. */
  const ttsActiveRef = useRef(false);
  /** Recently spoken agent phrases (normalized -> expiry ms). The VAD gate
   *  (ttsActiveRef) only suppresses DURING playback; when it releases early
   *  (watchdog margin, slow TTS) the mic still picks up the tail of the
   *  agent's own voice and transcribes it back as a phantom "You" message —
   *  the self-conversation loop seen in the logs ("[stt] access allows.",
   *  "[stt] terminal windows and a web browser..."). This map is the second
   *  line of defence: submitTranscript drops any transcript that is a
   *  substring of something the agent just said. */
  const recentAgentSpeechRef = useRef<Map<string, number>>(new Map());
  // Normalized text of the last "responded" event (+ expiry). Used to drop the
  // duplicate "[speak]" log line the harness emits right after a "responded"
  // with the same reply text (respond + speak = same sentence, logged twice).
  const lastRespondedRef = useRef<{ norm: string; expiresAt: number }>({ norm: "", expiresAt: 0 });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(true);
  /** Docked = horizontal minimized pill stuck to a screen edge (X toggle). */
  const [docked, setDocked] = useState(false);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [savedConfig, setSavedConfig] = useState<ProviderConfig | null>(null);
  const [widgetSettings, setWidgetSettings] = useState<SettingsState | null>(null);
  /** Live mirror of widgetSettings for callbacks/effects that must not
   *  re-subscribe on every settings change (mic/speaker device pickers). */
  const settingsRef = useRef<SettingsState | null>(null);
  useEffect(() => { settingsRef.current = widgetSettings; }, [widgetSettings]);
  /** Live mirror of the provider list for the long-lived engine WS handler.
   *  The handler is created once (deps [pushEvent]); a closure capture would
   *  be the first-render value (null settings, empty provider list), which
   *  made TTS resolution silently fall back to browser speech even after the
   *  user saved a TTS provider (e.g. viberealtime) in Settings. */
  const providersRef = useRef<Provider[]>([]);
  useEffect(() => { providersRef.current = providers; }, [providers]);
  /** Live mirror of the selected device for the long-lived engine WS handler
   *  (same closure-capture reason as providersRef). Used by the follow-up
   *  rejection handler to auto-restart a session with the dropped text. */
  const activeDeviceRef = useRef<string>("");
  useEffect(() => { activeDeviceRef.current = state.activeDevice; }, [state.activeDevice]);
  /** Engine-side AI provider config (profiles + active profile), fetched over
   *  the engine WS and pushed by the engine on change. Managed in Settings. */
  const [engineConfig, setEngineConfig] = useState<EngineProviderConfig | null>(null);

  // ── Runtime log panel (LogsDialog) ───────────────────────────────────
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logsOpen, setLogsOpen] = useState(false);

  // ── Chat mode: transcript + conversation panel with text input ─────────
  // Toggled by the chat button next to the mic/speaker controls. Every user
  // line (voice transcript OR typed text) and every agent reply is mirrored
  // into `chatMessages` so the panel reads as one continuous conversation.
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const chatIdRef = useRef(1);
  const pushChatMessage = useCallback((role: ChatMessage["role"], text: string) => {
    const trimmed = (text ?? "").trim();
    if (!trimmed) return;
    setChatMessages((msgs) => [
      ...msgs,
      { id: chatIdRef.current++, role, text: trimmed, ts: Date.now() },
    ]);
  }, []);
  const logIdRef = useRef(1);
  /** Append a categorized log line, kept capped at 250 entries. */
  const pushLog = useCallback((cat: LogCategory, line: string) => {
    const entry: LogEntry = { id: logIdRef.current++, ts: Date.now(), cat, line };
    setLogs((prev) => [...prev.slice(-249), entry]);
  }, []);

  // ── Draggable position (top-left corner of the widget box) ──────────
  // Launch top-center: the orb sits 12px inside its box, so centering the
  // box (width ORB_SIZE + 24) puts the orb exactly at screen-center X, and
  // y = MARGIN pins it to the top edge.
  const [pos, setPos] = useState(() => ({
    x: Math.max(MARGIN, Math.round((window.innerWidth - (ORB_SIZE + 24)) / 2)),
    y: MARGIN,
  }));
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const draggedRef = useRef(false);
  const posRef = useRef(pos);
  useEffect(() => { posRef.current = pos; }, [pos]);
  // Chat panel's actual position (viewport px) once the user drags it; null =
  // still at the initial position next to the widget. Kept in sync by
  // ChatPanel.onPosChange so the native hit area tracks the panel's real
  // location — without this the computed union box goes stale the moment the
  // panel is dragged, the poller marks the window click-through over it, and
  // the panel can no longer be grabbed, moved, or have text selected/copied.
  const [chatPos, setChatPos] = useState<{ x: number; y: number } | null>(null);
  // Reset when the chat closes so reopening starts fresh next to the widget.
  useEffect(() => { if (!chatOpen) setChatPos(null); }, [chatOpen]);

  // ── Click-through hit area ───────────────────────────────────────────
  // Report the visible content rectangle (window-relative) to the native
  // cursor poller so the window is interactive only over the orb/controls and
  // fully click-through over the transparent padding. Updated on drag and on
  // expand/collapse.
  //
  // While the settings dialog is open the dialog covers the whole window, so
  // the hit area must cover the whole window too — otherwise the poller marks
  // the window click-through everywhere except the old orb rect and every
  // dialog click falls through to the background app.
  useEffect(() => {
    if (settingsOpen || logsOpen) {
      // When the settings/logs dialog opens, force the window interactive so
      // the user can click, type, select/copy text and drag the dialog. The
      // `force: true` flag tells the native poller to keep the window
      // interactive regardless of cursor position — without it the poller's
      // debounce could flip the window click-through mid-click, making the
      // dialog unresponsive or letting clicks fall through to the app behind.
      invoke("set_hit_area", { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight, force: true }).catch(() => {});
      invoke("set_ignore_cursor_events", { ignore: false }).catch(() => {});
      return;
    }
    if (chatOpen) {
      // Chat panel sits to the RIGHT of the widget. Make the window
      // interactive only over the widget AND the chat (their union box) and
      // leave the rest of the screen click-through, so the background app
      // stays usable with the mouse. No `force: true` — that would grab the
      // whole window and block the background app.
      //
      // The chat panel is independently draggable, so its ACTUAL position
      // (chatPos) is used, not a fixed offset — otherwise dragging the panel
      // out of the computed box makes the poller flip the window click-through
      // over it and it can no longer be grabbed, moved, or have its text
      // selected/copied.
      const cw = contentSize(closed, docked, expanded);
      const wx = pos.x, wy = pos.y;
      const cx = chatPos ? chatPos.x : wx + cw.w + CHAT_GAP;
      const cy = chatPos ? chatPos.y : wy;
      const ux = Math.min(wx, cx);
      const uy = Math.min(wy, cy);
      const uw = Math.max(wx + cw.w, cx + CHAT_W) - ux;
      const uh = Math.max(wy + cw.h, cy + CHAT_H) - uy;
      invoke("set_hit_area", { x: ux, y: uy, w: uw, h: uh }).catch(() => {});
      invoke("set_ignore_cursor_events", { ignore: false }).catch(() => {});
      return;
    }
    const { w, h } = contentSize(closed, docked, expanded);
    invoke("set_hit_area", { x: pos.x, y: pos.y, w, h }).catch(() => {});
  }, [pos, expanded, closed, docked, settingsOpen, logsOpen, chatOpen, chatPos]);
  const wsRef = useRef<WebSocket | null>(null);
  // Latest TTS voice choice, readable from the websocket handler without
  // re-subscribing (the ws effect only depends on pushEvent).
  const ttsVoiceRef = useRef("");
  // Voice-activity handle for always-on listening (mic on by default).
  const vadRef = useRef<VoiceActivityHandle | null>(null);
  const vadStartedRef = useRef(false);
  // Latest STT URI, readable from the VAD effect without re-running it.
  // Resolved from settings (custom URI → dedicated provider → active
  // provider); empty means "not configured" — no hardcoded default.
  const sttUriRef = useRef("");
  // Latest transcript submitter, readable from the VAD callbacks without
  // restarting the VAD loop every time engine state (connected/device)
  // changes — identity of submitTranscript changes with state.
  const submitTranscriptRef = useRef<(t: string) => void>(() => {});

  const busy = state.sessionId !== null || agentSpeaking;

  const send = useCallback((msg: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);

  const pushEvent = useCallback((line: string) => {
    setState((s) => ({ ...s, events: [...s.events.slice(-49), line] }));
    // Mirror every event into the categorized log panel. Prefix decides the
    // tab: [stt]/[tts]/audio → Audio, [error] → Error, others → Agent.
    const lower = line.toLowerCase();
    let cat: LogCategory = "agent";
    if (line.startsWith("[stt]") || line.startsWith("[tts]") || /audio|mic|speech|transcrib/i.test(lower)) {
      cat = "audio";
    }
    if (lower.startsWith("error") || lower.includes("failed") || lower.includes("error")) {
      cat = "error";
    }
    pushLog(cat, line);
  }, [pushLog]);

  // ── STT handler: record → transcribe → drive the agent ─────────────
  // With a session already running the transcript is injected as a
  // `session.message` follow-up (the engine parks the agent, drains the
  // message and continues with the new goal). Only when nothing is running
  // does the transcript start a fresh session as its goal.
  const submitTranscript = useCallback(
    (transcript: string) => {
      const text = (transcript ?? "").trim();
      if (!text) {
        setSttStatus("no speech detected");
        pushEvent("[stt] (no speech detected)");
        setTimeout(() => setSttStatus(null), 4000);
        return;
      }
      setSttStatus(null);
      // ── Echo suppression ─────────────────────────────────────────────
      // The VAD gate (ttsActiveRef) only suppresses DURING TTS playback. When
      // it releases early (watchdog margin, slow TTS, WebView onend quirks)
      // the mic still picks up the tail of the agent's own voice and
      // transcribes it back as a phantom "You" message — the self-conversation
      // loop visible in the logs ("[stt] access allows.", "[stt] terminal
      // windows and a web browser..."). If the transcript overlaps text the
      // agent just said, drop it silently.
      const norm = (s: string) =>
        s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
      const nText = norm(text);
      const nowMs = Date.now();
      const recent = recentAgentSpeechRef.current;
      // Expire stale entries while we're here.
      for (const [k, exp] of recent) if (exp < nowMs) recent.delete(k);
      let echo = false;
      for (const spoken of recent.keys()) {
        if (!spoken) continue;
        if (spoken.includes(nText) || nText.includes(spoken)) { echo = true; break; }
      }
      if (echo) {
        pushEvent(`[stt] dropped echo of agent speech: "${text}"`);
        return;
      }
      // Show the recognized words below the widget, not just the status
      // text — the transcript previously went only to the expanded event
      // log, invisible when the panel is collapsed.
      setUserTranscript(text);
      pushChatMessage("user", text);
      pushEvent(`[stt] ${text}`);
      setTimeout(() => setUserTranscript(null), 10000);
      if (!state.connected) {
        pushEvent("[stt] engine offline — transcript not sent");
        return;
      }
      const deviceId = state.activeDevice;
      if (!deviceId) {
        pushEvent("[stt] no device selected — transcript not sent");
        return;
      }
      // Voice command routing: if a session is already running, inject the
      // transcript as a follow-up message — the engine drains it at the top
      // of the next loop iteration and continues with the new goal. Only
      // start a fresh session (stopping the old one first so the two loops
      // don't fight over the same screen driver) when nothing is running.
      if (state.sessionId) {
        send({ type: "session.message", sessionId: state.sessionId, text });
        pushEvent(`[stt] follow-up injected into session ${state.sessionId}`);
      } else {
        send({ type: "session.start", deviceId, goal: text });
      }
    },
    [state.connected, state.activeDevice, state.sessionId, send, pushEvent, pushChatMessage],
  );

  /** Copy text to the clipboard with a transient "Copied!" confirmation. */
  const copyTranscript = (text: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text).then(
      () => { setCopiedNote(true); setTimeout(() => setCopiedNote(false), 2000); },
      () => { setShareNote("Copy failed"); setTimeout(() => setShareNote(null), 3000); },
    );
  };

  /** Share via the OS share sheet (navigator.share) when available;
      otherwise fall back to copying to the clipboard. */
  const shareTranscript = (text: string) => {
    if (!text) return;
    if (navigator.share) {
      navigator.share({ text }).then(
        () => setShareNote(null),
        () => { /* user dismissed — no note */ },
      );
    } else {
      copyTranscript(text);
      setShareNote("Copied (share unavailable)");
      setTimeout(() => setShareNote(null), 3000);
    }
  };

  /** Dismiss the transcript cards (X button) — clears both sides and any
      transient Copy/Share feedback. */
  const closeTranscript = () => {
    setAgentReply(null);
    setUserTranscript(null);
    setCopiedNote(false);
    setShareNote(null);
  };

  const handleRecordToggle = () => {
    if (recording) {
      // Second click: stop the recorder NOW (the poll inside
      // recordAndTranscribe watches sttStopRef) so transcription starts
      // immediately instead of waiting out the 10s auto-stop.
      sttStopRef.current = true;
      setRecording(false);
      return;
    }
    // Resolve the STT endpoint: custom URI wins, then the dedicated STT
    // provider, then the active provider. No hardcoded fallback server.
    const sttUri = resolveServiceUri(
      widgetSettings?.sttUri,
      widgetSettings?.sttProvider,
      widgetSettings?.providerId,
      providers,
    );
    if (!sttUri) {
      setSttStatus("STT not configured — set a provider or custom URL in Settings");
      pushEvent("[stt] no STT endpoint configured (provider or custom URL missing)");
      setTimeout(() => setSttStatus(null), 6000);
      return;
    }
    setRecording(true);
    sttStopRef.current = false;
    setSttStatus("recording…");
    recordAndTranscribe(sttUri, 10000, {
      // Mic chosen in Settings (live). Empty = system default.
      deviceId: settingsRef.current?.micDeviceId || undefined,
      // Pin the STT language (Settings → Speech-to-text) so short/noisy
      // clips aren't auto-detected into a neighbouring language, and prime
      // the model with a sentence in the target script.
      language: settingsRef.current?.sttLanguage || undefined,
      initialPrompt: sttPrimingPrompt(settingsRef.current?.sttLanguage) || undefined,
      onStatus: (s) => setSttStatus(s),
      // Live graph driven by the recording stream itself (single mic).
      onLevel: (level) => setMicLevel(level),
      stopRef: sttStopRef,
    })
      .then((result) => {
        submitTranscript(result?.text ?? "");
      })
      .catch((err) => {
        console.error("[widget] STT failed:", err);
        const msg = err?.message ? String(err.message) : String(err);
        // Show the failure UNDER the widget (the strip), not only inside the
        // expanded event log — the user asked for visible feedback there.
        setSttStatus(`STT: ${msg}`);
        pushEvent(`[stt] Error: ${msg}`);
        setTimeout(() => setSttStatus(null), 6000);
      })
      .finally(() => {
        setRecording(false);
        sttStopRef.current = false;
      });
  };

  // ── STT health probe: tell the user up-front if the server is down ────
  // Probes the RESOLVED endpoint (custom URI → STT provider → active
  // provider). When nothing is configured, say so instead of probing.
  const sttUriResolved = resolveServiceUri(
    widgetSettings?.sttUri,
    widgetSettings?.sttProvider,
    widgetSettings?.providerId,
    providers,
  );
  useEffect(() => {
    let disposed = false;
    if (!sttUriResolved) {
      setSttStatus("STT not configured — set a provider or custom URL in Settings");
      return;
    }
    checkSttHealth(sttUriResolved)
      .then((ok) => {
        if (disposed) return;
        if (!ok) setSttStatus("STT server unreachable — check Settings");
      })
      .catch(() => {
        if (!disposed) setSttStatus("STT server unreachable — check Settings");
      });
    return () => { disposed = true; };
  }, [sttUriResolved]);

  // ── TTS health probe: surface an unreachable TTS server up-front ─────
  // Mirrors the STT probe so a down TTS endpoint (e.g. a stopped
  // viberealtime server) shows as a visible status + log line instead of
  // failing silently at speak time and falling back to browser speech.
  const ttsUriResolved = resolveServiceUri(
    widgetSettings?.ttsUri,
    widgetSettings?.ttsProvider,
    widgetSettings?.providerId,
    providers,
  );
  useEffect(() => {
    if (!ttsUriResolved) return;
    let disposed = false;
    checkTtsHealth(ttsUriResolved)
      .then((ok) => {
        if (disposed) return;
        if (!ok) {
          setSttStatus("TTS server unreachable — check Settings");
          pushEvent("[tts] TTS server unreachable — check Settings");
        }
      })
      .catch(() => {
        if (disposed) return;
        setSttStatus("TTS server unreachable — check Settings");
        pushEvent("[tts] TTS server unreachable — check Settings");
      });
    return () => { disposed = true; };
  }, [ttsUriResolved, pushEvent]);

  // ── Persona selection (PersonaCard in Settings) ──────────────────────
  useEffect(() => {
    const sendWs = (obj: Record<string, unknown>) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(obj));
      }
    };
    const onPersonaChange = (ev: Event) => {
      const persona = (ev as CustomEvent).detail;
      if (!persona?.id) return;
      // Send the full record too, so engine-side custom personas work as well.
      sendWs({ type: "persona.select", personaId: persona.id, persona });
    };
    // Pluggable persona skills: PersonaCard asks for the catalog, and
    // requests install/delete of user-created persona skill files.
    const onRequestCatalog = () => sendWs({ type: "persona.list" });
    const onInstall = (ev: Event) => {
      const persona = (ev as CustomEvent).detail;
      if (persona?.id) sendWs({ type: "persona.install", persona });
    };
    const onDelete = (ev: Event) => {
      const persona = (ev as CustomEvent).detail;
      if (persona?.id) sendWs({ type: "persona.delete", personaId: persona.id });
    };
    window.addEventListener("flydive:persona-change", onPersonaChange);
    window.addEventListener("flydive:persona-request", onRequestCatalog);
    window.addEventListener("flydive:persona-install", onInstall);
    window.addEventListener("flydive:persona-delete", onDelete);
    return () => {
      window.removeEventListener("flydive:persona-change", onPersonaChange);
      window.removeEventListener("flydive:persona-request", onRequestCatalog);
      window.removeEventListener("flydive:persona-install", onInstall);
      window.removeEventListener("flydive:persona-delete", onDelete);
    };
  }, []);

  // ── Engine websocket ─────────────────────────────────────────────────
  useEffect(() => {
    let disposed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let watchdog: ReturnType<typeof setInterval> | undefined;
    let lastMsgAt = Date.now();

    const clearKeepAlive = () => {
      if (heartbeat) clearInterval(heartbeat);
      if (watchdog) clearInterval(watchdog);
      heartbeat = undefined;
      watchdog = undefined;
    };

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;
      lastMsgAt = Date.now();
      ws.onopen = () => {
        setState((s) => ({ ...s, connected: true }));
        ws.send(JSON.stringify({ type: "hello" }));
        // Pull the engine's AI provider config (profiles + active profile)
        // so Settings can show/change the engine default provider & model.
        ws.send(JSON.stringify({ type: "providers.list" }));
        // Persona sync: ask for the persona catalog and re-apply whichever
        // persona was persisted last (PersonaCard in Settings), so the engine
        // runs with the same persona the widget shows after any reconnect.
        ws.send(JSON.stringify({ type: "persona.list" }));
        try {
          const savedRaw = localStorage.getItem("flydive.persona");
          if (savedRaw) {
            const savedId = JSON.parse(savedRaw)?.id;
            if (typeof savedId === "string" && savedId) {
              ws.send(JSON.stringify({ type: "persona.select", personaId: savedId }));
            }
          }
        } catch {}
        // Client keepalive: ping the engine every 15s so the socket stays warm
        // through idle "model is thinking" gaps and NAT/firewall reaping.
        if (heartbeat) clearInterval(heartbeat);
        heartbeat = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: "ping", t: Date.now() }));
            } catch {}
          }
        }, 15000);
        // Watchdog: if the engine goes fully silent for 40s the socket is
        // half-open (the usual cause of the widget "dying" mid-conversation).
        // Force a clean reconnect instead of hanging on a dead connection.
        if (watchdog) clearInterval(watchdog);
        watchdog = setInterval(() => {
          if (Date.now() - lastMsgAt > 40000) {
            try {
              ws.close();
            } catch {}
          }
        }, 10000);
      };
      ws.onmessage = (ev) => {
        lastMsgAt = Date.now();
        try {
          const msg = JSON.parse(String(ev.data));
          switch (msg.type) {
            case "ping":
              // Engine keepalive — reply so it knows this client is alive.
              if (ws.readyState === WebSocket.OPEN) {
                try {
                  ws.send(JSON.stringify({ type: "pong", t: Date.now() }));
                } catch {}
              }
              break;
            case "hello":
            case "devices":
              setState((s) => ({
                ...s,
                devices: msg.devices ?? s.devices,
                activeDevice: s.activeDevice || msg.devices?.[0]?.id || "",
              }));
              break;
            case "personas":
              // Engine persona catalog (built-ins + installed personal skill
              // files). PersonaCard listens for this and merges it into the
              // persona grid in Settings.
              window.dispatchEvent(
                new CustomEvent("flydive:personas-catalog", {
                  detail: { personas: msg.personas ?? [], activeId: msg.activeId ?? "" },
                }),
              );
              break;
            case "persona.selected":
              // Engine confirmed a persona switch (possibly from another
              // client). Surface it in the event log only; the card that made
              // the change already updated its own state.
              if (msg.persona?.name) pushEvent(`persona active: ${msg.persona.name}`);
              break;
            case "session.started":
              setState((s) => ({ ...s, sessionId: msg.sessionId }));
              pushEvent(`session started: ${msg.sessionId}`);
              break;
            case "session.stopped":
              setState((s) => ({ ...s, sessionId: null }));
              pushEvent(`session stopped: ${msg.sessionId}`);
              break;
            case "session.message":
              // Engine echo of an injected follow-up (voice transcript).
              if (msg.ok) {
                pushEvent(`[stt] follow-up queued: ${msg.text}`);
              } else {
                // Rejected means the session is no longer running (it ended
                // on its own and the stopped broadcast was missed — e.g. a
                // brief reconnect). Drop the stale sessionId so the NEXT
                // utterance starts a fresh session instead of being rejected
                // forever.
                setState((s) => ({ ...s, sessionId: null }));
                pushEvent(
                  `[stt] follow-up rejected — session ${msg.sessionId} is no longer running; restarting with the dropped instruction`,
                );
                // Auto-restart: the user's instruction was just dropped, so
                // start a fresh session with it as the goal instead of making
                // them repeat themselves. Guard against restart storms — only
                // retry once per rejection (a fresh session.started will
                // clear any stale state) and only when we have a device.
                const restartText = String(msg.text ?? "").trim();
                const restartDevice = activeDeviceRef.current;
                if (restartText && restartDevice && ws.readyState === WebSocket.OPEN) {
                  try {
                    ws.send(JSON.stringify({ type: "session.start", deviceId: restartDevice, goal: restartText }));
                  } catch { /* client gone — reconnect will handle it */ }
                }
              }
              break;
            case "session.event": {
              const e = msg.event ?? {};
              const text = e.message ?? e.text ?? e.summary ?? JSON.stringify(e);
              const kind = String(e.kind ?? e.type ?? "event");
              const model = typeof e.model === "string" && e.model.trim() ? e.model.trim() : "";
              // Duplicate-log fix: the harness emits a "speak" event with the
              // same text right after a "responded" event (respond -> speak).
              // Log it once (the "responded" line, with the model id first) and
              // skip the identical "[speak]" line that follows within 15s.
              const normText = text
                .toLowerCase()
                .replace(/[^a-z0-9 ]+/g, " ")
                .replace(/\s+/g, " ")
                .trim();
              if (kind === "responded") {
                lastRespondedRef.current = { norm: normText, expiresAt: Date.now() + 15_000 };
                pushEvent(model ? `${model} [responded] ${text}` : `[responded] ${text}`);
              } else if (
                kind === "speak" &&
                normText &&
                lastRespondedRef.current.norm === normText &&
                Date.now() < lastRespondedRef.current.expiresAt
              ) {
                // Duplicate of the responded line already logged — skip the
                // log entry only; the speak event still drives orb + TTS below.
              } else {
                pushEvent(`[${kind}] ${text}`);
              }
              // Agent speech / TTS events drive the orb buzz effect.
              if (/speak|voice|tts|say/i.test(kind)) {
                setAgentSpeaking(true);
                setTimeout(() => setAgentSpeaking(false), 2500);
                // Remember what the agent is about to say so submitTranscript
                // can drop the mic's echo of it (self-conversation loop fix).
                {
                  const normSpoken = text
                    .toLowerCase()
                    .replace(/[^a-z0-9 ]+/g, " ")
                    .replace(/\s+/g, " ")
                    .trim();
                  if (normSpoken) {
                    recentAgentSpeechRef.current.set(normSpoken, Date.now() + 60_000);
                  }
                }
                // Show the agent's reply text under the widget at the same
                // moment TTS speaks it, so transcript + speech are simultaneous.
                setAgentReply(text);
                pushChatMessage("agent", text);
                setTimeout(() => setAgentReply(null), 12000);
                // Speak the agent's message using the configured TTS server:
                // custom URI wins, then the TTS provider, then the active
                // provider. No hardcoded fallback server. Skipped entirely
                // while the speaker mute button is on.
                if (speakerMutedRef.current) {
                  pushEvent("[tts] speaker muted — agent voice output skipped");
                } else {
                // Read settings/providers from refs: this handler is created
                // once with [pushEvent] deps, so closure values are the stale
                // first-render ones (null settings, empty provider list) —
                // that stale capture silently skipped the configured TTS
                // server (e.g. viberealtime) and fell back to browser speech.
                const cfg = settingsRef.current;
                const ttsUri = resolveServiceUri(
                  cfg?.ttsUri,
                  cfg?.ttsProvider,
                  cfg?.providerId,
                  providersRef.current,
                );
                const voiceName = resolveTtsVoice(cfg?.ttsVoice);
                const speakWithBrowser = () => {
                  const synth = window.speechSynthesis;
                  if (!synth) return;
                  const utter = new SpeechSynthesisUtterance(text);
                  if (voiceName) {
                    const voice = synth.getVoices().find((v) => v.name === voiceName);
                    if (voice) utter.voice = voice;
                  }
                  // Gate the always-on VAD while the browser speaks, so the
                  // agent's own voice never loops back as a phantom "You".
                  ttsActiveRef.current = true;
                  const releaseGate = () => { ttsActiveRef.current = false; };
                  // Fail-open watchdog: onend/onerror are unreliable in
                  // WebView 2 and often never fire (no voices loaded, page
                  // unfocused, no system voices). When they don't fire the
                  // gate stays true forever and the VAD never transcribes the
                  // user again. Force the gate open after the estimated speech
                  // duration + margin, regardless of browser events.
                  const estimatedMs = Math.max(3000, text.length * 80);
                  const gateWatchdog = window.setTimeout(releaseGate, estimatedMs);
                  utter.onend = () => { window.clearTimeout(gateWatchdog); releaseGate(); };
                  utter.onerror = () => { window.clearTimeout(gateWatchdog); releaseGate(); };
                  try {
                    synth.speak(utter);
                  } catch {
                    window.clearTimeout(gateWatchdog);
                    releaseGate();
                  }
                };
                if (!ttsUri) {
                  // Nothing configured — no hardcoded server to fall back to.
                  pushEvent("[tts] no TTS endpoint configured — using browser speech");
                  speakWithBrowser();
                } else if (
                  window.speechSynthesis &&
                  window.speechSynthesis.getVoices().some((v) => v.name === voiceName)
                ) {
                  // The selected voice is a local webview/SAPI voice (e.g.
                  // "Microsoft Zira") — the TTS server does not know it and
                  // rejects the request. Speak locally instead of burning a
                  // failing server round-trip.
                  pushEvent(`[tts] "${voiceName}" is a local voice — using browser speech`);
                  speakWithBrowser();
                } else {
                  // Gate the always-on VAD while the TTS clip plays so the
                  // agent's own reply is never transcribed back into a
                  // phantom "You" message (which caused the auto-loop).
                  ttsActiveRef.current = true;
                  let usedBrowser = false;
                  synthesizeAndPlay(
                    ttsUri,
                    text,
                    voiceName,
                    settingsRef.current?.speakerDeviceId || undefined,
                    cfg?.ttsModel || undefined,
                  )
                    .catch((err) => {
                      console.error("[widget] TTS failed:", err);
                      usedBrowser = true;
                      // Fallback to browser speechSynthesis; it takes over
                      // ownership of the VAD gate via onend/onerror.
                      speakWithBrowser();
                    })
                    .finally(() => {
                      // Release only when we did NOT fall back to browser
                      // speech — the browser path owns the gate itself.
                      if (!usedBrowser) ttsActiveRef.current = false;
                    });
                }
                }
              }
              break;
            }
            case "session.frame":
              if (msg.jpeg) {
                setState((s) => ({ ...s, framePreview: `data:image/jpeg;base64,${msg.jpeg}` }));
              }
              break;
            case "approval":
              setState((s) => ({
                ...s,
                safety: {
                  sessionId: msg.sessionId,
                  requestId: msg.requestId,
                  action: msg.action ?? "approval required",
                  detail: msg.detail,
                  risk: msg.risk ?? "action",
                },
              }));
              break;
            case "providers":
              // Engine AI provider config (profiles + active profile).
              setEngineConfig(msg as EngineProviderConfig);
              break;
            case "provider.selected":
              pushEvent(`engine provider: active profile → ${msg.profileId}`);
              break;
            case "provider.updated":
              pushEvent(`engine provider: ${msg.profileId} updated`);
              break;
            case "error":
              pushEvent(`error: ${msg.message}`);
              break;
          }
        } catch {
          /* ignore malformed frames */
        }
      };
      ws.onclose = () => {
        clearKeepAlive();
        setState((s) => ({ ...s, connected: false, framePreview: null }));
        if (!disposed) retry = setTimeout(connect, 2000);
      };
      ws.onerror = () => ws.close();
    };

    connect();
    // Reconnect immediately when the widget window regains focus / becomes
    // visible — Windows throttles background timers and WebView2 can drop
    // idle sockets, which is the other half of the "dies after a few minutes"
    // symptom.
    const onWake = () => {
      if (disposed) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        if (retry) clearTimeout(retry);
        connect();
      }
    };
    const onVisibility = () => {
      if (!document.hidden) onWake();
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      clearKeepAlive();
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onVisibility);
      wsRef.current?.close();
    };
  }, [pushEvent]);

  // ── Load persisted provider config + settings from disk ─────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = await loadProviderConfig();
      if (cancelled) return;
      setSavedConfig(saved);
      // Catalogue merged with saved edits (custom baseUrl/models, removals).
      setProviders(buildProviderList(saved));
      if (saved) {
        // Restore the last-saved selection so the dialog reopens pre-filled.
        setWidgetSettings({
          providerId: saved.activeProvider || WIDGET_PROVIDERS[0]?.id || "ollama",
          llmModel: saved.llmModel,
          ttsModel: saved.ttsModel,
          sttModel: saved.sttModel,
          sttLanguage: saved.sttLanguage ?? "",
          singleModel: saved.singleModel,
          micSource: saved.micSource ?? "microphone",
          micDeviceId: saved.micDeviceId ?? "",
          speakerDeviceId: saved.speakerDeviceId ?? "",
          ttsVoice: saved.ttsVoice ?? "",
          ttsProvider: saved.ttsProvider ?? "",
          sttProvider: saved.sttProvider ?? "",
          ttsUri: saved.ttsUri ?? "",
          sttUri: saved.sttUri ?? "",
          visionProvider: saved.visionProvider ?? "",
          visionModel: saved.visionModel ?? "",
          orbGif: saved.orbGif ?? "",
          voiceCloneEnabled: saved.voiceCloneEnabled ?? false,
          voiceCloneName: saved.voiceCloneName ?? "",
          voiceCloneSample: saved.voiceCloneSample ?? "",
        });
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Keep the TTS voice ref in sync with the saved selection.
  useEffect(() => {
    ttsVoiceRef.current = widgetSettings?.ttsVoice ?? "";
  }, [widgetSettings?.ttsVoice]);

  // Keep the transcript submitter readable from the (long-lived) VAD loop.
  useEffect(() => {
    submitTranscriptRef.current = submitTranscript;
  }, [submitTranscript]);

  // Bumped to retry the always-on VAD after a mic-open failure, so the mic
  // recovers without a manual mute/unmute or widget restart.
  const [vadRetryTick, setVadRetryTick] = useState(0);

  // ── Always-on listening (mic ON by default) ─────────────────────────
  // The microphone is opened automatically as soon as settings load, and
  // stays open so the user can simply speak — no record button needed. VAD
  // watches the live level, cuts an utterance on silence, transcribes it and
  // feeds the text to submitTranscript (which shows it under the widget and
  // sends it to the engine). The single open stream also drives the mic
  // level graph, so the NightRider reflects the live mic even while idle.
  // Muting via the mic button stops it; unmuting restarts it.
  useEffect(() => {
    sttUriRef.current = sttUriResolved;
  }, [sttUriResolved]);

  useEffect(() => {
    if (micMuted || !widgetSettings) {
      if (vadRef.current) {
        vadRef.current.stop();
        vadRef.current = null;
      }
      vadStartedRef.current = false;
      return;
    }
    if (!sttUriResolved) {
      // No STT endpoint configured (custom URI or provider) — VAD cannot
      // transcribe, so don't open the mic against an empty URL.
      setSttStatus("STT not configured — set a provider or custom URL in Settings");
      return;
    }
    if (vadStartedRef.current) return; // already listening
    vadStartedRef.current = true;
    pushLog("audio", "[vad] starting always-on listening (mic on by default)…");
    try {
      vadRef.current = startVoiceActivity({
        // Read live at transcription time so provider/URL changes apply
        // without restarting the listening loop.
        sttUri: () => sttUriRef.current,
        // Route capture to the mic chosen in Settings — live hot-swap while
        // listening. Empty = system default.
        micDeviceId: () => settingsRef.current?.micDeviceId || null,
        // Audio source: "microphone" (person speaking), "system" (computer/
        // speaker loopback), or "both" (mixed). Read live so a Settings change
        // hot-swaps the capture without restarting the listening loop.
        micSource: () => settingsRef.current?.micSource || "microphone",
        // Pin the STT language + prime the model with a script sentence so
        // always-on listening doesn't auto-detect Urdu clips into Hindi
        // (or emit multilingual garbage). Read fresh at each transcription,
        // so a Settings change applies without restarting the loop.
        language: () => settingsRef.current?.sttLanguage || null,
        initialPrompt: () => sttPrimingPrompt(settingsRef.current?.sttLanguage) || null,
        // While the agent's reply is being spoken (TTS), suppress VAD so the
        // agent's own voice is never transcribed and looped back as a phantom
        // "You" message. This is the second half of the hallucination fix.
        isSuspended: () => ttsActiveRef.current,
        onStatus: (s) => setSttStatus(s),
        onLevel: (level) => setMicLevel(level),
        onTranscript: (text) => submitTranscriptRef.current(text),
        onResult: (r) => {
          const text = (r?.text ?? "").trim();
          pushLog("audio", text ? `[vad] → ${text}` : "[vad] (no speech detected)");
        },
        onError: (err) => {
          const msg =
            err && typeof err === "object" && "message" in err
              ? String((err as Error).message)
              : String(err);
          pushLog("error", `[vad] error: ${msg}`);
          setSttStatus(`Mic: ${msg}`);
          setTimeout(() => setSttStatus(null), 6000);
          // If the mic failed to open, the raf loop never started
          // (handle.running === false) and vadStartedRef stays true, so the
          // effect would never retry even after the user grants permission or
          // the device appears. Reset the flag and schedule a retry so the
          // mic recovers without a manual mute/unmute or widget restart.
          if (vadRef.current && !vadRef.current.running) {
            vadStartedRef.current = false;
            setTimeout(() => setVadRetryTick((t) => t + 1), 1500);
          }
        },
      });
      pushLog("audio", "[vad] listening");
    } catch (err) {
      vadStartedRef.current = false;
      const msg =
        err && typeof err === "object" && "message" in err
          ? String((err as Error).message)
          : String(err);
      pushLog("error", `[vad] failed to start: ${msg}`);
      setSttStatus(`Mic: ${msg}`);
      setTimeout(() => setSttStatus(null), 6000);
    }
  }, [micMuted, widgetSettings, sttUriResolved, pushLog, vadRetryTick]);

  // Release the mic on unmount.
  useEffect(() => {
    return () => {
      vadRef.current?.stop();
      vadRef.current = null;
      vadStartedRef.current = false;
    };
  }, []);

  // ── Live mic level (drives the NightRider graph) ────────────────────
  // The microphone is ONLY captured while recording: recordAndTranscribe
  // opens the single stream and feeds this level via its onLevel callback,
  // so the widget never opens a second concurrent mic capture just for the
  // meter. When idle the mic is released entirely — this is the "mic OFF by
  // default" behaviour. A gentle baseline keeps the self-driving NightRider
  // animated when idle instead of leaving the graph dead flat.
  useEffect(() => {
    if (micMuted) {
      setMicLevel(0);
      return;
    }
    if (!recording) {
      setMicLevel(0.12);
    }
    // While recording, micLevel is driven by recordAndTranscribe's onLevel.
  }, [micMuted, recording]);

  // ── Drag handling ───────────────────────────────────────────────────
  // Window-level pointermove/pointerup listeners instead of pointer
  // capture on the container: capture breaks after the first move when
  // React re-renders and the element shifts under the cursor, which is
  // why the widget used to drag only once.
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      draggedRef.current = true;
      e.preventDefault();
      const { w, h } = contentSize(closed, docked, expanded);
      let x = e.clientX - d.dx;
      let y = e.clientY - d.dy;
      if (docked) {
        // Docked: pinned to the top edge — slide horizontally only.
        y = MARGIN;
      }
      setPos(clampPos(x, y, w, h));
    };
    const onUp = () => { dragRef.current = null; };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [expanded, closed, docked]);

  /**
   * 📌 dock toggle: collapse the orb into a horizontal pill stuck to the top
   * screen edge; drag then slides it along that edge. Press again to release
   * it back into free-floating mode just below the edge.
   */
  const toggleDock = useCallback(() => {
    setDocked((prev) => {
      if (!prev) {
        setPos((p) => clampPos(p.x, MARGIN, DOCK_W, DOCK_H));
        return true;
      }
      setPos((p) => clampPos(p.x, MARGIN + DOCK_H + 10, ORB_SIZE + 24, ORB_SIZE + 120));
      return false;
    });
  }, []);

  const onDragStart = useCallback((e: React.PointerEvent) => {
    // Only left button; ignore clicks that originate on buttons/inputs.
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button") || target.closest("input")) return;
    // Transcript cards are text-selectable — don't hijack pointerdown there
    // so the user can drag-select words instead of moving the widget.
    if (target.closest("[data-fd-selectable]")) return;
    const p = posRef.current;
    draggedRef.current = false;
    dragRef.current = { dx: e.clientX - p.x, dy: e.clientY - p.y };
  }, []);

  // ── Session controls ─────────────────────────────────────────────────
  const decide = (approve: boolean) => {
    if (!state.safety) return;
    send({
      type: "session.approve",
      sessionId: state.safety.sessionId,
      requestId: state.safety.requestId,
      approved: approve,
    });
    pushEvent(`${approve ? "approved" : "denied"} ${state.safety.requestId}`);
    setState((s) => ({ ...s, safety: null }));
  };

  const startSession = () => {
    if (!goal.trim() || !state.activeDevice) return;
    // Resolve the selected provider so the engine hits the right endpoint/model.
    const providerId = widgetSettings?.providerId || providers[0]?.id || "ollama";
    const provider = providers.find((p) => p.id === providerId);
    const model = widgetSettings?.llmModel || provider?.models?.[0] || "auto";
    send({
      type: "session.start",
      deviceId: state.activeDevice,
      goal: goal.trim(),
      maxSteps: 15,
      provider: providerId,
      baseUrl: provider?.baseUrl || "",
      model,
    });
    pushEvent(`starting on ${state.activeDevice}: ${goal.trim()} [${providerId}/${model}]`);
  };

  const stopSession = () => {
    if (state.sessionId) send({ type: "session.stop", sessionId: state.sessionId });
  };

  // ── Closed state: tiny reopen dot with a lightning-blue aura ────────
  // The whole box is draggable (pointer handler on the container, click
  // only on the inner dot) so the dot can be grabbed and moved anywhere.
  if (closed) {
    return (
      <div
        onPointerDown={onDragStart}
        style={{
          position: "fixed", left: pos.x, top: pos.y, zIndex: 9999,
          width: DOT_BOX, height: DOT_BOX,
          display: "flex", alignItems: "center", justifyContent: "center",
          cursor: "grab", touchAction: "none", userSelect: "none",
        }}
      >
        {/* rotating lightning-blue aura ring */}
        <div
          style={{
            position: "absolute", inset: 0, borderRadius: "50%",
            background:
              "conic-gradient(from 0deg, #38bdf8, #0ea5e9, #7dd3fc, #60a5fa, #38bdf8)",
            animation: "fd-aura-spin 2.2s linear infinite",
            filter: "blur(1.5px)", opacity: 0.85,
            pointerEvents: "none",
          }}
        />
        {/* pulsing outer glow */}
        <div
          style={{
            position: "absolute", inset: 2, borderRadius: "50%",
            boxShadow: "0 0 16px 5px rgba(56,189,248,0.55)",
            animation: "fd-aura-pulse 1.6s ease-in-out infinite",
            pointerEvents: "none",
          }}
        />
        {/* the dot itself — click to reopen */}
        <div
          onClick={() => {
            if (draggedRef.current) { draggedRef.current = false; return; }
            setClosed(false);
          }}
          title="Open flyDive (drag to move)"
          style={{
            position: "relative",
            width: DOT_SIZE, height: DOT_SIZE, borderRadius: "50%",
            border: `2px solid ${state.connected ? "#34d399" : "#f87171"}`,
            background: "rgba(10,10,14,0.9)", cursor: "pointer",
            display: "flex", alignItems: "center", justifyContent: "center",
          }}
        >
          <span style={{ fontSize: 12, color: "#7dd3fc", pointerEvents: "none" }}>●</span>
        </div>
        <style>{`
          @keyframes fd-aura-spin { to { transform: rotate(360deg); } }
          @keyframes fd-aura-pulse {
            0%, 100% { opacity: 0.45; }
            50% { opacity: 1; }
          }
        `}</style>
      </div>
    );
  }

  // ── Settings dialog ─────────────────────────────────────────────────
  if (settingsOpen) {
    return (
      <SettingsDialog
        connected={state.connected}
        providers={providers}
        initialSettings={widgetSettings ?? undefined}
        engineConfig={engineConfig}
        onEngineProfileSelect={(profileId) => {
          const ws = wsRef.current;
          if (ws?.readyState !== WebSocket.OPEN) return;
          // Always attach the provider definition: the engine only uses it
          // when the profile id is unknown to it, creating the provider
          // dynamically so the Engine list matches the widget Provider list.
          const p = providers.find((x) => x.id === profileId);
          const model =
            (widgetSettings?.providerId === profileId ? widgetSettings.llmModel : "") ||
            p?.models?.[0] ||
            "default";
          const profile = p
            ? {
                id: p.id,
                label: p.label,
                mode: "remote-openai",
                baseUrl: p.baseUrl,
                model,
                autoStart: false,
              }
            : undefined;
          ws.send(JSON.stringify({ type: "provider.select", profileId, profile }));
        }}
        onEngineProviderUpdate={(config) => {
          const ws = wsRef.current;
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "provider.update", config }));
          }
        }}
        onLog={(message) => {
          // Mirror widget-side log lines (voice tests etc.) into the local
          // LogsDialog panel — categorized as audio so they land in the
          // Audio tab — and relay them to the engine so they also show up
          // in the engine log alongside the TTS/STT output.
          pushLog("audio", message);
          const ws = wsRef.current;
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "log", message }));
          }
        }}
        onClose={() => setSettingsOpen(false)}
        onProviderConfigSaved={() => {
          // Provider modal saved (edits/models/keys): reload so the dialog
          // list and session endpoint reflect the new config immediately.
          void (async () => {
            const saved = await loadProviderConfig();
            setSavedConfig(saved);
            setProviders(buildProviderList(saved));
            if (saved) {
              setWidgetSettings({
                providerId: saved.activeProvider || providers[0]?.id || "ollama",
                llmModel: saved.llmModel,
                ttsModel: saved.ttsModel,
                sttModel: saved.sttModel,
                sttLanguage: saved.sttLanguage ?? "",
                singleModel: saved.singleModel,
                micSource: saved.micSource ?? "microphone",
                micDeviceId: saved.micDeviceId ?? "",
                speakerDeviceId: saved.speakerDeviceId ?? "",
                ttsVoice: saved.ttsVoice ?? "",
                ttsProvider: saved.ttsProvider ?? "",
                sttProvider: saved.sttProvider ?? "",
                ttsUri: saved.ttsUri ?? "",
                sttUri: saved.sttUri ?? "",
                visionProvider: saved.visionProvider ?? "",
                visionModel: saved.visionModel ?? "",
                orbGif: saved.orbGif ?? "",
                voiceCloneEnabled: saved.voiceCloneEnabled ?? false,
                voiceCloneName: saved.voiceCloneName ?? "",
                voiceCloneSample: saved.voiceCloneSample ?? "",
              });
            }
          })();
        }}
        onSave={async (s) => {
          // Persist the selection so it survives dialog reopen and app restart.
          // Returns true only when the write actually succeeded — the dialog
          // stays open (showing an error) otherwise, so changes are never
          // silently lost. On success the settings are applied immediately and
          // the engine is re-synced in realtime when the provider/model changed.
          const prev = widgetSettings;
          try {
            // First save (nothing persisted yet): seed the providers list from
            // the live catalog so the active provider always exists in it —
            // an empty list would fail consistency validation and block the
            // save. Subsequent saves reuse the persisted config as the base.
            const base: ProviderConfig = savedConfig ?? {
              providers: providers.map((p) => ({
                id: p.id,
                label: p.label,
                baseUrl: p.baseUrl,
                models: p.models,
              })),
              activeProvider: s.providerId,
              singleModel: s.singleModel,
              llmModel: s.llmModel,
              ttsModel: s.ttsModel,
              sttModel: s.sttModel,
            };
            const next: ProviderConfig = {
              ...base,
              activeProvider: s.providerId,
              singleModel: s.singleModel,
              llmModel: s.llmModel,
              ttsModel: s.ttsModel,
              sttModel: s.sttModel,
              micSource: s.micSource,
              micDeviceId: s.micDeviceId,
              speakerDeviceId: s.speakerDeviceId,
              ttsVoice: s.ttsVoice,
              ttsProvider: s.ttsProvider,
              sttProvider: s.sttProvider,
              ttsUri: s.ttsUri,
              sttUri: s.sttUri,
              visionProvider: s.visionProvider,
              visionModel: s.visionModel,
              orbGif: s.orbGif ?? "",
              voiceCloneEnabled: s.voiceCloneEnabled ?? false,
              voiceCloneName: s.voiceCloneName ?? "",
              voiceCloneSample: s.voiceCloneSample ?? "",
            };
            const res = await saveProviderConfig(next);
            if (!res.ok) {
              pushLog("error", `settings save failed: ${res.error ?? "unknown error"}`);
              return false;
            }
            // Apply immediately (widget runtime reads this state) and keep the
            // cached copy in sync with what was actually written (sanitized).
            setWidgetSettings(s);
            setSavedConfig(res.config ?? next);
            pushLog("system", "settings saved");
            for (const note of res.repaired ?? []) {
              pushLog("system", `config repaired: ${note}`);
            }

            // Realtime engine pickup: if the active provider or model changed,
            // re-point the engine's active profile so the next request uses it
            // without a restart (same mechanism as the profile dropdown).
            const ws = wsRef.current;
            const providerChanged = prev?.providerId !== s.providerId;
            const modelChanged = prev?.llmModel !== s.llmModel;
            if (ws?.readyState === WebSocket.OPEN && (providerChanged || modelChanged)) {
              const p = providers.find((x) => x.id === s.providerId);
              ws.send(
                JSON.stringify({
                  type: "provider.select",
                  profileId: s.providerId,
                  profile: p
                    ? {
                        id: p.id,
                        label: p.label,
                        mode: "remote-openai",
                        baseUrl: p.baseUrl,
                        model: s.llmModel || p.models?.[0] || "default",
                        autoStart: false,
                      }
                    : undefined,
                }),
              );
              pushLog("system", `engine provider sync -> ${s.providerId} (${s.llmModel || "default"})`);
            }
            return true;
          } catch (err) {
            pushLog("error", `settings save error: ${err instanceof Error ? err.message : String(err)}`);
            return false;
          }
        }}
      />
    );
  }

  // ── Docked state: horizontal minimized pill stuck to the screen edge ─
  // Drag slides it along the edge (see drag handler); the X button (or a
  // click on the mini orb) releases it back to free-floating mode.
  if (docked) {
    return (
      <div
        onPointerDown={onDragStart}
        style={{
          position: "fixed", left: pos.x, top: pos.y, zIndex: alwaysOnTop ? 9999 : 1000,
          width: DOCK_W, height: DOCK_H,
          display: "flex", alignItems: "center", gap: 8,
          padding: "0 10px", borderRadius: 27,
          background: "rgba(12,12,18,0.92)",
          border: "1px solid rgba(56,189,248,0.35)",
          boxShadow: "0 2px 14px rgba(0,0,0,0.45), 0 0 10px rgba(56,189,248,0.18)",
          cursor: "grab", touchAction: "none", userSelect: "none",
          fontFamily: "system-ui, sans-serif", color: "#e8e8ec",
        }}
      >
        {/* mini orb — click to undock back to the full orb */}
        <div
          onClick={() => {
            if (draggedRef.current) { draggedRef.current = false; return; }
            toggleDock();
          }}
          title="Undock (free-floating orb)"
          style={{ cursor: "pointer", flexShrink: 0, display: "flex" }}
        >
          <SunflowerOrb
            size={34}
            active={state.connected}
            speaking={agentSpeaking || (recording && !micMuted && micLevel > 0.06)}
            spin={busy}
            orbGif={widgetSettings?.orbGif ?? ""}
          />
        </div>

        {/* status + label */}
        <div style={{ flex: 1, minWidth: 0, pointerEvents: "none" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <span
              style={{
                width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
                background: state.connected ? "#34d399" : "#f87171",
                boxShadow: state.connected ? "0 0 6px #34d39988" : "0 0 6px #f8717188",
              }}
            />
            <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.4 }}>flyDive</span>
          </div>
          <div style={{ fontSize: 9, opacity: 0.65, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {busy ? "working…" : state.connected ? "docked — drag along edge" : "engine offline"}
          </div>
        </div>

        {/* mic toggle */}
        <button
          onClick={() => setMicMuted((v) => !v)}
          title={micMuted ? "Unmute mic" : "Mute mic"}
          style={{
            width: 24, height: 24, borderRadius: "50%", flexShrink: 0,
            border: "1px solid rgba(255,255,255,0.18)",
            background: micMuted ? "rgba(248,113,113,0.25)" : "transparent",
            color: "#c8c8d0", cursor: "pointer", fontSize: 11, lineHeight: "22px", padding: 0,
          }}
        >
          {micMuted ? "🔇" : "🎤"}
        </button>

        {/* X — restore the full orb from the mini pill */}
        <button
          onClick={toggleDock}
          title="Restore full orb"
          style={{
            width: 24, height: 24, borderRadius: "50%", flexShrink: 0,
            border: "1px solid rgba(56,189,248,0.4)",
            background: "rgba(56,189,248,0.2)",
            color: "#7dd3fc", cursor: "pointer", fontSize: 12, lineHeight: "22px", padding: 0,
            transform: "rotate(25deg)",
          }}
        >
          ×
        </button>
      </div>
    );
  }

  return (
    <div
      style={{
        position: "fixed",
        left: pos.x,
        top: pos.y,
        zIndex: alwaysOnTop ? 9999 : 1000,
        width: expanded ? 300 : ORB_SIZE + 24,
        fontFamily: "system-ui, sans-serif",
        userSelect: "none",
        touchAction: "none",
      }}
      onPointerDown={onDragStart}
    >
      {/* ── Orb row: sunflower + status dot + close ─────────────────── */}
      <div style={{ position: "relative", width: ORB_SIZE + 24, height: ORB_SIZE + 24 }}>
        <div
          onClick={() => {
            // A drag that ended on the orb must not toggle expansion.
            if (draggedRef.current) { draggedRef.current = false; return; }
            setExpanded((v) => !v);
          }}
          title={expanded ? "Collapse" : "Expand controls"}
          style={{ cursor: "pointer", position: "absolute", left: 12, top: 12 }}
        >
          <SunflowerOrb size={ORB_SIZE} active={state.connected} speaking={agentSpeaking || (recording && !micMuted && micLevel > 0.06)} spin={busy} orbGif={widgetSettings?.orbGif ?? ""} />
        </div>

        {/* status dot — green connected / red offline. Clicking it opens the
            mini orb (docks the widget into its edge pill). */}
        <button
          onClick={() => {
            if (draggedRef.current) { draggedRef.current = false; return; }
            toggleDock();
          }}
          title={state.connected ? "Engine connected — click to open the mini orb" : "Engine offline — click to open the mini orb"}
          style={{
            position: "absolute", left: 14, top: 14,
            width: 12, height: 12, borderRadius: "50%",
            background: state.connected ? "#34d399" : "#f87171",
            border: "2px solid transparent",
            boxShadow: state.connected ? "0 0 8px #34d39988" : "0 0 8px #f8717188",
            cursor: "pointer", padding: 0, zIndex: 2,
          }}
        />

        {/* X — close (shrink to the reopen dot). The pin (📌) is a separate
            action: dock the orb to the screen edge as a mini pill. */}
        <button
          onClick={() => setClosed(true)}
          title="Close widget"
          style={{
            position: "absolute", right: 6, top: 6,
            width: 22, height: 22, borderRadius: "50%",
            border: "1px solid rgba(255,255,255,0.18)",
            background: "transparent", color: "#c8c8d0",
            cursor: "pointer", fontSize: 12, lineHeight: "20px", padding: 0,
            transform: "rotate(25deg)",
          }}
        >
          ×
        </button>

        {/* chat — transcript & conversation panel with text input */}
        <button
          onClick={() => setChatOpen((v) => !v)}
          title="Chat"
          style={{
            position: "absolute", right: 6, bottom: 86,
            width: 26, height: 26, borderRadius: "50%",
            border: "1px solid rgba(255,255,255,0.18)",
            background: chatOpen ? "rgba(99,102,241,0.35)" : "transparent",
            color: "#c8c8d0", cursor: "pointer", fontSize: 13, lineHeight: "24px", padding: 0,
          }}
        >
          💬
        </button>

        {/* logs — runtime log panel */}
        <button
          onClick={() => setLogsOpen((v) => !v)}
          title="Logs"
          style={{
            position: "absolute", right: 6, bottom: 56,
            width: 26, height: 26, borderRadius: "50%",
            border: "1px solid rgba(255,255,255,0.18)",
            background: logsOpen ? "rgba(99,102,241,0.35)" : "transparent",
            color: "#c8c8d0", cursor: "pointer", fontSize: 13, lineHeight: "24px", padding: 0,
          }}
        >
          📋
        </button>

        {/* gear — device menu */}
        <button
          onClick={() => setGearOpen((v) => !v)}
          title="Devices"
          style={{
            position: "absolute", right: 6, bottom: 26,
            width: 26, height: 26, borderRadius: "50%",
            border: "1px solid rgba(255,255,255,0.18)",
            background: gearOpen ? "rgba(99,102,241,0.35)" : "transparent",
            color: "#c8c8d0", cursor: "pointer", fontSize: 13, lineHeight: "24px", padding: 0,
          }}
        >
          ⚙
        </button>

        {/* pin — dock into a horizontal mini pill stuck to the screen edge */}
        <button
          onClick={toggleDock}
          title="Dock: minimize to a mini pill on the screen edge (drag to slide along it)"
          style={{
            position: "absolute", right: 6, top: 34,
            width: 22, height: 22, borderRadius: "50%",
            border: "1px solid rgba(56,189,248,0.4)",
            background: "rgba(56,189,248,0.15)",
            color: "#7dd3fc", cursor: "pointer", fontSize: 11, lineHeight: "20px", padding: 0,
          }}
        >
          📌
        </button>

        {/* settings — opens settings dialog */}
        <button
          onClick={() => setSettingsOpen(true)}
          title="Settings"
          style={{
            position: "absolute", left: 6, bottom: 26,
            width: 26, height: 26, borderRadius: "50%",
            border: "1px solid rgba(255,255,255,0.18)",
            background: "transparent",
            color: "#c8c8d0", cursor: "pointer", fontSize: 13, lineHeight: "24px", padding: 0,
          }}
        >
          ⚙
        </button>

        {/* record button — idle: small dot at the orb's bottom-right so the
            orb's center stays clickable for expand; recording: grows and
            centers over the orb (TestRight caught the idle dot stealing the
            orb-center click). */}
        <div
          style={{
            position: "absolute",
            ...(recording
              ? { left: "50%", top: "50%", transform: "translate(-50%, -50%)" }
              : { right: 2, bottom: 2 }),
            pointerEvents: "auto",
            transition: "all 0.25s ease",
          }}
        >
          <RecordStrip recording={recording} onToggle={handleRecordToggle} />
        </div>

        {gearOpen && (
          <GearMenu
            devices={state.devices}
            activeDevice={state.activeDevice}
            connected={state.connected}
            onPick={(id) => setState((s) => ({ ...s, activeDevice: id }))}
            onClose={() => setGearOpen(false)}
          />
        )}
      </div>

      {/* ── Mic + Speaker controls on ONE row under the orb ───────────────
          Mic icon (MicControl) and Speaker icon (SpeakerControl) side by side.
          Both toggle mute with visual feedback (green = active, red = muted). ── */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 4 }}>
        <MicControl enabled={!micMuted} onToggle={() => setMicMuted((v) => !v)} />
        <SpeakerControl enabled={!speakerMuted} onToggle={() => setSpeakerMuted((v) => !v)} />
        <NightRider level={micLevel} muted={micMuted} />
      </div>

      {/* ── STT status strip — always visible under the widget ──────────
          Shows recording/transcribing progress and any STT error, so the
          user never has to expand the panel to see what happened. */}
      {sttStatus && (
        <div
          style={{
            marginTop: 4, padding: "3px 8px", borderRadius: 8,
            background: sttStatus.startsWith("STT:")
              ? "rgba(239,68,68,0.15)"
              : "rgba(56,189,248,0.12)",
            border: `1px solid ${sttStatus.startsWith("STT:") ? "rgba(239,68,68,0.4)" : "rgba(56,189,248,0.3)"}`,
            color: sttStatus.startsWith("STT:") ? "#fca5a5" : "#7dd3fc",
            fontSize: 10, textAlign: "center", lineHeight: 1.4,
            maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          }}
          title={sttStatus}
        >
          {sttStatus}
        </div>
      )}

      {/* ── Agent reply transcript — white card under the widget while TTS
          speaks. Elastic width (grows with content up to TRANSCRIPT_MAX_W),
          left-aligned, centered on the orb but clamped fully on screen.
          Clicking the card copies it; Copy / Share buttons sit below. ── */}
      {agentReply && (
        <div
          style={{
            marginTop: 6, padding: "10px 14px", borderRadius: 10,
            background: "#ffffff",
            border: "1px solid #9ca3af",
            color: "#111827",
            fontSize: 13, textAlign: "left", lineHeight: 1.5,
            maxWidth: TRANSCRIPT_MAX_W,
            width: "fit-content",
            marginLeft: transcriptOffsetX(pos.x, TRANSCRIPT_MAX_W),
            whiteSpace: "pre-wrap", wordBreak: "break-word",
            maxHeight: 140, overflowY: "auto",
            cursor: "text",
            userSelect: "text", WebkitUserSelect: "text",
          }}
          data-fd-selectable="1"
          title={agentReply}
          onClick={() => {
            // Plain click copies; a drag-selection must not trigger a copy
            // (the user is selecting text to Ctrl+C / copy manually).
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed) return;
            copyTranscript(agentReply);
          }}
        >
          <span style={{ fontWeight: 600, color: "#374151" }}>Agent: </span>
          {agentReply}
        </div>
      )}

      {/* ── User transcript — the recognized words, same white card style,
          elastic width and left-aligned so both sides of the conversation
          read as one continuous thread. Clicking the card copies it. ── */}
      {userTranscript && (
        <div
          style={{
            marginTop: 6, padding: "10px 14px", borderRadius: 10,
            background: "#ffffff",
            border: "1px solid #9ca3af",
            color: "#111827",
            fontSize: 13, textAlign: "left", lineHeight: 1.5,
            maxWidth: TRANSCRIPT_MAX_W,
            width: "fit-content",
            marginLeft: transcriptOffsetX(pos.x, TRANSCRIPT_MAX_W),
            whiteSpace: "pre-wrap", wordBreak: "break-word",
            maxHeight: 140, overflowY: "auto",
            cursor: "pointer",
          }}
          title={userTranscript}
          onClick={() => copyTranscript(userTranscript)}
        >
          <span style={{ fontWeight: 600, color: "#374151" }}>You: </span>
          {userTranscript}
        </div>
      )}

      {/* ── Copy / Share buttons for the visible transcript cards ──────── */}
      {(agentReply || userTranscript) && (
        <div
          style={{
            marginTop: 6,
            marginLeft: transcriptOffsetX(pos.x, TRANSCRIPT_MAX_W),
            maxWidth: TRANSCRIPT_MAX_W,
            display: "flex", gap: 6, justifyContent: "flex-start",
          }}
        >
          <button
            onClick={() => copyTranscript([userTranscript && `You: ${userTranscript}`, agentReply && `Agent: ${agentReply}`].filter(Boolean).join("\n"))}
            style={{
              padding: "5px 10px", borderRadius: 8, border: "none",
              background: copiedNote ? "#34d399" : "#2563eb", color: "#ffffff",
              fontSize: 11, fontWeight: 600, cursor: "pointer",
            }}
            title="Copy the transcript to the clipboard"
          >
            {copiedNote ? "Copied!" : "Copy"}
          </button>
          <button
            onClick={() => shareTranscript([userTranscript && `You: ${userTranscript}`, agentReply && `Agent: ${agentReply}`].filter(Boolean).join("\n"))}
            style={{
              padding: "5px 10px", borderRadius: 8, border: "none",
              background: "#374151", color: "#ffffff",
              fontSize: 11, fontWeight: 600, cursor: "pointer",
            }}
            title="Share the transcript"
          >
            Share
          </button>
          {shareNote && (
            <span style={{ fontSize: 10, color: "#9ca3af", alignSelf: "center" }}>{shareNote}</span>
          )}
          {/* X — quickly dismiss the transcript cards. */}
          <button
            onClick={closeTranscript}
            style={{
              marginLeft: "auto",
              width: 22, height: 22, borderRadius: "50%",
              border: "1px solid #6b7280", background: "transparent",
              color: "#d1d5db", fontSize: 12, lineHeight: "20px",
              cursor: "pointer", padding: 0,
            }}
            title="Close transcript"
          >
            ✕
          </button>
        </div>
      )}

      {/* ── Expanded body ────────────────────────────────────────────── */}
      {expanded && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            marginTop: 8, borderRadius: 16, background: "#000000",
            border: "1px solid rgba(255,255,255,0.12)", padding: 12, color: "#e8e8ec",
            width: 300, cursor: "default",
          }}
        >
          <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            <input
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && startSession()}
              placeholder="Goal, e.g. open Notepad and type hello"
              style={{
                flex: 1, background: "transparent", color: "#e8e8ec", border: "1px solid #3a3a44",
                borderRadius: 8, padding: "6px 10px", fontSize: 12, outline: "none", minWidth: 0,
              }}
            />
            <button onClick={startSession} style={btnStyle("#6366f1")}>Start</button>
            <button onClick={stopSession} disabled={!state.sessionId} style={btnStyle("#26262e", "#a5b4fc")}>
              Stop
            </button>
          </div>

          {state.framePreview && (
            <img
              src={state.framePreview}
              alt="screen preview"
              style={{ width: "100%", borderRadius: 8, display: "block" }}
            />
          )}

          <div
            style={{
              marginTop: 10, fontFamily: "ui-monospace, monospace", fontSize: 11,
              maxHeight: 120, overflow: "auto", whiteSpace: "pre-wrap", opacity: 0.85,
              userSelect: "text", cursor: "text",
            }}
          >
            {state.events.length === 0 ? "waiting for engine…" : state.events.join("\n")}
          </div>

          {/* live mic level readout (signal bar) */}
          <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: 10, color: micMuted ? "#6b6b75" : "#34d399" }}>
              {micMuted ? "mic muted" : "mic live"}
            </span>
            <div style={{ flex: 1, height: 4, borderRadius: 2, background: "#26262e", overflow: "hidden" }}>
              <div
                style={{
                  width: `${Math.min(100, micLevel * 400)}%`, height: "100%",
                  background: micMuted ? "#4b4b57" : "#34d399", transition: "width 0.08s",
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* ── Safety approval card ─────────────────────────────────────── */}
      {state.safety && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            marginTop: 8, width: 300, borderRadius: 16,
            background: "transparent", border: "1px solid #f8717166",
            padding: 14, color: "#fecaca", display: "flex", flexDirection: "column", gap: 8,
            cursor: "default",
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 700, color: "#f87171", textTransform: "uppercase" }}>
            Safety gate — {state.safety.risk}
          </div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{state.safety.action}</div>
          <div style={{ fontSize: 11, opacity: 0.85, maxHeight: 60, overflow: "auto" }}>
            {state.safety.detail ?? `request ${state.safety.requestId}`}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => decide(true)} style={btnStyle("#34d399", "#06281c")}>Approve</button>
            <button onClick={() => decide(false)} style={btnStyle("#f87171", "#2a0808")}>Deny</button>
          </div>
        </div>
      )}

      {/* ── Runtime log panel ────────────────────────────────────────── */}
      <LogsDialog
        logs={logs}
        open={logsOpen}
        onClose={() => setLogsOpen(false)}
        onClear={() => setLogs([])}
      />

      {/* ── Chat mode: transcript + conversation with text input ───────
          Opened to the RIGHT of the widget — the left edge sits flush against
          the widget's right edge (CHAT_GAP). The panel is position:fixed and
          positions itself in VIEWPORT coordinates, so the initial left/top are
          computed from the widget's actual box (pos + contentSize) — NOT 0,0,
          which would render it at the screen corner and outside the native
          hit area (making it un-grabbable and un-copyable). stopPropagation
          keeps chat interactions from starting a widget drag. */}
      {chatOpen && (() => {
        const cw = contentSize(closed, docked, expanded);
        const initLeft = pos.x + cw.w + CHAT_GAP;
        const initTop = pos.y;
        return (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{ position: "absolute", left: initLeft, top: initTop, zIndex: 2, width: CHAT_W, height: CHAT_H }}
        >
          <ChatPanel
            messages={chatMessages}
            width={CHAT_W}
            height={CHAT_H}
            left={initLeft}
            top={initTop}
            busy={busy}
            onPosChange={setChatPos}
            onSend={(text) => {
              // Typed chat lines go through the same path as voice
              // transcripts — submitTranscript mirrors them into the chat
              // log and sends them to the agent as the session goal or an
              // injected follow-up. No extra pushChatMessage here: that
              // would duplicate the user line.
              submitTranscript(text);
            }}
            onClose={() => setChatOpen(false)}
          />
        </div>
        );
      })()}
    </div>
  );
}

function btnStyle(background: string, color = "#111"): React.CSSProperties {
  return {
    padding: "8px 12px", borderRadius: 10, border: "none", cursor: "pointer",
    background, color, fontWeight: 700, fontSize: 12, flexShrink: 0,
  };
}