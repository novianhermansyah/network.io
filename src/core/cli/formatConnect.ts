import type { TransportProbeOutcome } from "../net/transport";
import { PROBE_TIMEOUT_MS } from "../net/transport";

/**
 * Format one finished transport probe as a short IOS-ish result.
 *
 * Pinned strings:
 * - `Opening <ip> port <n>, timeout is 1 seconds:` first line
 * - `[Open]` / `[timed out]` result line
 * - `Connected to <ip>, port <n> (<proto>)` or a `Connect failed` line
 */
export function formatConnect(
  proto: "tcp" | "udp",
  dst: string,
  port: number,
  outcome: TransportProbeOutcome,
): string {
  const secs = Math.round(PROBE_TIMEOUT_MS / 1000);
  const mark = outcome.success ? "[Open]" : "[timed out]";
  const verdict = outcome.success
    ? `Connected to ${dst}, port ${port} (${proto})`
    : `Connect failed: no reply from ${dst}:${port} (${proto})`;
  return [
    `Opening ${dst} port ${port}, timeout is ${secs} seconds:`,
    mark,
    verdict,
  ].join("\n");
}