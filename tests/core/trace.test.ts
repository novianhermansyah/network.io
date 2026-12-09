/**
 * Frame trace (P5): the engine records every link delivery so a
 * "send next packet" inspector can replay them, and `step()` advances
 * the clock by exactly one scheduled event.
 *
 * Drives the engine + `FrameTracer` directly (no worker), using a
 * recording stub device like `engine.test.ts` does.
 */
import { describe, expect, it } from "vitest";
import { SimulationEngine } from "../../src/core/engine";
import type { WorkerRequest } from "../../src/core/worker/protocol";
import { SimHost } from "../../src/core/worker/host";
import type { DeviceContext, DeviceModel, PortInfo } from "../../src/core/device";
import type { EthernetFrame } from "../../src/core/frame";
import type { DeviceKind, PortId } from "../../src/core/types";
import {
  FrameTracer,
  MAX_TRACE_ENTRIES,
  formatFrame,
  payloadSummary,
} from "../../src/core/net/trace";

class RecordingDevice implements DeviceModel {
  readonly id: string;
  readonly kind: DeviceKind = "pc";
  readonly ports: PortInfo[];
  ctx?: DeviceContext;
  constructor(id: string, portIds: PortId[] = ["p0"]) {
    this.id = id;
    this.ports = portIds.map((pid) => ({ id: pid }));
  }
  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
  }
  onFrame(_port: PortId, _frame: EthernetFrame): void {
    /* the tracer captures every delivery on the link, not the device */
  }
  onLinkState(_port: PortId, _up: boolean): void {}
  getState(): unknown {
    return undefined;
  }
}

function arpFrame(): EthernetFrame {
  return {
    kind: "ethernet",
    srcMac: "aa:bb:cc:dd:ee:01",
    dstMac: "aa:bb:cc:dd:ee:02",
    vlan: null,
    forwardCount: 0,
    payload: {
      kind: "arp",
      op: "request",
      senderMac: "aa:bb:cc:dd:ee:01",
      senderIp: "10.0.0.1",
      targetMac: null,
      targetIp: "10.0.0.2",
    },
  };
}

