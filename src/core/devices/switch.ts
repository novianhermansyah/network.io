import type {
  DeviceContext,
  DeviceModel,
  PortInfo,
} from "../device";
import type { EthernetFrame } from "../frame";
import type { Mac, PortId } from "../types";

/** Default number of switch ports. */
export const SWITCH_PORT_COUNT = 8;
/** How long a learned MAC entry stays valid, in milliseconds. */
export const SWITCH_MAC_TTL_MS = 300_000;

const BROADCAST_MAC = "ff:ff:ff:ff:ff:ff";

/** JSON-serializable snapshot of a switch's state. */
export interface SwitchState {
  kind: "switch";
  hostname: string;
  macTable: { mac: Mac; port: PortId; expiresAt: number }[];
}

/**
 * A Layer-2 learning switch with safe flooding.
 *
 * Learns `srcMac → ingress port` on every frame. Broadcast and unknown
 * unicast frames are forwarded out every port except the ingress port;
 * known unicast frames are forwarded only to the learned port (dropped
 * if that is the ingress port). MAC entries expire lazily on `getState()`
 * and on table lookups.
 */
/** Per-port admin state and description (not surfaced in SwitchState). */
interface PortCfg {
  up: boolean;
  description: string | null;
}

export class Switch implements DeviceModel {
  readonly id: string;
  readonly kind = "switch" as const;
  readonly ports: PortInfo[];
  hostname: string;

  private ctx: DeviceContext | null = null;
  private macTable = new Map<Mac, { port: PortId; expiresAt: number }>();
  private readonly portCfg = new Map<PortId, PortCfg>();

  constructor(id: string, portCount: number = SWITCH_PORT_COUNT) {
    this.id = id;
    this.hostname = id;
    this.ports = Array.from({ length: portCount }, (_, i) => ({
      id: `Gi0/${i + 1}`,
    }));
  }

  /**
   * Configure admin state / description of `port`. Unspecified fields
   * keep their value. `up: false` gates forwarding in both directions.
   */
  setPortConfig(
    port: PortId,
    cfg: { up?: boolean; description?: string | null },
  ): void {
    const cur = this.portCfg.get(port) ?? { up: true, description: null };
    this.portCfg.set(port, {
      up: cfg.up !== undefined ? cfg.up : cur.up,
      description:
        cfg.description !== undefined ? cfg.description : cur.description,
    });
  }

  /** Per-port admin state and description (defaults: up, no description). */
  getPortConfig(port: PortId): PortCfg {
    return this.portCfg.get(port) ?? { up: true, description: null };
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
  }

  onFrame(port: PortId, frame: EthernetFrame): void {
    this.ctx; // ensure attached
    // Admin-down ingress: frames arriving on a shutdown port are dropped.
    if (!this.getPortConfig(port).up) return;
    const now = this.ctx?.now() ?? 0;

    // Learn source MAC.
    this.macTable.set(frame.srcMac, {
      port,
      expiresAt: now + SWITCH_MAC_TTL_MS,
    });

    // Decide output ports. Treat expired entries as unknown.
    const isBroadcast = frame.dstMac === BROADCAST_MAC;
    let known = this.macTable.get(frame.dstMac);
    if (known && known.expiresAt <= now) {
      this.macTable.delete(frame.dstMac);
      known = undefined;
    }
    const outputs: PortId[] = [];
    if (isBroadcast || !known) {
      // Flood: every port except ingress.
      for (const p of this.ports) {
        if (p.id !== port && this.getPortConfig(p.id).up) outputs.push(p.id);
      }
    } else if (known.port !== port && this.getPortConfig(known.port).up) {
      outputs.push(known.port);
    }

    for (const outPort of outputs) {
      this.ctx?.send(outPort, {
        kind: "ethernet",
        srcMac: frame.srcMac,
        dstMac: frame.dstMac,
        vlan: frame.vlan,
        forwardCount: frame.forwardCount,
        payload: frame.payload,
      });
    }
  }

  onLinkState(_port: PortId, _up: boolean): void {
    // Link state does not affect MAC learning.
  }

  /** Lazily expire stale MAC entries and return a snapshot of the table. */
  getState(): SwitchState {
    const now = this.ctx?.now() ?? 0;
    for (const [mac, entry] of this.macTable) {
      if (entry.expiresAt <= now) this.macTable.delete(mac);
    }
    return {
      kind: "switch",
      hostname: this.hostname,
      macTable: [...this.macTable.entries()].map(([mac, entry]) => ({
        mac,
        port: entry.port,
        expiresAt: entry.expiresAt,
      })),
    };
  }
}
