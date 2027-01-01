/**
 * LogsDialog — shows the widget's runtime log lines in a scrollable panel,
 * grouped into three tabs: All / Agent / Audio. Rendered as an overlay above
 * the sunflower orb so the user can inspect what the widget is doing without
 * expanding the main panel.
 *
 * - Draggable: grab the header to move the dialog anywhere on screen.
 * - Light theme: follows the shared widget theme (forced light per user request).
 * - Copyable: log text is marked .fd-selectable so the mouse can select & copy it.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useWidgetTheme } from "../widgetTheme";

export type LogCategory = "agent" | "audio" | "system" | "error";

export interface LogEntry {
  id: number;
  ts: number;
  cat: LogCategory;
  line: string;
}

interface Props {
  logs: LogEntry[];
  open: boolean;
  onClose: () => void;
  onClear: () => void;
}

type Tab = "all" | "agent" | "audio";

const TAB_LABEL: Record<Tab, string> = {
  all: "All",
  agent: "Agent",
  audio: "Audio",
};

const DIALOG_W = 520;
const DIALOG_MARGIN = 12;

function fmtTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** Clamp a top-left position so the dialog stays fully on screen. */
function clampToViewport(x: number, y: number, w: number, h: number) {
  const maxX = Math.max(DIALOG_MARGIN, window.innerWidth - w - DIALOG_MARGIN);
  const maxY = Math.max(DIALOG_MARGIN, window.innerHeight - h - DIALOG_MARGIN);
  return {
    x: Math.min(Math.max(DIALOG_MARGIN, x), maxX),
    y: Math.min(Math.max(DIALOG_MARGIN, y), maxY),
  };
}

export default function LogsDialog({ logs, open, onClose, onClear }: Props) {
  const theme = useWidgetTheme();
  const [tab, setTab] = useState<Tab>("all");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  // ── Draggable position (null = centered by flexbox) ──────────────────
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const draggedRef = useRef(false);
  const suppressCloseRef = useRef(false);

  const filtered = useMemo(() => {
    if (tab === "all") return logs;
    return logs.filter((l) => (tab === "agent" ? l.cat === "agent" : l.cat === "audio"));
  }, [logs, tab]);

  // Auto-scroll to the newest line when logs grow.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [filtered.length, open]);

  // ── Drag handling ───────────────────────────────────────────────────
  // Window-level pointermove/pointerup listeners (same robust pattern as the
  // main widget drag): pointer capture on the header breaks after the first
  // move when React re-renders the dialog under the cursor.
  useEffect(() => {
    if (!open) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      draggedRef.current = true;
      e.preventDefault();
      const rect = cardRef.current?.getBoundingClientRect();
      const w = rect?.width ?? DIALOG_W;
      const h = rect?.height ?? 320;
      setPos(clampToViewport(e.clientX - d.dx, e.clientY - d.dy, w, h));
    };
    const onUp = () => {
      if (dragRef.current) {
        dragRef.current = null;
        // A click fires right after pointerup; swallow it so dragging the
        // header (or releasing over the dim overlay) never closes the dialog.
        if (draggedRef.current) {
          suppressCloseRef.current = true;
          window.setTimeout(() => { suppressCloseRef.current = false; }, 0);
        }
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [open]);

  const onHeaderPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button")) return; // let Clear / X work normally
    const rect = cardRef.current?.getBoundingClientRect();
    if (!rect) return;
    draggedRef.current = false;
    dragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
  };

  const onOverlayClick = () => {
    if (suppressCloseRef.current) return;
    onClose();
  };

  if (!open) return null;

  // Category colors tuned for the light theme (readable on white).
  const catColor = (cat: LogCategory): string => {
    if (cat === "error") return theme.err;
    if (cat === "audio") return "#0369a1"; // sky-700
    if (cat === "agent") return "#15803d"; // green-700
    return theme.text;
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: theme.dark ? "rgba(0,0,0,0.55)" : "rgba(0,0,0,0.35)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 9999,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onOverlayClick}
    >
      <div
        ref={cardRef}
        style={{
          width: DIALOG_W,
          maxWidth: "92vw",
          maxHeight: "70vh",
          background: theme.cardBg,
          border: `1px solid ${theme.cardBorder}`,
          borderRadius: 12,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
          color: theme.text,
          boxShadow: theme.dark
            ? "0 12px 40px rgba(0,0,0,0.5)"
            : "0 12px 40px rgba(0,0,0,0.18)",
          // When dragged, position absolutely instead of flex-centering.
          ...(pos ? { position: "absolute", left: pos.x, top: pos.y } : {}),
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header — drag handle */}
        <div
          onPointerDown={onHeaderPointerDown}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "10px 14px",
            borderBottom: `1px solid ${theme.cardBorder}`,
            cursor: dragRef.current ? "grabbing" : "grab",
            userSelect: "none",
            background: theme.chipBg,
          }}
          title="Drag to move"
        >
          <div style={{ fontWeight: 600, fontSize: 13, letterSpacing: 0.3 }}>
            flyDive Logs
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              onClick={onClear}
              style={{
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 6,
                padding: "4px 10px",
                fontSize: 11,
                cursor: "pointer",
              }}
              title="Clear all logs"
            >
              Clear
            </button>
            <button
              onClick={onClose}
              style={{
                background: theme.inputBg,
                color: theme.text,
                border: `1px solid ${theme.inputBorder}`,
                borderRadius: 6,
                padding: "4px 10px",
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              X
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div style={{ display: "flex", gap: 4, padding: "8px 14px 0" }}>
          {(Object.keys(TAB_LABEL) as Tab[]).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              style={{
                border: "none",
                borderBottom: `1px solid ${tab === t ? theme.accent : "transparent"}`,
                borderRadius: "6px 6px 0 0",
                padding: "5px 12px",
                fontSize: 11.5,
                cursor: "pointer",
                background: tab === t ? theme.chipBg : "transparent",
                color: tab === t ? theme.text : theme.textDim,
              }}
            >
              {TAB_LABEL[t]}
              <span style={{ marginLeft: 6, opacity: 0.6, fontSize: 10 }}>
                {t === "all" ? logs.length : logs.filter((l) => (t === "agent" ? l.cat === "agent" : l.cat === "audio")).length}
              </span>
            </button>
          ))}
        </div>

        {/* Body — selectable/copyable log text */}
        <div
          ref={scrollRef}
          className="fd-selectable"
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "8px 14px 12px",
            fontFamily: "ui-monospace, 'Cascadia Code', Consolas, monospace",
            fontSize: 11.5,
            lineHeight: 1.55,
            userSelect: "text",
            WebkitUserSelect: "text",
            cursor: "text",
          }}
        >
          {filtered.length === 0 ? (
            <div style={{ color: theme.textDim, padding: "20px 0", textAlign: "center" }}>
              No log entries yet.
            </div>
          ) : (
            filtered.map((l) => (
              <div key={l.id} style={{ display: "flex", gap: 8, padding: "1px 0" }}>
                <span style={{ color: theme.textDim, flexShrink: 0 }}>{fmtTime(l.ts)}</span>
                <span
                  style={{
                    color: catColor(l.cat),
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {l.line}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}