/**
 * A simulated WAN cloud (P4): a transparent two-port hop with configurable
 * latency and packet loss. It stands in for "the internet" between a
 * branch router and a provider edge — cabling Gi0/0 to one side and Gi0/1
 * to the other gives the lab a long-delay, lossy link without a real
 * network.
 *
 * Determinism: packet loss is decided by a seeded LCG over a per-frame
 * counter, never Math.random(), so a lab run is reproducible. Latency and
 * drop percentage are configuration state and visible in `getState()`.
 */
import type { DeviceContext, DeviceModel, PortInfo } from "../device";
import type { EthernetFrame } from "../frame";
import type { PortId } from "../types";

/** The cloud's two ports: each cables to a router side. */
const CLOUD_PORTS: PortId[] = ["Wan0", "Wan1"];

/** Default one-hop latency across the cloud, in virtual ms. */
export const CLOUD_LATENCY_MS = 20;
/** Default loss rate, in percent. */
export const CLOUD_DEFAULT_LOSS_PCT = 0;

/** JSON-serializable snapshot of a cloud's state. */
export interface CloudState {
  kind: "cloud";
  /** Added one-way latency for frames crossing the cloud, in ms. */
  latencyMs: number;
  /** Percentage of frames dropped (0–100), deterministic per frame. */
  lossPct: number;
  /** Frames forwarded (per port pair) and dropped, for labs to check. */
  forwarded: number;
  dropped: number;
}

export class Cloud implements DeviceModel {
  readonly id: string;
  readonly kind = "cloud" as const;
  readonly ports: PortInfo[] = CLOUD_PORTS.map((id) => ({ id }));

  private ctx: DeviceContext | null = null;
  private latencyMs = CLOUD_LATENCY_MS;
  private lossPct = CLOUD_DEFAULT_LOSS_PCT;
  private forwarded = 0;
  private dropped = 0;
  /** Per-frame loss sequence: an LCG, seeded from the device id. */
  private rngState: number;
  /** Frames arriving before attach happens are impossible; no buffer. */

  constructor(id: string) {
    this.id = id;
    this.rngState = hashId(id);
  }

  /** Set one-way latency (non-negative, rounded to whole ms). */
  setLatency(ms: number): void {
    this.latencyMs = Math.max(0, Math.round(ms));
  }

  /** Set loss percentage, clamped to 0–100. */
  setLoss(pct: number): void {
    this.lossPct = Math.min(100, Math.max(0, Math.round(pct)));
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
  }

  /**
   * Carry a frame from one side to the other after `latencyMs`, dropping
   * a deterministic `lossPct` fraction of them. Each side is a separate
   * broadcast domain entry point: the cloud never loops a frame back.
   */
  onFrame(port: PortId, frame: EthernetFrame): void {
    const ctx = this.ctx;
    if (ctx === null) return;
    const peer = CLOUD_PORTS.find((p) => p !== port);
    if (peer === undefined) return;

    if (this.lossPct > 0 && this.nextUnit() < this.lossPct / 100) {
      this.dropped += 1;
      ctx.log(`cloud ${this.id}: dropped a frame (loss ${this.lossPct}%)`);
      return;
    }

    this.forwarded += 1;
    if (this.latencyMs === 0) {
      ctx.send(peer, { ...frame });
      return;
    }
    ctx.schedule(this.latencyMs, () => ctx.send(peer, { ...frame }));
  }

  onLinkState(_port: PortId, _up: boolean): void {
    // The link itself drops sends when down; the cloud keeps its counters.
  }

  getState(): CloudState {
    return {
      kind: "cloud",
      latencyMs: this.latencyMs,
      lossPct: this.lossPct,
      forwarded: this.forwarded,
      dropped: this.dropped,
    };
  }

  /** One deterministic unit in [0, 1) from a 32-bit LCG. */
  private nextUnit(): number {
    // Numerical Recipes LCG constants; >>> 0 keeps it unsigned.
    this.rngState = (Math.imul(this.rngState, 1664525) + 1013904223) >>> 0;
    return this.rngState / 0x1_0000_0000;
  }
}

/** FNV-1a style seed from the device id (never zero). */
function hashId(id: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
  }
  return h === 0 ? 1 : h;
}