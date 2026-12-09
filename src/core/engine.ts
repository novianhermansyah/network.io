import type { DeviceContext, DeviceModel } from "./device";
import { EventQueue } from "./events";
import type { EthernetFrame } from "./frame";
import { Link } from "./link";
import { FrameTracer, makeTraceEntry } from "./net/trace";
import type { EndpointRef, PortId } from "./types";

/** Upper bound on events processed by a single advance()/drain() call. */
export const MAX_EVENTS_PER_DRAIN = 1_000_000;

/**
 * Discrete-time simulation engine: a virtual clock, a device registry,
 * links between device ports, and a deterministic event queue.
 */
export class SimulationEngine {
  private readonly queue = new EventQueue();
  private readonly devices = new Map<string, DeviceModel>();
  private readonly linksByEndpoint = new Map<string, Link>();
  private readonly logs: string[] = [];
  /** Bounded log of every link delivery (the packet-trace source). */
  private readonly tracer = new FrameTracer();
  private t = 0;

  /** The engine's frame tracer (a fresh one per engine instance). */
  get trace(): FrameTracer {
    return this.tracer;
  }

  /**
   * Advance the clock by exactly one scheduled event — the "send next
   * packet" step. Runs the earliest event only (no cascading advance),
   * so a learner can watch delivery happen one link at a time. When the
   * queue is empty this is a no-op that returns false.
   */
  step(): boolean {
    const next = this.queue.next();
    if (next === undefined) return false;
    if (next.time > this.t) this.t = next.time;
    next.run();
    return true;
  }

  /** The time the next pending event would fire at, or null when idle. */
  nextEventTime(): number | null {
    const t = this.queue.nextTime;
    return t === undefined ? null : t;
  }

  /** How many scheduled events remain in the queue. */
  get pendingEvents(): number {
    return this.queue.size;
  }


  /** Register `d` and attach its DeviceContext. Throws on duplicate ids. */
  addDevice(d: DeviceModel): void {
    if (this.devices.has(d.id)) {
      throw new Error(`device already added: ${d.id}`);
    }
    this.devices.set(d.id, d);
    d.attach(this.contextFor(d.id));
  }

  /**
   * Connect two device ports and return the Link. Throws when the two
   * refs are equal or either port already has a link; validation is
   * atomic, so a failed call leaves the registry unchanged.
   */
  addLink(
    a: EndpointRef,
    b: EndpointRef,
    opts?: { latencyMs?: number },
  ): Link {
    const keyA = endpointKey(a);
    const keyB = endpointKey(b);
    if (keyA === keyB) {
      throw new Error(`link endpoints must be distinct: ${a.deviceId}:${a.port}`);
    }
    if (this.linksByEndpoint.has(keyA)) {
      throw new Error(`port already has a link: ${a.deviceId}:${a.port}`);
    }
    if (this.linksByEndpoint.has(keyB)) {
      throw new Error(`port already has a link: ${b.deviceId}:${b.port}`);
    }
    const link = new Link(a, b, opts);
    link.bind({
      now: () => this.t,
      schedule: (time, run) => this.queue.schedule(time, run),
      deviceFor: (ref) => this.devices.get(ref.deviceId),
      log: (msg) => this.log(msg),
      trace: (from, to, frame, time) => {
        this.tracer.record(makeTraceEntry(frame, from, to, time));
      },
    });
    this.linksByEndpoint.set(keyA, link);
    this.linksByEndpoint.set(keyB, link);
    return link;
  }

  /** The link attached to `ref`, if any. */
  linkOf(ref: EndpointRef): Link | undefined {
    return this.linksByEndpoint.get(endpointKey(ref));
  }

  /** Current simulation time in milliseconds. */
  now(): number {
    return this.t;
  }

  /**
   * The DeviceContext for a registered device. Exposed so host-level
   * helpers (transport probes) can run on a device's behalf without
   * reaching into the link registry.
   */
  contextForDevice(deviceId: string): DeviceContext {
    if (!this.devices.has(deviceId)) {
      throw new Error(`unknown device: ${deviceId}`);
    }
    return this.contextFor(deviceId);
  }

  /**
   * Run all queued events at or before `now() + ms`, stepping the clock
   * through each event's time as it runs, then set the clock to
   * `now() + ms`. Bounded by `MAX_EVENTS_PER_DRAIN`.
   */
  advance(ms: number): void {
    const target = this.t + ms;
    this.runUntil(target);
    if (target > this.t) this.t = target;
  }

  /**
   * Run queued events until the queue is empty. Throws once more than
   * `MAX_EVENTS_PER_DRAIN` events would run in this call, so a device
   * that reschedules forever cannot hang the engine.
   */
  drain(): void {
    this.runUntil(Number.POSITIVE_INFINITY);
  }

  /** Append `msg` to the engine log. */
  log(msg: string): void {
    this.logs.push(msg);
  }

  /** Copy of the engine log in insertion order. */
  getLogs(): string[] {
    return [...this.logs];
  }

  /** Every registered device, in insertion order. */
  getDevices(): DeviceModel[] {
    return [...this.devices.values()];
  }

  /**
   * Remove the device `deviceId` and every link that touches it, so no
   * endpoint is left dangling. Throws when the device is not registered.
   */
  removeDevice(deviceId: string): void {
    if (!this.devices.delete(deviceId)) {
      throw new Error(`device not found: ${deviceId}`);
    }
    for (const [key, link] of this.linksByEndpoint) {
      if (link.a.deviceId === deviceId || link.b.deviceId === deviceId) {
        this.linksByEndpoint.delete(key);
      }
    }
  }

  /**
   * Remove the link attached to `ref`, freeing both endpoints. Throws
   * when `ref` has no link.
   */
  removeLink(ref: EndpointRef): void {
    const link = this.linksByEndpoint.get(endpointKey(ref));
    if (!link) {
      throw new Error(`no link at endpoint: ${ref.deviceId}:${ref.port}`);
    }
    this.linksByEndpoint.delete(endpointKey(link.a));
    this.linksByEndpoint.delete(endpointKey(link.b));
  }

  private runUntil(target: number): void {
    let processed = 0;
    for (;;) {
      const nextTime = this.queue.nextTime;
      if (nextTime === undefined || nextTime > target) break;
      if (processed >= MAX_EVENTS_PER_DRAIN) {
        throw new Error(
          `MAX_EVENTS_PER_DRAIN exceeded (${MAX_EVENTS_PER_DRAIN} events in one run)`,
        );
      }
      processed += 1;
      const ev = this.queue.next();
      if (!ev) break;
      if (ev.time > this.t) this.t = ev.time;
      ev.run();
    }
  }

  private contextFor(deviceId: string): DeviceContext {
    return {
      deviceId,
      now: () => this.t,
      send: (port: PortId, frame: EthernetFrame) => {
        const ref: EndpointRef = { deviceId, port };
        const link = this.linkOf(ref);
        if (!link) return;
        link.deliver(ref, frame);
      },
      schedule: (delayMs: number, run: () => void) => {
        this.queue.schedule(this.t + delayMs, run);
      },
      log: (msg: string) => this.log(msg),
    };
  }
}

function endpointKey(ref: EndpointRef): string {
  // JSON pair encoding: collision-free for any deviceId/port strings.
  return JSON.stringify([ref.deviceId, ref.port]);
}
