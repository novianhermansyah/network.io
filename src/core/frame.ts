import type { Ipv4, Mac } from "./types";

/**
 * ICMP echo request/reply body. The reply echoes the request's `id` and
 * `seq` verbatim; the enclosing IPv4 header's `src`/`dst` distinguish
 * direction. The `proto`/payload unions on `Ipv4Packet` are the seam
 * P2/P3 extend (tcp/udp) — do not add them here.
 */
export interface IcmpEcho {
  kind: "icmp-echo";
  id: number;
  seq: number;
}

/**
 * An ARP packet (RFC 826 shape). `targetMac` is null in requests ("who
 * has `targetIp`?"); replies carry the resolved mapping in
 * `senderMac`/`senderIp`.
 */
export interface ArpPacket {
  kind: "arp";
  op: "request" | "reply";
  senderMac: Mac;
  senderIp: Ipv4;
  targetMac: Mac | null;
  targetIp: Ipv4;
}

/** An IPv4 packet as it travels inside an Ethernet frame. */
export interface Ipv4Packet {
  kind: "ipv4";
  src: Ipv4;
  dst: Ipv4;
  ttl: number;
  proto: "icmp";
  payload: IcmpEcho;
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
