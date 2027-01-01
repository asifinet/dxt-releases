/**
 * GearMenu — device selection popover opened from the gear glyph.
 *
 * Replaces the old inline <select> in the pill HUD. Lists every device the
 * engine reported (hello/devices frames), marks offline ones, and lets the
 * user pick the active target.
 */

import type { DeviceInfo } from "../App";

interface Props {
  devices: DeviceInfo[];
  activeDevice: string;
  connected: boolean;
  onPick: (id: string) => void;
  onClose: () => void;
}

export default function GearMenu({ devices, activeDevice, connected, onPick, onClose }: Props) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      style={{
        position: "absolute",
        top: "100%",
        right: 0,
        marginTop: 6,
        minWidth: 190,
        background: "rgba(24,24,30,0.97)",
        border: "1px solid rgba(255,255,255,0.14)",
        borderRadius: 12,
        padding: 8,
        zIndex: 20,
        boxShadow: "0 8px 24px rgba(0,0,0,0.5)",
      }}
    >
      <div
        style={{
          fontSize: 10,
          textTransform: "uppercase",
          letterSpacing: 1,
          color: connected ? "#34d399" : "#f87171",
          marginBottom: 6,
          fontWeight: 700,
        }}
      >
        {connected ? "engine connected" : "engine offline"}
      </div>

      {devices.length === 0 && (
        <div style={{ fontSize: 12, color: "#9a9aa4", padding: "4px 2px" }}>no devices</div>
      )}

      {devices.map((d) => {
        const active = d.id === activeDevice;
        const offline = d.ready === false;
        return (
          <button
            key={d.id}
            onClick={() => {
              if (!offline) {
                onPick(d.id);
                onClose();
              }
            }}
            disabled={offline}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              width: "100%",
              padding: "7px 8px",
              borderRadius: 8,
              border: "none",
              cursor: offline ? "not-allowed" : "pointer",
              background: active ? "rgba(99,102,241,0.22)" : "transparent",
              color: offline ? "#6b6b75" : "#e8e8ec",
              fontSize: 12,
              textAlign: "left",
              opacity: offline ? 0.6 : 1,
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                flexShrink: 0,
                background: offline ? "#f87171" : "#34d399",
              }}
            />
            <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {d.label}
            </span>
            {active && <span style={{ fontSize: 10, color: "#a5b4fc" }}>active</span>}
          </button>
        );
      })}
    </div>
  );
}