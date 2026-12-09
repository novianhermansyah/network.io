import type { Bpdu } from "./net/stp";
import type { Ipv4, Ipv4Prefix, Mac } from "./types";

/**
 * ICMP echo request/reply body. The reply echoes the request's `id` and
 * `seq` verbatim; the enclosing IPv4 header's `src`/`dst` distinguish
 * direction.
 */
export interface IcmpEcho {
  kind: "icmp-echo";
  id: number;
  seq: number;
}

/**
 * TCP segment (P5): a SYN-only probe (no state machine) to test service
 * reachability. A listener either replies with SYN+ACK (port open) or
 * silently drops (port closed).
 */
export interface TcpSegment {
  kind: "tcp";
  srcPort: number;
  dstPort: number;
  seq: number;
  syn: boolean;
  ack: boolean;
}

/**
 * UDP datagram (P5). A probe carries an empty `data`; a listener replies
 * with its echo text set.
 */
export interface UdpDatagram {
  kind: "udp";
  srcPort: number;
  dstPort: number;
  data: string;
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

interface Ipv4Base {
  kind: "ipv4";
  src: Ipv4;
  dst: Ipv4;
  ttl: number;
}

/**
 * An IPv4 packet as it travels inside an Ethernet frame. Discriminated on
 * `proto`, so `proto === "icmp"` narrows `payload` to `IcmpEcho` (and so
 * on for tcp/udp).
 */
export type Ipv4Packet =
  | (Ipv4Base & { proto: "icmp"; payload: IcmpEcho })
  | (Ipv4Base & { proto: "tcp"; payload: TcpSegment })
  | (Ipv4Base & { proto: "udp"; payload: UdpDatagram });

/** The ICMP member of the `Ipv4Packet` union (echo request or reply). */
export type IcmpIpv4Packet = Extract<Ipv4Packet, { proto: "icmp" }>;

/**
 * TCP services a device can listen on (P5). `http`/`dns` mirror the
 * server's service flags; `telnet` lets a lab tell a web server from a
 * remote-access one.
 */
export const TCP_SERVICES = ["http", "dns", "telnet"] as const;
export type TcpService = (typeof TCP_SERVICES)[number];

/** The well-known port for each TCP service (RFC-simplified). */
export const TCP_SERVICE_PORTS: Record<TcpService, number> = {
  http: 80,
  dns: 53,
  telnet: 23,
};

/** UDP services a device can listen on (P5), with their well-known ports. */
export const UDP_SERVICES = ["nntp", "ntp", "echo"] as const;
export type UdpService = (typeof UDP_SERVICES)[number];

/** The well-known port for each UDP service (RFC-simplified). */
export const UDP_SERVICE_PORTS: Record<UdpService, number> = {
  nntp: 119,
  ntp: 123,
  echo: 7,
};

/** Every service a probe can target (TCP and UDP names together). */
export type TransportServiceName = TcpService | UdpService;

/** Parse a decimal port string (1–65535), or null when invalid. */
export function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 65535 ? n : null;
}

/** Look up the canonical port for a named service, or null when unknown. */
export function servicePort(service: string): number | null {
  if ((TCP_SERVICES as readonly string[]).includes(service)) {
    return TCP_SERVICE_PORTS[service as TcpService];
  }
  if ((UDP_SERVICES as readonly string[]).includes(service)) {
    return UDP_SERVICE_PORTS[service as UdpService];
  }
  return null;
}

/**
 * The listeners a server's `service <name> on` turns on, as
 * `[proto, wellKnownPort]` pairs. The server's flags are DNS/HTTP/DHCP:
 * HTTP is TCP 80, DNS is BOTH TCP and UDP on 53 (as in the real world),
 * and the DHCP server answers on UDP 67.
 */
export const SERVER_SERVICE_LISTENERS: Record<
  "http" | "dns" | "dhcp",
  { proto: "tcp" | "udp"; port: number }[]
> = {
  http: [{ proto: "tcp", port: TCP_SERVICE_PORTS.http }],
  dns: [
    { proto: "tcp", port: TCP_SERVICE_PORTS.dns },
    { proto: "udp", port: TCP_SERVICE_PORTS.dns },
  ],
  dhcp: [{ proto: "udp", port: 67 }],
};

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
