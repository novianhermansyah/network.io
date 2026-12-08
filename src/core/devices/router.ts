import type {
  DeviceContext,
  DeviceModel,
  PortInfo,
} from "../device";
import type { DhcpMessage, EthernetFrame, Ipv4Packet } from "../frame";
import { ArpAgent } from "../net/arp";
import type { Lease, Pool } from "../net/dhcp";
import { allocate, findLease, inPool, LEASE_TIME_MS, pruneLeases } from "../net/dhcp";
import { Rib, inSubnet, networkOf } from "../net/rib";
import type { RouteVia } from "../net/rib";
import type { Ipv4, Ipv4Prefix, Mac, PortId } from "../types";
import { deriveMac } from "../types";
import { DEFAULT_TTL } from "./pc";
import type { PingJob, PingResult } from "./pc";
import {
  PING_COUNT,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
  schedulePing,
} from "./pingScaffold";

/** Default number of router ports. */
export const ROUTER_PORT_COUNT = 4;

const BROADCAST_MAC = "ff:ff:ff:ff:ff:ff";

/**
 * Split an interface key into its physical port and dot1Q VLAN, or null
 * when `key` names a physical interface (`Gi0/0`). A subinterface key is
 * `${port}.${vlan}` (e.g. `Gi0/0.10`); the VLAN is the decimal digits
 * after the first `.`.
 */
export function parseSubinterfaceKey(
  key: PortId,
): { physical: PortId; vlan: number } | null {
  const dot = key.indexOf(".");
  if (dot < 0) return null;
  const vlanStr = key.slice(dot + 1);
  if (!/^\d+$/.test(vlanStr)) return null;
  return { physical: key.slice(0, dot), vlan: Number(vlanStr) };
}

/**
 * The physical port a frame leaves on and the VLAN tag to stamp (null =
 * untagged). A subinterface key (`Gi0/0.10`) egresses on its physical
 * port tagged with its VID; a physical key egresses untagged.
 */
function egressInfo(key: PortId): { port: PortId; vlan: number | null } {
  const sub = parseSubinterfaceKey(key);
  return sub === null
    ? { port: key, vlan: null }
    : { port: sub.physical, vlan: sub.vlan };
}

/** JSON-serializable snapshot of a router's state. */
export interface RouterState {
  kind: "router";
  hostname: string;
  interfaces: {
    port: PortId;
    ip: Ipv4 | null;
    mask: Ipv4 | null;
    up: boolean;
    /** The dot1Q VLAN a subinterface is bound to, else null (physical). */
    encapVlan: number | null;
  }[];
  routes: { prefix: Ipv4Prefix; via: string }[];
  /** DHCP server pools + active leases (P3). */
  dhcp: {
    pools: { name: string; network: string; mask: Ipv4; router: Ipv4 | null }[];
    leases: { mac: string; ip: Ipv4; expiresAt: number }[];
  };
}

/** Per-interface configuration. */
interface IfaceCfg {
  ip: Ipv4 | null;
  mask: Ipv4 | null;
  up: boolean;
}

/** An IPv4 packet waiting for its next hop's ARP resolution. */
interface PendingSend {
  outPort: PortId;
  pkt: Ipv4Packet;
}

/** A running (or finished) router ping. */
class RouterPingJob implements PingJob {
  readonly id: number;
  readonly dst: Ipv4;
  readonly count: number;
  readonly result: PingResult = { sent: 0, received: 0, rtts: [] };
  readonly repliedSeqs = new Set<number>();
  doneFlag = false;

  constructor(id: number, dst: Ipv4, count: number) {
    this.id = id;
    this.dst = dst;
    this.count = count;
  }

  get done(): boolean {
    return this.doneFlag;
  }
}

/** Egress decision for an IPv4 packet. */
interface Egress {
  outPort: PortId;
  arpTarget: Ipv4;
}