describe("FrameTracer", () => {
  it("records in delivery order and bounds the ring", () => {
    const t = new FrameTracer();
    for (let i = 0; i < MAX_TRACE_ENTRIES + 50; i++) {
      t.record({
        time: i,
        from: { deviceId: "A", port: "p0" },
        to: { deviceId: "B", port: "p0" },
        payloadKind: "arp",
        vlan: null,
        hop: i,
      });
    }
    expect(t.size).toBe(MAX_TRACE_ENTRIES);
    const all = t.all();
    // Oldest dropped: the ring keeps the most recent entries.
    expect(all[0].time).toBe(50);
    expect(all[all.length - 1].time).toBe(MAX_TRACE_ENTRIES + 49);
  });

  it("tail returns the most recent deliveries", () => {
    const t = new FrameTracer();
    for (let i = 0; i < 10; i++) {
      t.record({
        time: i,
        from: { deviceId: "A", port: "p0" },
        to: { deviceId: "B", port: "p0" },
        payloadKind: "icmp",
        vlan: null,
        hop: 0,
      });
    }
    expect(t.tail(3).map((e) => e.time)).toEqual([7, 8, 9]);
  });

  it("clear empties the log", () => {
    const t = new FrameTracer();
    t.record({
      time: 0,
      from: { deviceId: "A", port: "p0" },
      to: { deviceId: "B", port: "p0" },
      payloadKind: "ipv4",
      vlan: 10,
      hop: 1,
    });
    t.clear();
    expect(t.size).toBe(0);
  });

  it("total counts every record and resets with clear", () => {
    const t = new FrameTracer();
    expect(t.total).toBe(0);
    for (let i = 0; i < 5; i++) {
      t.record({
        time: i,
        from: { deviceId: "A", port: "p0" },
        to: { deviceId: "B", port: "p0" },
        payloadKind: "ipv4",
        vlan: null,
        hop: 0,
      });
    }
    expect(t.total).toBe(5);
    t.clear();
    expect(t.total).toBe(0);
  });

  it("since returns exactly the entries recorded after the marker", () => {
    const t = new FrameTracer();
    const at = (time: number) => ({
      time,
      from: { deviceId: "A", port: "p0" },
      to: { deviceId: "B", port: "p0" },
      payloadKind: "ipv4",
      vlan: null,
      hop: 0,
    });
    t.record(at(0));
    const before = t.total;
    t.record(at(1));
    t.record(at(2));
    expect(t.since(before).map((e) => e.time)).toEqual([1, 2]);

    // A marker at the head yields every entry.
    expect(t.since(0).map((e) => e.time)).toEqual([0, 1, 2]);

    // A marker in the future (e.g. after clear) yields nothing, never a
    // negative slice index.
    expect(t.since(t.total + 10)).toEqual([]);
  });

  it("since stays correct while the ring evicts mid-marker", () => {
    const t = new FrameTracer();
    const at = (time: number) => ({
      time,
      from: { deviceId: "A", port: "p0" },
      to: { deviceId: "B", port: "p0" },
      payloadKind: "ipv4",
      vlan: null,
      hop: 0,
    });
    // Fill the ring almost to capacity, then mark. The next batch overflows
    // it, evicting pre-marker entries — since() must still return ONLY the
    // post-marker ones that survived (the slice index can no longer be a
    // plain `before`, which would point past the evicted head).
    for (let i = 0; i < MAX_TRACE_ENTRIES - 2; i++) t.record(at(i));
    const before = t.total;
    for (let i = 0; i < 6; i++) t.record(at(1000 + i));

    const since = t.since(before);
    expect(since.map((e) => e.time)).toEqual([
      1000,
      1001,
      1002,
      1003,
      1004,
      1005,
    ]);
    expect(since).toHaveLength(6);
  });

  it("step runs one queued event and reports only its deliveries", () => {
    // Drive `step` at the ENGINE level (the host surface is thin). A send
    // records the trace entry AT SEND TIME (departure) and schedules the
    // one delivery; the step runs that delivery and reports nothing new,
    // while the pending count returns to zero.
    const engine = new SimulationEngine();
    const a = new RecordingDevice("A");
    engine.addDevice(a);
    engine.addDevice(new RecordingDevice("B"));
    engine.addLink({ deviceId: "A", port: "p0" }, { deviceId: "B", port: "p0" });

    const before = engine.trace.total;
    a.ctx!.send("p0", arpFrame());
    // The departure is recorded synchronously, which schedules the delivery;
    // the listener then answers on arrival (recorded during the step).
    expect(engine.trace.since(before)).toHaveLength(1);
    expect(engine.trace.since(before)[0].payloadKind).toBe("arp");
    expect(engine.pendingEvents).toBe(1);

    expect(engine.step()).toBe(true);
    expect(engine.pendingEvents).toBe(0);
    expect(engine.trace.total).toBe(1);
  });

  it("host ping schedules deliveries that stepping runs and traces", () => {
    // The packet inspector's real flow: `ping` schedules WITHOUT draining,
    // `trace` reports the pending count, and repeated `step` runs the queue
    // one event at a time until the ARP/echo deliveries are all recorded.
    const host = new SimHost();
    host.handle({
      id: 1,
      type: "init",
      topology: {
        devices: [
          { id: "pc-a", kind: "pc" },
          { id: "pc-b", kind: "pc" },
        ],
        links: [
          {
            a: { deviceId: "pc-a", port: "Eth0" },
            b: { deviceId: "pc-b", port: "Eth0" },
          },
        ],
      },
    });
    host.handle({
      id: 2,
      type: "cli",
      deviceId: "pc-a",
      line: "ip address 10.0.0.1 255.255.255.0",
    });
    host.handle({
      id: 3,
      type: "cli",
      deviceId: "pc-b",
      line: "ip address 10.0.0.2 255.255.255.0",
    });
    host.handle({ id: 4, type: "clear-trace" });

    // Schedule only: the ping's echo attempts (5) plus its done-timer (1)
    // are queued, and no delivery has happened yet.
    const ping = host.handle({ id: 5, type: "ping", deviceId: "pc-a", dst: "10.0.0.2" });
    expect(ping.ok).toBe(true);

    const queued = host.handle({ id: 6, type: "trace" });
    expect(queued.ok).toBe(true);
    if (queued.ok) {
      expect(queued.trace!.pending).toBeGreaterThan(0);
      expect(queued.trace!.entries).toEqual([]);
    }

    // Step until the queue drains; each step runs exactly one event.
    let guard = 0;
    let pendingNow = queued.ok ? queued.trace!.pending : 0;
    while (pendingNow > 0 && guard < 50) {
      const step = host.handle({ id: 100 + guard, type: "step" });
      expect(step.ok).toBe(true);
      if (!step.ok || !step.step) break;
      guard += 1;
      const t = host.handle({ id: 500 + guard, type: "trace" });
      pendingNow = t.ok ? t.trace!.pending : 0;
    }
    expect(guard).toBeGreaterThan(0);
    expect(pendingNow).toBe(0);

    // The ARP exchange and echo frames crossed the link along the way.
    const after = host.handle({ id: 900, type: "trace", count: 500 });
    expect(after.ok).toBe(true);
    if (after.ok) {
      expect(after.trace!.entries.length).toBeGreaterThan(0);
      const arp = after.trace!.entries.find((e) => e.payloadKind === "arp");
      expect(arp).toBeDefined();
      expect(arp!.from.deviceId).toBe("pc-a");
      expect(arp!.to.deviceId).toBe("pc-b");
    }
  });

  it("host ping on an unconfigured pc queues only timers (no frames)", () => {
    // The smoke-test gotcha: a PC with no IP schedules its ping timers but
    // sends nothing, so the queue drains with an EMPTY trace. This is
    // correct engine behaviour, and the inspector's empty state is honest.
    const host = new SimHost();
    host.handle({
      id: 1,
      type: "init",
      topology: {
        devices: [
          { id: "pc-a", kind: "pc" },
          { id: "pc-b", kind: "pc" },
        ],
        links: [
          {
            a: { deviceId: "pc-a", port: "Eth0" },
            b: { deviceId: "pc-b", port: "Eth0" },
          },
        ],
      },
    });
    const ping = host.handle({ id: 2, type: "ping", deviceId: "pc-a", dst: "10.0.0.2" });
    expect(ping.ok).toBe(true);

    for (let i = 0; i < 10; i++) host.handle({ id: 100 + i, type: "step" });
    const trace = host.handle({ id: 500, type: "trace" });
    expect(trace.ok).toBe(true);
    if (trace.ok) {
      expect(trace.trace!.entries).toEqual([]);
      expect(trace.trace!.pending).toBe(0);
    }
  });

  it("SimHost trace + clear-trace round-trip without advancing the sim", () => {
    const host = new SimHost();
    host.handle({
      id: 1,
      type: "init",
      topology: {
        devices: [
          { id: "pc-a", kind: "pc" },
          { id: "pc-b", kind: "pc" },
        ],
        links: [
          {
            a: { deviceId: "pc-a", port: "Eth0" },
            b: { deviceId: "pc-b", port: "Eth0" },
          },
        ],
      },
    });
    host.handle({
      id: 2,
      type: "cli",
      deviceId: "pc-a",
      line: "ip address 10.0.0.1 255.255.255.0",
    });
    host.handle({
      id: 3,
      type: "cli",
      deviceId: "pc-b",
      line: "ip address 10.0.0.2 255.255.255.0",
    });
    // The CLI's internal advance drained the ping: deliveries are recorded.
    host.handle({ id: 4, type: "cli", deviceId: "pc-a", line: "ping 10.0.0.2" });

    const trace = host.handle({ id: 5, type: "trace", count: 500 });
    expect(trace.ok).toBe(true);
    if (trace.ok) {
      expect(trace.trace!.entries.length).toBeGreaterThan(0);
      expect(trace.trace!.pending).toBe(0);
      for (const e of trace.trace!.entries) {
        expect(e.to.deviceId).not.toBe(e.from.deviceId);
        expect(e.payloadKind).toBeTruthy();
      }
    }

    const cleared = host.handle({ id: 6, type: "clear-trace" });
    expect(cleared.ok).toBe(true);
    const after = host.handle({ id: 7, type: "trace" });
    expect(after.ok).toBe(true);
    if (after.ok) expect(after.trace!.entries).toEqual([]);
  });

  it("SimHost trace caps at MAX_TRACE_ENTRIES after the ring fills", () => {
    const host = new SimHost();
    host.handle({
      id: 1,
      type: "init",
      topology: {
        devices: [
          { id: "pc-a", kind: "pc" },
          { id: "pc-b", kind: "pc" },
        ],
        links: [
          {
            a: { deviceId: "pc-a", port: "Eth0" },
            b: { deviceId: "pc-b", port: "Eth0" },
          },
        ],
      },
    });
    host.handle({
      id: 2,
      type: "cli",
      deviceId: "pc-a",
      line: "ip address 10.0.0.1 255.255.255.0",
    });
    host.handle({
      id: 3,
      type: "cli",
      deviceId: "pc-b",
      line: "ip address 10.0.0.2 255.255.255.0",
    });
    // Each ping contributes several deliveries; 120 pings overflows the ring.
    for (let i = 0; i < 120; i++) {
      host.handle({ id: 100 + i, type: "cli", deviceId: "pc-a", line: "ping 10.0.0.2" });
    }
    const trace = host.handle({ id: 5000, type: "trace", count: 100_000 });
    expect(trace.ok).toBe(true);
    if (trace.ok) expect(trace.trace!.entries.length).toBe(MAX_TRACE_ENTRIES);
  });

  it("formatFrame renders an L2 header plus an optional detail line", () => {
    const entry = {
      time: 5,
      from: { deviceId: "A", port: "p0" },
      to: { deviceId: "B", port: "p0" },
      payloadKind: "ipv4",
      detail: "10.0.0.1 -> 10.0.0.2 [icmp]",
      vlan: 10,
      hop: 1,
    };
    expect(formatFrame(entry)).toEqual([
      "L2  A:p0 -> B:p0  [vlan 10]  (hop 1)",
    ]);
    expect(formatFrame(entry, entry.detail)).toEqual([
      "L2  A:p0 -> B:p0  [vlan 10]  (hop 1)",
      "L3  10.0.0.1 -> 10.0.0.2 [icmp]",
    ]);
  });

  it("payloadSummary names tcp/udp ports instead of the bare proto tag", () => {
    const base = {
      kind: "ethernet",
      srcMac: "aa:bb:cc:dd:ee:01",
      dstMac: "aa:bb:cc:dd:ee:02",
      vlan: null,
      forwardCount: 1,
    } as const;
    expect(
      payloadSummary({
        ...base,
        payload: {
          kind: "ipv4",
          src: "10.0.0.1",
          dst: "10.0.0.2",
          ttl: 64,
          proto: "tcp",
          payload: { kind: "tcp", srcPort: 1024, dstPort: 80, seq: 1, syn: true, ack: false },
        },
      }),
    ).toBe("10.0.0.1 -> 10.0.0.2 [TCP 1024->80]");
    expect(
      payloadSummary({
        ...base,
        payload: {
          kind: "ipv4",
          src: "10.0.0.1",
          dst: "10.0.0.2",
          ttl: 64,
          proto: "udp",
          payload: { kind: "udp", srcPort: 1025, dstPort: 53, data: "" },
        },
      }),
    ).toBe("10.0.0.1 -> 10.0.0.2 [UDP 1025->53]");
    expect(
      payloadSummary({
        ...base,
        payload: {
          kind: "ipv4",
          src: "10.0.0.1",
          dst: "10.0.0.2",
          ttl: 64,
          proto: "icmp",
          payload: { kind: "icmp-echo", id: 1, seq: 1 },
        },
      }),
    ).toBe("10.0.0.1 -> 10.0.0.2 [ICMP]");
  });
});

