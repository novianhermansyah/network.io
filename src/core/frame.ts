import type { Mac } from "./types";

/**
 * Placeholder ARP packet. The full shape is fixed in Task 4.
 */
export interface ArpPacket {
  kind: "arp";
}

/**
 * Placeholder IPv4 packet. The full shape is fixed in Task 4.
 */
export interface Ipv4Packet {
  kind: "ipv4";
}

/**
 * An Ethernet II frame as it travels over a Link.
 *
 * `forwardCount` counts how many link deliveries the frame has made and
 * is what the hop limit in `link.ts` checks against.
 */
export interface EthernetFrame {
  kind: "ethernet";
  srcMac: Mac;
  dstMac: Mac;
  vlan: number | null;
  forwardCount: number;
  payload: ArpPacket | Ipv4Packet;
}