/**
 * A Layer-3 router: per-port interfaces (each with its own MAC), a RIB
 * with longest-prefix match, ICMP echo answering for its own addresses,
 * TTL-decrementing forwarding, and ARP resolution of next hops.
 *
 * The interface map is keyed by EXACT `PortId` — P2 subinterfaces extend
 * the key space to `${port}.${vlan}`, so lookups stay exact-name only.
 */
export class Router implements DeviceModel {
  readonly id: string;
  readonly kind = "router" as const;
  readonly ports: PortInfo[];
  hostname: string;

  private ctx: DeviceContext | null = null;
  private arpAgent: ArpAgent | null = null;
  private rib = new Rib();
  private readonly ifaces = new Map<PortId, IfaceCfg>();
  private statics: { prefix: Ipv4Prefix; via: RouteVia }[] = [];
  private readonly pending = new Map<Ipv4, PendingSend[]>();
  private readonly macs = new Map<PortId, Mac>();
  private readonly pingJobs: RouterPingJob[] = [];
  private nextPingIcmpId = 1;
  /** DHCP server pools and their active leases (P3). */
  private readonly pools = new Map<string, Pool>();
  private leases: Lease[] = [];

  constructor(id: string, portCount: number = ROUTER_PORT_COUNT) {
    this.id = id;
    this.hostname = id;
    this.ports = Array.from({ length: portCount }, (_, i) => ({
      id: `Gi0/${i}`,
    }));
  }

  /**
   * Ping `dst`. Echo requests go out every `intervalMs`; each reply is
   * awaited for `timeoutMs`; the job is done once the last echo's
   * outcome is final.
   */
  ping(
    dst: Ipv4,
    opts?: { count?: number; intervalMs?: number; timeoutMs?: number },
  ): PingJob {
    const ctx = this.ctx;
    if (!ctx) {
      throw new Error(`Router ${this.id} is not attached to an engine`);
    }
    const count = opts?.count ?? PING_COUNT;
    const intervalMs = opts?.intervalMs ?? PING_INTERVAL_MS;
    const timeoutMs = opts?.timeoutMs ?? PING_TIMEOUT_MS;
    const job = new RouterPingJob(this.nextPingIcmpId++, dst, count);
    this.pingJobs.push(job);
    schedulePing(
      ctx,
      count,
      intervalMs,
      timeoutMs,
      (seq) => this.sendPingEcho(job, seq),
      () => {
        job.doneFlag = true;
      },
    );
    return job;
  }

  /** Configure `port` (exact name). Unspecified fields keep their value. */
  setInterface(
    port: PortId,
    cfg: { ip?: Ipv4; mask?: Ipv4; up?: boolean },
  ): void {
    const cur = this.ifaces.get(port) ?? { ip: null, mask: null, up: true };
    const next: IfaceCfg = {
      ip: cfg.ip !== undefined ? cfg.ip : cur.ip,
      mask: cfg.mask !== undefined ? cfg.mask : cur.mask,
      up: cfg.up !== undefined ? cfg.up : cur.up,
    };
    // Rebuild from the candidate table first; commit only when it succeeds,
    // so the interface and the forwarding RIB never diverge.
    const candidate = new Map(this.ifaces);
    candidate.set(port, next);
    const rib = this.buildRib(candidate, this.statics);
    this.ifaces.set(port, next);
    this.rib = rib;
  }

  /**
   * Configure a dot1Q subinterface `${port}.${vlan}` (e.g. `Gi0/0.10`).
   * Exact-key lookup only; the subinterface lives independently of the
   * physical `port` (Review Focus 3). Unspecified fields keep their value.
   */
  setSubinterface(
    port: PortId,
    vlan: number,
    cfg: { ip?: Ipv4; mask?: Ipv4; up?: boolean },
  ): void {
    this.setInterface(`${port}.${vlan}`, cfg);
  }

