import type { DeviceContext } from "../device";

/** Echo requests sent per `ping()` unless overridden. */
export const PING_COUNT = 5;
/** Delay between echo requests, in milliseconds. */
export const PING_INTERVAL_MS = 1000;
/** How long a single echo waits for its reply, in milliseconds. */
export const PING_TIMEOUT_MS = 2000;

/**
 * Schedule per-sequence echo attempts and the done-timer for a ping job.
 * Shared scaffold used by `Pc.ping()` and `Router.ping()`.
 */
export function schedulePing(
  ctx: DeviceContext,
  count: number,
  intervalMs: number,
  timeoutMs: number,
  onAttempt: (seq: number) => void,
  onDone: () => void,
): void {
  for (let seq = 0; seq < count; seq++) {
    ctx.schedule(seq * intervalMs, () => onAttempt(seq));
  }
  ctx.schedule((count - 1) * intervalMs + timeoutMs, onDone);
}
