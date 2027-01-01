/**
 * flyDive widget — ChatPanel.
 *
 * The chat-like view of the conversation: every user transcript, agent reply,
 * and engine event rendered as chat bubbles in a fixed-size floating panel.
 *
 * Placement: the parent (App) computes `left`/`top` and passes them in; the
 * panel prefers the right side of the screen, then below the widget, then
 * left — App does the space math so this component stays dumb.
 *
 * Theme: `dark` prop switches between the light (default) and dark palettes.
 *
 * Footer: text input + Send button (disabled when the input is empty), plus
 * a Copy button (copies the whole transcript to the clipboard) and a Share
 * button (native share sheet via navigator.share, clipboard fallback).
 * Enter sends; Shift+Enter inserts a newline.
 */

import { useEffect, useMemo, useRef, useState } from "react";

export interface ChatMessage {
  id: number;
  role: "user" | "agent" | "system";
  text: string;
  ts: number;
}

export interface ChatTheme {
  bg: string;
  border: string;
  text: string;
  subText: string;
  inputBg: string;
  inputBorder: string;
  userBubble: string;
  userBubbleText: string;
  agentBubble: string;
  agentBubbleText: string;
  systemText: string;
  btn: string;
  btnText: string;
  btnDisabled: string;
  btnDisabledText: string;
}

export const CHAT_THEME_LIGHT: ChatTheme = {
  bg: "#ffffff",
  border: "#9ca3af",
  text: "#111827",
  subText: "#6b7280",
  inputBg: "#f3f4f6",
  inputBorder: "#d1d5db",
  userBubble: "#2563eb",
  userBubbleText: "#ffffff",
  agentBubble: "#f3f4f6",
  agentBubbleText: "#111827",
  systemText: "#6b7280",
  btn: "#2563eb",
  btnText: "#ffffff",
  btnDisabled: "#e5e7eb",
  btnDisabledText: "#9ca3af",
};

export const CHAT_THEME_DARK: ChatTheme = {
  bg: "#111827",
  border: "#374151",
  text: "#e8e8ec",
  subText: "#9ca3af",
  inputBg: "#1f2937",
  inputBorder: "#374151",
  userBubble: "#2563eb",
  userBubbleText: "#ffffff",
  agentBubble: "#1f2937",
  agentBubbleText: "#e8e8ec",
  systemText: "#9ca3af",
  btn: "#2563eb",
  btnText: "#ffffff",
  btnDisabled: "#1f2937",
  btnDisabledText: "#4b5563",
};

export interface ChatPanelProps {
  messages: ChatMessage[];
  /** Light palette is the default; set `dark` for the dark theme. */
  dark?: boolean;
  /** Fixed panel size (px). */
  width: number;
  height: number;
  left: number;
  top: number;
  /** Send a typed chat line / command to the agent. */
  onSend: (text: string) => void;
  onClose: () => void;
  /** Busy state (session running or agent speaking) — shown in the header. */
  busy?: boolean;
  /**
   * Called whenever the panel is dragged to a new position (viewport px).
   * The parent (App) uses this to keep the native click-through hit area
   * covering the panel's ACTUAL position — otherwise dragging the panel out
   * of the computed box makes the window click-through over it and it can no
   * longer be grabbed, moved, or have its text selected/copied.
   */
  onPosChange?: (pos: { x: number; y: number }) => void;
}

/** Fixed chat panel size — deliberately not resizable, per spec. */
export const CHAT_W = 340;
export const CHAT_H = 440;

