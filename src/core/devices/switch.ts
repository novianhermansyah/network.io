import type {
  DeviceContext,
  DeviceModel,
  PortInfo,
} from "../device";
import { betterBridgeId, computeRoles, makeBpdu } from "../net/stp";
import type { Bpdu, PortBpdu, StpPortRole } from "../net/stp";
import type { EthernetFrame, Ipv4Packet } from "../frame";
import { ArpAgent } from "../net/arp";
import { networkOf, inSubnet } from "../net/rib";
import type { Ipv4, Mac, PortId } from "../types";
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
  /** Layer-3 SVIs (P3): VLAN id + interface address. */
  svi: { vlan: number; ip: Ipv4; mask: Ipv4 }[];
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
  /** Layer-3 SVIs keyed by VLAN id (P3). */
  private readonly svis = new Map<number, { ip: Ipv4; mask: Ipv4 }>();
  /** ARP cache used by the SVIs; one agent covers every VLAN. */
  private arpAgent: ArpAgent | null = null;
  /** Per-SVI MACs (derived once). */
  private readonly sviMacs = new Map<number, Mac>();
  /** Routed packets waiting for a next-hop ARP resolution, keyed by target. */
  private readonly pendingRoute = new Map<Ipv4, { outVlan: number; pkt: Ipv4Packet }[]>();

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

  /** Configure an SVI (`interface Vlan<id>` + `ip address`). */
  setSvi(vlan: number, cfg: { ip?: Ipv4; mask?: Ipv4 }): void {
    const cur = this.svis.get(vlan) ?? { ip: "0.0.0.0", mask: "0.0.0.0" };
    this.svis.set(vlan, {
      ip: cfg.ip !== undefined ? cfg.ip : cur.ip,
      mask: cfg.mask !== undefined ? cfg.mask : cur.mask,
    });
  }

  /** Whether `vlan` is a valid configured SVI name (`Vlan<id>`). */
  hasSvi(vlan: number): boolean {
    return this.svis.has(vlan);
  }

  private sviMac(vlan: number): Mac {
    let mac = this.sviMacs.get(vlan);
    if (!mac) {
      mac = deriveMac(this.id, `Vlan${vlan}`);
      this.sviMacs.set(vlan, mac);
    }
    return mac;
  }

  private sviForIp(ip: Ipv4): number | null {
    for (const [vlan, cfg] of this.svis) {
      if (cfg.ip === ip) return vlan;
    }
    return null;
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
    this.arpAgent = new ArpAgent({
      now: () => ctx.now(),
      localMac: (ip) => {
        const vlan = this.sviForIp(ip);
        return vlan === null ? null : this.sviMac(vlan);
      },
      sendTo: (_port, pkt) => {
        // Resolve the outgoing SVI either by sender IP (replies) or by the
        // target's subnet (requests for a host, not the SVI itself).
        let vlan = this.sviForIp(pkt.senderIp) ?? this.sviForIp(pkt.targetIp);
        if (vlan === null) {
          for (const [v, cfg] of this.svis) {
            if (inSubnet(pkt.targetIp, cfg.ip, cfg.mask)) { vlan = v; break; }
          }
        }
        if (vlan === null) return;
        const svi = this.svis.get(vlan)!;
        if (!pkt.senderMac) pkt.senderMac = this.sviMac(vlan);
        if (!pkt.senderIp) pkt.senderIp = svi.ip;
        const dstMac =
          pkt.op === "request" ? BROADCAST_MAC : (pkt.targetMac ?? BROADCAST_MAC);
        this.sendOnVlan(vlan, {
          kind: "ethernet",
          srcMac: this.sviMac(vlan),
          dstMac,
          vlan: null,
          forwardCount: 0,
          payload: pkt,
        });
      },
      onResolved: (ip) => {
        const queue = this.pendingRoute.get(ip);
        if (queue === undefined) return;
        this.pendingRoute.delete(ip);
        for (const { outVlan, pkt } of queue) {
          this.forwardRouted(outVlan, ip, pkt);
        }
      },
    });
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
    // ARP for our SVIs is answered here; other ARP frames are switched
    // normally below. A request for a local SVI IP is fully handled here.
    if (frame.payload.kind === "arp") {
      if (frame.payload.op === "request" && this.sviForIp(frame.payload.targetIp) !== null) {
        this.ctx?.send(port, {
          kind: "ethernet",
          srcMac: this.sviMac(this.sviForIp(frame.payload.targetIp)!),
          dstMac: frame.srcMac,
          vlan: null, forwardCount: 0,
          payload: {
            kind: "arp", op: "reply",
            senderMac: this.sviMac(this.sviForIp(frame.payload.targetIp)!),
            senderIp: frame.payload.targetIp,
            targetMac: frame.payload.senderMac,
            targetIp: frame.payload.senderIp,
          },
        });
        return;
      }
      this.arpAgent?.onArpPacket(port, frame.payload);
    }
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

    // Layer-3 termination/routing for our SVIs (P3). A frame addressed to
    // an SVI MAC (or a routed packet to another SVI's subnet) is handled
    // here instead of being switched.
    if (frame.payload.kind === "ipv4") {
      const pkt = frame.payload;
      const sviMacHit = [...this.svis.keys()].some(
        (v) => this.sviMac(v) === frame.dstMac,
      );
      const toSviIp = this.sviForIp(pkt.dst) !== null;
      const routable = [...this.svis.entries()].some(([v, cfg]) =>
        v !== vid && inSubnet(pkt.dst, cfg.ip, cfg.mask),
      );
      if (sviMacHit || toSviIp || routable) {
        this.onIpv4(vid, frame, pkt);
        return;
      }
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
      // A blocking port never carries data frames out — that is the whole
      // point of spanning tree. (Ingress on a blocking port is already
      // dropped above; this closes the egress side.)
      if (this.stpRole(outPort) === "blocking") continue;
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

  /** Emit `frame` out of every access/trunk port serving `vlan`. */
  private sendOnVlan(vlan: number, frame: EthernetFrame): void {
    for (const p of this.ports) {
      // Same rule as ordinary egress: a blocking port carries no data.
      if (this.stpRole(p.id) === "blocking") continue;
      const cfg = this.getVlanCfg(p.id);
      if (!this.getPortConfig(p.id).up) continue;
      if (cfg.mode === "access") {
        if (cfg.accessVlan !== vlan) continue;
        this.ctx?.send(p.id, { ...frame, vlan: null });
      } else {
        if (cfg.allowedVlans !== null && !cfg.allowedVlans.includes(vlan)) continue;
        this.ctx?.send(p.id, { ...frame, vlan });
      }
    }
  }

  /** Layer-3 handling for an IPv4 frame ingressing VLAN `vid`. */
  private onIpv4(vid: number, frame: EthernetFrame, pkt: Ipv4Packet): void {
    // Destination is one of our SVIs: answer ICMP echo directly.
    const dstVlan = this.sviForIp(pkt.dst);
    if (dstVlan !== null) {
      if (pkt.proto === "icmp") {
        this.sendOnVlan(dstVlan, {
          kind: "ethernet",
          srcMac: this.sviMac(dstVlan),
          dstMac: frame.srcMac,
          vlan: null,
          forwardCount: 0,
          payload: {
            kind: "ipv4",
            src: pkt.dst,
            dst: pkt.src,
            ttl: 64,
            proto: "icmp",
            payload: pkt.payload,
          },
        });
      }
      return;
    }
    // Route to another SVI's subnet (inter-VLAN).
    for (const [outVlan, cfg] of this.svis) {
      if (!inSubnet(pkt.dst, cfg.ip, cfg.mask)) continue;
      if (outVlan === vid) return; // same subnet: pure L2, already switched
      this.routeVia(outVlan, pkt);
      return;
    }
  }

  /** Resolve the next hop on `outVlan`; queue the packet until it does. */
  private routeVia(outVlan: number, pkt: Ipv4Packet): void {
    const mac = this.arpAgent?.lookup(pkt.dst) ?? null;
    if (mac !== null) {
      this.forwardRouted(outVlan, mac, pkt);
      return;
    }
    let queue = this.pendingRoute.get(pkt.dst);
    if (!queue) {
      queue = [];
      this.pendingRoute.set(pkt.dst, queue);
    }
    queue.push({ outVlan, pkt });
    this.arpAgent?.resolve(`Vlan${outVlan}`, pkt.dst);
  }

  /** Send a routed packet out of `outVlan` to `mac`. */
  private forwardRouted(outVlan: number, dstMac: Mac, pkt: Ipv4Packet): void {
    this.sendOnVlan(outVlan, {
      kind: "ethernet",
      srcMac: this.sviMac(outVlan),
      dstMac,
      vlan: null,
      forwardCount: 0,
      payload: { ...pkt, ttl: pkt.ttl - 1 },
    });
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
      svi: [...this.svis.entries()].map(([vlan, cfg]) => ({
        vlan,
        ip: cfg.ip,
        mask: cfg.mask,
      })),
      stp: {
        bridgeId: this.bridgeId,
        rootId: this.rootId,
        rootCost: this.rootCost,
        role: this.rootId === this.bridgeId ? "root" : "non-root",
      },
    };
  }
}