import type { ApState } from "./devices/ap";
import type { CloudState } from "./devices/cloud";
import type { FirewallState } from "./devices/firewall";
import type { LaptopState } from "./devices/laptop";
import type { PcState } from "./devices/pc";
import type { RouterState } from "./devices/router";
import type { ServerState } from "./devices/server";
import type { SwitchState } from "./devices/switch";
import type { SimulationEngine } from "./engine";
import type { DeviceKind, EndpointRef, PortId } from "./types";

/** JSON-serializable state of a single device, verbatim from `getState()`. */
export type DeviceState =
  | PcState
  | SwitchState
  | RouterState
  | FirewallState
  | ApState
  | ServerState
  | CloudState
  | LaptopState;

/** A device's ports and their link attachment at snapshot time. */
export interface PortSnapshot {
  id: PortId;
  /** Whether the attached link is carrying frames (false when unlinked). */
  up: boolean;
  /** The far endpoint of the attached link, if any. */
  peer: EndpointRef | null;
}

/** Per-device snapshot: identity, mirrored state, and port/link view. */
export interface DeviceSnapshot {
  id: string;
  kind: DeviceKind;
  state: DeviceState;
  ports: PortSnapshot[];
}

/** Whole-simulation snapshot: virtual time plus every device. */
export interface SimSnapshot {
  now: number;
  devices: DeviceSnapshot[];
}

/**
 * Mirror the engine's current world into a `SimSnapshot`.
 *
 * `state` is surfaced VERBATIM from each device's `getState()` (a mirror,
 * not a filter); `ports` is a separate physical view derived from the
 * engine's links (up = the attached link is up, peer = its far endpoint).
 */
export function snapshot(engine: SimulationEngine): SimSnapshot {
  const devices: DeviceSnapshot[] = engine.getDevices().map((d) => {
    const ports: PortSnapshot[] = d.ports.map((p) => {
      const ref: EndpointRef = { deviceId: d.id, port: p.id };
      const link = engine.linkOf(ref);
      return {
        id: p.id,
        up: link ? link.up : false,
        peer: link ? link.other(ref) : null,
      };
    });
    return {
      id: d.id,
      kind: d.kind,
      state: d.getState() as DeviceState,
      ports,
    };
  });
  return { now: engine.now(), devices };
}
