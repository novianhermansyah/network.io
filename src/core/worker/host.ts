import { makeApCli } from "../cli/apCommands";
import { makeCloudCli } from "../cli/cloudCommands";
import { makeFirewallCli } from "../cli/firewallCommands";
import { makeLaptopCli } from "../cli/laptopCommands";
import { makePcCli } from "../cli/pcCommands";
import { makeRouterCli } from "../cli/routerCommands";
import { makeServerCli } from "../cli/serverCommands";
import { makeSwitchCli } from "../cli/switchCommands";
import type { CliEngine } from "../cli/engine";
import { SimulationEngine } from "../engine";
import { PROBE_TIMEOUT_MS } from "../net/transport";
import { MAX_TRACE_ENTRIES } from "../net/trace";
import { snapshot } from "../snapshot";
import type { EndpointRef } from "../types";
import { createDevice } from "./factory";
import type { SimDevice } from "./factory";
import type {
  DeviceSpec,
  LinkSpec,
  WorkerRequest,
  WorkerResponse,
} from "./protocol";

/**
 * Message-driven simulation host: the single seam the UI and milestone
 * tests drive the whole lab through.
 *
 * `handle` is synchronous and never throws — every failure surfaces as
 * `{ ok: false, error }`. Each successful response carries a fresh
 * `snapshot` and the engine-log entries appended since the previous
 * successful response; `cli` responses add `cliOutput` and `prompt`.
 */
export class SimHost {
  private engine: SimulationEngine = new SimulationEngine();
  private readonly devices = new Map<string, SimDevice>();
  private readonly clis = new Map<string, CliEngine>();
  /** Number of engine-log entries already delivered to the client. */
  private logCursor = 0;

