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

/** Key for the (vlan, mac) MAC table; unique per pair. */
function macKey(vlan: number, mac: Mac): string {
  return vlan + ":" + mac;
}

/** Per-port VLAN configuration. Defaults: access / VLAN 1 / allowed [1]. */
interface VlanCfg {
  mode: "access" | "trunk";
  accessVlan: number;
  allowedVlans: number[] | null;
}

const DEFAULT_VLAN_CFG: VlanCfg = {
  mode: "access",
  accessVlan: 1,
  allowedVlans: [1],
};

/** JSON-serializable snapshot of a switch's state. */
export interface SwitchState {
  kind: "switch";
  hostname: string;
  macTable: { mac: Mac; port: PortId; vlan: number; expiresAt: number }[];
  interfaces: {
    port: PortId;
    mode: "access" | "trunk";
    accessVlan: number;
    allowedVlans: number[] | null;
  }[];
}

/**
 * A Layer-2 learning switch with VLAN-aware forwarding.
 *
 * Every frame is classified to a VLAN on ingress (untagged frames take
 * the access port's accessVlan, or VLAN 1 on a trunk; tagged frames
 * keep their VID and are dropped on access ports or outside a trunk's
 * allowed list). Learning and forwarding operate PER (vlan, mac):
 * floods reach only ports carrying that VLAN, and egress either strips
 * the tag (access) or sends it tagged (trunk). MAC entries expire
 * lazily on getState() and on table lookups.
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
  private macTable = new Map<
    string,
    { mac: Mac; port: PortId; vlan: number; expiresAt: number }
  >();
  private readonly portCfg = new Map<PortId, PortCfg>();
  private readonly vlanCfg = new Map<PortId, VlanCfg>();

  constructor(id: string, portCount: number = SWITCH_PORT_COUNT) {
    this.id = id;
    this.hostname = id;
    this.ports = Array.from({ length: portCount }, (_, i) => ({
      id: "Gi0/" + (i + 1),
    }));
  }

  /**
   * Configure admin state / description of port. Unspecified fields
   * keep their value. up: false gates forwarding in both directions.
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

  /** Set port's VLAN mode. Other VLAN fields keep their value. */
  setPortMode(port: PortId, mode: "access" | "trunk"): void {
    this.vlanCfg.set(port, { ...this.getVlanCfg(port), mode });
  }

  /** Set the access VLAN assigned to port (used for untagged ingress). */
  setAccessVlan(port: PortId, vlan: number): void {
    this.vlanCfg.set(port, { ...this.getVlanCfg(port), accessVlan: vlan });
  }

  /** Set the VLANs port may carry; null allows ALL VLANs. */
  setTrunkAllowed(port: PortId, vlans: number[] | null): void {
    this.vlanCfg.set(port, { ...this.getVlanCfg(port), allowedVlans: vlans });
  }

  /** Per-port VLAN configuration (defaults: access / VLAN 1 / allowed [1]). */
  private getVlanCfg(port: PortId): VlanCfg {
    return this.vlanCfg.get(port) ?? DEFAULT_VLAN_CFG;
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
  }

  onFrame(port: PortId, frame: EthernetFrame): void {
    this.ctx; // ensure attached
    // Admin-down ingress: frames arriving on a shutdown port are dropped.
    if (!this.getPortConfig(port).up) return;
    const now = this.ctx?.now() ?? 0;
    const cfg = this.getVlanCfg(port);

    // Ingress classification. Tagged frames are dropped on access ports;
    // on trunks untagged frames belong to VLAN 1 and tagged frames keep
    // their VID, each dropped unless the trunk allows that VLAN.
    let vid: number;
    if (cfg.mode === "access") {
      if (frame.vlan !== null) return;
      vid = cfg.accessVlan;
    } else {
      vid = frame.vlan ?? 1;
      if (cfg.allowedVlans !== null && !cfg.allowedVlans.includes(vid)) return;
    }

    // Learn source MAC per (vlan, mac).
    this.macTable.set(macKey(vid, frame.srcMac), {
      mac: frame.srcMac,
      port,
      vlan: vid,
      expiresAt: now + SWITCH_MAC_TTL_MS,
    });

    // Decide output ports within this VLAN. Treat expired entries as unknown.
    const isBroadcast = frame.dstMac === BROADCAST_MAC;
    const dstKey = macKey(vid, frame.dstMac);
    let known = this.macTable.get(dstKey);
    if (known && known.expiresAt <= now) {
      this.macTable.delete(dstKey);
      known = undefined;
    }
    const outputs: PortId[] = [];
    if (isBroadcast || !known) {
      // Flood: every up port except ingress; the egress matrix below
      // keeps only the ports that carry this VLAN.
      for (const p of this.ports) {
        if (p.id !== port && this.getPortConfig(p.id).up) outputs.push(p.id);
      }
    } else if (known.port !== port && this.getPortConfig(known.port).up) {
      outputs.push(known.port);
    }
    for (const outPort of outputs) {
      // Egress rules: access ports send only their access VLAN, untagged;
      // trunks send the VID tagged, dropped if the trunk disallows it.
      const out = this.getVlanCfg(outPort);
      let outVlan: number | null;
      if (out.mode === "access") {
        if (vid !== out.accessVlan) continue;
        outVlan = null;
      } else {
        if (out.allowedVlans !== null && !out.allowedVlans.includes(vid))
          continue;
        outVlan = vid;
      }
      this.ctx?.send(outPort, {
        kind: "ethernet",
        srcMac: frame.srcMac,
        dstMac: frame.dstMac,
        vlan: outVlan,
        forwardCount: frame.forwardCount,
        payload: frame.payload,
      });
    }
  }

  onLinkState(_port: PortId, _up: boolean): void {
    // Link state does not affect MAC learning.
  }

  /** Lazily expire stale MAC entries and return a snapshot of the state. */
  getState(): SwitchState {
    const now = this.ctx?.now() ?? 0;
    for (const [key, entry] of this.macTable) {
      if (entry.expiresAt <= now) this.macTable.delete(key);
    }
    return {
      kind: "switch",
      hostname: this.hostname,
      macTable: [...this.macTable.values()].map((entry) => ({
        mac: entry.mac,
        port: entry.port,
        vlan: entry.vlan,
        expiresAt: entry.expiresAt,
      })),
      interfaces: this.ports.map((p) => {
        const cfg = this.getVlanCfg(p.id);
        return {
          port: p.id,
          mode: cfg.mode,
          accessVlan: cfg.accessVlan,
          allowedVlans: cfg.allowedVlans ? [...cfg.allowedVlans] : null,
        };
      }),
    };
  }
}