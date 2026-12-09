/**
 * Shared client-side transport machinery (P5): one-shot TCP/UDP probes
 * with ARP resolution and a deterministic timeout.
 *
 * Model (deliberately small — see docs/divergences.md):
 * - A TCP probe is a single SYN; a listener answers SYN+ACK. No handshake
 *   state machine, no retransmission. Success = a reply arrived before the
 *   timeout.
 * - A UDP probe is one datagram; a listener echoes a datagram back.
 * - Timeouts are virtual time only, so a probe's outcome is a pure
 *   function of the topology and the starting time.
 */
import type { DeviceContext } from "../device";
import type { Ipv4Packet, UdpDatagram } from "../frame";
import type { Ipv4, Mac, PortId } from "../types";

/** The two transports the simulator models. */
export type TransportProto = "tcp" | "udp";

/** Default time a probe waits for its reply, in virtual milliseconds. */
export const PROBE_TIMEOUT_MS = 1000;

/** Base client source port; probe ids step up from here deterministically. */
const EPHEMERAL_BASE = 49152;
const EPHEMERAL_RANGE = 16000;

/** What a caller asks for: a transport probe toward one destination port. */
export interface TransportProbeRequest {
  proto: TransportProto;
  dst: Ipv4;
  port: number;
  /** UDP payload; TCP probes ignore it. */
  data?: string;
}

/** The final (or still-running) outcome of one probe. */
export interface TransportProbeOutcome {
  /** 1 once the probe went on the wire, else 0 (no route/address). */
  sent: number;
  /** 1 when a matching reply was accepted, else 0. */
  received: number;
  success: boolean;
  /** Virtual time at which `success` is final (send + timeout). */
  finalAt: number;
}

/** Handle returned by `probe()`; the outcome fills in as time advances. */
export interface TransportProbeHandle {
  readonly outcome: TransportProbeOutcome;
}

/** Everything a transport client needs from its owning device. */
export interface TransportClientDeps {
  ctx: DeviceContext;
  /** Port the device sends probes out of (its only port, per host model). */
  port: PortId;
  /** The device's own MAC (stamped as the frame source). */
  mac: Mac;
  /** Current interface address / mask / gateway, each possibly unset. */
  localIp(): Ipv4 | null;
  localMask(): Ipv4 | null;
  gateway(): Ipv4 | null;
  /** ARP cache lookup / resolve, delegated to the device's ArpAgent. */
  arpLookup(ip: Ipv4): Mac | null;
  arpResolve(port: PortId, ip: Ipv4): void;
}

