/**
 * Live mic waveform visualizer. Subscribes to the engine WebSocket for
 * `audio-level` messages (RMS 0..1) and draws a scrolling bar strip.
 */

import { useEffect, useRef } from "react";

interface Props {
  ws: React.RefObject<WebSocket | null>;
  active: boolean;
}

const BAR_COUNT = 24;

export default function AudioVisualizer({ ws, active }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const levelsRef = useRef<number[]>(new Array(BAR_COUNT).fill(0));

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === "audio-level" && typeof msg.rms === "number") {
          const arr = levelsRef.current;
          arr.shift();
          arr.push(Math.min(1, Math.max(0, msg.rms)));
        }
      } catch { /* ignore */ }
    };
    const socket = ws.current;
    socket?.addEventListener("message", onMessage);
    return () => socket?.removeEventListener("message", onMessage);
  }, [ws, active]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    const draw = () => {
      const { width, height } = canvas;
      ctx.clearRect(0, 0, width, height);
      const barW = width / BAR_COUNT;
      levelsRef.current.forEach((lvl, i) => {
        const h = Math.max(2, lvl * height);
        ctx.fillStyle = active ? `rgba(52, 211, 153, ${0.35 + lvl * 0.65})` : "rgba(255,255,255,0.15)";
        ctx.fillRect(i * barW + 1, height - h, barW - 2, h);
      });
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [active]);

  return (
    <canvas
      ref={canvasRef}
      width={96}
      height={28}
      style={{ width: 96, height: 28, flexShrink: 0 }}
      title="mic level"
    />
  );
}
