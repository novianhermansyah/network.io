/**
 * A simulated wireless access point (P4).
 *
 * The AP is a VLAN-1 learning bridge between its wired uplink and the
 * laptops associated with it. Physically, a laptop's `Radio0` port links
 * to the AP's `Radio0` port (the scene draws that as a dashed association
 * line), so the engine delivers wireless frames exactly like wired ones —
 * the AP adds no bespoke delivery path.
 *
 * What the AP DOES own is the association gate: nothing is forwarded
 * between uplink and radio unless the laptop's MAC is associated
 * (`associate <mac>`, or the lab's initial config). Turning the radio off
 * drops every association, which cuts wireless traffic at once.
 *
 * No channels, beacons, or rates are modelled — see divergences #21.
 */
import type { DeviceContext, DeviceModel, PortInfo } from "../device";
import type { EthernetFrame } from "../frame";
import { ArpAgent } from "../net/arp";
import type { Ipv4, Mac, PortId } from "../types";
import { deriveMac } from "../types";

/** Wired uplink + the radio port laptops link to. */
const UPLINK: PortId = "Eth0";
const RADIO: PortId = "Radio0";
const AP_PORTS: PortId[] = [UPLINK, RADIO];
const BROADCAST_MAC = "ff:ff:ff:ff:ff:ff";
/** MAC-table entry lifetime, matching the switch. */
const MAC_TTL_MS = 300_000;

/** JSON-serializable snapshot of an AP's state. */
export interface ApState {
  kind: "ap";
  ssid: string;
  /** MACs currently associated (wireless clients), in join order. */
  clients: Mac[];
  /** Number of associated clients — the lab-checkable scalar. */
  clientCount: number;
  /** Whether the radio is broadcasting the SSID. */
  enabled: boolean;
  /** Optional management IP on the wired uplink (null when unset). */
  ip: Ipv4 | null;
  mac: Mac;
  macTable: { mac: Mac; via: "wired" | "wireless"; expiresAt: number }[];
}

export class Ap implements DeviceModel {
  readonly id: string;
  readonly kind = "ap" as const;
  readonly ports: PortInfo[] = AP_PORTS.map((id) => ({ id }));
  readonly mac: Mac;

  private ctx: DeviceContext | null = null;
  private arpAgent: ArpAgent | null = null;
  private ssid = "";
  private enabled = false;
  private managementIp: Ipv4 | null = null;
  /** Associated client MACs, in join order (deterministic). */
  private readonly clients = new Set<Mac>();
  private readonly macTable = new Map<
    Mac,
    { via: "wired" | "wireless"; expiresAt: number }
  >();

  constructor(id: string) {
    this.id = id;
    this.mac = deriveMac(id, UPLINK);
  }

  // ---- configuration -------------------------------------------------

  setSsid(ssid: string): void {
    this.ssid = ssid;
  }

  /** Turn the radio on/off. Disabling drops every association. */
  setEnabled(up: boolean): void {
    this.enabled = up;
    if (!up) {
      for (const mac of this.clients) this.macTable.delete(mac);
      this.clients.clear();
    }
  }

  /** Optional management address on the wired uplink. */
  setIp(ip: Ipv4): void {
    this.managementIp = ip;
  }

  /**
   * Associate a wireless client by MAC. Requires the radio to be enabled
   * with an SSID set; joining twice is idempotent.
   */
  associate(mac: Mac): boolean {
    if (!this.enabled || this.ssid === "") return false;
    this.clients.add(mac);
    this.macTable.set(mac, { via: "wireless", expiresAt: this.now() + MAC_TTL_MS });
    return true;
  }

  dissociate(mac: Mac): void {
    this.clients.delete(mac);
    this.macTable.delete(mac);
  }

  /** Whether a laptop's MAC is currently associated (lab checks). */
  hasClient(mac: Mac): boolean {
    return this.clients.has(mac);
  }

  // ---- engine --------------------------------------------------------

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
    this.arpAgent = new ArpAgent({
      now: () => ctx.now(),
      localMac: (ip) => (ip === this.managementIp ? this.mac : null),
      sendTo: (port, pkt) => {
        if (!pkt.senderMac) pkt.senderMac = this.mac;
        if (!pkt.senderIp) pkt.senderIp = this.managementIp ?? "0.0.0.0";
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
      onResolved: (_ip, _mac) => {
        // The AP has no pending-send queue: its only L3 role is answering
        // ARP for its own management IP.
      },
    });
  }

  /**
   * Bridge a frame between the uplink and the radio, gated by association.
   *
   * - From the uplink: deliver to the radio only when the destination is a
   *   broadcast/multicast or an associated MAC.
   * - From the radio: deliver to the uplink only when the source is an
   *   associated MAC (an unassociated laptop's frames are dropped).
   */
  onFrame(port: PortId, frame: EthernetFrame): void {
    const ctx = this.ctx;
    if (ctx === null) return;
    const now = ctx.now();

    // A client-initiated join: associate the sender when we are open for
    // that SSID. Ignored when the radio is off / SSID differs / no SSID.
    if (frame.payload.kind === "assoc") {
      if (this.enabled && this.ssid !== "" && frame.payload.ssid === this.ssid) {
        this.associate(frame.srcMac);
        ctx.log(`ap ${this.id}: ${frame.srcMac} joined ${this.ssid}`);
      }
      return;
    }

    if (frame.payload.kind === "arp" && this.managementIp !== null) {
      this.arpAgent?.onArpPacket(port, frame.payload);
    }

    if (port === UPLINK) {
      this.macTable.set(frame.srcMac, { via: "wired", expiresAt: now + MAC_TTL_MS });
      const isBroadcast = frame.dstMac === BROADCAST_MAC;
      if (isBroadcast || this.clients.has(frame.dstMac)) {
        ctx.send(RADIO, { ...frame });
      }
      return;
    }

    if (port === RADIO) {
      // Association gate: relay only for associated clients with the radio on.
      if (!this.enabled || !this.clients.has(frame.srcMac)) return;
      this.macTable.set(frame.srcMac, {
        via: "wireless",
        expiresAt: now + MAC_TTL_MS,
      });
      ctx.send(UPLINK, { ...frame, vlan: null });
    }
  }

  onLinkState(_port: PortId, _up: boolean): void {
    // Sends on a down link are dropped by the link itself.
  }

  getState(): ApState {
    const now = this.now();
    const macTable = [...this.macTable.entries()]
      .filter(([, e]) => e.expiresAt > now)
      .map(([mac, e]) => ({ mac, via: e.via, expiresAt: e.expiresAt }));
    return {
      kind: "ap",
      ssid: this.ssid,
      clients: [...this.clients],
      clientCount: this.clients.size,
      enabled: this.enabled,
      ip: this.managementIp,
      mac: this.mac,
      macTable,
    };
  }

  private now(): number {
    return this.ctx?.now() ?? 0;
  }
}