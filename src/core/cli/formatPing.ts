import { PING_COUNT, PING_TIMEOUT_MS } from "../devices/pc";
import type { PingResult } from "../devices/pc";

/** Format one finished ping job as IOS-style output. */
export function formatPing(dst: string, result: PingResult): string {
  const marks =
    "!".repeat(result.received) + ".".repeat(PING_COUNT - result.received);
  const percent = Math.floor((result.received * 100) / PING_COUNT);
  return [
    `Sending ${PING_COUNT}, 100-byte ICMP Echos to ${dst}, timeout is ${PING_TIMEOUT_MS / 1000} seconds:`,
    marks,
    `Success rate is ${percent} percent (${result.received}/${PING_COUNT})`,
  ].join("\n");
}