describe("SimulationEngine trace + step", () => {
  it("records a link delivery in the engine's tracer", () => {
    const engine = new SimulationEngine();
    const a = new RecordingDevice("A");
    engine.addDevice(a);
    engine.addDevice(new RecordingDevice("B"));
    engine.addLink({ deviceId: "A", port: "p0" }, { deviceId: "B", port: "p0" });

    engine.advance(1000); // nothing scheduled yet -> no delivery
    expect(engine.trace.size).toBe(0);

  a.ctx!.send("p0", arpFrame());
    expect(engine.trace.size).toBe(1);
    const e = engine.trace.all()[0];
    expect(e.from).toEqual({ deviceId: "A", port: "p0" });
    expect(e.to).toEqual({ deviceId: "B", port: "p0" });
    expect(e.payloadKind).toBe("arp");
    expect(e.detail).toContain("who-has");
  });

  it("step() advances by exactly one event and reports idleness", () => {
    const engine = new SimulationEngine();
    engine.addDevice(new RecordingDevice("A"));
    engine.addDevice(new RecordingDevice("B"));
    engine.addLink({ deviceId: "A", port: "p0" }, { deviceId: "B", port: "p0" });

    expect(engine.pendingEvents).toBe(0);
    expect(engine.step()).toBe(false);

    const a = engine.getDevices()[0] as RecordingDevice;
  a.ctx!.send("p0", arpFrame());
    expect(engine.pendingEvents).toBe(1);
    const nextTime = engine.nextEventTime()!;
    expect(engine.step()).toBe(true);
    expect(engine.now()).toBe(nextTime);
    expect(engine.pendingEvents).toBe(0);
    expect(engine.step()).toBe(false);
  });

  it("clearing the tracer resets the log without touching the world", () => {
    const engine = new SimulationEngine();
    engine.addDevice(new RecordingDevice("A"));
    engine.addDevice(new RecordingDevice("B"));
    engine.addLink({ deviceId: "A", port: "p0" }, { deviceId: "B", port: "p0" });
    const a = engine.getDevices()[0] as RecordingDevice;
  a.ctx!.send("p0", arpFrame());
    expect(engine.trace.size).toBe(1);
    engine.trace.clear();
    expect(engine.trace.size).toBe(0);
  });
});
