import type { ArpPacket } from "../frame";
import type { Ipv4, Mac, PortId } from "../types";

/** How long a learned ARP mapping stays valid, in milliseconds. */
export const ARP_TIMEOUT_MS = 300_000;

/** Services a device provides to its ArpAgent. */
export interface ArpAgentDeps {
  /** Current simulation time in milliseconds. */
  now(): number;
  /**
   * The device's own MAC when `ip` is one of its addresses, else null.
   * Used to answer requests for local IPs and to short-circuit
   * resolutions of the device's own addresses.
   */
  localMac(ip: Ipv4): Mac | null;
  /**
   * Send `pkt` out of `port`. The sending interface stamps its identity
   * onto `pkt.senderMac`/`pkt.senderIp` when the agent left them empty
   * (requests are drafted without a sender identity because the agent
   * does not know interface addresses); replies are fully formed by the
   * agent and pass through untouched.
   */
  sendTo(port: PortId, pkt: ArpPacket): void;
  /** Called when `ip` becomes resolved to `mac` (null is reserved for failures). */
  onResolved(ip: Ipv4, mac: Mac | null): void;
}

interface CacheEntry {
  mac: Mac;
  expiresAt: number;
}

/**
 * Shared ARP machinery (used by the PC and the router): a lazy-expiring
 * cache, request/reply handling, and resolution callbacks.
 *
 * There is no timer: `expire()` runs from the lookup paths, so a stale
 * entry disappears on the first `lookup`/`resolve` after its timeout.
 */
export class ArpAgent {
  private readonly deps: ArpAgentDeps;
  private readonly cache = new Map<Ipv4, CacheEntry>();

  constructor(deps: ArpAgentDeps) {
    this.deps = deps;
  }

  /**
   * The cached MAC for `ip`, or null when unknown or expired. Lazily
   * expires stale entries first.
   */
  lookup(ip: Ipv4): Mac | null {
    this.expire();
    return this.cache.get(ip)?.mac ?? null;
  }

  /**
   * Resolve `ip` (the next hop) on `port`. Local addresses resolve
   * immediately; cached ones re-notify; otherwise an ARP request is
   * sent and `onResolved` fires when a mapping is learned.
   */
  resolve(port: PortId, ip: Ipv4): void {
    const self = this.deps.localMac(ip);
    if (self !== null) {
      this.learn(ip, self);
      this.deps.onResolved(ip, self);
      return;
    }
    const hit = this.lookup(ip);
    if (hit !== null) {
      this.deps.onResolved(ip, hit);
      return;
    }
    // Sender identity (senderMac/senderIp) is stamped by the sending
    // interface — see ArpAgentDeps.sendTo.
    this.deps.sendTo(port, {
      kind: "arp",
      op: "request",
      senderMac: "",
      senderIp: "",
      targetMac: null,
      targetIp: ip,
    });
  }

  /** Handle an ARP packet that arrived on `port`. */
  onArpPacket(port: PortId, pkt: ArpPacket): void {
    // RFC 826: learn the sender's mapping from every ARP packet.
    if (this.deps.localMac(pkt.senderIp) === null) {
      this.learn(pkt.senderIp, pkt.senderMac);
      this.deps.onResolved(pkt.senderIp, pkt.senderMac);
    }
    // Answer requests for one of our own addresses with the op reversed
    // and the MACs swapped.
    if (pkt.op === "request") {
      const mine = this.deps.localMac(pkt.targetIp);
      if (mine !== null) {
        this.deps.sendTo(port, {
          kind: "arp",
          op: "reply",
          senderMac: mine,
          senderIp: pkt.targetIp,
          targetMac: pkt.senderMac,
          targetIp: pkt.senderIp,
        });
      }
    }
  }

  /** Drop cache entries whose timeout has passed. */
  expire(): void {
    const now = this.deps.now();
    for (const [ip, entry] of this.cache) {
      if (now >= entry.expiresAt) this.cache.delete(ip);
    }
  }

  private learn(ip: Ipv4, mac: Mac): void {
    this.cache.set(ip, { mac, expiresAt: this.deps.now() + ARP_TIMEOUT_MS });
  }
}
