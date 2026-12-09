import type {
  DeviceContext,
  DeviceModel,
  PortInfo,
} from "../device";
import type { DhcpMessage, EthernetFrame, IcmpEcho, Ipv4Packet, IcmpIpv4Packet } from "../frame";
import { ArpAgent } from "../net/arp";
import {
  TransportClient,
  type TransportProto,
  type TransportProbeHandle,
} from "../net/transport";
import type { Ipv4, Mac, PortId } from "../types";
import { deriveMac } from "../types";
import {
  PING_COUNT,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
  schedulePing,
} from "./pingScaffold";

export { PING_COUNT, PING_INTERVAL_MS, PING_TIMEOUT_MS };

/** Initial IP TTL on originated packets. */
export const DEFAULT_TTL = 64;

const BROADCAST_MAC = "ff:ff:ff:ff:ff:ff";
const PC_PORT: PortId = "Eth0";

/** Aggregated outcome of a ping job. */
export interface PingResult {
  sent: number;
  received: number;
  /** Round-trip times of received replies, in milliseconds. */
  rtts: number[];
}

/** A running (or finished) ping. Filled by scheduled simulation events. */
export interface PingJob {
  readonly done: boolean;
  readonly result: PingResult;
}

/** JSON-serializable snapshot of a PC's state. */
export interface PcState {
  kind: "pc";
  ip: Ipv4 | null;
  mask: Ipv4 | null;
  gateway: Ipv4 | null;
  arp: { ip: Ipv4; mac: Mac }[];
  /** Where the current address came from (static by default). */
  ipSource: "static" | "dhcp";
}

interface SeqState {
  sentAt: number | null;
  timedOut: boolean;
  replied: boolean;
}

/**
 * Ping bookkeeping; the owning `Pc` drives it (sends, timers, replies).
 */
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
  const parts = ip.split(".");
  return (
    ((Number(parts[0]) << 24) |
      (Number(parts[1]) << 16) |
      (Number(parts[2]) << 8) |
      Number(parts[3])) >>>
    0
  );
}

/**
 * A simulated PC: one Ethernet port, an IP configuration, an ARP cache
 * (via `ArpAgent`), ICMP echo answering, and ping jobs.
 */
export class Pc implements DeviceModel {
  readonly id: string;
  readonly kind = "pc" as const;
  readonly ports: PortInfo[] = [{ id: PC_PORT }];
  readonly mac: Mac;

  private ctx: DeviceContext | null = null;
  private arpAgent: ArpAgent | null = null;
  private transport: TransportClient | null = null;
  private ip: Ipv4 | null = null;
  private mask: Ipv4 | null = null;
  private gateway: Ipv4 | null = null;
  private readonly arpSeen = new Map<Ipv4, Mac>();
  private readonly pending = new Map<Ipv4, { job: PingJobImpl; seq: number }[]>();
  private readonly jobs: PingJobImpl[] = [];
  private nextIcmpId: number;
  private ipSource: "static" | "dhcp" = "static";
  /** The outstanding DHCP transaction id, or null when no exchange runs. */
  private dhcpXid: number | null = null;

  constructor(id: string) {
    this.id = id;
    this.mac = deriveMac(id, PC_PORT);
    // Seed echo ids from the MAC so concurrent jobs on different PCs are
    // unlikely to collide (replies are matched on (id, seq, src)).
    const tail = this.mac.slice(-5).replace(":", "");
    this.nextIcmpId = (parseInt(tail, 16) || 1) & 0xffff;
  }

  setIp(ip: Ipv4, mask: Ipv4): void {
    this.ip = ip;
    this.mask = mask;
    this.ipSource = "static";
  }

  setGateway(ip: Ipv4): void {
    this.gateway = ip;
  }

