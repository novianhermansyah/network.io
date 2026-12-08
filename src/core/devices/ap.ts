/**
 * A simulated wireless access point (P4).
 *
 * The AP bridges its wired uplink and a set of associated wireless
 * clients. Wireless traffic is modelled at the association level: a
 * client joins by MAC (`associate`), and frames the AP forwards between
 * its ports and the association set behave like a VLAN-1 access bridge.
 * There is no radio simulation — no channels, beacons, or rates — so
 * behaviour stays deterministic.
 *
 * Divergence note (docs/divergences.md #21): association is a CLI/state
 * action, not an 802.11 handshake; the AP carries no VLAN config (every
 * association lands in VLAN 1, like an unconfigured port).
 */
import type { DeviceContext, DeviceModel, PortInfo } from "../device";
import type { EthernetFrame } from "../frame";
import type { DeviceKind, Mac, PortId } from "../types";
import { deriveMac } from "../types";

const BROADCAST_MAC = "ff:ff:ff:ff:ff:ff";

/** The AP's ports: one wired uplink plus one internal radio port id. */
const AP_PORTS: PortId[] = ["Eth0", "Radio0"];

/** JSON-serializable snapshot of an AP's state. */
export interface ApState {
  kind: "ap";
  ssid: string;
  /** MACs currently associated (wireless clients), in join order. */
  clients: Mac[];
  /** Whether the radio is broadcasting the SSID. */
  enabled: boolean;
}

export class Ap implements DeviceModel {
  readonly id: string;
  readonly kind = "ap" as const;
  readonly ports: PortInfo[] = AP_PORTS.map((id) => ({ id }));
  readonly kind_: DeviceKind = "ap";

  private ctx: DeviceContext | null = null;
  private ssid = "";
  private enabled = false;
  /** Associated client MACs, in join order (deterministic). */
  private readonly clients = new Set<Mac>();

  constructor(id: string) {
    this.id = id;
  }

  /** Set the SSID (any non-empty token; empty string clears it). */
  setSsid(ssid: string): void {
    this.ssid = ssid;
  }

  /** Turn the radio on/off. Disabling drops every association. */
  setEnabled(up: boolean): void {
    this.enabled = up;
    if (!up) this.clients.clear();
  }

  /**
   * Associate a wireless client by MAC. Requires the radio to be enabled
   * with an SSID set; joining twice is idempotent.
   */
  associate(mac: Mac): boolean {
    if (!this.enabled || this.ssid === "") return false;
    if (this.clients.has(mac)) return true;
    this.clients.add(mac);
    return true;
  }

  /** Disassociate a client. */
  dissociate(mac: Mac): void {
    this.clients.delete(mac);
  }

  /** The wired uplink port id (the lab author's anchor for cabling). */
  get uplinkPort(): PortId {
    return AP_PORTS[0];
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
  }

  /**
   * Bridge a frame between the wired port and the wireless set.
   *
   * - Ingress on the uplink: learn/flood to every associated client
   *   (wireless egress is a broadcast to all clients; per-client
   *   unicast addressing is not modelled) and back out other wired
   *   frames the normal access-port way.
   * - Ingress from the radio: forward to the uplink as an untagged frame
   *   whose source is the client's MAC.
   */
  onFrame(port: PortId, frame: EthernetFrame): void {
    const ctx = this.ctx;
    if (ctx === null) return;
    if (port !== AP_PORTS[0]) {
      // Only the wired uplink receives frames in this model.
      return;
    }
    // Deliver to every associated client whose MAC matches (unicast) or on
    // broadcast/multicast. The radio has no MAC table: one association set.
    if (frame.dstMac === BROADCAST_MAC || this.clients.has(frame.dstMac)) {
      for (const mac of this.clients) {
        if (mac === frame.srcMac) continue;
        this.deliverWireless(frame, mac);
      }
    }
    // Wireless clients' frames reach the wire as untagged frames from
    // their own MAC (transparent bridging). There is no radio ingress
    // path in the wired engine, so this direction is state-only.
  }

  /**
   * A wireless client hands the AP a frame for the wired side: it leaves
   * the uplink untagged, source = the client's MAC (transparent bridge).
   */
  sendFromClient(mac: Mac, frame: EthernetFrame): void {
    const ctx = this.ctx;
    if (ctx === null || !this.clients.has(mac) || !this.enabled) return;
    ctx.send(AP_PORTS[0], { ...frame, srcMac: mac });
  }

  /** Wireless delivery is an engine-log event in this model. */
  private deliverWireless(frame: EthernetFrame, toMac: Mac): void {
    this.ctx?.log(`ap ${this.id}: wireless delivery to ${toMac} (${frame.payload.kind})`);
  }

  onLinkState(_port: PortId, _up: boolean): void {
    // The uplink's admin state gates sends via the link itself.
  }

  getState(): ApState {
    return {
      kind: "ap",
      ssid: this.ssid,
      clients: [...this.clients],
      enabled: this.enabled,
    };
  }
}
