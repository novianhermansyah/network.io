/**
 * A wireless laptop (P4): host behaviour identical to `Pc`, but its only
 * port is `Radio0`, which links to an AP's `Radio0` instead of a cable to
 * a switch. The AP still gates traffic on association — a laptop that is
 * not associated sees nothing, like a real client that never joined.
 */
import type { DeviceContext, DeviceModel, PortInfo } from "../device";
import type { DhcpMessage, EthernetFrame, Ipv4Packet, IcmpIpv4Packet } from "../frame";
import { ArpAgent } from "../net/arp";
import {
  TransportClient,
  type TransportProto,
  type TransportProbeHandle,
} from "../net/transport";
import type { Ipv4, Mac, PortId } from "../types";
import { deriveMac } from "../types";
import type { PingJob, PingResult } from "./pc";
import { DEFAULT_TTL, PING_COUNT, PING_INTERVAL_MS, PING_TIMEOUT_MS } from "./pc";
import { schedulePing } from "./pingScaffold";

const BROADCAST_MAC = "ff:ff:ff:ff:ff:ff";
const RADIO_PORT: PortId = "Radio0";

/** JSON-serializable snapshot of a laptop's state. */
export interface LaptopState {
  kind: "laptop";
  ip: Ipv4 | null;
  mask: Ipv4 | null;
  gateway: Ipv4 | null;
  arp: { ip: Ipv4; mac: Mac }[];
  ipSource: "static" | "dhcp";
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

export class Laptop implements DeviceModel {
  readonly id: string;
  readonly kind = "laptop" as const;
  readonly ports: PortInfo[] = [{ id: RADIO_PORT }];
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
  private dhcpXid: number | null = null;

  constructor(id: string) {
    this.id = id;
    this.mac = deriveMac(id, RADIO_PORT);
    const tail = this.mac.slice(-5).replace(/:/g, "");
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
   * Send a join request naming `ssid`. The AP decides whether to associate
   * us (radio on + SSID matches); this side only broadcasts the ask.
   */
  joinWireless(ssid: string): void {
    if (!this.ctx) return;
    this.ctx.send(RADIO_PORT, {
      kind: "ethernet",
      srcMac: this.mac,
      dstMac: BROADCAST_MAC,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "assoc", ssid },
    });
  }

  startDhcp(): void {
    if (!this.ctx) return;
    const xid = (parseInt(this.mac.slice(-5).replace(/:/g, ""), 16) || 1) & 0xffff;
    this.dhcpXid = xid;
    this.ip = null;
    this.mask = null;
    this.gateway = null;
    this.ipSource = "dhcp";
    this.ctx.send(RADIO_PORT, {
      kind: "ethernet",
      srcMac: this.mac,
      dstMac: BROADCAST_MAC,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "dhcp", op: "discover", xid, clientMac: this.mac },
    });
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
    this.transport = new TransportClient({
      ctx,
      port: RADIO_PORT,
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
        this.transport?.onResolved(ip, mac);
      },
    });
  }

  ping(
    dst: Ipv4,
    opts?: { count?: number; intervalMs?: number; timeoutMs?: number },
  ): PingJob {
    const ctx = this.ctx;
    if (!ctx) throw new Error(`Laptop ${this.id} is not attached to an engine`);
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
    this.transport?.acceptReply(p);
  }

  /** Send one TCP/UDP probe toward `dst`:`port` (see `TransportClient`). */
  probeTransport(
    proto: TransportProto,
    dst: Ipv4,
    port: number,
  ): TransportProbeHandle {
    if (!this.transport) {
      throw new Error(`Laptop ${this.id} is not attached to an engine`);
    }
    return this.transport.probe({ proto, dst, port });
  }

  onLinkState(_port: PortId, _up: boolean): void {
    // Sends on a down link are dropped by the link itself.
  }

  getState(): LaptopState {
    const arp: { ip: Ipv4; mac: Mac }[] = [];
    if (this.arpAgent) {
      for (const ip of this.arpSeen.keys()) {
        const mac = this.arpAgent.lookup(ip);
        if (mac !== null) arp.push({ ip, mac });
      }
    }
    return {
      kind: "laptop",
      ip: this.ip,
      mask: this.mask,
      gateway: this.gateway,
      arp,
      ipSource: this.ipSource,
    };
  }

  private onDhcp(msg: DhcpMessage): void {
    if (this.ctx === null) return;
    if (this.dhcpXid === null || msg.xid !== this.dhcpXid) return;
    if (msg.op === "offer") {
      this.ctx.send(RADIO_PORT, {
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
      this.arpAgent?.resolve(RADIO_PORT, nextHop);
    }
  }

  private sendEchoFrame(job: PingJobImpl, seq: number, dstMac: Mac): void {
    const ctx = this.ctx;
    const st = job.seqs.get(seq);
    if (!ctx || !st || this.ip === null) return;
    if (job.doneFlag || st.sentAt !== null) return;
    st.sentAt = ctx.now();
    ctx.send(RADIO_PORT, {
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
    ctx.send(RADIO_PORT, {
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
        payload: { kind: "icmp-echo", id: req.payload.id, seq: req.payload.seq },
      },
    });
  }

  private onSubnet(dst: Ipv4): boolean {
    if (this.ip === null || this.mask === null) return false;
    const m = ipv4ToInt(this.mask);
    return ((ipv4ToInt(dst) & m) >>> 0) === ((ipv4ToInt(this.ip) & m) >>> 0);
  }
}