import type { SimSnapshot } from "../snapshot";
import type { DeviceKind, EndpointRef } from "../types";

/** A device to create: identity plus kind. */
export interface DeviceSpec {
  id: string;
  kind: DeviceKind;
}

/** A link to create between two ports, with optional one-way latency. */
export interface LinkSpec {
  a: EndpointRef;
  b: EndpointRef;
  latencyMs?: number;
}

/** A whole topology: every device and every link. */
export interface TopologySpec {
  devices: DeviceSpec[];
  links: LinkSpec[];
}

/** Every message the UI (or a test) sends into the simulation host. */
export type WorkerRequest =
  | { id: number; type: "init"; topology: TopologySpec }
  | { id: number; type: "add-device"; spec: DeviceSpec }
  | { id: number; type: "remove-device"; deviceId: string }
  | { id: number; type: "add-link"; spec: LinkSpec }
  | { id: number; type: "remove-link"; a: EndpointRef }
  | { id: number; type: "set-link-up"; a: EndpointRef; up: boolean }
  | { id: number; type: "cli"; deviceId: string; line: string }
  | { id: number; type: "advance"; ms: number }
  | { id: number; type: "snapshot" };

/**
 * The host's reply. A `cli` request adds `cliOutput` and `prompt` (the
 * target device's CLI prompt AFTER the command, so the console can echo it).
 */
export type WorkerResponse =
  | {
      id: number;
      ok: true;
      snapshot: SimSnapshot;
      logs: string[];
      cliOutput?: string;
      prompt?: string;
    }
  | { id: number; ok: false; error: string };
