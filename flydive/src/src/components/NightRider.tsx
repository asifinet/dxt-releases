/**
 * NightRider — the live voice visualiser next to the mic control.
 *
 * A row of bars that self-animate when the mic is active (so the graph is
 * never "dead" even if getUserMedia fails in the webview). Real mic level
 * modulates the animation amplitude when available.
 */
import { useEffect, useRef, useState } from "react";

interface Props {
  /** live mic level 0..1 (may be 0 if getUserMedia unavailable) */
  level: number;
  /** mic muted -> show idle/dim state */
  muted: boolean;
}

const BAR_COUNT = 14;

export default function NightRider({ level, muted }: Props) {
  const [tick, setTick] = useState(0);
  const rafRef = useRef(0);

  // Self-animation loop: always running when unmuted so bars never look dead.
  useEffect(() => {
    if (muted) {
      cancelAnimationFrame(rafRef.current);
      return;
    }
    let start = performance.now();
    const loop = (now: number) => {
      setTick(now - start);
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafRef.current);
  }, [muted]);

  // Use real mic level if available, otherwise a gentle baseline so bars move.
  const amp = muted ? 0 : Math.max(0.15, Math.min(1, level));
  const t = tick / 1000; // seconds

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 2,
        height: 22,
        padding: "0 4px",
        flexShrink: 0,
      }}
      title={muted ? "Microphone muted" : "Live voice level"}
    >
      {Array.from({ length: BAR_COUNT }, (_, i) => {
        // pseudo-spectrum: centre bars react most, edges less
        const centre = 1 - Math.abs(i - (BAR_COUNT - 1) / 2) / ((BAR_COUNT - 1) / 2);
        // multi-frequency wave for organic motion
        const wave1 = 0.5 + 0.5 * Math.sin(i * 1.7 + t * 4.2);
        const wave2 = 0.5 + 0.5 * Math.sin(i * 0.9 + t * 2.8 + 1.3);
        const wave = wave1 * 0.6 + wave2 * 0.4;
        const h = muted
          ? 3
          : 3 + amp * 16 * (0.35 + 0.65 * centre) * (0.5 + 0.5 * wave);
        return (
          <div
            key={i}
            style={{
              width: 3,
              height: h,
              borderRadius: 2,
              background: muted
                ? "rgba(107,114,128,0.4)"
                : `linear-gradient(to top, #22d3ee, #34d399)`,
              opacity: muted ? 0.5 : 0.6 + amp * 0.4,
              flexShrink: 0,
            }}
          />
        );
      })}
    </div>
  );
}