  /**
   * Begin a DHCP exchange: broadcast a discover on the wire and clear the
   * current address until an ACK lands. The transaction id is derived from
   * the MAC so a retry is deterministic.
   */
  startDhcp(): void {
    if (!this.ctx) return;
    const xid = (parseInt(this.mac.slice(-5).replace(/:/g, ""), 16) || 1) & 0xffff;
    this.dhcpXid = xid;
    this.ip = null;
    this.mask = null;
    this.gateway = null;
    this.ipSource = "dhcp";
    this.ctx.send(PC_PORT, {
      kind: "ethernet",
      srcMac: this.mac,
      dstMac: BROADCAST_MAC,
      vlan: null,
      forwardCount: 0,
      payload: {
        kind: "dhcp",
        op: "discover",
        xid,
        clientMac: this.mac,
      },
    });
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
    this.transport = new TransportClient({
      ctx,
      port: PC_PORT,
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
        // The sending interface stamps its identity onto ARP requests;
        // replies are already fully formed by the agent.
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
        this.transport?.onResolved(ip, mac);
      },
    });
  }

  /**
   * Ping `dst`. Echo requests go out every `intervalMs`; each reply is
   * awaited for `timeoutMs`; the job is done once the last echo's
   * outcome is final, i.e. `(count - 1) * intervalMs + timeoutMs` after
   * the ping starts.
   */
  ping(
    dst: Ipv4,
    opts?: { count?: number; intervalMs?: number; timeoutMs?: number },
  ): PingJob {
    const ctx = this.ctx;
    if (!ctx) {
      throw new Error(`Pc ${this.id} is not attached to an engine`);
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
    if (p.kind === "dhcp") {
      this.onDhcp(p);
      return;
    }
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
    // A PC listens on nothing: a tcp/udp packet is only interesting as
    // the reply to one of our probes. Anything else is silently dropped.
    this.transport?.acceptReply(p);
  }

  /** Send one TCP/UDP probe toward `dst`:`port` (see `TransportClient`). */
  probeTransport(
    proto: TransportProto,
    dst: Ipv4,
    port: number,
  ): TransportProbeHandle {
    if (!this.transport) {
      throw new Error(`Pc ${this.id} is not attached to an engine`);
    }
    return this.transport.probe({ proto, dst, port });
  }

  onLinkState(_port: PortId, _up: boolean): void {
    // Sends on a down link are dropped by the link itself.
  }

  getState(): PcState {
    const arp: { ip: Ipv4; mac: Mac }[] = [];
    if (this.arpAgent) {
      for (const ip of this.arpSeen.keys()) {
        const mac = this.arpAgent.lookup(ip);
        if (mac !== null) arp.push({ ip, mac });
      }
    }
    return {
      kind: "pc",
      ip: this.ip,
      mask: this.mask,
      gateway: this.gateway,
      arp,
      ipSource: this.ipSource,
    };
  }

  /**
   * DHCP client state machine: an OFFER for our transaction id makes us
   * send a REQUEST (we accept the first server we hear); an ACK for that
   * xid installs the lease and ends the exchange. Other messages are
   * ignored, so a stray or duplicate server reply is harmless.
   */
  private onDhcp(msg: DhcpMessage): void {
    if (this.ctx === null) return;
    if (this.dhcpXid === null || msg.xid !== this.dhcpXid) return;
    if (msg.op === "offer") {
      this.ctx.send(PC_PORT, {
        kind: "ethernet",
        srcMac: this.mac,
        dstMac: BROADCAST_MAC,
        vlan: null,
        forwardCount: 0,
        payload: {
          kind: "dhcp",
          op: "request",
          xid: this.dhcpXid,
          clientMac: this.mac,
          yiaddr: msg.yiaddr,
          serverId: msg.serverId,
        },
      });
      return;
    }
    if (msg.op === "ack" && msg.yiaddr !== undefined && msg.mask !== undefined) {
      this.ip = msg.yiaddr;
      this.mask = msg.mask;
      if (msg.router !== undefined) this.gateway = msg.router;
      this.ipSource = "dhcp";
      this.dhcpXid = null;
    }
  }

  /** One echo attempt: emitted at `seq * intervalMs` into the ping. */
  private runAttempt(job: PingJobImpl, seq: number): void {
    const ctx = this.ctx;
    if (!ctx || job.doneFlag) return;
    if (this.ip === null || this.mask === null) return;
    job.result.sent += 1;
    job.seqs.set(seq, { sentAt: null, timedOut: false, replied: false });
    // Next hop: the destination itself on-subnet, else the gateway.
    const nextHop = this.onSubnet(job.dst) ? job.dst : this.gateway;
    if (nextHop === null) return; // off-subnet and no gateway: drop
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
      this.arpAgent?.resolve(PC_PORT, nextHop);
    }
  }

  /** Put a queued echo request on the wire once its next hop resolved. */
  private sendEchoFrame(job: PingJobImpl, seq: number, dstMac: Mac): void {
    const ctx = this.ctx;
    const st = job.seqs.get(seq);
    if (!ctx || !st || this.ip === null) return;
    if (job.doneFlag || st.sentAt !== null) return;
    st.sentAt = ctx.now();
    ctx.send(PC_PORT, {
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

  /**
   * Try to book `echo` as a reply to one of our outstanding requests.
   * Returns true when the packet is reply-shaped for one of our jobs
   * (even when too late to count), so it is never answered as a request.
   */
  private consumeReply(src: Ipv4, echo: IcmpEcho): boolean {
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

  /** Answer an ICMP echo request destined to us (roles and MACs swapped). */
  private sendEchoReply(frame: EthernetFrame, req: IcmpIpv4Packet): void {
    const ctx = this.ctx;
    if (!ctx || this.ip === null) return;
    ctx.send(PC_PORT, {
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
    return (
      ((ipv4ToInt(dst) & m) >>> 0) === ((ipv4ToInt(this.ip) & m) >>> 0)
    );
  }
}
