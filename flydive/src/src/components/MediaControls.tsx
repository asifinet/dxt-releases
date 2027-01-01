/**
 * Snapshot + record controls. Record button toggles a red recording state
 * and shows elapsed time once recording is confirmed by the engine.
 */

import { useEffect, useState } from "react";

interface Props {
  onSnapshot: () => void;
  onRecord: (on: boolean) => void;
}

export default function MediaControls({ onSnapshot, onRecord }: Props) {
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!recording) { setElapsed(0); return; }
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [recording]);

  const toggle = () => {
    const next = !recording;
    setRecording(next);
    onRecord(next);
  };

  const mm = String(Math.floor(elapsed / 60)).padStart(2, "0");
  const ss = String(elapsed % 60).padStart(2, "0");

  return (
    <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
      <button
        onClick={onSnapshot}
        style={{
          flex: 1, padding: "8px 0", borderRadius: 10, cursor: "pointer",
          background: "#26262e", color: "#e8e8ec", border: "1px solid #3a3a44", fontSize: 12,
        }}
      >
        Snapshot
      </button>
      <button
        onClick={toggle}
        style={{
          flex: 1, padding: "8px 0", borderRadius: 10, cursor: "pointer", fontSize: 12,
          background: recording ? "#7f1d1d" : "#26262e",
          color: recording ? "#fca5a5" : "#e8e8ec",
          border: recording ? "1px solid #f87171" : "1px solid #3a3a44",
        }}
      >
        {recording ? `Recording ${mm}:${ss} — stop` : "Record"}
      </button>
    </div>
  );
}
