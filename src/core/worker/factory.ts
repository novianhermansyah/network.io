import { Pc } from "../devices/pc";
import { Router } from "../devices/router";
import { Switch } from "../devices/switch";
import type { DeviceSpec } from "./protocol";

/** The concrete device types the simulator models. */
export type SimDevice = Pc | Switch | Router;

/**
 * Build a fresh device from a spec. The returned device is a `DeviceModel`
 * ready to be registered with a `SimulationEngine`.
 */
export function createDevice(spec: DeviceSpec): SimDevice {
  switch (spec.kind) {
    case "pc":
      return new Pc(spec.id);
    case "switch":
      return new Switch(spec.id);
    case "router":
      return new Router(spec.id);
    default: {
      const unhandled: never = spec.kind;
      throw new Error(`unknown device kind: ${String(unhandled)}`);
    }
  }
}
