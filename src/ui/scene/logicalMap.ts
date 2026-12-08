/**
 * Pure geometry for the 2D logical minimap.
 *
 * The minimap re-projects the topology store's grid cells into an SVG box.
 * Devices carry `cell: [x, y]` (floor-grid units) and a kind; cables are
 * derived from the snapshot's port `peer` links. Everything here is a pure
 * function of that data, so it is unit-testable without the DOM or the 3D
 * scene — the SVG overlay itself just calls these and renders.
 */
import type { SimSnapshot } from "../../core/snapshot";
import type { DeviceEntry } from "../state/topologyStore";

/** One node in the logical map: a device's position and display label. */
export interface MapNode {
  id: string;
  x: number;
  y: number;
  kind: DeviceEntry["kind"];
  selected: boolean;
}

/** One cable in the logical map, as a line between two nodes. */
export interface MapEdge {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** A logical map: the nodes and edges to draw plus the SVG box they fit in. */
export interface LogicalMap {
  width: number;
  height: number;
  nodes: MapNode[];
  edges: MapEdge[];
}

/** Padding between the map's content and its box, in SVG user units. */
const PAD = 24;
/** One floor-grid cell in SVG user units — the map's logical scale. */
const CELL = 48;

/**
 * Project the store's device cells into an SVG map.
 *
 * The origin is top-left: a cell `[0,0]` sits at `(PAD, PAD)`, and larger
 * cells move right/down. This mirrors the 3D scene's reading direction
 * (x right, y toward the viewer), so the map reads top-to-bottom as the
 * grid does. The box is sized to the used grid range — a map of one device
 * stays compact, a spread-out topology grows — and is always at least
 * `CELL + 2*PAD` so a lone node is not a point.
 *
 * Cables come from the snapshot's port `peer` links (the same data the 3D
 * scene's `cables` derive from), so the map never holds its own topology.
 * An endpoint whose device was just removed (snapshot one frame behind the
 * devices map) is skipped rather than crashing.
 */
export function logicalMap(
  devices: Record<string, DeviceEntry>,
  selectedId: string | null,
  snapshot: SimSnapshot | null,
): LogicalMap {
  const entries = Object.values(devices);
  const baseW = CELL + PAD * 2;
  const baseH = CELL + PAD * 2;
  if (entries.length === 0) {
    return { width: baseW, height: baseH, nodes: [], edges: [] };
  }

  const xs = entries.map((e) => e.cell[0]);
  const ys = entries.map((e) => e.cell[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const width = (maxX - minX + 1) * CELL + PAD * 2;
  const height = (maxY - minY + 1) * CELL + PAD * 2;

  const position = new Map<string, { x: number; y: number }>();
  const nodes: MapNode[] = entries.map((e) => {
    const x = PAD + (e.cell[0] - minX) * CELL;
    const y = PAD + (e.cell[1] - minY) * CELL;
    position.set(e.id, { x, y });
    return { id: e.id, x, y, kind: e.kind, selected: e.id === selectedId };
  });

  const seen = new Set<string>();
  const edges: MapEdge[] = [];
  if (snapshot) {
    for (const dev of snapshot.devices) {
      for (const port of dev.ports) {
        const peer = port.peer;
        if (!peer) continue;
        const a = `${dev.id}/${port.id}`;
        const b = `${peer.deviceId}/${peer.port}`;
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const from = position.get(dev.id);
        const to = position.get(peer.deviceId);
        if (!from || !to) continue;
        edges.push({ id: key, x1: from.x, y1: from.y, x2: to.x, y2: to.y });
      }
    }
  }

  return { width, height, nodes, edges };
}