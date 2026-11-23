import type { EthernetFrame } from "./frame";
import type { DeviceKind, PortId } from "./types";

/** A port on a device. */
export interface PortInfo {
  id: PortId;
}

/**
 * Engine services handed to a device when it is added to a simulation.
 * Passed to `DeviceModel.attach`.
 */
export interface DeviceContext {
  readonly deviceId: string;
  /** Current simulation time in milliseconds. */
  now(): number;
  /**
   * Send `frame` out of `port`. Silently dropped when the port has no
   * link attached.
   */
  send(port: PortId, frame: EthernetFrame): void;
  /** Run `run` after `delayMs` of simulation time. */
  schedule(delayMs: number, run: () => void): void;
  /** Append `msg` to the engine log. */
  log(msg: string): void;
}

/** Contract every simulated device implements. */
export interface DeviceModel {
  readonly id: string;
  readonly kind: DeviceKind;
  readonly ports: PortInfo[];
  /** Called once when the device is added to an engine. */
  attach(ctx: DeviceContext): void;
  /** A frame arrived on `port`. */
  onFrame(port: PortId, frame: EthernetFrame): void;
  /** The link attached to `port` went up or down. */
  onLinkState(port: PortId, up: boolean): void;
  /** Device-specific state snapshot; the shape is defined per device. */
  getState(): unknown;
}
