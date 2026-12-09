/**
 * Shared primitive types for the network simulation core.
 */

/** MAC address in lowercase colon form, e.g. `aa:bb:cc:dd:ee:ff`. */
export type Mac = string;

/** IPv4 address as a dotted quad, e.g. `10.0.0.1`. */
export type Ipv4 = string;

/** IPv4 network prefix, e.g. `10.0.0.0/24`. */
export type Ipv4Prefix = string;

/** Identifier of a port on a device. */
export type PortId = string;

/**
 * Every kind of device the simulator models, as a runtime tuple — the
 * SINGLE source of truth for "which kinds exist". `DeviceKind` derives
 * from it (the union and the tuple can never diverge), the lab-file
 * validator iterates it, and error messages join it: adding a kind here
 * reaches every consumer at once.
 */
export const DEVICE_KINDS = [
  "pc",
  "switch",
  "router",
  "firewall",
  "ap",
  "server",
  "cloud",
  "laptop",
] as const;

/** Kinds of device the simulator models (derived from `DEVICE_KINDS`). */
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/** `true` when `value` is one of `DEVICE_KINDS`. */
export function isDeviceKind(value: unknown): value is DeviceKind {
  return (DEVICE_KINDS as readonly string[]).includes(value as string);
}

/** One specific port on one specific device. */
export interface EndpointRef {
  deviceId: string;
  port: PortId;
}

/** FNV-1a 64-bit offset basis. */
const FNV64_OFFSET = 0xcbf2_9ce4_8422_2325n;
/** FNV-1a 64-bit prime. */
const FNV64_PRIME = 0x0000_0100_0000_01b3n;
const U64 = 0xffff_ffff_ffff_ffffn;

function fnv1a64(input: string): bigint {
  let hash = FNV64_OFFSET;
  for (let i = 0; i < input.length; i++) {
    // Hash the UTF-8 bytes of the input (manual encoding keeps this
    // module free of DOM/node APIs).
    const cp = input.codePointAt(i) as number;
    if (cp > 0xffff) i += 1; // consumed a surrogate pair
    const bytes: number[] = [];
    if (cp < 0x80) {
      bytes.push(cp);
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
    for (const b of bytes) {
      hash = (hash ^ BigInt(b)) & U64;
      hash = (hash * FNV64_PRIME) & U64;
    }
  }
  return hash;
}

/**
 * Derive a deterministic MAC for a device port.
 *
 * The first byte is `0x02` (locally administered, unicast); the five
 * remaining bytes come from a 64-bit FNV-1a hash of
 * `` `${deviceId}/${portId}` ``. The result is stable across runs and
 * platforms, so the router (and tests) can recompute a port's MAC from
 * its ids alone.
 */
export function deriveMac(deviceId: string, portId: PortId): Mac {
  const digest = fnv1a64(`${deviceId}/${portId}`)
    .toString(16)
    .padStart(16, "0")
    .slice(0, 10);
  return `02:${digest.slice(0, 2)}:${digest.slice(2, 4)}:${digest.slice(4, 6)}:${digest.slice(6, 8)}:${digest.slice(8, 10)}`;
}
