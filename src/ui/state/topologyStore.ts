import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";
import type { SimSnapshot } from "../../core/snapshot";
import type { TraceEntry } from "../../core/net/trace";
import type { DeviceKind, EndpointRef } from "../../core/types";
import type { SimHost } from "../../core/worker/host";
import type { WorkerRequest, WorkerResponse } from "../../core/worker/protocol";
import type { ObjectiveResult } from "../../lab/checks";
import { LabRunner } from "../../lab/runner";
import { onLabResults, type LessonBinding } from "../../paths/completion";
import type { LabDoc } from "../../lab/schema";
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

  /** The loaded lab document, or null when no lab is loaded. */
  labDoc: LabDoc | null;
  /** Live verdicts for the loaded lab's objectives (empty until graded). */
  labResults: ObjectiveResult[];
  /** Lesson bindings for the currently opened lab (empty for normal lab loads). */
  lessonBindings: import("../../paths/completion").LessonBinding[];
  /**
   * The LabRunner's engine-log window (boot, config-line, and check-run
   * response entries). The shared `logs` feed receives these same entries
   * too — the lab seam merges every one of its responses through the same
   * `merge` learner responses use — so the LogPanel never loses an engine
   * entry; this window is the lab-scoped view shown in the Lab panel.
   */
  labLogs: string[];

  /**
   * The packet-trace ring (P5): the engine's most recent link deliveries,
   * newest last. The packet inspector lists these and highlights the
   * selected one's link in the scene/minimap.
   */
  trace: TraceEntry[];
  /** How many events are still pending ("more packets to send"). */
  tracePending: number;
  /** The trace entry currently highlighted in the scene, or null. */
  selectedTrace: number | null;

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

  /**
   * Run the engine's single next scheduled event and merge the deliveries
   * it completed into `trace` (the inspector's "send next packet").
   */
  stepPacket(): Promise<void>;
  /**
   * Schedule a ping from `deviceId` toward `dst` WITHOUT draining the
   * queue: the deliveries land in the engine's event queue, and each
   * `stepPacket` runs exactly one of them.
   */
  sendPing(deviceId: string, dst: string): Promise<void>;
  /** Re-read the trace ring without advancing the sim. */
  refreshTrace(): Promise<void>;
  /** Clear the trace ring (and the scene highlight). */
  clearTrace(): Promise<void>;
  /** Highlight one trace entry's link in the scene, or null to clear. */
  selectTrace(index: number | null): void;

  /**
   * Load `doc` as the running lab: mirrors its topology into the UI
   * placement map, boots the world through `LabRunner.start`, and runs an
   * initial grade. The boot itself is asynchronous (the engine lives
   * behind the async client); `refreshLab`/`resetLab` serialize behind it.
   */
  loadLab(doc: LabDoc, bindings?: LessonBinding[]): void;
  /** Re-grade every objective, replacing `labResults` with the verdicts. */
  refreshLab(): Promise<void>;
  /**
   * Clear the verdicts at once, then reboot the lab back to its initial
   * state (`LabRunner.reset`) and re-grade.
   */
  resetLab(): Promise<void>;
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