export default function ChatPanel({
  messages,
  dark,
  width,
  height,
  left,
  top,
  onSend,
  onClose,
  busy,
  onPosChange,
}: ChatPanelProps) {
  const t = dark ? CHAT_THEME_DARK : CHAT_THEME_LIGHT;
  const [input, setInput] = useState("");
  const [copied, setCopied] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  // ── Draggable position (null = use the parent-provided left/top) ─────
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const draggedRef = useRef(false);
  // Latest onPosChange, readable from the window-listener effect without
  // re-subscribing (the effect only depends on width/height).
  const onPosChangeRef = useRef(onPosChange);
  useEffect(() => { onPosChangeRef.current = onPosChange; }, [onPosChange]);

  // ── Drag handling (same robust window-listener pattern as LogsDialog):
  // pointer capture on the header breaks after the first move when React
  // re-renders the panel under the cursor. ──────────────────────────────
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      draggedRef.current = true;
      e.preventDefault();
      const rect = cardRef.current?.getBoundingClientRect();
      const w = rect?.width ?? width;
      const h = rect?.height ?? height;
      const x = Math.min(Math.max(0, e.clientX - d.dx), window.innerWidth - w);
      const y = Math.min(Math.max(0, e.clientY - d.dy), window.innerHeight - h);
      setPos({ x, y });
      // Tell the parent where the panel actually is so the native hit area
      // follows it (keeps the window interactive over the panel while it is
      // dragged — otherwise the poller flips it click-through and the drag
      // dies the moment the panel leaves the previously computed box).
      onPosChangeRef.current?.({ x, y });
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
  }, [width, height]);

  const onHeaderPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button")) return; // let the X button work normally
    const rect = cardRef.current?.getBoundingClientRect();
    if (!rect) return;
    draggedRef.current = false;
    dragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
  };

  // Auto-scroll to the newest message.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // Focus the input when the panel opens so the user can type right away.
  useEffect(() => { inputRef.current?.focus(); }, []);

  const canSend = input.trim().length > 0;

  const plainTranscript = useMemo(
    () =>
      messages
        .map((m) => {
          const who = m.role === "user" ? "You" : m.role === "agent" ? "Agent" : "flyDive";
          return `${who}: ${m.text}`;
        })
        .join("\n"),
    [messages],
  );

  const handleSend = () => {
    const text = input.trim();
    if (!text) return;
    onSend(text);
    setInput("");
    inputRef.current?.focus();
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(plainTranscript);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setShareNote("copy failed");
      setTimeout(() => setShareNote(null), 2000);
    }
  };

  const handleShare = async () => {
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
    if (typeof nav.share === "function") {
      try {
        await nav.share({ title: "flyDive chat", text: plainTranscript });
        return;
      } catch {
        // User dismissed or share failed — fall through to clipboard.
      }
    }
    try {
      await navigator.clipboard.writeText(plainTranscript);
      setShareNote("copied to clipboard");
    } catch {
      setShareNote("share unavailable");
    }
    setTimeout(() => setShareNote(null), 2000);
  };

  const smallBtn = (active: boolean): React.CSSProperties => ({
    padding: "5px 10px",
    borderRadius: 8,
    border: "none",
    cursor: "pointer",
    background: active ? t.btn : t.inputBg,
    color: active ? t.btnText : t.subText,
    fontSize: 11,
    fontWeight: 600,
    flexShrink: 0,
  });

  return (
    <div
      ref={cardRef}
      onPointerDown={(e) => {
        e.stopPropagation();
        // Take focus for this window so keyboard input goes to the chat —
        // but NOT when the press lands inside the transcript: focusing the
        // input mid-press cancels the browser's drag-select in Blink/WebKit,
        // which is exactly why chat text could not be selected/copied.
        if (!(e.target as HTMLElement).closest("[data-fd-selectable]")) {
          inputRef.current?.focus();
        }
      }}
      style={{
        position: "fixed",
        ...(pos ? { left: pos.x, top: pos.y } : { left, top }),
        width,
        height,
        zIndex: 10000,
        display: "flex",
        flexDirection: "column",
        background: t.bg,
        border: `1px solid ${t.border}`,
        borderRadius: 14,
        boxShadow: "0 8px 30px rgba(0,0,0,0.35)",
        fontFamily: "system-ui, sans-serif",
        color: t.text,
        overflow: "hidden",
        // The widget root sets userSelect:none / touchAction:none; the chat
        // must override both so transcripts can be selected and copied.
        userSelect: "text",
        touchAction: "auto",
      }}
    >
      {/* ── Header — drag handle ─────────────────────────────────────── */}
      <div
        onPointerDown={onHeaderPointerDown}
        style={{
          display: "flex", alignItems: "center", gap: 6,
          padding: "8px 10px", borderBottom: `1px solid ${t.border}`, flexShrink: 0,
          cursor: dragRef.current ? "grabbing" : "grab",
          userSelect: "none",
        }}
        title="Drag to move"
      >
        <span style={{ fontSize: 12, fontWeight: 700 }}>flyDive chat</span>
        <span
          style={{
            width: 7, height: 7, borderRadius: "50%",
            background: busy ? "#f59e0b" : "#34d399",
            boxShadow: busy ? "0 0 6px #f59e0b88" : "0 0 6px #34d39988",
          }}
          title={busy ? "agent busy" : "idle"}
        />
        <span style={{ flex: 1 }} />
        {shareNote && (
          <span style={{ fontSize: 10, color: t.subText }}>{shareNote}</span>
        )}
        <button
          onClick={onClose}
          title="Close chat"
          style={{
            width: 22, height: 22, borderRadius: "50%", padding: 0,
            border: `1px solid ${t.border}`, background: "transparent",
            color: t.subText, cursor: "pointer", fontSize: 12, lineHeight: "20px",
          }}
        >
          ×
        </button>
      </div>

      {/* ── Message list (scrollable) ──────────────────────────────── */}
      <div
        ref={listRef}
        data-fd-selectable="1"
        style={{
          flex: 1, overflowY: "auto", padding: "10px 10px 4px",
          display: "flex", flexDirection: "column", gap: 6,
          // Force text selection through the whole scroll area — the widget
          // root sets userSelect:none, and flex/overflow can swallow the
          // inherited value. Every bubble below re-declares it too.
          userSelect: "text",
          WebkitUserSelect: "text",
          cursor: "text",
        }}
      >
        {messages.length === 0 ? (
          <div style={{ margin: "auto", fontSize: 11, color: t.subText, textAlign: "center", padding: 12 }}>
            No messages yet — talk to the widget or type a command below.
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              style={{
                alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                maxWidth: "88%",
                padding: m.role === "system" ? "2px 6px" : "7px 10px",
                borderRadius: m.role === "system" ? 6 : 12,
                background:
                  m.role === "user" ? t.userBubble
                  : m.role === "agent" ? t.agentBubble
                  : "transparent",
                color:
                  m.role === "user" ? t.userBubbleText
                  : m.role === "agent" ? t.agentBubbleText
                  : t.systemText,
                fontSize: m.role === "system" ? 10 : 12,
                fontStyle: m.role === "system" ? "italic" : "normal",
                whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.45,
                // Re-declare selection on every bubble so drag-select works
                // even if an ancestor resets userSelect.
                userSelect: "text",
                WebkitUserSelect: "text",
              }}
            >
              {m.role === "agent" && (
                <span style={{ display: "block", fontSize: 9, fontWeight: 700, color: t.subText, marginBottom: 2 }}>
                  Agent
                </span>
              )}
              {m.text}
            </div>
          ))
        )}
      </div>

      {/* ── Footer: copy / share + input + send ────────────────────── */}
      <div
        style={{
          padding: "6px 8px 8px", borderTop: `1px solid ${t.border}`, flexShrink: 0,
          display: "flex", flexDirection: "column", gap: 6,
        }}
      >
        <div style={{ display: "flex", gap: 6 }}>
          <button onClick={handleCopy} style={smallBtn(false)} title="Copy the whole transcript">
            {copied ? "Copied!" : "Copy"}
          </button>
          <button onClick={handleShare} style={smallBtn(false)} title="Share the transcript">
            Share
          </button>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Chat or command to the agent…"
            style={{
              flex: 1, minWidth: 0,
              background: t.inputBg, color: t.text,
              border: `1px solid ${t.inputBorder}`, borderRadius: 8,
              padding: "6px 10px", fontSize: 12, outline: "none",
            }}
          />
          <button
            onClick={handleSend}
            disabled={!canSend}
            title={canSend ? "Send" : "Type something first"}
            style={{
              ...smallBtn(canSend),
              cursor: canSend ? "pointer" : "not-allowed",
              background: canSend ? t.btn : t.btnDisabled,
              color: canSend ? t.btnText : t.btnDisabledText,
            }}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}