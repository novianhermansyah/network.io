import { describe, expect, it } from "vitest";
import { SimulationEngine } from "../../src/core/engine";
import { MAX_FRAME_HOPS } from "../../src/core/link";
import type {
  DeviceContext,
  DeviceModel,
  PortInfo,
} from "../../src/core/device";
import type { EthernetFrame } from "../../src/core/frame";
import type { DeviceKind, PortId } from "../../src/core/types";

/**
 * Test-local stub device: records every `onFrame` and `onLinkState` call
 * so tests can assert on delivery behavior.
 */
class RecordingDevice implements DeviceModel {
  readonly id: string;
  readonly kind: DeviceKind = "pc";
  readonly ports: PortInfo[];
  ctx?: DeviceContext;
  received: { port: PortId; frame: EthernetFrame }[] = [];
  linkEvents: { port: PortId; up: boolean }[] = [];

  constructor(id: string, portIds: PortId[] = ["p0"]) {
    this.id = id;
    this.ports = portIds.map((pid) => ({ id: pid }));
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
  }

  onFrame(port: PortId, frame: EthernetFrame): void {
    this.received.push({ port, frame });
  }

  onLinkState(port: PortId, up: boolean): void {
    this.linkEvents.push({ port, up });
  }

  getState(): unknown {
    return undefined;
  }
}

function makeFrame(over: Partial<EthernetFrame> = {}): EthernetFrame {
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
    ...over,
  };
}

