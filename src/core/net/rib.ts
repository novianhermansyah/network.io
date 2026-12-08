import type { Ipv4, Ipv4Prefix, PortId } from "../types";

/** The next hop of a route: a neighboring router, or an output port. */
export type RouteVia = { nextHop: Ipv4 } | { outPort: PortId };

/** A RIB lookup result. */
export interface RouteMatch {
  prefix: Ipv4Prefix;
  via: RouteVia;
}

/** Parse an IPv4 dotted quad into an unsigned 32-bit integer. */
function ipv4ToInt(ip: Ipv4): number {
  const parts = ip.split(".");
  return (
    ((Number(parts[0]) << 24) |
      (Number(parts[1]) << 16) |
      (Number(parts[2]) << 8) |
      Number(parts[3])) >>>
    0
  );
}

/** Format an unsigned 32-bit integer as an IPv4 dotted quad. */
function intToIpv4(n: number): Ipv4 {
  return `${(n >>> 24) & 0xff}.${(n >>> 16) & 0xff}.${(n >>> 8) & 0xff}.${n & 0xff}`;
}

/** The /bits mask as an unsigned 32-bit integer. */
function maskFromBits(bits: number): number {
  return bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
}

/** Number of leading one bits in `mask` (a prefix length). */
function maskBits(mask: number): number {
  let bits = 0;
  for (let i = 31; i >= 0; i--) {
    if ((mask >>> i) & 1) bits += 1;
    else break;
  }
  return bits;
}

/**
 * The canonical prefix of the subnet `(ip & mask)` describes, e.g.
 * `10.0.0.1` + `255.255.255.0` -> `10.0.0.0/24`.
 */
export function networkOf(ip: Ipv4, mask: Ipv4): Ipv4Prefix {
  const m = ipv4ToInt(mask);
  return `${intToIpv4(ipv4ToInt(ip) & maskFromBits(maskBits(m)))}/${maskBits(m)}`;
}

/** Whether `ip` lies in `ifIp`'s subnet: `(ip & mask) === (ifIp & mask)`. */
export function inSubnet(ip: Ipv4, ifIp: Ipv4, ifMask: Ipv4): boolean {
  const m = ipv4ToInt(ifMask);
  return (
    ((ipv4ToInt(ip) & m) >>> 0) === ((ipv4ToInt(ifIp) & m) >>> 0)
  );
}

interface ParsedPrefix {
  network: number;
  bits: number;
}

function parsePrefix(prefix: Ipv4Prefix): ParsedPrefix {
  const slash = prefix.indexOf("/");
  if (slash < 0) throw new Error(`bad prefix: ${prefix}`);
  const bits = Number(prefix.slice(slash + 1));
  const addr = prefix.slice(0, slash);
  const octets = addr.split(".");
  if (
    !Number.isInteger(bits) ||
    bits < 0 ||
    bits > 32 ||
    octets.length !== 4 ||
    octets.some((o) => !/^\d{1,3}$/.test(o) || Number(o) > 255)
  ) {
    throw new Error(`bad prefix: ${prefix}`);
  }
  return {
    network: (ipv4ToInt(addr) & maskFromBits(bits)) >>> 0,
    bits,
  };
}

/**
 * Route source precedence on an equal prefix (higher wins): static beats
 * connected (the pinned pre-P3 rule), and OSPF-learned routes lose to both
 * (the longest administrative distance of the three).
 */
const SOURCE_RANK = { ospf: 1, connected: 2, static: 3 } as const;
export type RouteSource = keyof typeof SOURCE_RANK;

interface RibEntry {
  prefix: Ipv4Prefix;
  via: RouteVia;
  network: number;
  bits: number;
  source: RouteSource;
}

/**
 * A routing information base: longest-prefix match over connected, static,
 * and OSPF-learned routes. A plain data structure with no engine dependency.
 *
 * On equal prefixes the more specific source wins: connected > static >
 * OSPF (the usual admin-distance ordering, compressed to these three).
 */
export class Rib {
  private readonly connected = new Map<string, RibEntry>();
  private readonly statics = new Map<string, RibEntry>();
  private readonly ospf = new Map<string, RibEntry>();

  /** Add (or replace) the connected route for `prefix` out of `outPort`. */
  addConnected(prefix: Ipv4Prefix, outPort: PortId): void {
    this.put(this.connected, {
      prefix,
      via: { outPort },
      ...parsePrefix(prefix),
      source: "connected",
    });
  }

  /** Add (or replace) the static route for `prefix`. */
  addStatic(prefix: Ipv4Prefix, via: RouteVia): void {
    this.put(this.statics, {
      prefix,
      via,
      ...parsePrefix(prefix),
      source: "static",
    });
  }

  /** Add (or replace) an OSPF-learned route for `prefix`. */
  addOspf(prefix: Ipv4Prefix, via: RouteVia): void {
    this.put(this.ospf, {
      prefix,
      via,
      ...parsePrefix(prefix),
      source: "ospf",
    });
  }

  /** Remove every OSPF-learned route (called before a recompute). */
  clearOspf(): void {
    this.ospf.clear();
  }

  /**
   * The route `dst` matches, longest prefix first; on equal prefixes the
   * stronger source wins (static > connected > OSPF). Null when nothing
   * matches.
   */
  lookup(dst: Ipv4): RouteMatch | null {
    const target = ipv4ToInt(dst);
    let best: RibEntry | null = null;
    for (const entry of [
      ...this.ospf.values(),
      ...this.statics.values(),
      ...this.connected.values(),
    ]) {
      if (((target & maskFromBits(entry.bits)) >>> 0) !== entry.network) {
        continue;
      }
      if (
        best === null ||
        entry.bits > best.bits ||
        (entry.bits === best.bits &&
          SOURCE_RANK[entry.source] > SOURCE_RANK[best.source])
      ) {
        best = entry;
      }
    }
    return best === null ? null : { prefix: best.prefix, via: best.via };
  }

  private put(map: Map<string, RibEntry>, entry: RibEntry): void {
    // Keyed by canonical network/length so respelled prefixes replace.
    map.set(`${entry.network}/${entry.bits}`, entry);
  }
}
