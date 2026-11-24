import type { EndpointRef } from "../../core/types";

/**
 * Snap radius in world units: a release/click within this distance of a
 * port's world position resolves to that port. One world unit is one
 * grid cell, so 0.35 is comfortably within a cell yet small enough to
 * never jump to a neighbouring device's ports.
 */
export const SNAP_RADIUS = 0.35;

/** One pickable port: its endpoint and its world-space position. */
export interface PortCandidate {
  ref: EndpointRef;
  pos: [number, number, number];
}

/**
 * Nearest port to `pointerWorld` within `radius` world units (3D
 * distance), or null when nothing is in range. Pure — the scene feeds it
 * the current pointer position and every port's world position, and a
 * sloppy release snaps to the intended target instead of missing.
 */
export function pickNearestPort(
  pointerWorld: [number, number, number],
  ports: PortCandidate[],
  radius: number = SNAP_RADIUS,
): EndpointRef | null {
  let best: EndpointRef | null = null;
  let bestDist = Infinity;
  for (const { ref, pos } of ports) {
    const dx = pointerWorld[0] - pos[0];
    const dy = pointerWorld[1] - pos[1];
    const dz = pointerWorld[2] - pos[2];
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist <= radius && dist < bestDist) {
      bestDist = dist;
      best = ref;
    }
  }
  return best;
}

/**
 * Map key for one endpoint: `deviceId/port` — the same encoding the
 * topology store's busy-port bookkeeping uses, so `busyPorts` can be
 * built straight from the snapshot (a port with a peer is busy).
 */
function endpointKey(ref: EndpointRef): string {
  return `${ref.deviceId}/${ref.port}`;
}

/**
 * Whether a cable between `a` and `b` would be accepted. Mirrors the
 * topology store's `connect` guards EXACTLY: same device is refused, and
 * either port being busy (present in `busyPorts`) is refused. Used to
 * decide which targets highlight green during a pending cable.
 */
export function isConnectable(
  a: EndpointRef,
  b: EndpointRef,
  busyPorts: Set<string>,
): boolean {
  if (a.deviceId === b.deviceId) return false;
  if (busyPorts.has(endpointKey(a)) || busyPorts.has(endpointKey(b))) {
    return false;
  }
  return true;
}
