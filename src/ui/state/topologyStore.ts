import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";
import type { SimSnapshot } from "../../core/snapshot";
import type { DeviceKind, EndpointRef } from "../../core/types";
import type { WorkerResponse } from "../../core/worker/protocol";
import type { SimClient, SimRequest } from "./workerClient";
import { createWorkerBackedClient } from "./workerClient";

/** A device as the UI tracks it: identity, kind, and grid cell. */
export interface DeviceEntry {
  id: string;
  kind: DeviceKind;
  cell: [number, number];
}

export interface TopologyState {
  devices: Record<string, DeviceEntry>;
  selectedId: string | null;
  snapshot: SimSnapshot | null;
  logs: string[];
  /** Last CLI output per device (Task 12's console reads these). */
  cliOutputs: Record<string, string>;
  /** Last CLI prompt per device (Task 12's console echoes these). */
  cliPrompts: Record<string, string>;
  /**
   * Source endpoint of an in-progress click-to-attach cabling gesture:
   * set by `beginCable`, cleared by `cancelCable`/`completeCable`.
   */
  pendingPort: EndpointRef | null;

  addDevice(kind: DeviceKind): string;
  removeDevice(id: string): void;
  moveDevice(id: string, cell: [number, number]): void;
  select(id: string | null): void;
  connect(a: EndpointRef, b: EndpointRef): void;
  removeCable(a: EndpointRef): void;
  /**
   * Start click-to-attach at `a`. Refused when `a` already carries a
   * cable — no state change at all (not even a log line).
   */
  beginCable(a: EndpointRef): void;
  /** Abandon the pending click-to-attach gesture, if any. */
  cancelCable(): void;
  /**
   * Finish click-to-attach at `b`: `connect(pendingPort, b)`, then clear
   * `pendingPort` — cleared even when `connect`'s guards refuse the pair.
   */
  completeCable(b: EndpointRef): void;
  /**
   * Run one CLI line and resolve with the command's own `{ cliOutput,
   * prompt }`, or `null` when the request fails or the engine refuses it
   * (the error still lands in `logs`).
   */
  sendCli(deviceId: string, line: string): Promise<CliResult | null>;
  /** Step virtual time (`advance`) and merge the engine's response. */
  tick(ms: number): Promise<void>;
  refresh(): Promise<void>;
}

/** A zustand store holding the topology state and its actions. */
export type TopologyStore = StoreApi<TopologyState>;

/**
 * One CLI command's outcome, returned by `sendCli` so each caller displays
 * ITS OWN result (never a shared slice read, which can mis-attribute a
 * concurrently settling command's output).
 */
export interface CliResult {
  cliOutput: string;
  prompt: string;
}

/** Per-kind ID prefixes → `PC-1`, `SW-1`, `R-1`, ... */
const PREFIX: Record<DeviceKind, string> = {
  pc: "PC",
  switch: "SW",
  router: "R",
};

/**
 * Map key for one endpoint: `deviceId/port`. Device ids hold no `/`, so
 * the first segment is unambiguous even though port ids may contain `/`.
 */
function endpointKey(ref: EndpointRef): string {
  return `${ref.deviceId}/${ref.port}`;
}

/**
 * Build a topology store bound to an injected `SimClient`. Engine round-trips
 * (add/remove device, links, CLI, snapshot) go through the client; the
 * synchronous UI-facing actions fire-and-forget the request and merge the
 * response (snapshot + appended logs) when it resolves. `sendCli`/`refresh`
 * await the response before merging.
 */
