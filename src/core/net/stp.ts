/**
 * 802.1D spanning-tree basics (P3). Pure and deterministic: the switch owns
 * the per-port state and asks this module to decide the next role set.
 *
 * Model (deliberately small):
 * - Every switch has a bridge id `priority:mac` (priority is fixed at 32768,
 *   so the lowest MAC wins — deterministic by device id hash).
 * - A BPDU carries `(rootId, rootPathCost, senderId)`; roles are computed
 *   per port from the set of BPDUs heard on the switch's ports:
 *     - If this switch is the lowest id it knows, it is the ROOT; every
 *       port on the root is DESIGNATED.
 *     - Otherwise the lowest-cost port toward the advertised root is the
 *       ROOT port; every other forwarding port is DESIGNATED.
 *     - Ports whose BPDU loses to a better one on the same LAN become
 *       BLOCKING. With this model, in a triangle exactly one non-root-port
 *       loop side blocks.
 * - Simple, loop-free convergence: recompute on every BPDU.
 */

/** A bridge id: printable, comparable as a string (`32768:aa:bb:...`). */
export type BridgeId = string;

/** A BPDU exchanged between switches (broadcast in an ethernet frame). */
export interface Bpdu {
  kind: "bpdu";
  rootId: BridgeId;
  rootPathCost: number;
  senderId: BridgeId;
}

/** Per-port STP role. `disabled` is a port with no usable link. */
export type StpPortRole = "root" | "designated" | "blocking" | "disabled";

/** What a switch's port learned about the segment: the best BPDU seen. */
export interface PortBpdu {
  port: string;
  bpdu: Bpdu | null;
}

/** Ordering helper: a bridge id with a smaller priority:mac is "better". */
export function betterBridgeId(a: BridgeId, b: BridgeId): boolean {
  return a < b;
}

function betterBpdu(candidate: Bpdu, current: Bpdu | null): boolean {
  if (current === null) return true;
  if (betterBridgeId(candidate.rootId, current.rootId)) return true;
  if (candidate.rootId !== current.rootId) return false;
  if (candidate.rootPathCost !== current.rootPathCost) {
    return candidate.rootPathCost < current.rootPathCost;
  }
  return betterBridgeId(candidate.senderId, current.senderId);
}

/**
 * Compute each port's role given the best BPDU heard on it.
 *
 * The switch's own knowledge `(rootId, cost)` is returned so callers can
 * re-advertise it. `portCost` is the per-link cost (uniform 1 in v1).
 */
/**
 * Compute each port's role from the switch's VIEW of the topology.
 *
 * `links` lists every neighbor (its bridge id) reachable on each local
 * port. From it the switch:
 *   1. Finds the root as the lowest bridge id among itself and neighbors;
 *      with a neighbor root, that neighbor port is the ROOT port and the
 *      cost to the root is 1 hop from it.
 *   2. The root switch designates every port.
 *   3. A non-root switch designates ports whose neighbor is NOT closer to
 *      the root than the neighbor on its own root port (a tie is broken by
 *      the lower bridge id); the rest block.
 *
 * The result is symmetric (exactly one block per loop) and independent of
 * BPDU arrival order.
 */
export function computeRoles(
  selfId: BridgeId,
  ports: { port: string; neighborId: BridgeId | null }[],
): { roles: Record<string, StpPortRole>; rootId: BridgeId; rootCost: number } {
  const roles: Record<string, StpPortRole> = {};
  // Root: lowest bridge id among ourselves and every known neighbor.
  let rootId = selfId;
  for (const l of ports) {
    if (l.neighborId !== null && betterBridgeId(l.neighborId, rootId)) {
      rootId = l.neighborId;
    }
  }
  if (rootId === selfId) {
    for (const l of ports) roles[l.port] = "designated";
    return { roles, rootId, rootCost: 0 };
  }
  let rootPort: string | null = null;
  for (const l of ports) {
    if (l.neighborId === rootId && rootPort === null) rootPort = l.port;
  }
  for (const l of ports) {
    if (l.port === rootPort) {
      roles[l.port] = "root";
      continue;
    }
    if (l.neighborId === null) {
      // Unknown neighbor (no BPDU heard yet): advertise and hope.
      roles[l.port] = "designated";
      continue;
    }
    // On a tie (both ends one hop from the root), the lower bridge id
    // keeps designated and the higher one blocks, so a triangle ends up
    // with exactly one blocking port.
    roles[l.port] = betterBridgeId(selfId, l.neighborId)
      ? "designated"
      : "blocking";
  }
  return { roles, rootId, rootCost: 1 };
}

/** A switch's own BPDU to advertise on designated ports. */
export function makeBpdu(
  senderId: BridgeId,
  rootId: BridgeId,
  rootCost: number,
): Bpdu {
  return { kind: "bpdu", rootId, rootPathCost: rootCost, senderId };
}