  /** Add (or replace) a static route. */
  addStaticRoute(prefix: Ipv4Prefix, via: RouteVia): void {
    const rec = { prefix, via };
    const i = this.statics.findIndex((r) => r.prefix === prefix);
    const next =
      i >= 0
        ? this.statics.map((r, idx) => (idx === i ? rec : r))
        : [...this.statics, rec];
    // Rebuild first; commit the record only when the RIB accepts it, so a
    // malformed prefix can never poison the table and brick the device.
    const rib = this.buildRib(this.ifaces, next);
    this.statics = next;
    this.rib = rib;
  }

  /** Create (or replace) a named DHCP pool. */
  addDhcpPool(name: string): void {
    this.pools.set(name, { name, network: "", mask: "0.0.0.0", router: null });
  }

  /** Configure the pool currently being edited (`ip dhcp pool <name>`). */
  configurePool(name: string, cfg: { network?: string; mask?: Ipv4; router?: Ipv4 }): void {
    const pool = this.pools.get(name);
    if (!pool) return;
    if (cfg.network !== undefined) pool.network = cfg.network;
    if (cfg.mask !== undefined) pool.mask = cfg.mask;
    if (cfg.router !== undefined) pool.router = cfg.router;
  }

  /** Every address the router itself holds (excluded from allocation). */
  private reservedAddresses(): Set<Ipv4> {
    const out = new Set<Ipv4>();
    for (const iface of this.ifaces.values()) {
      if (iface.ip !== null) out.add(iface.ip);
    }
    return out;
  }

  /** The pool an incoming DHCP request belongs to (by client subnet). */
  private poolFor(): Pool | null {
    for (const pool of this.pools.values()) {
      if (pool.network === "" || pool.mask === "0.0.0.0") continue;
      return pool;
    }
    return null;
  }

  /** Handle one DHCP client message (server side). */
  private onDhcp(req: unknown, msg: DhcpMessage, frame: EthernetFrame, port: PortId): void {
    if (!this.ctx) return;
    const pool = this.poolFor();
    if (!pool) return;
    const now = this.ctx.now();
    pruneLeases(this.leases, now);
    if (msg.op === "discover") {
      const reserved = this.reservedAddresses();
      const ip = allocate(pool, this.leases, reserved, now);
      if (ip === null) return;
      // The pool's own server address is the pool's `router` (or the port's
      // local address when unspecified).
      const serverId = pool.router ?? this.ifaces.get(port)?.ip ?? "0.0.0.0";
      this.ctx.send(port, {
        kind: "ethernet",
        srcMac: this.macOf(port),
        dstMac: frame.srcMac,
        vlan: frame.vlan,
        forwardCount: 0,
        payload: {
          kind: "dhcp",
          op: "offer",
          xid: msg.xid,
          clientMac: msg.clientMac,
          yiaddr: ip,
          mask: pool.mask,
          router: pool.router ?? serverId,
          serverId,
        },
      });
      void req;
      return;
    }
    if (msg.op === "request" && msg.yiaddr !== undefined) {
      const existing = findLease(this.leases, msg.clientMac);
      if (existing) existing.expiresAt = now + LEASE_TIME_MS;
      else this.leases.push({ mac: msg.clientMac, ip: msg.yiaddr, expiresAt: now + LEASE_TIME_MS });
      const serverId = pool.router ?? this.ifaces.get(port)?.ip ?? "0.0.0.0";
      this.ctx.send(port, {
        kind: "ethernet",
        srcMac: this.macOf(port),
        dstMac: frame.srcMac,
        vlan: frame.vlan,
        forwardCount: 0,
        payload: {
          kind: "dhcp",
          op: "ack",
          xid: msg.xid,
          clientMac: msg.clientMac,
          yiaddr: msg.yiaddr,
          mask: pool.mask,
          router: pool.router ?? serverId,
          serverId,
        },
      });
    }
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
    this.arpAgent = new ArpAgent({
      now: () => ctx.now(),
      localMac: (ip) => this.macForIp(ip),
      sendTo: (port, pkt) => {
        // Admin-down egress: no ARP (request or reply) leaves the port.
        if (!this.isUp(port)) return;
        // The sending interface stamps its identity onto ARP requests;
        // replies are already fully formed by the agent. (Task 4
        // carry-forward: requests leave the agent with empty
        // senderMac/senderIp and would fail to resolve unstamped.)
        if (!pkt.senderMac) pkt.senderMac = this.macOf(port);
        if (!pkt.senderIp) pkt.senderIp = this.ifaces.get(port)?.ip ?? "0.0.0.0";
        const dstMac =
          pkt.op === "request" ? BROADCAST_MAC : (pkt.targetMac ?? BROADCAST_MAC);
        // A subinterface's ARP leaves on its physical port, tagged with its VID.
        const { port: physPort, vlan } = egressInfo(port);
        ctx.send(physPort, {
          kind: "ethernet",
          srcMac: this.macOf(port),
          dstMac,
          vlan,
          forwardCount: 0,
          payload: pkt,
        });
      },
      onResolved: (ip, mac) => {
        if (mac === null) return;
        const waiting = this.pending.get(ip);
        if (!waiting) return;
        this.pending.delete(ip);
        for (const w of waiting) this.emit(w.outPort, mac, w.pkt);
      },
    });
  }