describe("SimulationEngine", () => {
  it("delivers a frame to the peer after link latency", () => {
    const engine = new SimulationEngine();
    const a = new RecordingDevice("a");
    const b = new RecordingDevice("b");
    engine.addDevice(a);
    engine.addDevice(b);
    engine.addLink({ deviceId: "a", port: "p0" }, { deviceId: "b", port: "p0" });

    a.ctx!.send("p0", makeFrame());
    engine.advance(0);
    expect(b.received).toHaveLength(0);

    engine.advance(2);
    expect(b.received).toHaveLength(1);
    expect(b.received[0].port).toBe("p0");
    expect(b.received[0].frame.srcMac).toBe("aa:bb:cc:dd:ee:01");
  });

  it("drops frames while the link is down and resumes after setUp(true)", () => {
    const engine = new SimulationEngine();
    const a = new RecordingDevice("a");
    const b = new RecordingDevice("b");
    engine.addDevice(a);
    engine.addDevice(b);
    const link = engine.addLink(
      { deviceId: "a", port: "p0" },
      { deviceId: "b", port: "p0" },
    );

    link.setUp(false);
    a.ctx!.send("p0", makeFrame());
    engine.advance(10);
    expect(b.received).toHaveLength(0);

    link.setUp(true);
    a.ctx!.send("p0", makeFrame());
    engine.advance(10);
    expect(b.received).toHaveLength(1);

    // setUp() notifies both endpoints of the new link state.
    expect(a.linkEvents).toEqual([
      { port: "p0", up: false },
      { port: "p0", up: true },
    ]);
    expect(b.linkEvents).toEqual([
      { port: "p0", up: false },
      { port: "p0", up: true },
    ]);
  });

  it("advance() processes only events at or before the target time", () => {
    const engine = new SimulationEngine();
    const d = new RecordingDevice("d");
    engine.addDevice(d);
    const ran: number[] = [];
    d.ctx!.schedule(5, () => ran.push(5));
    d.ctx!.schedule(10, () => ran.push(10));

    engine.advance(7);
    expect(ran).toEqual([5]);
    expect(engine.now()).toBe(7);

    engine.advance(5);
    expect(ran).toEqual([5, 10]);
  });

  it("drain() throws after MAX_EVENTS_PER_DRAIN events", () => {
    const engine = new SimulationEngine();
    const d = new RecordingDevice("d");
    engine.addDevice(d);
    const ctx = d.ctx!;
    const loop = (): void => {
      ctx.schedule(0, loop);
    };
    ctx.schedule(0, loop);

    expect(() => engine.drain()).toThrow(/MAX_EVENTS_PER_DRAIN/);
  });

  it("drops frames over MAX_FRAME_HOPS and logs 'frame dropped: hop limit' once", () => {
    const engine = new SimulationEngine();
    const a = new RecordingDevice("a");
    const b = new RecordingDevice("b");
    engine.addDevice(a);
    engine.addDevice(b);
    engine.addLink({ deviceId: "a", port: "p0" }, { deviceId: "b", port: "p0" });

    // forwardCount will become MAX_FRAME_HOPS + 1 on delivery: dropped + logged.
    a.ctx!.send("p0", makeFrame({ forwardCount: MAX_FRAME_HOPS }));
    engine.advance(10);
    expect(b.received).toHaveLength(0);
    expect(engine.getLogs()).toEqual(["frame dropped: hop limit"]);

    // A frame still within the hop budget is delivered untouched.
    a.ctx!.send("p0", makeFrame({ forwardCount: MAX_FRAME_HOPS - 1 }));
    engine.advance(10);
    expect(b.received).toHaveLength(1);
    expect(engine.getLogs()).toEqual(["frame dropped: hop limit"]);
  });

  it("linkOf() resolves both endpoints and other() returns the peer", () => {
    const engine = new SimulationEngine();
    const a = new RecordingDevice("a");
    const b = new RecordingDevice("b");
    engine.addDevice(a);
    engine.addDevice(b);
    const link = engine.addLink(
      { deviceId: "a", port: "p0" },
      { deviceId: "b", port: "p0" },
    );

    expect(engine.linkOf({ deviceId: "a", port: "p0" })).toBe(link);
    expect(engine.linkOf({ deviceId: "b", port: "p0" })).toBe(link);
    expect(engine.linkOf({ deviceId: "a", port: "nope" })).toBeUndefined();
    expect(link.other({ deviceId: "a", port: "p0" })).toEqual({
      deviceId: "b",
      port: "p0",
    });
    expect(link.other({ deviceId: "b", port: "p0" })).toEqual({
      deviceId: "a",
      port: "p0",
    });
  });

  it("addLink() throws when the second endpoint is busy and leaves the registry clean", () => {
    const engine = new SimulationEngine();
    const a = new RecordingDevice("a");
    const b = new RecordingDevice("b");
    const c = new RecordingDevice("c");
    const d = new RecordingDevice("d");
    for (const dev of [a, b, c, d]) engine.addDevice(dev);
    const busy = engine.addLink(
      { deviceId: "a", port: "p0" },
      { deviceId: "b", port: "p0" },
    );

    expect(() =>
      engine.addLink({ deviceId: "c", port: "p0" }, { deviceId: "b", port: "p0" }),
    ).toThrow(/port already has a link/);

    // Registry unchanged: c.p0 was never registered, busy link intact.
    expect(engine.linkOf({ deviceId: "c", port: "p0" })).toBeUndefined();
    expect(engine.linkOf({ deviceId: "a", port: "p0" })).toBe(busy);
    expect(engine.linkOf({ deviceId: "b", port: "p0" })).toBe(busy);

    // The previously-free port is still usable afterwards.
    const link = engine.addLink(
      { deviceId: "c", port: "p0" },
      { deviceId: "d", port: "p0" },
    );
    expect(engine.linkOf({ deviceId: "c", port: "p0" })).toBe(link);
  });

  it("addLink() throws when the first endpoint is busy and leaves the registry clean", () => {
    const engine = new SimulationEngine();
    const a = new RecordingDevice("a");
    const b = new RecordingDevice("b");
    const c = new RecordingDevice("c");
    const d = new RecordingDevice("d");
    for (const dev of [a, b, c, d]) engine.addDevice(dev);
    const busy = engine.addLink(
      { deviceId: "a", port: "p0" },
      { deviceId: "b", port: "p0" },
    );

    expect(() =>
      engine.addLink({ deviceId: "a", port: "p0" }, { deviceId: "c", port: "p0" }),
    ).toThrow(/port already has a link/);

    expect(engine.linkOf({ deviceId: "c", port: "p0" })).toBeUndefined();
    expect(engine.linkOf({ deviceId: "a", port: "p0" })).toBe(busy);
    expect(engine.linkOf({ deviceId: "b", port: "p0" })).toBe(busy);

    const link = engine.addLink(
      { deviceId: "c", port: "p0" },
      { deviceId: "d", port: "p0" },
    );
    expect(engine.linkOf({ deviceId: "c", port: "p0" })).toBe(link);
  });

  it("addLink() rejects same-ref endpoints without side effects", () => {
    const engine = new SimulationEngine();
    const a = new RecordingDevice("a");
    engine.addDevice(a);

    expect(() =>
      engine.addLink(
        { deviceId: "a", port: "p0" },
        { deviceId: "a", port: "p0" },
      ),
    ).toThrow();
    expect(engine.linkOf({ deviceId: "a", port: "p0" })).toBeUndefined();

    const b = new RecordingDevice("b");
    engine.addDevice(b);
    const link = engine.addLink(
      { deviceId: "a", port: "p0" },
      { deviceId: "b", port: "p0" },
    );
    expect(engine.linkOf({ deviceId: "a", port: "p0" })).toBe(link);
  });
});
