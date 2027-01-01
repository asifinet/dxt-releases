/**
 * MicControl — the widget's microphone toggle.
 *
 * Compact circle with a mic icon; when muted the icon becomes a crossed-out
 * mic and the circle turns red. Press again to unmute.
 */
interface Props {
  enabled: boolean;
  onToggle: () => void;
}

export default function MicControl({ enabled, onToggle }: Props) {
  return (
    <button
      onClick={onToggle}
      title={enabled ? "Mute microphone" : "Unmute microphone"}
      style={{
        width: 26,
        height: 26,
        borderRadius: "50%",
        border: `1px solid ${enabled ? "rgba(52,211,153,0.5)" : "rgba(239,68,68,0.6)"}`,
        background: enabled ? "rgba(16,185,129,0.15)" : "rgba(239,68,68,0.15)",
        color: enabled ? "#34d399" : "#ef4444",
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 0,
        flexShrink: 0,
        transition: "all 0.15s ease",
      }}
    >
      {enabled ? (
        // plain mic
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
          <path d="M19 10v1a7 7 0 0 1-14 0v-1" />
          <line x1="12" y1="19" x2="12" y2="22" />
        </svg>
      ) : (
        // mic with slash (muted)
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="2" y1="2" x2="22" y2="22" />
          <path d="M18.5 10v1a6.5 6.5 0 0 1-11.1 4.6" />
          <path d="M8.5 10V5a3.5 3.5 0 0 1 6.8-1.2" />
          <path d="M5 10v1a7 7 0 0 0 12 4.9" />
          <line x1="12" y1="19" x2="12" y2="22" />
        </svg>
      )}
    </button>
  );
}