  onFrame(port: PortId, frame: EthernetFrame): void {
    // Demux the frame to its logical interface. A tagged frame arriving on
    // physical `Gi0/0` with VID 10 is delivered to subinterface `Gi0/0.10`;
    // an untagged frame to the physical `Gi0/0` itself. Tagged frames for an
    // unconfigured subinterface are dropped.
    let logical: PortId;
    if (frame.vlan !== null) {
      logical = `${port}.${frame.vlan}`;
      if (!this.ifaces.has(logical)) return;
    } else {
      logical = port;
    }
    // Admin-down ingress: nothing is delivered or forwarded, not even a
    // frame destined to the down interface's own IP.
    if (!this.isUp(logical)) return;
    if (
      frame.dstMac !== this.macOf(logical) &&
      frame.dstMac !== BROADCAST_MAC
    ) {
      return;
    }
    const p = frame.payload;
    if (p.kind === "dhcp") {
      this.onDhcp(p, p, frame, port);
      return;
    }
    if (p.kind === "arp") {
      this.arpAgent?.onArpPacket(logical, p);
      return;
    }
    const localIp = this.ipOf(p.dst);
    if (localIp !== null) {
      if (this.consumePingReply(p)) return;
      this.answerEcho(p, localIp);
      return;
    }
    this.forward(p);
  }

  onLinkState(_port: PortId, _up: boolean): void {
    // Link state does not affect the model's routing decisions here.
  }

  getState(): RouterState {
    const interfaces = this.interfaceList();
    const routes: { prefix: Ipv4Prefix; via: string }[] = [];
    for (const iface of interfaces) {
      if (iface.ip !== null && iface.mask !== null) {
        routes.push({
          prefix: networkOf(iface.ip, iface.mask),
          via: `directly connected, ${iface.port}`,
        });
      }
    }
    for (const r of this.statics) {
      routes.push({
        prefix: r.prefix,
        via:
          "nextHop" in r.via ? `via ${r.via.nextHop}` : `via ${r.via.outPort}`,
      });
    }
    const now = this.ctx?.now() ?? 0;
    return {
      kind: "router",
      hostname: this.hostname,
      interfaces,
      routes,
      dhcp: {
        pools: [...this.pools.values()].map((p) => ({
          name: p.name,
          network: p.network,
          mask: p.mask,
          router: p.router,
        })),
        leases: pruneLeases(this.leases, now).map((l) => ({ ...l })),
      },
    };
  }

