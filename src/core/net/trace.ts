/**
 * Frame trace (P5): a bounded, deterministic log of every link delivery
 * the engine performs. This is the data behind the Packet-Tracer-style
 * "send next packet" inspector and the scene's link highlight.
 *
 * A `TraceEntry` records one delivery on one link: when it left the source
 * port, where it is headed, and the shape of the payload (never a deep
 * copy — just the fields a learner needs to read it). `FrameTracer` keeps
 * a fixed-size ring so an unattended sim cannot grow memory without bound.
 *
 * Determinism: entries are appended in delivery order with the engine's
 * virtual `now()`; a fresh engine always records the same sequence for the
 * same request sequence. `formatFrame` turns one entry into the layered
 * text the inspector renders — pure, no DOM, no clock.
 */
import type { EthernetFrame } from "../frame";
import type { EndpointRef } from "../types";

/** One recorded delivery on a link (departure from `from` toward `to`). */
export interface TraceEntry {
  /** Virtual time (ms) at the source when the frame was released. */
  time: number;
  /** The port the frame left. */
  from: EndpointRef;
  /** The port it is being delivered to (the link's far endpoint). */
  to: EndpointRef;
  /** The frame's payload discriminant, e.g. "ipv4", "arp", "dhcp". */
  payloadKind: string;
  /** A one-line summary of the payload (the inspector's L3 line). */
  detail?: string;
  /** VLAN tag in transit, or null when untagged. */
  vlan: number | null;
  /** Hop count carried at delivery. */
  hop: number;
}

/** Build one `TraceEntry` from a live frame at delivery time. */
export function makeTraceEntry(
  frame: EthernetFrame,
  from: EndpointRef,
  to: EndpointRef,
  time: number,
): TraceEntry {
  return {
    time,
    from,
    to,
    payloadKind: frame.payload.kind,
    detail: payloadSummary(frame),
    vlan: frame.vlan,
    hop: frame.forwardCount,
  };
}

/** Maximum entries kept; older ones drop off the front of the ring. */
export const MAX_TRACE_ENTRIES = 500;

/**
 * A bounded, order-preserving frame log. `record` appends (shifting the
 * oldest once past the cap); `filter` returns a new array of matches.
 */
export class FrameTracer {
  private readonly entries: TraceEntry[] = [];
  /** Monotonic count of every entry ever recorded (survives ring eviction). */
  private recorded = 0;

  get size(): number {
    return this.entries.length;
  }

  /**
   * How many entries have ever been recorded. Unlike `size`, this never
   * decreases while the ring evicts — a caller that grabbed the total
   * before an operation can pass it to `since()` to slice just the new
   * deliveries.
   */
  get total(): number {
    return this.recorded;
  }

  /** Append one delivery, dropping the oldest when full. */
  record(entry: TraceEntry): void {
    this.entries.push(entry);
    this.recorded += 1;
    if (this.entries.length > MAX_TRACE_ENTRIES) this.entries.shift();
  }

  /**
   * Entries recorded since the `total` value `totalBefore`, oldest first.
   * Correct even when the ring evicted during the operation: `totalBefore`
   * counts from the beginning of tracing, and the ring's oldest entry is
   * `recorded - size` along that count.
   */
  since(totalBefore: number): TraceEntry[] {
    const newCount = Math.max(0, this.recorded - totalBefore);
    return newCount === 0 ? [] : this.entries.slice(-newCount);
  }

  /** A copy of the current entries, oldest first. */
  all(): TraceEntry[] {
    return this.entries.slice();
  }

  /** The most recent `n` deliveries, oldest first (inspector's default). */
  tail(n: number): TraceEntry[] {
    return this.entries.slice(-n);
  }

  /** Clear the log (a lab reset drops the trace). */
  clear(): void {
    this.entries.length = 0;
    this.recorded = 0;
  }
}

/** A human one-line summary of a frame payload, for the inspector. */
export function payloadSummary(frame: EthernetFrame): string {
  const p = frame.payload;
  switch (p.kind) {
    case "ipv4": {
      const proto =
        p.proto === "tcp"
          ? `TCP ${p.payload.srcPort}->${p.payload.dstPort}`
          : p.proto === "udp"
            ? `UDP ${p.payload.srcPort}->${p.payload.dstPort}`
            : "ICMP";
      return `${p.src} -> ${p.dst} [${proto}]`;
    }
    case "arp":
      return p.op === "request"
        ? `ARP who-has ${p.targetIp} (is ${p.senderIp})`
        : `ARP is-at ${p.senderIp} = ${p.senderMac}`;
    case "dhcp":
      return `DHCP ${p.op}`;
    case "ospf-hello":
      return `OSPF hello from ${p.senderIp}`;
    case "bpdu":
      return "STP BPDU";
    case "assoc":
      return `assoc ${p.ssid}`;
  }
}

/**
 * The layered lines the inspector shows for one entry: the L2 header, then
 * the payload summary. Pure function of `(entry, detail?)`.
 */
export function formatFrame(entry: TraceEntry, detail?: string): string[] {
  const lines = [
    `L2  ${entry.from.deviceId}:${entry.from.port} -> ${entry.to.deviceId}:${entry.to.port}` +
      (entry.vlan !== null ? `  [vlan ${entry.vlan}]` : "") +
      `  (hop ${entry.hop})`,
  ];
  if (detail) lines.push(`L3  ${detail}`);
  return lines;
}
