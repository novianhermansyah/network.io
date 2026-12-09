import type { DeviceModel } from "./device";
import type { EthernetFrame } from "./frame";
import type { EndpointRef } from "./types";

/** Default one-way delivery latency of a link, in milliseconds. */
export const LINK_LATENCY_MS = 1;

/** A frame is dropped once its `forwardCount` exceeds this. */
export const MAX_FRAME_HOPS = 32;

/**
 * A frame-trace hook: when set, every delivery is recorded here so the
 * UI can build a "send next packet" inspector. Optional and off by
 * default — the engine stays allocation-free when tracing is off.
 */
export type FrameTrace = (
  from: EndpointRef,
  to: EndpointRef,
  frame: EthernetFrame,
  time: number,
) => void;

/**
 * Engine services a Link uses to deliver frames. Installed by
 * `SimulationEngine.addLink`; not part of the device-facing API.
 */
export interface LinkHost {
  now(): number;
  schedule(time: number, run: () => void): void;
  deviceFor(ref: EndpointRef): DeviceModel | undefined;
  log(msg: string): void;
  /** Optional trace hook; the engine installs the FrameTracer here. */
  trace?: FrameTrace;
}

/**
 * A bidirectional, fixed-latency connection between two device ports.
 * Frames sent while the link is down are dropped.
 */
export class Link {
  readonly a: EndpointRef;
  readonly b: EndpointRef;
  readonly latencyMs: number;

  private host?: LinkHost;
  private upFlag = true;

  constructor(a: EndpointRef, b: EndpointRef, opts?: { latencyMs?: number }) {
    this.a = a;
    this.b = b;
    this.latencyMs = opts?.latencyMs ?? LINK_LATENCY_MS;
  }

  /**
   * Engine-internal: install the host used for scheduling, device lookup,
   * and logging. Called by `SimulationEngine.addLink`.
   */
  bind(host: LinkHost): void {
    this.host = host;
  }

  /** Whether the link currently carries frames. */
  get up(): boolean {
    return this.upFlag;
  }

  /**
   * Bring the link up or down and notify both endpoints' devices via
   * `onLinkState`.
   */
  setUp(up: boolean): void {
    this.upFlag = up;
    this.host?.deviceFor(this.a)?.onLinkState(this.a.port, up);
    this.host?.deviceFor(this.b)?.onLinkState(this.b.port, up);
  }

  /** The endpoint on the far side of `ref`. Throws if `ref` is not on this link. */
  other(ref: EndpointRef): EndpointRef {
    const peer = this.peerOf(ref);
    if (!peer) {
      throw new Error(
        `ref is not an endpoint of this link: ${ref.deviceId}:${ref.port}`,
      );
    }
    return peer;
  }

  /**
   * Deliver `frame` from `from` to the peer endpoint after `latencyMs`.
   *
   * Returns silently (dropping the frame) when the link is down or `from`
   * is not an endpoint of this link. Otherwise increments
   * `frame.forwardCount`; a frame over `MAX_FRAME_HOPS` is dropped after a
   * single `frame dropped: hop limit` log entry. A delivered frame reaches
   * the peer device's `onFrame` at `now + latencyMs`.
   */
  deliver(from: EndpointRef, frame: EthernetFrame): void {
    if (!this.upFlag) return;
    const peer = this.peerOf(from);
    if (!peer) return;
    const host = this.host;
    if (!host) {
      throw new Error("link is not attached to an engine");
    }

    frame.forwardCount += 1;
    if (frame.forwardCount > MAX_FRAME_HOPS) {
      host.log("frame dropped: hop limit");
      return;
    }

    host.trace?.(from, peer, frame, host.now());

    const device = host.deviceFor(peer);
    if (!device) return;
    const arrival = host.now() + this.latencyMs;
    host.schedule(arrival, () => device.onFrame(peer.port, frame));
  }

  private peerOf(ref: EndpointRef): EndpointRef | undefined {
    if (ref.deviceId === this.a.deviceId && ref.port === this.a.port) return this.b;
    if (ref.deviceId === this.b.deviceId && ref.port === this.b.port) return this.a;
    return undefined;
  }
}
