/**
 * SpeakerControl — the widget's speaker/sound toggle.
 *
 * Compact circle with a speaker icon; when muted the icon becomes a crossed-out
 * speaker and the circle turns red. Press again to unmute.
 */
interface Props {
  enabled: boolean;
  onToggle: () => void;
}

export default function SpeakerControl({ enabled, onToggle }: Props) {
  return (
    <button
      onClick={onToggle}
      title={enabled ? "Mute speaker" : "Unmute speaker"}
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
        // plain speaker
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
        </svg>
      ) : (
        // speaker with slash (muted)
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="2" y1="2" x2="22" y2="22" />
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
          <line x1="15.54" y1="8.46" x2="19.07" y2="12" />
          <line x1="19.07" y1="8.46" x2="15.54" y2="12" />
        </svg>
      )}
    </button>
  );
}