  handle(req: WorkerRequest): WorkerResponse {
    try {
      const extra = this.dispatch(req);
      return this.ok(req.id, extra);
    } catch (err) {
      return {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Apply one request; returns any CLI-specific fields for the response. */
  private dispatch(
    req: WorkerRequest,
  ):
    | {
        cliOutput?: string;
        prompt?: string;
        probe?: Extract<WorkerResponse, { ok: true }>["probe"];
        step?: Extract<WorkerResponse, { ok: true }>["step"];
        trace?: Extract<WorkerResponse, { ok: true }>["trace"];
      }
    | undefined {
    switch (req.type) {
      case "init": {
        // Replace the whole topology with a fresh engine and registries.
        this.engine = new SimulationEngine();
        this.devices.clear();
        this.clis.clear();
        this.logCursor = 0;
        for (const spec of req.topology.devices) this.addDevice(spec);
        for (const spec of req.topology.links) this.addLink(spec);
        return undefined;
      }
      case "add-device":
        this.addDevice(req.spec);
        return undefined;
      case "remove-device":
        this.removeDevice(req.deviceId);
        return undefined;
      case "add-link":
        this.addLink(req.spec);
        return undefined;
      case "remove-link":
        this.engine.removeLink(req.a);
        return undefined;
      case "set-link-up": {
        const link = this.engine.linkOf(req.a);
        if (!link) {
          throw new Error(`no link at endpoint: ${req.a.deviceId}:${req.a.port}`);
        }
        link.setUp(req.up);
        return undefined;
      }
      case "cli": {
        const cli = this.cliFor(req.deviceId);
        const output = cli.exec(req.line);
        // `prompt` is the device's prompt AFTER the command ran.
        return { cliOutput: output, prompt: cli.prompt };
      }
      case "probe": {
        const outcome = this.runProbe(req.deviceId, req.proto, req.dst, req.port);
        return { probe: outcome };
      }
      case "ping": {
        // Schedule only — no advance — so the queue holds the deliveries
        // and the packet inspector's step can run them one at a time.
        const dev = this.devices.get(req.deviceId);
        if (!dev) throw new Error(`unknown device: ${req.deviceId}`);
        if (
          dev.kind !== "pc" &&
          dev.kind !== "laptop" &&
          dev.kind !== "server" &&
          dev.kind !== "router"
        ) {
          throw new Error(`device '${req.deviceId}' cannot send pings`);
        }
        dev.ping(req.dst);
        return undefined;
      }
      case "advance":
        this.engine.advance(req.ms);
        return undefined;
      case "step": {
        // Run exactly one scheduled event; the tracer captured any
        // deliveries it caused. Slice against the TRACER'S TOTAL, not its
        // ring size — when the ring is full and evicts during the step, a
        // size-based slice would return entries the step did not produce.
        const before = this.engine.trace.total;
        const ran = this.engine.step();
        const entries = ran ? this.engine.trace.since(before) : [];
        return { step: { time: this.engine.now(), entries } };
      }
      case "trace": {
        const entries = this.engine.trace.tail(req.count ?? MAX_TRACE_ENTRIES);
        return { trace: { entries, pending: this.engine.pendingEvents } };
      }
      case "clear-trace":
        this.engine.trace.clear();
        return undefined;
      case "snapshot":
        return undefined;
    }
  }

  private addDevice(spec: DeviceSpec): void {
    const dev = createDevice(spec);
    this.engine.addDevice(dev);
    this.devices.set(spec.id, dev);
  }

  private addLink(spec: LinkSpec): void {
    this.requireEndpoint(spec.a);
    this.requireEndpoint(spec.b);
    this.engine.addLink(spec.a, spec.b, { latencyMs: spec.latencyMs });
  }

  private removeDevice(deviceId: string): void {
    const dev = this.devices.get(deviceId);
    if (!dev) throw new Error(`unknown device: ${deviceId}`);
    // Free every link this device touches so no endpoint dangles.
    for (const p of dev.ports) {
      const ref: EndpointRef = { deviceId, port: p.id };
      if (this.engine.linkOf(ref)) this.engine.removeLink(ref);
    }
    this.engine.removeDevice(deviceId);
    this.devices.delete(deviceId);
    this.clis.delete(deviceId);
  }

  private requireEndpoint(ref: EndpointRef): void {
    const dev = this.devices.get(ref.deviceId);
    if (!dev) throw new Error(`unknown device: ${ref.deviceId}`);
    if (!dev.ports.some((p) => p.id === ref.port)) {
      throw new Error(`unknown port: ${ref.deviceId}:${ref.port}`);
    }
  }

  /** Get (creating on first use) the CLI for `deviceId`. */
  private cliFor(deviceId: string): CliEngine {
    const existing = this.clis.get(deviceId);
    if (existing) return existing;
    const dev = this.devices.get(deviceId);
    if (!dev) throw new Error(`unknown device: ${deviceId}`);
    const cli = this.makeCli(dev);
    // CRITICAL: wire the sim clock into the CLI so `ping` can advance time.
    cli.attachAdvance((ms) => this.engine.advance(ms));
    this.clis.set(deviceId, cli);
    return cli;
  }

  private makeCli(dev: SimDevice): CliEngine {
    switch (dev.kind) {
      case "pc":
        return makePcCli(dev);
      case "switch":
        return makeSwitchCli(dev);
      case "router":
        return makeRouterCli(dev);
      case "firewall":
        return makeFirewallCli(dev);
      case "ap":
        return makeApCli(dev);
      case "server":
        return makeServerCli(dev);
      case "cloud":
        return makeCloudCli(dev);
      case "laptop":
        return makeLaptopCli(dev);
    }
  }

  /**
   * Run one TCP/UDP probe from `deviceId` to `dst`:`port`, advancing the
   * clock until the outcome is final. Only host-like devices (pc, laptop,
   * server) can probe; anything else is a host error.
   */
  private runProbe(
    deviceId: string,
    proto: "tcp" | "udp",
    dst: string,
    port: number,
  ): Extract<WorkerResponse, { ok: true }>["probe"] {
    const dev = this.devices.get(deviceId);
    if (!dev) throw new Error(`unknown device: ${deviceId}`);
    if (dev.kind !== "pc" && dev.kind !== "laptop" && dev.kind !== "server") {
      throw new Error(`device '${deviceId}' cannot send transport probes`);
    }
    const handle = dev.probeTransport(proto, dst, port);
    this.engine.advance(PROBE_TIMEOUT_MS);
    return {
      proto,
      dst,
      port,
      sent: handle.outcome.sent,
      received: handle.outcome.received,
      success: handle.outcome.success,
    };
  }

  /** Build an ok response: snapshot + new logs (+ any CLI fields). */
  private ok(
    id: number,
    extra?: { cliOutput?: string; prompt?: string; probe?: Extract<WorkerResponse, { ok: true }>["probe"] },
  ): WorkerResponse {
    const snap = snapshot(this.engine);
    const logs = this.engine.getLogs().slice(this.logCursor);
    this.logCursor = this.engine.getLogs().length;
    return { id, ok: true, snapshot: snap, logs, ...extra };
  }
}