function ipv4ToInt(ip: Ipv4): number {
  const [a, b, c, d] = ip.split(".").map(Number);
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

/** One probe in flight. */
interface ActiveProbe {
  req: TransportProbeRequest;
  srcPort: number;
  outcome: TransportProbeOutcome;
  sentAt: number | null;
  replied: boolean;
  timedOut: boolean;
}

export class TransportClient {
  private readonly deps: TransportClientDeps;
  /** Probes waiting on ARP for their next hop, in request order. */
  private readonly pending = new Map<Ipv4, ActiveProbe[]>();
  private readonly active = new Set<ActiveProbe>();
  private nextId = 1;

  constructor(deps: TransportClientDeps) {
    this.deps = deps;
  }

  /**
   * Start one probe. The frame goes out after `delayMs` of virtual time
   * (so a caller can space probes deterministically); the outcome is final
   * at `send time + PROBE_TIMEOUT_MS`.
   */
  probe(req: TransportProbeRequest, delayMs = 0): TransportProbeHandle {
    const outcome: TransportProbeOutcome = {
      sent: 0,
      received: 0,
      success: false,
      finalAt: this.deps.ctx.now(),
    };
    const probe: ActiveProbe = {
      req,
      srcPort: EPHEMERAL_BASE + (this.nextId++ % EPHEMERAL_RANGE),
      outcome,
      sentAt: null,
      replied: false,
      timedOut: false,
    };
    const ip = this.deps.localIp();
    const mask = this.deps.localMask();
    if (ip === null || mask === null) return { outcome };
    const nextHop = this.onSubnet(req.dst, ip, mask) ? req.dst : this.deps.gateway();
    if (nextHop === null) return { outcome };
    this.active.add(probe);
    this.deps.ctx.schedule(delayMs, () => {
      const mac = this.deps.arpLookup(nextHop);
      if (mac !== null) {
        this.sendProbe(probe, mac);
        return;
      }
      let queue = this.pending.get(nextHop);
      if (!queue) {
        queue = [];
        this.pending.set(nextHop, queue);
      }
      queue.push(probe);
      this.deps.arpResolve(this.deps.port, nextHop);
    });
    return { outcome };
  }

  /** The ARP agent learned `ip`; release any probes waiting on it. */
  onResolved(ip: Ipv4, mac: Mac): void {
    const queue = this.pending.get(ip);
    if (queue === undefined) return;
    this.pending.delete(ip);
    for (const probe of queue) this.sendProbe(probe, mac);
  }

  /**
   * Consume an inbound TCP/UDP packet addressed to this device. Returns
   * true when it matched an outstanding probe (so the caller stops there).
   */
  acceptReply(pkt: Ipv4Packet): boolean {
    if (pkt.proto === "icmp") return false;
    const payload = pkt.payload;
    for (const probe of this.active) {
      if (probe.req.dst !== pkt.src) continue;
      if (payload.dstPort !== probe.srcPort) continue;
      if (payload.srcPort !== probe.req.port) continue;
      if (probe.replied || probe.timedOut) continue;
      // TCP: only a SYN+ACK counts. UDP: any datagram from the target port.
      if (payload.kind === "tcp" && !(payload.syn && payload.ack)) continue;
      probe.replied = true;
      probe.outcome.received = 1;
      probe.outcome.success = true;
      return true;
    }
    return false;
  }

  private sendProbe(probe: ActiveProbe, dstMac: Mac): void {
    if (probe.replied || probe.timedOut || probe.sentAt !== null) return;
    const ctx = this.deps.ctx;
    const src = this.deps.localIp();
    if (src === null) return;
    probe.sentAt = ctx.now();
    probe.outcome.sent = 1;
    probe.outcome.finalAt = probe.sentAt + PROBE_TIMEOUT_MS;
    if (probe.req.proto === "tcp") {
      ctx.send(this.deps.port, {
        kind: "ethernet",
        srcMac: this.deps.mac,
        dstMac,
        vlan: null,
        forwardCount: 0,
        payload: {
          kind: "ipv4",
          src,
          dst: probe.req.dst,
          ttl: 64,
          proto: "tcp",
          payload: {
            kind: "tcp",
            srcPort: probe.srcPort,
            dstPort: probe.req.port,
            seq: 0,
            syn: true,
            ack: false,
          },
        },
      });
    } else {
      ctx.send(this.deps.port, {
        kind: "ethernet",
        srcMac: this.deps.mac,
        dstMac,
        vlan: null,
        forwardCount: 0,
        payload: {
          kind: "ipv4",
          src,
          dst: probe.req.dst,
          ttl: 64,
          proto: "udp",
          payload: {
            kind: "udp",
            srcPort: probe.srcPort,
            dstPort: probe.req.port,
            data: probe.req.data ?? "probe",
          },
        },
      });
    }
    ctx.schedule(PROBE_TIMEOUT_MS, () => {
      probe.timedOut = true;
    });
  }

  private onSubnet(dst: Ipv4, ip: Ipv4, mask: Ipv4): boolean {
    const m = ipv4ToInt(mask);
    return ((ipv4ToInt(dst) & m) >>> 0) === ((ipv4ToInt(ip) & m) >>> 0);
  }
}

/** Build a UDP reply payload echoing `req`'s data (listener side). */
export function udpReplyTo(req: UdpDatagram, srcPort: number): UdpDatagram {
  return {
    kind: "udp",
    srcPort,
    dstPort: req.srcPort,
    data: req.data === "" ? "reply" : req.data,
  };
}

/**
 * A host-like device (pc, laptop, server) that can originate transport
 * probes. `SimHost` drives this for lab connectivity checks.
 */
export interface TransportCapable {
  probeTransport(
    proto: TransportProto,
    dst: Ipv4,
    port: number,
  ): TransportProbeHandle;
}