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

  addDevice(kind: DeviceKind): string;
  removeDevice(id: string): void;
  moveDevice(id: string, cell: [number, number]): void;
  select(id: string | null): void;
  connect(a: EndpointRef, b: EndpointRef): void;
  removeCable(a: EndpointRef): void;
  sendCli(deviceId: string, line: string): Promise<void>;
  refresh(): Promise<void>;
}

/** A zustand store holding the topology state and its actions. */
export type TopologyStore = StoreApi<TopologyState>;

/** Per-kind ID prefixes → `PC-1`, `SW-1`, `R-1`, ... */
const PREFIX: Record<DeviceKind, string> = {
  pc: "PC",
  switch: "SW",
  router: "R",
};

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

  return createStore<TopologyState>()((set) => {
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

    /** Fire a request and merge its response; surface failures in the log. */
    function fire(req: SimRequest): void {
      client
        .request(req)
        .then((res) => merge(res))
        .catch((err) => set((s) => ({ logs: [...s.logs, String(err)] })));
    }

    return {
      devices: {},
      selectedId: null,
      snapshot: null,
      logs: [],
      cliOutputs: {},
      cliPrompts: {},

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
        // NOTE (Task 11): guard here — reject same-device links and ports
        // that are already cabled — before firing the request.
        fire({ type: "add-link", spec: { a, b } });
      },

      removeCable(a) {
        fire({ type: "remove-link", a });
      },

      async sendCli(deviceId, line) {
        try {
          const res = await client.request({ type: "cli", deviceId, line });
          merge(res, deviceId);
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
