import type {
  DeviceContext,
  DeviceModel,
  PortInfo,
} from "../device";
import { betterBridgeId, computeRoles, makeBpdu } from "../net/stp";
import type { Bpdu, PortBpdu, StpPortRole } from "../net/stp";
import type { EthernetFrame } from "../frame";
import type { Mac, PortId } from "../types";
import { deriveMac } from "../types";

/** Default number of switch ports. */
export const SWITCH_PORT_COUNT = 8;
/** How long a learned MAC entry stays valid, in milliseconds. */
export const SWITCH_MAC_TTL_MS = 300_000;

const BROADCAST_MAC = "ff:ff:ff:ff:ff:ff";
/** The STP multicast MAC BPDUs are sent to. */
const STP_MULTICAST = "01:80:c2:00:00:00";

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
    /** Spanning-tree role for this port (P3). */
    stpRole: StpPortRole;
  }[];
  /** Spanning-tree summary (P3). */
  stp: {
    bridgeId: string;
    rootId: string;
    rootCost: number;
    /** `root` when this switch is the spanning-tree root. */
    role: "root" | "non-root";
  };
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

  /** STP bridge id: fixed priority plus a deterministic MAC. */
  private readonly bridgeId: string;
  /** The MAC half of `bridgeId` (used as the frame source). */
  private readonly bridgeMac: Mac;
  /** Best BPDU heard per port. */
  private readonly portBpdus = new Map<PortId, Bpdu | null>();
  private rootId: string;
  private rootCost = 0;
  private stpRoleMap: Record<string, StpPortRole> = {};

  constructor(id: string, portCount: number = SWITCH_PORT_COUNT) {
    this.id = id;
    this.hostname = id;
    this.bridgeMac = deriveMac(id, "bridge");
    this.bridgeId = `32768:${this.bridgeMac}`;
    this.rootId = this.bridgeId;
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
    // Advertise once at t=0; further BPDUs go out on link changes and on
    // role changes only (event-driven, so engine.drain() terminates).
    ctx.schedule(0, () => this.advertise());
  }

  /** STP role of a port (for snapshots and forwarding). */
  private stpRole(port: PortId): StpPortRole {
    return this.stpRoleMap[port] ?? "designated";
  }

  onFrame(port: PortId, frame: EthernetFrame): void {
    this.ctx; // ensure attached
    // Admin-down ingress: frames arriving on a shutdown port are dropped.
    if (!this.getPortConfig(port).up) return;
    if (frame.payload.kind === "bpdu") {
      // Ignore our own BPDUs that a loop could return to us.
      if (frame.payload.senderId === this.bridgeId) return;
      const current = this.portBpdus.get(port) ?? null;
      if (current === null || this.bpduBetter(frame.payload, current)) {
        this.portBpdus.set(port, frame.payload);
        // Recompute; advertise only when our STP state actually changed, so
        // the exchange converges (root/cost only ever improve) and terminates.
        const before = `${this.rootId}/${this.rootCost}/${JSON.stringify(this.stpRoleMap)}`;
        this.recomputeRoles();
        const after = `${this.rootId}/${this.rootCost}/${JSON.stringify(this.stpRoleMap)}`;
        if (before !== after) this.advertise();
      }
      return;
    }
    // A blocking port carries no data frames (loop prevention).
    if (this.stpRole(port) === "blocking") return;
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
    // A link coming up is a chance to (re-)advertise: the initial
    // `schedule(0)` run can fire before any link exists, so without this a
    // freshly-cabled switch would never be heard.
    this.recomputeRoles();
    this.advertise();
  }

  /** Recompute roles + root info from the BPDUs heard on every port. */
  private recomputeRoles(): void {
    const heard: PortBpdu[] = this.ports.map((p) => ({
      port: p.id,
      bpdu: this.portBpdus.get(p.id) ?? null,
    }));
    const links = heard.map((h) => ({
      port: h.port,
      neighborId: h.bpdu?.senderId ?? null,
    }));
    const { roles, rootId, rootCost } = computeRoles(this.bridgeId, links);
    this.rootId = rootId;
    this.rootCost = rootCost;
    this.stpRoleMap = roles;
  }

  /** Send a BPDU out of every designated (forwarding) port. */
  private advertise(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const outbound = makeBpdu(this.bridgeId, this.rootId, this.rootCost);
    for (const p of this.ports) {
      if (this.stpRole(p.id) !== "designated") continue;
      ctx.send(p.id, {
        kind: "ethernet",
        srcMac: this.bridgeMac,
        dstMac: STP_MULTICAST,
        vlan: null,
        forwardCount: 0,
        payload: outbound,
      });
    }
  }

  /** Whether `candidate` is a better BPDU than the one already heard. */
  private bpduBetter(candidate: Bpdu, current: Bpdu): boolean {
    if (betterBridgeId(candidate.rootId, current.rootId)) return true;
    if (candidate.rootId !== current.rootId) return false;
    if (candidate.rootPathCost !== current.rootPathCost) {
      return candidate.rootPathCost < current.rootPathCost;
    }
    return betterBridgeId(candidate.senderId, current.senderId);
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
          stpRole: this.stpRole(p.id),
        };
      }),
      stp: {
        bridgeId: this.bridgeId,
        rootId: this.rootId,
        rootCost: this.rootCost,
        role: this.rootId === this.bridgeId ? "root" : "non-root",
      },
    };
  }
}