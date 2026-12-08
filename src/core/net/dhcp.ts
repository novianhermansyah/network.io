/**
 * DHCP pool/lease logic (P3). Pure, deterministic, no engine dependency:
 * the router owns the device-side state and calls in here.
 *
 * Allocation rule (Review Focus 1): the lowest free host address in the
 * pool, scanning from the network's first host upward. Every address the
 * router itself holds (its own interface addresses) and every active lease
 * is excluded, so two clients in one pool can never collide.
 */
import type { Ipv4 } from "../types";

/** One active lease. `expiresAt` is virtual time (ms). */
export interface Lease {
  mac: string;
  ip: Ipv4;
  expiresAt: number;
}

/** A configured pool. `network` is the canonical prefix `a.b.c.d/len`. */
export interface Pool {
  name: string;
  network: string;
  mask: Ipv4;
  router: Ipv4 | null;
}

/** Default lease lifetime in virtual milliseconds. */
export const LEASE_TIME_MS = 24 * 60 * 60 * 1000;

function ipv4ToInt(ip: Ipv4): number {
  const [a, b, c, d] = ip.split(".").map(Number);
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

function intToIpv4(n: number): Ipv4 {
  return `${(n >>> 24) & 0xff}.${(n >>> 16) & 0xff}.${(n >>> 8) & 0xff}.${n & 0xff}`;
}

/** Whether `ip` falls inside `pool.network`'s subnet. */
export function inPool(pool: Pool, ip: Ipv4): boolean {
  const m = ipv4ToInt(pool.mask);
  const net = ipv4ToInt(pool.network.split("/")[0]);
  return ((ipv4ToInt(ip) & m) >>> 0) === ((net & m) >>> 0);
}

/**
 * The lowest free host address in `pool`, excluding the network address,
 * the broadcast address, every `reserved` address (router interfaces) and
 * every unexpired lease. Null when the pool is exhausted.
 */
export function allocate(
  pool: Pool,
  leases: Lease[],
  reserved: Set<Ipv4>,
  now: number,
): Ipv4 | null {
  const net = ipv4ToInt(pool.network.split("/")[0]);
  const m = ipv4ToInt(pool.mask);
  const broadcast = (net | (~m >>> 0)) >>> 0;
  const inUse = new Set<Ipv4>(reserved);
  for (const lease of leases) {
    if (lease.expiresAt > now) inUse.add(lease.ip);
  }
  for (let i = net + 1; i < broadcast; i++) {
    const candidate = intToIpv4(i);
    if (!inUse.has(candidate)) return candidate;
  }
  return null;
}

/** Drop expired leases (in place) and return the survivors. */
export function pruneLeases(leases: Lease[], now: number): Lease[] {
  for (let i = leases.length - 1; i >= 0; i--) {
    if (leases[i].expiresAt <= now) leases.splice(i, 1);
  }
  return leases;
}

/** The lease `mac` currently holds, if any. */
export function findLease(leases: Lease[], mac: string): Lease | null {
  return leases.find((l) => l.mac === mac) ?? null;
}
