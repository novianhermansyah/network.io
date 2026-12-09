/**
 * A simulated server: a P5 transport-aware host like the PC (one Ethernet
 * port, ARP, ICMP echo answering, plus TCP/UDP listeners waiting for
 * probe frames).
 *
 * Services are configuration state and listeners are jobs: a lab turns
 * one on with a CLI line and checks it through the device's state, which
 * keeps the engine deterministic while making "the DNS server must be
 * running" a gradeable objective.
 *
 * Divergence note (docs/divergences.md #20): there is no real HTTP/DNS
 * request modelling — a "running" service answers nothing; it is a
 * switchable flag learners set and labs verify.
 */
import type { DeviceContext, DeviceModel, PortInfo } from "../device";
import type {
  EthernetFrame,
  IcmpIpv4Packet,
  Ipv4Packet,
} from "../frame";
import { SERVER_SERVICE_LISTENERS } from "../frame";
import { ArpAgent } from "../net/arp";
import {
  TransportClient,
  type TransportProto,
  type TransportProbeHandle,
  udpReplyTo,
} from "../net/transport";
import type { Ipv4, Mac, PortId } from "../types";
import { deriveMac } from "../types";
import {
  DEFAULT_TTL,
  PING_COUNT,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
  type PingJob,
  type PingResult,
} from "./pc";
import { schedulePing } from "./pingScaffold";

export { PING_COUNT, PING_INTERVAL_MS, PING_TIMEOUT_MS, DEFAULT_TTL };

const BROADCAST_MAC = "ff:ff:ff:ff:ff:ff";
const SERVER_PORT: PortId = "Eth0";

/** The services a server can run. */
export const SERVER_SERVICES = ["dns", "http", "dhcp"] as const;
export type ServiceName = (typeof SERVER_SERVICES)[number];

/** JSON-serializable snapshot of a server's state. */
export interface ServerState {
  kind: "server";
  ip: Ipv4 | null;
  mask: Ipv4 | null;
  gateway: Ipv4 | null;
  arp: { ip: Ipv4; mac: Mac }[];
  /** Every service with its running flag (all listed, not just running). */
  services: Record<ServiceName, boolean>;
  /**
   * Transport listeners (P5). `tcp`/`udp` are arrays of `port:service`
   * strings (port first, so lexicographic order is numeric), one entry per
   * started listener — an array because the lab path grammar indexes
   * arrays, not objects. Empty until a service is started; `service http
   * on` makes `listeners.tcp` contain `"80:http"`, and a lab can assert
   * `listeners.tcp` contains `"80:http"`.
   */
  listeners: { tcp: string[]; udp: string[] };
}

interface SeqState {
  sentAt: number | null;
  timedOut: boolean;
  replied: boolean;
}

class PingJobImpl implements PingJob {
  readonly id: number;
  readonly dst: Ipv4;
  readonly count: number;
  readonly timeoutMs: number;
  readonly result: PingResult = { sent: 0, received: 0, rtts: [] };
  readonly seqs = new Map<number, SeqState>();
  doneFlag = false;
  constructor(id: number, dst: Ipv4, count: number, timeoutMs: number) {
    this.id = id;
    this.dst = dst;
    this.count = count;
    this.timeoutMs = timeoutMs;
  }
  get done(): boolean {
    return this.doneFlag;
  }
}

