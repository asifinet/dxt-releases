/**
 * RecordStrip — the widget's recording control.
 *
 * When idle it is a small red circle. While recording it grows into a large
 * pulsing red button that covers the orb, and pressing it again stops the
 * recording.
 */
interface Props {
  recording: boolean;
  onToggle: () => void;
}

export default function RecordStrip({ recording, onToggle }: Props) {
  return (
    <>
      {/* Keyframes live OUTSIDE the button: <style> is flow content and a
          <button> only allows phrasing content. Nesting it here polluted the
          button's accessible text with raw CSS (caught by TestRight inspect). */}
      <style>{`
        @keyframes fd-rec-pulse {
          0%, 100% { box-shadow: 0 0 0 0 rgba(239,68,68,0.45); }
          50% { box-shadow: 0 0 0 10px rgba(239,68,68,0); }
        }
      `}</style>
      <button
      onClick={onToggle}
      title={recording ? "Stop recording" : "Start recording"}
      style={{
        width: recording ? 64 : 30,
        height: recording ? 64 : 30,
        borderRadius: "50%",
        border: `2px solid ${recording ? "#ef4444" : "rgba(239,68,68,0.55)"}`,
        background: recording
          ? "radial-gradient(circle, rgba(239,68,68,0.35) 0%, rgba(127,29,29,0.25) 100%)"
          : "rgba(239,68,68,0.12)",
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 0,
        flexShrink: 0,
        transition: "width 0.25s ease, height 0.25s ease, background 0.25s ease",
        animation: recording ? "fd-rec-pulse 1.2s ease-in-out infinite" : "none",
      }}
    >
      {/* SVGs are pointer-events:none so the BUTTON always receives the click
          (TestRight: the inner <circle> intercepted pointer events on the orb). */}
      {recording ? (
        // stop square
        <svg width="22" height="22" viewBox="0 0 24 24" fill="#ef4444" style={{ pointerEvents: "none" }}>
          <rect x="6" y="6" width="12" height="12" rx="2" />
        </svg>
      ) : (
        // record dot
        <svg width="14" height="14" viewBox="0 0 24 24" fill="#ef4444" style={{ pointerEvents: "none" }}>
          <circle cx="12" cy="12" r="7" />
        </svg>
      )}
    </button>
    </>
  );
}