/**
 * `LabRunner`: the guided-lab orchestrator — load → configure → grade →
 * reset. It drives a `SimHost` through the lab document's lifecycle and
 * surfaces the three things the UI needs: the checklist's live verdicts
 * (`refresh`), the engine-log window (`logs`), and per-device config
 * errors (`configErrors`).
 *
 * Engine logs (Task 9 review carry-forward): the host's `logs` field
 * carries entries appended since the previous OK response (a log
 * cursor), and the check engine's internal requests consume their share.
 * The runner therefore routes every request — its own and the checker's
 * — through one seam that accumulates the entries, so the UI never
 * loses them. The window is "since the last `start`/`reset`" and is
 * cleared when a new boot begins.
 *
 * This module is pure TypeScript and DOM-free, like `src/core/**`.
 */
import type { WorkerRequest, WorkerResponse } from "../core/worker/protocol";
import type { SimHost } from "../core/worker/host";
import type { ObjectiveResult } from "./checks";
import { evaluateLab } from "./checks";
import type { LabDoc } from "./schema";

/**
 * Virtual time a lab spends settling right after boot. Protocols that
 * exchange frames (OSPF hellos at 500 ms, STP BPDUs, DHCP's four messages,
 * wireless joins at link latency) need time to converge; `initialConfig`
 * lines are synchronous. In the app the 250 ms auto-advance driver already
 * keeps time moving; tests drive this explicitly.
 */
export const LAB_BOOT_SETTLE_MS = 6000;

/**
 * The lab's display data: what the UI renders, with the checks stripped
 * (verdicts travel with `ObjectiveResult`, never with the guide text).
 */
export interface LabInfo {
  title: string;
  objectives: { id: string; title: string; text: string }[];
  hints: { for: string; text: string }[];
}

export class LabRunner {
  private readonly doc: LabDoc;
  /** Correlation ids for this runner's host requests. */
  private nextId = 1;
  /** Engine-log entries accumulated since the last `start`/`reset`. */
  private logWindow: string[] = [];
  /** deviceId → offending `initialConfig` line outputs, in given order. */
  private configErrorMap = new Map<string, string[]>();

  constructor(doc: LabDoc) {
    this.doc = doc;
  }

  /**
   * Boot the lab on `host`: ONE `init` carrying the topology (device
   * specs are `{id, kind}` — `cell`/`rot` are UI placement), then
   * `initialConfig` applied device-by-device as `cli` lines in given
   * order. A non-empty `cliOutput` on a config line is recorded as a
   * config error for that device. Any request the host rejects throws —
   * a lab that cannot boot is a broken lab or a broken host.
   */
  start(host: SimHost): void {
    this.logWindow = [];
    this.configErrorMap.clear();
    const topology = {
      devices: this.doc.topology.devices.map((d) => ({ id: d.id, kind: d.kind })),
      links: this.doc.topology.links.map((l) => ({ a: l.a, b: l.b })),
    };
    this.require(host, { id: this.nextId++, type: "init", topology });
    for (const [deviceId, lines] of Object.entries(this.doc.initialConfig ?? {})) {
      for (const line of lines) {
        const res = this.require(host, { id: this.nextId++, type: "cli", deviceId, line });
        const output = res.cliOutput ?? "";
        if (output !== "") {
          const errors = this.configErrorMap.get(deviceId) ?? [];
          errors.push(output);
          this.configErrorMap.set(deviceId, errors);
        }
      }
    }
    // Boot settles the world: protocols that exchange frames (OSPF hellos,
    // STP BPDUs, DHCP, wireless joins) need virtual time to converge, and
    // `initialConfig` lines are synchronous config, not time. One bounded
    // advance after boot makes the starting state the CONVERGED state, so a
    // lab that begins with, say, an OSPF adjacency already up grades
    // consistently — and `refresh` stays read-only.
    this.require(host, { id: this.nextId++, type: "advance", ms: LAB_BOOT_SETTLE_MS });
  }

  /**
   * Grade every objective against the current world: the checklist's
   * live state. READ-ONLY over the simulation (Review Focus 4) — probe
   * side effects allowed — and free of runner state changes beyond the
   * accumulated engine logs (carry-forward above): calling twice with no
   * world changes yields identical verdicts.
   */
  refresh(host: SimHost): ObjectiveResult[] {
    return evaluateLab(this.tracked(host), this.doc.objectives);
  }

  /** Reboot the lab back to its initial state (fresh engine via `init`). */
  reset(host: SimHost): void {
    this.start(host);
  }

  /** The lab's display data, derived from the document. */
  get info(): LabInfo {
    return {
      title: this.doc.meta.title,
      objectives: this.doc.objectives.map((o) => ({
        id: o.id,
        title: o.title,
        text: o.text,
      })),
      hints: (this.doc.hints ?? []).map((h) => ({ for: h.for, text: h.text })),
    };
  }

  /** Engine-log entries accumulated since the last `start`/`reset`. */
  get logs(): string[] {
    return [...this.logWindow];
  }

  /** deviceId → offending `initialConfig` line outputs; `{}` when clean. */
  get configErrors(): Record<string, string[]> {
    return Object.fromEntries(this.configErrorMap);
  }

  /**
   * Send one request, accumulating the response's engine-log entries
   * into the window. Responses are never dropped: the host's per-response
   * `logs` are a cursor, and this seam is the only place they can be
   * kept.
   */
  private send(host: SimHost, req: WorkerRequest): WorkerResponse {
    const res = host.handle(req);
    if (res.ok) this.logWindow.push(...res.logs);
    return res;
  }

  /** `send`, failing fast when the host rejects the request. */
  private require(
    host: SimHost,
    req: WorkerRequest,
  ): Extract<WorkerResponse, { ok: true }> {
    const res = this.send(host, req);
    if (!res.ok) {
      throw new Error(`lab request '${req.type}' failed: ${res.error}`);
    }
    return res;
  }

  /**
   * A `SimHost` view whose every response feeds the log window. The
   * check engine calls `handle` and nothing else, so a delegating shim
   * stands in for the nominal type (whose private fields rule out a
   * plain structural match).
   */
  private tracked(host: SimHost): SimHost {
    return {
      handle: (req: WorkerRequest): WorkerResponse => this.send(host, req),
    } as unknown as SimHost;
  }
}
