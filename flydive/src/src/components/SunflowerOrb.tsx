/**
 * SunflowerOrb — the widget's circular sunflower avatar on a black field.
 *
 * Pure inline SVG/CSS so it stays crisp at any size and works under Tauri's
 * strict CSP (no external assets).
 *
 * The status border sits on the EDGES OF THE PETALS: a rotating
 * multicolor conic ring whose palette depends on state —
 *   listening  -> green / cyan / lime
 *   processing -> orange / magenta / gold (faster spin + pulse)
 *   idle       -> dim grey
 */

interface Props {
  size?: number;
  /** green = mic/agent active, red = muted/inactive */
  active: boolean;
  /** true while the agent is speaking/working -> processing palette + buffering */
  speaking?: boolean;
  /** gentle idle spin of the petals */
  spin?: boolean;
  /** Custom avatar: animated GIF as a data URL. When set, it replaces the
   *  built-in sunflower inside the orb (the status ring stays). */
  orbGif?: string;
}

export default function SunflowerOrb({ size = 96, active, speaking = false, spin = true, orbGif = "" }: Props) {
  // palette for the petal-edge border
  const palette = speaking
    ? ["#f97316", "#e11d48", "#a855f7", "#fbbf24", "#f97316"] // processing: hot
    : active
      ? ["#34d399", "#22d3ee", "#a3e635", "#34d399"] // listening: cool green/cyan
      : ["#4b5563", "#374151", "#6b7280", "#4b5563"]; // idle: dim grey

  const ringSpinMs = speaking ? 900 : active ? 2200 : 6000;
  const glow = speaking
    ? "rgba(249,115,22,0.5)"
    : active
      ? "rgba(52,211,153,0.45)"
      : "rgba(107,114,128,0.25)";

  // 12 petals around the center
  const petals = Array.from({ length: 12 }, (_, i) => i * 30);

  // The colorful ring hugs the petal tips: petals reach ~0.35*size from
  // center, so the ring diameter is ~0.78*size.
  const ringSize = Math.round(size * 0.78);

  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        position: "relative",
        flexShrink: 0,
        // black field behind the flower
        background: "radial-gradient(circle, #0a0a0f 0%, #000000 78%)",
        boxShadow: `0 0 18px ${glow}, inset 0 0 12px rgba(0,0,0,0.9)`,
        transition: "box-shadow 0.3s",
      }}
    >
      {/* ── colorful border on the petal edges (rotating conic ring) ── */}
      <div
        style={{
          position: "absolute",
          top: (size - ringSize) / 2,
          left: (size - ringSize) / 2,
          width: ringSize,
          height: ringSize,
          borderRadius: "50%",
          background: `conic-gradient(${palette.map((c, i) => `${c} ${(i / (palette.length - 1)) * 100}%`).join(", ")})`,
          // punch out the middle -> ring only
          WebkitMask: "radial-gradient(circle, transparent 58%, black 60%, black 100%)",
          mask: "radial-gradient(circle, transparent 58%, black 60%, black 100%)",
          animation: `fd-ring-spin ${ringSpinMs} linear infinite`,
          filter: active || speaking ? `drop-shadow(0 0 4px ${glow})` : "none",
          transition: "filter 0.3s",
        }}
      />

      {/* ── buffering ring while the agent speaks ── */}
      {speaking && (
        <svg
          width={size + 12}
          height={size + 12}
          viewBox={`0 0 ${size + 12} ${size + 12}`}
          style={{
            position: "absolute",
            top: -6,
            left: -6,
            animation: "fd-spin 1.6s linear infinite",
          }}
        >
          <circle
            cx={(size + 12) / 2}
            cy={(size + 12) / 2}
            r={size / 2 + 1}
            fill="none"
            stroke="#fbbf24"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeDasharray="8 14"
            opacity={0.85}
          />
        </svg>
      )}

      {/* ── custom GIF avatar (replaces the sunflower when set) ── */}
      {orbGif && (
        <img
          src={orbGif}
          alt="orb avatar"
          draggable={false}
          style={{
            position: "absolute",
            inset: "8%",
            width: "84%",
            height: "84%",
            borderRadius: "50%",
            objectFit: "cover",
            pointerEvents: "none",
            userSelect: "none",
          }}
        />
      )}

      {/* ── sunflower (hidden while a custom GIF is active) ── */}
      {!orbGif && (
      <svg
        width={size * 0.72}
        height={size * 0.72}
        viewBox="0 0 100 100"
        style={{
          position: "absolute",
          top: "14%",
          left: "14%",
          animation: spin ? "fd-spin 24s linear infinite" : undefined,
          transformOrigin: "50% 50%",
        }}
      >
        {petals.map((deg) => (
          <ellipse
            key={deg}
            cx={50}
            cy={22}
            rx={9}
            ry={20}
            fill="#fbbf24"
            stroke="#f59e0b"
            strokeWidth={1}
            transform={`rotate(${deg} 50 50)`}
          />
        ))}
        {petals.map((deg) => (
          <ellipse
            key={`inner-${deg}`}
            cx={50}
            cy={28}
            rx={6}
            ry={14}
            fill="#fcd34d"
            transform={`rotate(${deg + 15} 50 50)`}
          />
        ))}
        <circle cx={50} cy={50} r={16} fill="#92400e" />
        <circle cx={50} cy={50} r={16} fill="url(#fd-seed)" />
        <defs>
          <radialGradient id="fd-seed">
            <stop offset="0%" stopColor="#b45309" />
            <stop offset="100%" stopColor="#78350f" />
          </radialGradient>
        </defs>
      </svg>
      )}

      {/* ── speaking pulse overlay ── */}
      {speaking && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: "50%",
            background: "radial-gradient(circle, rgba(251,191,36,0.22) 0%, transparent 65%)",
            animation: "fd-pulse 1.2s ease-in-out infinite",
          }}
        />
      )}

      <style>{`
        @keyframes fd-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes fd-ring-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes fd-pulse {
          0%, 100% { opacity: 0.25; transform: scale(1); }
          50% { opacity: 0.7; transform: scale(1.06); }
        }
      `}</style>
    </div>
  );
}