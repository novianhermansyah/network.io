/**
 * Shared IPv4 validators for CLI argument checking.
 *
 * These are deliberately strict (octet-range and prefix-length checks), so a
 * typo at the CLI is rejected up front with the pinned `% Invalid input`
 * error instead of being stored and corrupting routing state. Every predicate
 * here accepts a subset of what `net/rib.ts`'s `parsePrefix` accepts, so a
 * value that passes these checks never makes `Rib.addStatic` throw.
 */

/** Whether `s` is a strictly valid IPv4 dotted quad (each octet 0-255). */
export function isIpv4(s: string): boolean {
  const octets = s.split(".");
  if (octets.length !== 4) return false;
  return octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255);
}

/**
 * Whether `s` is a valid IPv4 prefix `a.b.c.d/len`: a strict IPv4 address
 * followed by an integer length in `[0, 32]`. A bare address (`10.0.1.0`
 * with no `/len`) is rejected — that is the classic `ip route` typo.
 */
export function isPrefix(s: string): boolean {
  const slash = s.indexOf("/");
  if (slash < 0) return false;
  const addr = s.slice(0, slash);
  const lenStr = s.slice(slash + 1);
  if (!/^\d+$/.test(lenStr)) return false;
  const len = Number(lenStr);
  return len <= 32 && isIpv4(addr);
}