function ipv4ToInt(ip: Ipv4): number {
  const [a, b, c, d] = ip.split(".").map(Number);
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

/** Whether `name` is a known service (CLI validation). */
export function isServiceName(name: string): name is ServiceName {
  return (SERVER_SERVICES as readonly string[]).includes(name);
}

export class Server implements DeviceModel {
  readonly id: string;
  readonly kind = "server" as const;
  readonly ports: PortInfo[] = [{ id: SERVER_PORT }];
  readonly mac: Mac;

  private ctx: DeviceContext | null = null;
  private arpAgent: ArpAgent | null = null;
  private transport: TransportClient | null = null;
  private ip: Ipv4 | null = null;
  private mask: Ipv4 | null = null;
  private gateway: Ipv4 | null = null;
  private readonly arpSeen = new Map<Ipv4, Mac>();
  private readonly pending = new Map<Ipv4, { job: PingJobImpl; seq: number }[]>();
  /** Transport replies waiting on ARP for their next hop. */
  private readonly pendingReplies = new Map<Ipv4, Ipv4Packet[]>();
  private readonly jobs: PingJobImpl[] = [];
  private nextIcmpId: number;
  private readonly services: Record<ServiceName, boolean> = {
    dns: false,
    http: false,
    dhcp: false,
  };
  /** Started transport listeners, `port:service` strings (tcp/udp). */
  private readonly listeners: { tcp: string[]; udp: string[] } = {
    tcp: [],
    udp: [],
  };

  constructor(id: string) {
    this.id = id;
    this.mac = deriveMac(id, SERVER_PORT);
    const tail = this.mac.slice(-5).replace(":", "");
    this.nextIcmpId = (parseInt(tail, 16) || 1) & 0xffff;
  }

  /**
   * Turn one service on or off; unknown names are ignored. A running
   * service is exactly a set of transport listeners (see
   * `SERVER_SERVICE_LISTENERS`), so `http on` really answers TCP 80.
   */
  setService(name: ServiceName, running: boolean): void {
    this.services[name] = running;
    // Rebuild both tables from the full flag set: idempotent, and stale
    // entries can never survive a stop/start cycle.
    this.listeners.tcp = [];
    this.listeners.udp = [];
    const runningNames = (Object.keys(this.services) as ServiceName[]).filter(
      (s) => this.services[s],
    );
    for (const svc of runningNames) {
      for (const l of SERVER_SERVICE_LISTENERS[svc]) {
        this.listeners[l.proto].push(`${l.port}:${svc}`);
      }
    }
    for (const proto of ["tcp", "udp"] as const) {
      this.listeners[proto].sort((a, b) => Number(a.split(":")[0]) - Number(b.split(":")[0]));
    }
  }

  /** Whether `name` is a known service. */
  static hasService(name: string): boolean {
    return isServiceName(name);
  }

  setIp(ip: Ipv4, mask: Ipv4): void {
    this.ip = ip;
    this.mask = mask;
  }

  setGateway(ip: Ipv4): void {
    this.gateway = ip;
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
    this.transport = new TransportClient({
      ctx,
      port: SERVER_PORT,
      mac: this.mac,
      localIp: () => this.ip,
      localMask: () => this.mask,
      gateway: () => this.gateway,
      arpLookup: (ip) => this.arpAgent?.lookup(ip) ?? null,
      arpResolve: (port, ip) => this.arpAgent?.resolve(port, ip),
    });
    this.arpAgent = new ArpAgent({
      now: () => ctx.now(),
      localMac: (ip) => (ip === this.ip ? this.mac : null),
      sendTo: (port, pkt) => {
        if (!pkt.senderMac) pkt.senderMac = this.mac;
        if (!pkt.senderIp) pkt.senderIp = this.ip ?? "0.0.0.0";
        const dstMac =
          pkt.op === "request" ? BROADCAST_MAC : (pkt.targetMac ?? BROADCAST_MAC);
        ctx.send(port, {
          kind: "ethernet",
          srcMac: this.mac,
          dstMac,
          vlan: null,
          forwardCount: 0,
          payload: pkt,
        });
      },
      onResolved: (ip, mac) => {
        if (mac === null || ip === this.ip) return;
        this.arpSeen.set(ip, mac);
        const waiting = this.pending.get(ip);
        if (waiting) {
          this.pending.delete(ip);
          for (const w of waiting) this.sendEchoFrame(w.job, w.seq, mac);
        }
        const replies = this.pendingReplies.get(ip);
        if (replies) {
          this.pendingReplies.delete(ip);
          for (const r of replies) this.sendIpv4(SERVER_PORT, mac, r);
        }
        this.transport?.onResolved(ip, mac);
      },
    });
  }

  /** Ping `dst` like a PC does (same timings, same job shape). */
  ping(
    dst: Ipv4,
    opts?: { count?: number; intervalMs?: number; timeoutMs?: number },
  ): PingJob {
    const ctx = this.ctx;
    if (!ctx) {
      throw new Error(`Server ${this.id} is not attached to an engine`);
    }
    const count = opts?.count ?? PING_COUNT;
    const intervalMs = opts?.intervalMs ?? PING_INTERVAL_MS;
    const timeoutMs = opts?.timeoutMs ?? PING_TIMEOUT_MS;
    const job = new PingJobImpl(this.nextIcmpId++, dst, count, timeoutMs);
    this.jobs.push(job);
    schedulePing(
      ctx,
      count,
      intervalMs,
      timeoutMs,
      (seq) => this.runAttempt(job, seq),
      () => {
        job.doneFlag = true;
      },
    );
    return job;
  }

  onFrame(port: PortId, frame: EthernetFrame): void {
    if (frame.dstMac !== this.mac && frame.dstMac !== BROADCAST_MAC) return;
    const p = frame.payload;
    if (p.kind === "arp") {
      this.arpAgent?.onArpPacket(port, p);
      return;
    }
    if (p.kind !== "ipv4") return;
    if (this.ip === null || p.dst !== this.ip) return;
    if (p.proto === "icmp") {
      if (this.consumeReply(p.src, p.payload)) return;
      this.sendEchoReply(frame, p);
      return;
    }
    this.answerTransport(port, frame, p);
    // Pass TCP/UDP replies into the transport client (same as a PC/laptop).
    this.transport?.acceptReply(p);
  }

  /** Send one TCP/UDP probe toward `dst`:`port` (see `TransportClient`). */
  probeTransport(
    proto: "tcp" | "udp",
    dst: Ipv4,
    port: number,
  ): TransportProbeHandle {
    if (!this.transport) {
      throw new Error(`Server ${this.id} is not attached to an engine`);
    }
    return this.transport.probe({ proto, dst, port });
  }

  /**
   * Answer a TCP SYN / UDP datagram for a started listener: SYN+ACK for
   * an open TCP port, the echoed datagram for an open UDP port, silence
   * otherwise (a closed port drops silently).
   */
  private answerTransport(
    port: PortId,
    frame: EthernetFrame,
    pkt: Extract<Ipv4Packet, { proto: "tcp" | "udp" }>,
  ): void {
    const ctx = this.ctx;
    if (ctx === null || this.ip === null) return;
    const payload = pkt.payload;
    const open = this.listeners[pkt.proto].some(
      (e) => Number(e.split(":")[0]) === payload.dstPort,
    );
    if (!open) return;
    const reply: Ipv4Packet =
      pkt.proto === "tcp"
        ? {
            kind: "ipv4",
            src: this.ip,
            dst: pkt.src,
            ttl: DEFAULT_TTL,
            proto: "tcp",
            payload: {
              kind: "tcp",
              srcPort: pkt.payload.dstPort,
              dstPort: pkt.payload.srcPort,
              seq: 0,
              syn: true,
              ack: true,
            },
          }
        : {
            kind: "ipv4",
            src: this.ip,
            dst: pkt.src,
            ttl: DEFAULT_TTL,
            proto: "udp",
            payload: udpReplyTo(pkt.payload, pkt.payload.dstPort),
          };
    // Route the reply like a host: on-subnet straight to the peer,
    // off-subnet via the default gateway (so a NAT'd source only works
    // when the gateway can translate it back).
    const nextHop = this.onSubnet(pkt.src) ? pkt.src : this.gateway;
    if (nextHop === null) {
      ctx.log(`server ${this.id}: no route to ${pkt.src} for transport reply`);
      return;
    }
    const dstMac = this.arpAgent?.lookup(nextHop) ?? null;
    if (dstMac === null) {
      let queue = this.pendingReplies.get(nextHop);
      if (!queue) {
        queue = [];
        this.pendingReplies.set(nextHop, queue);
      }
      queue.push(reply);
      this.arpAgent?.resolve(port, nextHop);
      return;
    }
    this.sendIpv4(port, dstMac, reply);
  }

  /** Emit one IPv4 packet to a resolved MAC on `port`. */
  private sendIpv4(port: PortId, dstMac: Mac, pkt: Ipv4Packet): void {
    this.ctx?.send(port, {
      kind: "ethernet",
      srcMac: this.mac,
      dstMac,
      vlan: null,
      forwardCount: 0,
      payload: pkt,
    });
  }

  /** The service name listening on `port` for `proto`, or "" when none. */
  private serviceOn(port: number, proto: "tcp" | "udp"): string {
    const entry = this.listeners[proto].find(
      (e) => Number(e.split(":")[0]) === port,
    );
    return entry ? entry.split(":")[1] : "";
  }

  onLinkState(_port: PortId, _up: boolean): void {
    // Sends on a down link are dropped by the link itself.
  }

  getState(): ServerState {
    const arp: { ip: Ipv4; mac: Mac }[] = [];
    if (this.arpAgent) {
      for (const ip of this.arpSeen.keys()) {
        const mac = this.arpAgent.lookup(ip);
        if (mac !== null) arp.push({ ip, mac });
      }
    }
    return {
      kind: "server",
      ip: this.ip,
      mask: this.mask,
      gateway: this.gateway,
      arp,
      services: { ...this.services },
      listeners: {
        tcp: [...this.listeners.tcp],
        udp: [...this.listeners.udp],
      },
    };
  }

  private runAttempt(job: PingJobImpl, seq: number): void {
    const ctx = this.ctx;
    if (!ctx || job.doneFlag) return;
    if (this.ip === null || this.mask === null) return;
    job.result.sent += 1;
    job.seqs.set(seq, { sentAt: null, timedOut: false, replied: false });
    const nextHop = this.onSubnet(job.dst) ? job.dst : this.gateway;
    if (nextHop === null) return;
    const mac = this.arpAgent?.lookup(nextHop) ?? null;
    if (mac !== null) {
      this.sendEchoFrame(job, seq, mac);
    } else {
      let queue = this.pending.get(nextHop);
      if (!queue) {
        queue = [];
        this.pending.set(nextHop, queue);
      }
      queue.push({ job, seq });
      this.arpAgent?.resolve(SERVER_PORT, nextHop);
    }
  }

  private sendEchoFrame(job: PingJobImpl, seq: number, dstMac: Mac): void {
    const ctx = this.ctx;
    const st = job.seqs.get(seq);
    if (!ctx || !st || this.ip === null) return;
    if (job.doneFlag || st.sentAt !== null) return;
    st.sentAt = ctx.now();
    ctx.send(SERVER_PORT, {
      kind: "ethernet",
      srcMac: this.mac,
      dstMac,
      vlan: null,
      forwardCount: 0,
      payload: {
        kind: "ipv4",
        src: this.ip,
        dst: job.dst,
        ttl: DEFAULT_TTL,
        proto: "icmp",
        payload: { kind: "icmp-echo", id: job.id, seq },
      },
    });
    ctx.schedule(job.timeoutMs, () => {
      st.timedOut = true;
    });
  }

  private consumeReply(src: Ipv4, echo: { id: number; seq: number }): boolean {
    for (const job of this.jobs) {
      if (job.id !== echo.id || job.dst !== src) continue;
      const st = job.seqs.get(echo.seq);
      if (st && !st.replied && !st.timedOut && st.sentAt !== null && !job.doneFlag) {
        st.replied = true;
        job.result.received += 1;
        job.result.rtts.push((this.ctx as DeviceContext).now() - st.sentAt);
      }
      return true;
    }
    return false;
  }

  private sendEchoReply(frame: EthernetFrame, req: IcmpIpv4Packet): void {
    const ctx = this.ctx;
    if (!ctx || this.ip === null) return;
    ctx.send(SERVER_PORT, {
      kind: "ethernet",
      srcMac: this.mac,
      dstMac: frame.srcMac,
      vlan: null,
      forwardCount: 0,
      payload: {
        kind: "ipv4",
        src: this.ip,
        dst: req.src,
        ttl: DEFAULT_TTL,
        proto: "icmp",
        payload: {
          kind: "icmp-echo",
          id: req.payload.id,
          seq: req.payload.seq,
        },
      },
    });
  }

  private onSubnet(dst: Ipv4): boolean {
    if (this.ip === null || this.mask === null) return false;
    const m = ipv4ToInt(this.mask);
    return ((ipv4ToInt(dst) & m) >>> 0) === ((ipv4ToInt(this.ip) & m) >>> 0);
  }
}