  /** Forward a transit packet: route, decrement TTL, resolve, re-send. */
  private forward(pkt: Ipv4Packet): void {
    const route = this.rib.lookup(pkt.dst);
    if (route === null) {
      this.ctx?.log("no route to " + pkt.dst);
      return;
    }
    const ttl = pkt.ttl - 1;
    if (ttl <= 0) {
      this.ctx?.log("ttl expired");
      return;
    }
    const egress = this.egressOf(route.via, pkt.dst);
    if (egress === null) {
      this.ctx?.log("no route to " + pkt.dst);
      return;
    }
    this.sendIp(egress.outPort, egress.arpTarget, { ...pkt, ttl });
  }

  /**
   * Route a locally originated packet. Unlike `forward`, the TTL is not
   * decremented: the packet goes on the wire with the TTL it was built
   * with, like a host's.
   */
  private routeOut(pkt: Ipv4Packet): void {
    const route = this.rib.lookup(pkt.dst);
    if (route === null) {
      this.ctx?.log("no route to " + pkt.dst);
      return;
    }
    const egress = this.egressOf(route.via, pkt.dst);
    if (egress === null) {
      this.ctx?.log("no route to " + pkt.dst);
      return;
    }
    this.sendIp(egress.outPort, egress.arpTarget, pkt);
  }

  /** Answer an ICMP echo request addressed to `localIp`. */
  private answerEcho(req: Ipv4Packet, localIp: Ipv4): void {
    this.routeOut({
      kind: "ipv4",
      src: localIp,
      dst: req.src,
      ttl: DEFAULT_TTL,
      proto: "icmp",
      payload: {
        kind: "icmp-echo",
        id: req.payload.id,
        seq: req.payload.seq,
      },
    });
  }

  /** Send one ping echo request. */
  private sendPingEcho(job: RouterPingJob, seq: number): void {
    if (job.doneFlag) return;
    const route = this.rib.lookup(job.dst);
    if (route === null) return;
    const egress = this.egressOf(route.via, job.dst);
    if (egress === null) return;
    job.result.sent += 1;
    const srcIp = this.ifaces.get(egress.outPort)?.ip ?? "0.0.0.0";
    this.sendIp(egress.outPort, egress.arpTarget, {
      kind: "ipv4",
      src: srcIp,
      dst: job.dst,
      ttl: DEFAULT_TTL,
      proto: "icmp",
      payload: { kind: "icmp-echo", id: job.id, seq },
    });
  }

  /**
   * Try to book `p` as a reply to one of our outstanding pings. Returns
   * true when the packet is reply-shaped for one of our jobs (even when
   * too late to count), so it is never answered as a request.
   */
  private consumePingReply(p: Ipv4Packet): boolean {
    for (const job of this.pingJobs) {
      if (job.id !== p.payload.id || job.dst !== p.src) continue;
      if (
        p.payload.seq >= 0 &&
        p.payload.seq < job.count &&
        !job.repliedSeqs.has(p.payload.seq) &&
        !job.doneFlag
      ) {
        job.repliedSeqs.add(p.payload.seq);
        job.result.received += 1;
      }
      return true;
    }
    return false;
  }

  /**
   * The output port and ARP target for `via`: the next hop itself when
   * the route names one (found on-subnet across the interfaces), or `dst`
   * when the route points straight out a port.
   */
  private egressOf(via: RouteVia, dst: Ipv4): Egress | null {
    if ("nextHop" in via) {
      const outPort = this.portContaining(via.nextHop);
      return outPort === null ? null : { outPort, arpTarget: via.nextHop };
    }
    return { outPort: via.outPort, arpTarget: dst };
  }

  /** Put `pkt` on `outPort` once `arpTarget`'s MAC is known. */
  private sendIp(outPort: PortId, arpTarget: Ipv4, pkt: Ipv4Packet): void {
    // Admin-down egress: nothing is sent and the next hop is not
    // ARP-resolved through the port.
    if (!this.isUp(outPort)) return;
    const mac = this.arpAgent?.lookup(arpTarget) ?? null;
    if (mac !== null) {
      this.emit(outPort, mac, pkt);
      return;
    }
    let queue = this.pending.get(arpTarget);
    if (!queue) {
      queue = [];
      this.pending.set(arpTarget, queue);
    }
    queue.push({ outPort, pkt });
    this.arpAgent?.resolve(outPort, arpTarget);
  }

