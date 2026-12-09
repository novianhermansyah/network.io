import type { SimSnapshot } from "../snapshot";
import type { TraceEntry } from "../net/trace";
import type { DeviceKind, EndpointRef } from "../types";

export type { TraceEntry };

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
  /**
   * Run one transport probe from `deviceId` to `dst`:`port` and let time
   * run until its outcome is final. A host-level RPC (not a CLI line), so
   * labs can grade TCP/UDP reachability without a device owning a
   * `connect` command yet.
   */
  | {
      id: number;
      type: "probe";
      deviceId: string;
      proto: "tcp" | "udp";
      dst: string;
      port: number;
    }
  /**
   * Schedule a ping from `deviceId` to `dst` WITHOUT advancing the clock.
   * The engine's queue then holds the deliveries, so the inspector's
   * "step" can walk the ping link by link. (The CLI `ping` drains the
   * queue itself; this request is the step-friendly counterpart.)
   */
  | { id: number; type: "ping"; deviceId: string; dst: string }
  | { id: number; type: "advance"; ms: number }
  /**
   * Run the engine's next scheduled event only — the "send next packet"
   * step. Advances virtual time by one event so a learner watches a single
   * delivery happen. Resolves the response's `step` field with the
   * deliveries that just completed (usually one).
   */
  | { id: number; type: "step" }
  /**
   * Read the frame trace without advancing the sim: the engine's recorded
   * link deliveries, most recent `count` (default the whole ring), plus
   * how many events are still pending (drives "more packets to send").
   */
  | { id: number; type: "trace"; count?: number }
  /** Clear the frame trace ring (the inspector's "clear trace" button). */
  | { id: number; type: "clear-trace" }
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
      /** Set on a successful `probe` request. */
      probe?: {
        proto: "tcp" | "udp";
        dst: string;
        port: number;
        sent: number;
        received: number;
        success: boolean;
      };
      /** Set on a successful `step` request: the deliveries it completed. */
      step?: {
        /** The virtual time the stepped event fired at. */
        time: number;
        /** Deliveries recorded during this step (usually one). */
        entries: TraceEntry[];
      };
      /** Set on a successful `trace` request. */
      trace?: {
        entries: TraceEntry[];
        /** Scheduled events still pending ("more packets to send"). */
        pending: number;
      };
    }
  | { id: number; ok: false; error: string };