export function createTopologyStore(client: SimClient): TopologyStore {
  // Monotonic per-kind counters (never reused) closed over this store.
  const counters: Record<DeviceKind, number> = { pc: 0, switch: 0, router: 0 };
  /**
   * Cables known to the store: each cabled endpoint key maps to its peer.
   * Kept here (not derived from the snapshot) so `connect`'s guards are
   * exact and synchronous — the snapshot only catches up when a response
   * lands, which is too late for a quick second drag.
   */
  const cables = new Map<string, EndpointRef>();

  return createStore<TopologyState>()((set, get) => {
    /** Merge an engine response: new snapshot + appended logs (+ CLI fields). */
    function merge(res: WorkerResponse, deviceId?: string): void {
      if (res.ok) {
        set((s) => ({
          snapshot: res.snapshot,
          logs: [...s.logs, ...res.logs],
          ...(deviceId !== undefined && res.cliOutput !== undefined
            ? { cliOutputs: { ...s.cliOutputs, [deviceId]: res.cliOutput } }
            : {}),
          ...(deviceId !== undefined && res.prompt !== undefined
            ? { cliPrompts: { ...s.cliPrompts, [deviceId]: res.prompt } }
            : {}),
        }));
      } else {
        set((s) => ({ logs: [...s.logs, res.error] }));
      }
    }

    /**
     * Fire a request and merge its response; surface failures in the log.
     * `undo` runs when the engine refuses the request (or the request
     * fails outright), letting callers roll back optimistic bookkeeping.
     */
    function fire(req: SimRequest, undo?: () => void): void {
      client
        .request(req)
        .then((res) => {
          if (!res.ok) undo?.();
          merge(res);
        })
        .catch((err) => {
          undo?.();
          set((s) => ({ logs: [...s.logs, String(err)] }));
        });
    }

    return {
      devices: {},
      selectedId: null,
      snapshot: null,
      logs: [],
      cliOutputs: {},
      cliPrompts: {},
      pendingPort: null,

      addDevice(kind) {
        counters[kind] += 1;
        const id = `${PREFIX[kind]}-${counters[kind]}`;
        set((s) => ({
          devices: { ...s.devices, [id]: { id, kind, cell: [0, 0] } },
        }));
        fire({ type: "add-device", spec: { id, kind } });
        return id;
      },

      removeDevice(id) {
        // The engine drops every link this device touches, so free the
        // store's cable bookkeeping too — both the device's own endpoints
        // and the now-free ports of their peers.
        const stale: string[] = [];
        for (const [key, peer] of cables) {
          if (key.startsWith(`${id}/`)) stale.push(key, endpointKey(peer));
        }
        for (const key of stale) cables.delete(key);

        set((s) => {
          const devices = { ...s.devices };
          delete devices[id];
          return {
            devices,
            selectedId: s.selectedId === id ? null : s.selectedId,
          };
        });
        fire({ type: "remove-device", deviceId: id });
      },

      moveDevice(id, cell) {
        set((s) => {
          const entry = s.devices[id];
          if (!entry) return {};
          return {
            devices: {
              ...s.devices,
              [id]: {
                ...entry,
                cell: [Math.round(cell[0]), Math.round(cell[1])],
              },
            },
          };
        });
      },

      select(id) {
        set({ selectedId: id });
      },

      connect(a, b) {
        // Guard 1: a cable between two ports of one device is refused
        // outright — no request leaves the store.
        if (a.deviceId === b.deviceId) {
          set((s) => ({
            logs: [
              ...s.logs,
              `connect refused: ${a.deviceId}:${a.port} and ${b.deviceId}:${b.port} are on the same device`,
            ],
          }));
          return;
        }
        // Guard 2: a port that already has a cable cannot take another.
        const keyA = endpointKey(a);
        const keyB = endpointKey(b);
        const busy = cables.has(keyA) ? a : cables.has(keyB) ? b : null;
        if (busy) {
          set((s) => ({
            logs: [
              ...s.logs,
              `connect refused: ${busy.deviceId}:${busy.port} already has a cable`,
            ],
          }));
          return;
        }
        // Record the cable synchronously so a second drag sees it at once;
        // roll back if the engine refuses the link.
        cables.set(keyA, b);
        cables.set(keyB, a);
        fire({ type: "add-link", spec: { a, b } }, () => {
          cables.delete(keyA);
          cables.delete(keyB);
        });
      },

      removeCable(a) {
        const peer = cables.get(endpointKey(a));
        cables.delete(endpointKey(a));
        if (peer) cables.delete(endpointKey(peer));
        fire({ type: "remove-link", a });
      },

      beginCable(a) {
        // Refused on a busy port with no state change at all — the
        // synchronous `cables` Map is the authority here, not the lagging
        // snapshot.
        if (cables.has(endpointKey(a))) return;
        set({ pendingPort: a });
      },

      cancelCable() {
        set({ pendingPort: null });
      },

      completeCable(b) {
        const a = get().pendingPort;
        if (a) get().connect(a, b);
        // Cleared unconditionally: `connect`'s guards refusing the pair
        // still ends the click-to-attach gesture.
        set({ pendingPort: null });
      },

      async sendCli(deviceId, line) {
        try {
          const res = await client.request({ type: "cli", deviceId, line });
          merge(res, deviceId);
          if (!res.ok) return null;
          return {
            cliOutput: res.cliOutput ?? "",
            prompt: res.prompt ?? `${deviceId}>`,
          };
        } catch (err) {
          set((s) => ({ logs: [...s.logs, String(err)] }));
          return null;
        }
      },

      async tick(ms) {
        try {
          const res = await client.request({ type: "advance", ms });
          merge(res);
        } catch (err) {
          set((s) => ({ logs: [...s.logs, String(err)] }));
        }
      },

      async refresh() {
        try {
          const res = await client.request({ type: "snapshot" });
          merge(res);
        } catch (err) {
          set((s) => ({ logs: [...s.logs, String(err)] }));
        }
      },
    };
  });
}

/**
 * The app-wide store, bound to the real Web Worker-backed client. The Worker
 * itself is spun up lazily on the first request, so creating this store is
 * side-effect-free and safe outside a browser.
 */
export const defaultStore: TopologyStore = createTopologyStore(
  createWorkerBackedClient(),
);