/** Per-kind ID prefixes. */
const PREFIX: Record<DeviceKind, string> = {
  pc: "PC",
  switch: "SW",
  router: "R",
  firewall: "FW",
  ap: "AP",
  server: "S",
  cloud: "WAN",
  laptop: "LT",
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
  const counters: Record<DeviceKind, number> = {
  pc: 0,
  switch: 0,
  router: 0,
  firewall: 0,
  ap: 0,
  server: 0,
  cloud: 0,
  laptop: 0,
};
  /**
   * Cables known to the store: each cabled endpoint key maps to its peer.
   * Kept here (not derived from the snapshot) so `connect`'s guards are
   * exact and synchronous — the snapshot only catches up when a response
   * lands, which is too late for a quick second drag.
   */
  const cables = new Map<string, EndpointRef>();

  return createStore<TopologyState>()((set, get) => {
    /** The lab document's runner; null when no lab is loaded. */
    let labRunner: LabRunner | null = null;
    /** Serializes every lab operation (boot/grade/reset) end to end. */
    let labQueue: Promise<void> = Promise.resolve();

    /**
     * Merge an engine response: new snapshot + appended logs (+ CLI fields).
     * Lab-seam responses (`fromLab`) also flow through here — that is what
     * keeps the shared feed complete — but only non-lab responses schedule
     * the live re-grade (a lab's own probe responses must not re-trigger it).
     */
    function merge(res: WorkerResponse, deviceId?: string, fromLab = false): void {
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
          ...(res.trace !== undefined
            ? { trace: res.trace.entries, tracePending: res.trace.pending }
            : {}),
        }));
        // A response that did not carry the trace (cli, advance, probe, the
        // step delta) may still have appended deliveries, so re-read the
        // ring. A `trace` response is already the fresh read — skip it.
        if (res.trace === undefined) void flushTrace();
      } else {
        set((s) => ({ logs: [...s.logs, res.error] }));
      }
      if (!fromLab && labRunner) void queueLabOp(doRefresh);
    }

    /**
     * The trace re-read currently in flight, or null, plus a dirty flag:
     * a merge that lands WHILE a read is in flight marks the result stale,
     * and the loop re-reads once more so no delivery is ever lost to
     * coalescing (a mutation between send and response is exactly the race
     * the flag closes).
     */
    let traceFlight: Promise<void> | null = null;
    let traceDirty = false;

    /** Re-read the full trace ring and merge it, sharing one in-flight call. */
    function flushTrace(): Promise<void> {
      if (traceFlight) {
        traceDirty = true;
        return traceFlight;
      }
      traceFlight = (async () => {
        do {
          traceDirty = false;
          try {
            const res = await client.request({ type: "trace" });
            if (res.ok && res.trace) {
              set((s) => {
                // Selection is an index into the ring. Ring eviction shifts
                // entries left, so keep the highlight only while the entry
                // at that index is still the SAME delivery; any shift or
                // truncation drops it rather than pointing at a neighbour.
                const kept = s.selectedTrace;
                const stillThere =
                  kept !== null &&
                  res.trace!.entries[kept] !== undefined &&
                  s.trace[kept] !== undefined &&
                  s.trace[kept].time === res.trace!.entries[kept].time &&
                  s.trace[kept].from.deviceId ===
                    res.trace!.entries[kept].from.deviceId &&
                  s.trace[kept].from.port === res.trace!.entries[kept].from.port &&
                  s.trace[kept].to.deviceId === res.trace!.entries[kept].to.deviceId &&
                  s.trace[kept].to.port === res.trace!.entries[kept].to.port;
                return {
                  trace: res.trace!.entries,
                  tracePending: res.trace!.pending,
                  selectedTrace: stillThere ? kept : null,
                };
              });
            } else if (!res.ok) {
              set((s) => ({ logs: [...s.logs, res.error] }));
            }
          } catch (err) {
            set((s) => ({ logs: [...s.logs, String(err)] }));
          }
        } while (traceDirty);
      })().finally(() => {
        traceFlight = null;
      });
      return traceFlight;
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

    // ---- lab slice: thin wrappers over a LabRunner bound to the client ----

    /** Sentinel thrown by the lab host shim to pause a runner call mid-flight. */
    const FETCH_MORE = Symbol("fetch-more");

    /**
     * Run one synchronous `LabRunner` call over the store's async client.
     * The runner's `SimHost` seam is synchronous, so one logical call runs
     * as a series of pure re-runs: the runner executes against a shim that
     * answers from a response cache and pauses at the first request it has
     * not seen (every request's content derives only from earlier
     * responses, so a paused run discovers exactly one new genuine
     * request). That request is fetched through the client and cached,
     * and the run repeats; the final run — every request a cache hit — is
     * identical to a synchronous run over those same responses, since the
     * fetches happen in exactly the request order a sync run would use.
     *
     * Log routing: each fetched response is merged into the shared feed
     * (`fromLab`, so no re-grade loop), and the runner sees the response
     * too. `resetting` calls (`start`/`reset`) clear the runner's log
     * window on every pass, so replayed cache hits may deliver their
     * entries again — the final pass is the complete one. `refresh` never
     * clears the window, so each response's entries are delivered to the
     * runner once per call instead.
     */
    async function runLabCall<T>(
      call: (host: SimHost) => T,
      opts: { resetting: boolean },
    ): Promise<T> {
      const cache = new Map<string, WorkerResponse>();
      const delivered = new Set<string>();
      for (;;) {
        let missing: WorkerRequest | undefined;
        const shim = {
          handle: (req: WorkerRequest): WorkerResponse => {
            const key = JSON.stringify({ ...req, id: 0 });
            const res = cache.get(key);
            if (!res) {
              missing = req;
              throw FETCH_MORE;
            }
            const replay = !opts.resetting && delivered.has(key);
            delivered.add(key);
            if (!res.ok) return res;
            return { ...res, logs: replay ? [] : res.logs };
          },
        } as unknown as SimHost;
        try {
          return call(shim);
        } catch (err) {
          if (err !== FETCH_MORE) throw err;
        }
        if (!missing) throw new Error("lab call paused without a request");
        const key = JSON.stringify({ ...missing, id: 0 });
        const { id: _id, ...rest } = missing;
        const res = await client.request(rest);
        cache.set(key, res);
        merge(res, undefined, true);
      }
    }

    /** Append one line per offending `initialConfig` output to the feed. */
    function surfaceConfigErrors(): void {
      if (!labRunner) return;
      const lines: string[] = [];
      for (const [device, outputs] of Object.entries(labRunner.configErrors)) {
        for (const output of outputs) {
          lines.push(`lab config error (${device}): ${output}`);
        }
      }
      if (lines.length > 0) set((s) => ({ logs: [...s.logs, ...lines] }));
    }

    /** Mirror the runner's log window into `labLogs`. */
    function syncLabLogs(): void {
      if (labRunner) set({ labLogs: labRunner.logs });
    }

    /**
     * (Re)boot the lab world via `run`. Mid-start failure semantics: when
     * the host rejects a request partway, the world keeps the partial
     * state applied so far and `configErrors`/the log feed hold the config
     * lines applied so far — a broken lab is surfaced, never half-hidden.
     */
    async function doBoot(run: (host: SimHost) => void): Promise<void> {
      if (!labRunner) return;
      try {
        await runLabCall(run, { resetting: true });
      } catch (err) {
        set((s) => ({ logs: [...s.logs, String(err)] }));
      }
      surfaceConfigErrors();
      syncLabLogs();
    }

    /** Grade every objective; replaces `labResults` with the verdicts. */
    async function doRefresh(): Promise<void> {
      if (!labRunner || !get().labDoc) return;
      let results: ObjectiveResult[] = [];
      try {
        results = await runLabCall((h) => labRunner!.refresh(h), { resetting: false });
      } catch (err) {
        set((s) => ({ logs: [...s.logs, String(err)] }));
      }
      set({ labResults: results });
      onLabResults(results, get().lessonBindings);
      syncLabLogs();
    }

    /** Serialize one lab operation behind whatever is in flight. */
    function queueLabOp(fn: () => Promise<void>): Promise<void> {
      const run = labQueue.then(fn, fn);
      labQueue = run.then(
        () => {},
        () => {},
      );
      return run;
    }

    return {
      devices: {},
      selectedId: null,
      snapshot: null,
      logs: [],
      cliOutputs: {},
      cliPrompts: {},
      pendingPort: null,
      labDoc: null,
      labResults: [],
      lessonBindings: [],
      labLogs: [],
      trace: [],
      tracePending: 0,
      selectedTrace: null,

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

      async stepPacket() {
        try {
          const res = await client.request({ type: "step" });
          merge(res);
          // `merge` re-reads the ring; await that so the caller sees the
          // delivery it just triggered, not the pre-step list.
          await flushTrace();
        } catch (err) {
          set((s) => ({ logs: [...s.logs, String(err)] }));
        }
      },

      async sendPing(deviceId, dst) {
        try {
          const res = await client.request({ type: "ping", deviceId, dst });
          merge(res);
          await flushTrace();
        } catch (err) {
          set((s) => ({ logs: [...s.logs, String(err)] }));
        }
      },

      async refreshTrace() {
        await flushTrace();
      },

      async clearTrace() {
        set({ trace: [], tracePending: 0, selectedTrace: null });
        try {
          const res = await client.request({ type: "clear-trace" });
          merge(res);
        } catch (err) {
          set((s) => ({ logs: [...s.logs, String(err)] }));
        }
      },

      selectTrace(index) {
        set((s) => ({
          selectedTrace:
            index !== null && index >= 0 && index < s.trace.length ? index : null,
        }));
      },

      loadLab(doc, bindings = []) {
        labRunner = new LabRunner(doc);
        // The runner's init strips `cell`/`rot` (UI placement), so mirror
        // the lab's placement into the store's map and rebuild the cable
        // guards from the lab's links — the world this boots is the world
        // the scene draws.
        const devices: Record<string, DeviceEntry> = {};
        for (const d of doc.topology.devices) {
          devices[d.id] = { id: d.id, kind: d.kind, cell: [d.cell[0], d.cell[1]] };
          // Fence `addDevice`'s id minting: the doc may carry counter-style
          // ids (PC-1, SW-2, ... — e.g. a lab exported from the AUTHOR
          // view in an earlier session), so each kind's counter must start
          // past every id the lab already uses or the next "Add PC" would
          // clobber a lab device's entry and send the engine a duplicate id.
          for (const kind of Object.keys(PREFIX) as DeviceKind[]) {
            const m = new RegExp(`^${PREFIX[kind]}-(\\d+)$`).exec(d.id);
            if (m) counters[kind] = Math.max(counters[kind], Number(m[1]));
          }
        }
        cables.clear();
        for (const link of doc.topology.links) {
          cables.set(endpointKey(link.a), link.b);
          cables.set(endpointKey(link.b), link.a);
        }
        set({
          labDoc: doc,
          labResults: [],
          lessonBindings: bindings,
          labLogs: [],
          devices,
          selectedId: null,
          pendingPort: null,
          cliOutputs: {},
          cliPrompts: {},
          // The lab boot replaces the engine; its trace starts empty.
          trace: [],
          tracePending: 0,
          selectedTrace: null,
        });
        void queueLabOp(async () => {
          await doBoot((h) => labRunner!.start(h));
          await doRefresh();
        });
      },

      async refreshLab() {
        await queueLabOp(doRefresh);
      },

      async resetLab() {
        // Stale verdicts clear at once; the queued reboot re-grades the
        // restored world right after. The reboot also re-inits the engine,
        // so its trace goes with it.
        set({ labResults: [], trace: [], tracePending: 0, selectedTrace: null });
        await queueLabOp(async () => {
          await doBoot((h) => labRunner!.reset(h));
          await doRefresh();
        });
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
