/**
 * 2D logical minimap: a compact SVG overlay showing every device as a
 * labelled icon and every cable as a line, positioned by cell. Clicking a
 * node selects the device in the 3D scene; selecting a device in the scene
 * highlights it here. The overlay is translucent and anchored to the
 * bottom-left corner of the canvas — it covers empty floor, not toolbars
 * or panels.
 *
 * All data is derived from the store (no separate model), so the minimap
 * never diverges from the scene.
 */
import type { CSSProperties } from "react";
import { useStore } from "zustand";
import type { DeviceKind } from "../../core/types";
import { defaultStore } from "../state/topologyStore";
import { logicalMap } from "./logicalMap";

const NODE_R = 10;

function nodeColor(kind: DeviceKind): string {
  switch (kind) {
    case "pc":
      return "var(--accent)"; // cyan
    case "switch":
      return "#eab308"; // yellow
    case "router":
      return "#ef4444"; // red
    case "firewall":
      return "#f97316"; // orange
    case "server":
      return "#22c55e"; // green
    case "ap":
      return "#a78bfa"; // violet
    case "cloud":
      return "#94a3b8"; // slate
    case "laptop":
      return "#38bdf8"; // sky
  }
}

const styles: Record<string, CSSProperties> = {
  overlay: {
    position: "absolute",
    bottom: "12px",
    left: "12px",
    background: "rgba(15,23,37,0.88)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    padding: "8px",
    pointerEvents: "all",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  heading: {
    margin: 0,
    fontSize: "10px",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    color: "var(--text-mute)",
    userSelect: "none",
  },
};

/**
 * The SVG minimap: one `<g>` per node (a shape + a label) and one `<line>`
 * per cable. Nodes are buttons so a click selects the corresponding device
 * in the store; focus is keyboard-clickable and `aria-label` names the
 * device.
 */
export function Minimap() {
  const devices = useStore(defaultStore, (s) => s.devices);
  const snapshot = useStore(defaultStore, (s) => s.snapshot);
  const selectedId = useStore(defaultStore, (s) => s.selectedId);
  const selectedTrace = useStore(defaultStore, (s) => s.selectedTrace);
  const trace = useStore(defaultStore, (s) => s.trace);
  const select = useStore(defaultStore, (s) => s.select);

  const map = logicalMap(devices, selectedId, snapshot);

  // The selected trace delivery's cable, keyed the same way `logicalMap`
  // keys edges: the two `device/port` strings sorted and joined by `|`.
  const tracedEdgeId = (() => {
    const entry = selectedTrace !== null ? trace[selectedTrace] : undefined;
    if (!entry) return null;
    const a = `${entry.from.deviceId}/${entry.from.port}`;
    const b = `${entry.to.deviceId}/${entry.to.port}`;
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  })();

  if (map.nodes.length === 0) return null;

  return (
    <div style={styles.overlay} role="region" aria-label="Minimap">
      <p style={styles.heading}>
        {map.nodes.length} device{map.nodes.length !== 1 ? "s" : ""}
      </p>
      <svg
        viewBox={`0 0 ${map.width} ${map.height}`}
        width={Math.min(map.width, 160)}
        height={(Math.min(map.width, 160) * map.height) / map.width}
        style={{ display: "block" }}
      >
        {/* Cables under nodes */}
        {map.edges.map((e) => {
          const traced = e.id === tracedEdgeId;
          return (
            <line
              key={e.id}
              x1={e.x1}
              y1={e.y1}
              x2={e.x2}
              y2={e.y2}
              stroke={traced ? "#22d3ee" : "var(--border)"}
              strokeWidth={traced ? 3 : 1.5}
            />
          );
        })}

        {/* Nodes */}
        {map.nodes.map((n) => (
          <g
            key={n.id}
            role="button"
            tabIndex={0}
            aria-label={`Select ${n.id} (${n.kind})`}
            aria-pressed={n.selected}
            style={{ cursor: "pointer" }}
            onClick={(e) => {
              e.stopPropagation();
              select(n.id);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                select(n.id);
              }
            }}
          >
            {n.kind === "pc" ? (
              <rect
                x={n.x - NODE_R}
                y={n.y - NODE_R}
                width={NODE_R * 2}
                height={NODE_R * 2}
                rx={3}
                fill={n.selected ? nodeColor(n.kind) : "transparent"}
                stroke={nodeColor(n.kind)}
                strokeWidth={n.selected ? 3 : 2}
              />
            ) : (
              <circle
                cx={n.x}
                cy={n.y}
                r={NODE_R}
                fill={n.selected ? nodeColor(n.kind) : "transparent"}
                stroke={nodeColor(n.kind)}
                strokeWidth={n.selected ? 3 : 2}
              />
            )}
            <text
              x={n.x}
              y={n.y + NODE_R + 14}
              textAnchor="middle"
              fill={n.selected ? "var(--text)" : "var(--text-dim)"}
              fontSize={9}
              fontFamily="system-ui, sans-serif"
              fontWeight={n.selected ? 600 : 400}
            >
              {n.id}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}