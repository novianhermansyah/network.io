import type { Bpdu } from "./net/stp";
import type { Ipv4, Ipv4Prefix, Mac } from "./types";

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
 * An OSPF hello (P3, single-area). Simplified: no DBD/LSU exchange — the
 * hello carries the sender's OSPF-enabled networks so a neighbor can
 * install routes directly. Broadcast on every OSPF-enabled interface.
 */
export interface OspfHello {
  kind: "ospf-hello";
  routerId: Ipv4;
  senderIp: Ipv4;
  networks: Ipv4Prefix[];
}

/**
 * A DHCP message (P3): a deliberately small four-message exchange
 * (discover → offer → request → ack). DHCP rides directly in an Ethernet
 * frame (no IP header) because a client without an address cannot be
 * addressed by IP yet — the real protocol's same trick.
 */
export interface DhcpMessage {
  kind: "dhcp";
  op: "discover" | "offer" | "request" | "ack";
  /** Transaction id, echoed through the exchange so replies match. */
  xid: number;
  /** The client hardware address the server answers. */
  clientMac: Mac;
  /** Offered/assigned address (offer, ack). */
  yiaddr?: Ipv4;
  /** Subnet mask (offer, ack). */
  mask?: Ipv4;
  /** Default gateway handed to the client (offer, ack). */
  router?: Ipv4;
  /** The server's own address, so the client can pick between offers. */
  serverId?: Ipv4;
}

/**
 * A wireless association request (P4). A laptop sends one to its AP with
 * the SSID it wants to join: the AP associates the sender's MAC when the
 * radio is on and the SSID matches. This is the client-initiated half of
 * the simplified join handshake — see docs/divergences.md #21.
 */
export interface WirelessAssoc {
  kind: "assoc";
  ssid: string;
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
  payload:
    | ArpPacket
    | Ipv4Packet
    | DhcpMessage
    | OspfHello
    | Bpdu
    | WirelessAssoc;
}