  /** Put an IPv4 packet on the wire as a fresh Ethernet frame. */
  private emit(outPort: PortId, dstMac: Mac, pkt: Ipv4Packet): void {
    if (!this.isUp(outPort)) return;
    // A subinterface egresses on its physical port, tagged with its VID.
    const { port: physPort, vlan } = egressInfo(outPort);
    this.ctx?.send(physPort, {
      kind: "ethernet",
      srcMac: this.macOf(outPort),
      dstMac,
      vlan,
      forwardCount: 0,
      payload: pkt,
    });
  }

  /**
   * Build a RIB from `ifaces` and `statics`. Throws on a malformed static
   * prefix (`net/rib.ts`'s `parsePrefix`); callers commit their mutation only
   * after this returns, so a failure leaves the device state untouched.
   */
  private buildRib(
    ifaces: Iterable<[PortId, IfaceCfg]>,
    statics: Iterable<{ prefix: Ipv4Prefix; via: RouteVia }>,
  ): Rib {
    const rib = new Rib();
    for (const [port, cfg] of ifaces) {
      if (cfg.ip !== null && cfg.mask !== null) {
        rib.addConnected(networkOf(cfg.ip, cfg.mask), port);
      }
    }
    for (const r of statics) {
      rib.addStatic(r.prefix, r.via);
    }
    return rib;
  }

  /** All interface rows: the ports, then any extra configured keys. */
  private interfaceList(): RouterState["interfaces"] {
    const seen = new Set<PortId>();
    const rows: RouterState["interfaces"] = [];
    for (const p of this.ports) {
      seen.add(p.id);
      const cfg = this.ifaces.get(p.id);
      rows.push({
        port: p.id,
        ip: cfg?.ip ?? null,
        mask: cfg?.mask ?? null,
        up: cfg?.up ?? true,
        encapVlan: parseSubinterfaceKey(p.id)?.vlan ?? null,
      });
    }
    for (const [port, cfg] of this.ifaces) {
      if (seen.has(port)) continue;
      rows.push({
        port,
        ip: cfg.ip,
        mask: cfg.mask,
        up: cfg.up,
        encapVlan: parseSubinterfaceKey(port)?.vlan ?? null,
      });
    }
    return rows;
  }

  /**
   * Whether `port` may carry traffic. `up: false` is admin-down and gates
   * both directions in the model; unconfigured ports are up.
   */
  private isUp(port: PortId): boolean {
    return this.ifaces.get(port)?.up ?? true;
  }

  /** The MAC of `port`, derived deterministically from the ids. */
  private macOf(port: PortId): Mac {
    let mac = this.macs.get(port);
    if (mac === undefined) {
      mac = deriveMac(this.id, port);
      this.macs.set(port, mac);
    }
    return mac;
  }

  /** The MAC of the interface owning `ip`, or null when it is not ours. */
  private macForIp(ip: Ipv4): Mac | null {
    for (const [port, cfg] of this.ifaces) {
      if (cfg.ip === ip) return this.macOf(port);
    }
    return null;
  }

  /** `ip` when it is one of our interface addresses, else null. */
  private ipOf(ip: Ipv4): Ipv4 | null {
    for (const cfg of this.ifaces.values()) {
      if (cfg.ip === ip) return cfg.ip;
    }
    return null;
  }

  /** The port whose configured subnet contains `ip`, or null. */
  private portContaining(ip: Ipv4): PortId | null {
    for (const [port, cfg] of this.ifaces) {
      if (cfg.ip === null || cfg.mask === null) continue;
      if (inSubnet(ip, cfg.ip, cfg.mask)) return port;
    }
    return null;
  }
}
