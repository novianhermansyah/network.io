import { describe, expect, it } from "vitest";
import { makeSwitchCli } from "../../src/core/cli/switchCommands";
import { Pc } from "../../src/core/devices/pc";
import { Switch, SWITCH_MAC_TTL_MS } from "../../src/core/devices/switch";
import { SimulationEngine } from "../../src/core/engine";
import type { DeviceContext, DeviceModel, PortInfo } from "../../src/core/device";
import type { EthernetFrame } from "../../src/core/frame";
import type { DeviceKind, Mac, PortId } from "../../src/core/types";
import { deriveMac } from "../../src/core/types";

const BROADCAST: Mac = "ff:ff:ff:ff:ff:ff";

/** Test host: records received frames and can inject frames via ctx.send. */
class TestHost implements DeviceModel {
  readonly id: string;
  readonly kind: DeviceKind = "pc";
  readonly ports: PortInfo[] = [{ id: "Eth0" }];
  readonly frames: EthernetFrame[] = [];
  private ctx?: DeviceContext;

  constructor(id: string, readonly mac: Mac) {
    this.id = id;
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
  }

  onFrame(_port: PortId, frame: EthernetFrame): void {
    // STP BPDUs are control plane (P3); data-frame assertions ignore them.
    if (frame.payload.kind === "bpdu") return;
    this.frames.push(frame);
  }

  /** Inject a frame out of this host's port. */
  send(frame: EthernetFrame): void {
    this.ctx?.send("Eth0", frame);
  }

  onLinkState(_port: PortId, _up: boolean): void {}
  getState(): unknown {
    return { kind: "pc" };
  }
}

describe("Switch", () => {
  it("learns a source MAC and forwards unicast only to the known port", () => {
    const engine = new SimulationEngine();
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const macB = deriveMac("b", "Eth0");
    const macC = deriveMac("c", "Eth0");
    const a = new TestHost("a", macA);
    const b = new TestHost("b", macB);
    const c = new TestHost("c", macC);
    engine.addDevice(sw);
    engine.addDevice(a);
    engine.addDevice(b);
    engine.addDevice(c);
    engine.addLink({ deviceId: "sw1", port: "Gi0/1" }, { deviceId: "a", port: "Eth0" });
    engine.addLink({ deviceId: "sw1", port: "Gi0/2" }, { deviceId: "b", port: "Eth0" });
    engine.addLink({ deviceId: "sw1", port: "Gi0/3" }, { deviceId: "c", port: "Eth0" });

    // Frame from A to B: B is unknown, so it floods to B and C (not back to A).
    a.send({
      kind: "ethernet",
      srcMac: macA,
      dstMac: macB,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "request", senderMac: macA, senderIp: "10.0.0.1", targetMac: null, targetIp: "10.0.0.2" },
    });
    engine.drain();
    expect(b.frames).toHaveLength(1);
    expect(c.frames).toHaveLength(1);

    // Frame from B to A: A is already known from the previous frame.
    // The switch learns B's MAC on port 2.
    b.send({
      kind: "ethernet",
      srcMac: macB,
      dstMac: macA,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "reply", senderMac: macB, senderIp: "10.0.0.2", targetMac: macA, targetIp: "10.0.0.1" },
    });
    engine.drain();

    // Now A sends unicast to B: B is known, so it goes only to B (not C).
    a.frames.length = 0;
    b.frames.length = 0;
    c.frames.length = 0;
    a.send({
      kind: "ethernet",
      srcMac: macA,
      dstMac: macB,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "request", senderMac: macA, senderIp: "10.0.0.1", targetMac: macB, targetIp: "10.0.0.2" },
    });
    engine.drain();
    expect(b.frames).toHaveLength(1);
    expect(c.frames).toHaveLength(0);

    // The MAC table learned both hosts.
    const table = sw.getState().macTable;
    expect(table).toContainEqual(expect.objectContaining({ mac: macA, port: "Gi0/1" }));
    expect(table).toContainEqual(expect.objectContaining({ mac: macB, port: "Gi0/2" }));
  });

  it("unknown_unicast and broadcast flood all ports except ingress", () => {
    const engine = new SimulationEngine();
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const macUnknown = "aa:bb:cc:dd:ee:ff";
    const a = new TestHost("a", macA);
    const b = new TestHost("b", deriveMac("b", "Eth0"));
    const c = new TestHost("c", deriveMac("c", "Eth0"));
    engine.addDevice(sw);
    engine.addDevice(a);
    engine.addDevice(b);
    engine.addDevice(c);
    engine.addLink({ deviceId: "sw1", port: "Gi0/1" }, { deviceId: "a", port: "Eth0" });
    engine.addLink({ deviceId: "sw1", port: "Gi0/2" }, { deviceId: "b", port: "Eth0" });
    engine.addLink({ deviceId: "sw1", port: "Gi0/3" }, { deviceId: "c", port: "Eth0" });

    // Unknown unicast from A → floods to B and C, NOT back to A.
    a.send({
      kind: "ethernet",
      srcMac: macA,
      dstMac: macUnknown,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "request", senderMac: macA, senderIp: "10.0.0.1", targetMac: null, targetIp: "10.0.0.99" },
    });
    engine.drain();
    expect(a.frames).toHaveLength(0); // ingress receives NOTHING
    expect(b.frames).toHaveLength(1);
    expect(c.frames).toHaveLength(1);

    // Broadcast from A → floods to B and C, NOT back to A.
    a.frames.length = 0;
    b.frames.length = 0;
    c.frames.length = 0;
    a.send({
      kind: "ethernet",
      srcMac: macA,
      dstMac: BROADCAST,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "request", senderMac: macA, senderIp: "10.0.0.1", targetMac: null, targetIp: "10.0.0.2" },
    });
    engine.drain();
    expect(a.frames).toHaveLength(0); // ingress receives NOTHING
    expect(b.frames).toHaveLength(1);
    expect(c.frames).toHaveLength(1);
  });

  it("mac_relearn after device moves", () => {
    const engine = new SimulationEngine();
    const sw = new Switch("sw1");
    const macShared = "02:00:00:00:00:aa";
    const macB = deriveMac("b", "Eth0");
    // Two hosts share the same MAC — simulates a device that moved ports.
    const a1 = new TestHost("a1", macShared);
    const a2 = new TestHost("a2", macShared);
    const b = new TestHost("b", macB);
    engine.addDevice(sw);
    engine.addDevice(a1);
    engine.addDevice(a2);
    engine.addDevice(b);
    engine.addLink({ deviceId: "sw1", port: "Gi0/1" }, { deviceId: "a1", port: "Eth0" });
    engine.addLink({ deviceId: "sw1", port: "Gi0/3" }, { deviceId: "a2", port: "Eth0" });
    engine.addLink({ deviceId: "sw1", port: "Gi0/2" }, { deviceId: "b", port: "Eth0" });

    // a1 sends: switch learns macShared on Gi0/1.
    a1.send({
      kind: "ethernet",
      srcMac: macShared,
      dstMac: BROADCAST,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "request", senderMac: macShared, senderIp: "10.0.0.1", targetMac: null, targetIp: "10.0.0.2" },
    });
    engine.drain();
    expect(sw.getState().macTable).toContainEqual(expect.objectContaining({ mac: macShared, port: "Gi0/1" }));

    // a2 sends (same MAC, different port): switch relearns macShared on Gi0/3.
    a2.send({
      kind: "ethernet",
      srcMac: macShared,
      dstMac: macB,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "request", senderMac: macShared, senderIp: "10.0.0.1", targetMac: macB, targetIp: "10.0.0.2" },
    });
    engine.drain();

    // Traffic resumes: B received the frame from the new port.
    expect(b.frames).toHaveLength(2); // first broadcast + second frame

    // Table now points at port 3.
    expect(sw.getState().macTable).toContainEqual(expect.objectContaining({ mac: macShared, port: "Gi0/3" }));
  });

  it("expires MAC entries after SWITCH_MAC_TTL_MS", () => {
    const engine = new SimulationEngine();
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const a = new TestHost("a", macA);
    engine.addDevice(sw);
    engine.addDevice(a);
    engine.addLink({ deviceId: "sw1", port: "Gi0/1" }, { deviceId: "a", port: "Eth0" });

    a.send({
      kind: "ethernet",
      srcMac: macA,
      dstMac: BROADCAST,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "request", senderMac: macA, senderIp: "10.0.0.1", targetMac: null, targetIp: "10.0.0.2" },
    });
    engine.advance(1);
    expect(sw.getState().macTable).toHaveLength(1);

    // Advance past the TTL: entry expires lazily on getState().
    engine.advance(SWITCH_MAC_TTL_MS + 1);
    expect(sw.getState().macTable).toHaveLength(0);
  });

  it("treats expired MAC entries as unknown on forwarding (not just getState)", () => {
    const engine = new SimulationEngine();
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const macB = deriveMac("b", "Eth0");
    const macC = deriveMac("c", "Eth0");
    const a = new TestHost("a", macA);
    const b = new TestHost("b", macB);
    const c = new TestHost("c", macC);
    engine.addDevice(sw);
    engine.addDevice(a);
    engine.addDevice(b);
    engine.addDevice(c);
    engine.addLink({ deviceId: "sw1", port: "Gi0/1" }, { deviceId: "a", port: "Eth0" });
    engine.addLink({ deviceId: "sw1", port: "Gi0/2" }, { deviceId: "b", port: "Eth0" });
    engine.addLink({ deviceId: "sw1", port: "Gi0/3" }, { deviceId: "c", port: "Eth0" });

    // Learn A on port 1 (and B on port 2 via its reply).
    a.send({
      kind: "ethernet",
      srcMac: macA,
      dstMac: macB,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "request", senderMac: macA, senderIp: "10.0.0.1", targetMac: null, targetIp: "10.0.0.2" },
    });
    engine.drain();
    b.send({
      kind: "ethernet",
      srcMac: macB,
      dstMac: macA,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "reply", senderMac: macB, senderIp: "10.0.0.2", targetMac: macA, targetIp: "10.0.0.1" },
    });
    engine.drain();

    // Both A and B are learned.
    expect(sw.getState().macTable).toContainEqual(expect.objectContaining({ mac: macA, port: "Gi0/1" }));
    expect(sw.getState().macTable).toContainEqual(expect.objectContaining({ mac: macB, port: "Gi0/2" }));

    // Advance past TTL WITHOUT calling getState() — the stale entry must
    // still be treated as unknown on the next forwarding lookup.
    engine.advance(SWITCH_MAC_TTL_MS + 1);

    // B sends TO A's MAC: A's entry is expired → treated as unknown → floods.
    a.frames.length = 0;
    b.frames.length = 0;
    c.frames.length = 0;
    b.send({
      kind: "ethernet",
      srcMac: macB,
      dstMac: macA,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "request", senderMac: macB, senderIp: "10.0.0.2", targetMac: macA, targetIp: "10.0.0.1" },
    });
    engine.drain();

    // A's entry was stale: frame floods to BOTH A and C (not just A).
    expect(a.frames).toHaveLength(1); // flooded (would be 0 if stale entry drove unicast to A's old port only)
    expect(c.frames).toHaveLength(1); // must receive the flood
    expect(b.frames).toHaveLength(0); // ingress gets nothing

    // Table no longer claims the stale entry.
    expect(sw.getState().macTable).not.toContainEqual(
      expect.objectContaining({ mac: macA, port: "Gi0/1" }),
    );
  });

  it("broadcast loop terminates via hop bound", () => {
    const engine = new SimulationEngine();
    const sw1 = new Switch("sw1");
    const sw2 = new Switch("sw2");
    const macPc1 = deriveMac("pc1", "Eth0");
    const macPc2 = deriveMac("pc2", "Eth0");
    const pc1 = new TestHost("pc1", macPc1);
    const pc2 = new TestHost("pc2", macPc2);
    engine.addDevice(sw1);
    engine.addDevice(sw2);
    engine.addDevice(pc1);
    engine.addDevice(pc2);

    // Two parallel links between SW1 and SW2 (creates a loop).
    engine.addLink({ deviceId: "sw1", port: "Gi0/2" }, { deviceId: "sw2", port: "Gi0/2" });
    engine.addLink({ deviceId: "sw1", port: "Gi0/3" }, { deviceId: "sw2", port: "Gi0/3" });
    // PCs on each switch.
    engine.addLink({ deviceId: "sw1", port: "Gi0/1" }, { deviceId: "pc1", port: "Eth0" });
    engine.addLink({ deviceId: "sw2", port: "Gi0/1" }, { deviceId: "pc2", port: "Eth0" });

    // PC1 sends a broadcast; the loop must not hang the engine.
    pc1.send({
      kind: "ethernet",
      srcMac: macPc1,
      dstMac: BROADCAST,
      vlan: null,
      forwardCount: 0,
      payload: { kind: "arp", op: "request", senderMac: macPc1, senderIp: "10.0.0.1", targetMac: null, targetIp: "10.0.0.2" },
    });

    // drain() must return (not throw on MAX_EVENTS_PER_DRAIN).
    engine.drain();

    // Spanning tree breaks the loop at its source: one of the two parallel
    // links ends up on a blocking port, so no frame circles far enough to
    // hit the hop bound. (The hop limit remains the fallback for a loop
    // spanning tree has not converged on yet — see link.ts.)
    const blocked = [sw1, sw2].some((sw) =>
      (sw.getState() as { interfaces: { stpRole: string }[] }).interfaces.some(
        (i) => i.stpRole === "blocking",
      ),
    );
    expect(blocked).toBe(true);
    expect(engine.getLogs().some((l) => l.includes("hop limit"))).toBe(false);

    // Total frames delivered is finite and small.
    const total = pc1.frames.length + pc2.frames.length;
    expect(total).toBeLessThan(100);
  });

  it("pings PC-A to PC-B through the switch", () => {
    const engine = new SimulationEngine();
    const pcA = new Pc("pc-a");
    const pcB = new Pc("pc-b");
    const sw = new Switch("sw1");
    engine.addDevice(pcA);
    engine.addDevice(pcB);
    engine.addDevice(sw);
    engine.addLink({ deviceId: "pc-a", port: "Eth0" }, { deviceId: "sw1", port: "Gi0/1" });
    engine.addLink({ deviceId: "sw1", port: "Gi0/2" }, { deviceId: "pc-b", port: "Eth0" });
    pcA.setIp("10.0.0.10", "255.255.255.0");
    pcB.setIp("10.0.0.20", "255.255.255.0");

    const job = pcA.ping("10.0.0.20", { count: 2, intervalMs: 100, timeoutMs: 500 });
    engine.drain();

    expect(job.done).toBe(true);
    expect(job.result.received).toBe(2);
  });

  describe("hostname sync", () => {
    it("after hostname SW9, getState().hostname === 'SW9'", () => {
      const sw = new Switch("sw1");
      const cli = makeSwitchCli(sw);
      expect(sw.getState().hostname).toBe("sw1");
      cli.exec("hostname SW9");
      expect(sw.getState().hostname).toBe("SW9");
    });
  });

  describe("show commands", () => {
    it("show mac-address-table and show interfaces work in user and privileged mode", () => {
      const sw = new Switch("sw1");
      const cli = makeSwitchCli(sw);

      // User mode.
      const userTable = cli.exec("show mac-address-table");
      expect(userTable).not.toContain("%");
      expect(userTable).toContain("MAC address");

      const userIfaces = cli.exec("show interfaces");
      expect(userIfaces).not.toContain("%");
      expect(userIfaces).toContain("Gi0/1");

      // Privileged mode (after enable).
      cli.exec("enable");
      const privTable = cli.exec("show mac-address-table");
      expect(privTable).not.toContain("%");
      expect(privTable).toContain("MAC address");

      const privIfaces = cli.exec("show interfaces");
      expect(privIfaces).not.toContain("%");
      expect(privIfaces).toContain("Gi0/1");
    });
  });

  describe("interface-level commands", () => {
    it("interface <name> enters config-if mode on valid port", () => {
      const sw = new Switch("sw1");
      const cli = makeSwitchCli(sw);
      cli.exec("enable");
      cli.exec("configure terminal");
      cli.exec("interface Gi0/1");
      expect(cli.prompt).toBe("sw1(config-if)#");
    });

    it("interface <name> rejects unknown port with nomatch error", () => {
      const sw = new Switch("sw1");
      const cli = makeSwitchCli(sw);
      cli.exec("enable");
      cli.exec("configure terminal");
      const out = cli.exec("interface NoSuchPort");
      expect(out).toBe("% Invalid input detected at '^' marker.");
      expect(cli.prompt).toBe("sw1(config)#");
    });

    it("shutdown gates forwarding through the switch port", () => {
      const engine = new SimulationEngine();
      const sw = new Switch("sw1");
      const macA = deriveMac("a", "Eth0");
      const macB = deriveMac("b", "Eth0");
      const a = new TestHost("a", macA);
      const b = new TestHost("b", macB);
      engine.addDevice(sw);
      engine.addDevice(a);
      engine.addDevice(b);
      engine.addLink({ deviceId: "sw1", port: "Gi0/1" }, { deviceId: "a", port: "Eth0" });
      engine.addLink({ deviceId: "sw1", port: "Gi0/2" }, { deviceId: "b", port: "Eth0" });

      const cli = makeSwitchCli(sw);
      cli.exec("enable");
      cli.exec("configure terminal");
      cli.exec("interface Gi0/2");
      cli.exec("shutdown");
      cli.exec("end");

      // Frame from A to B: B is unknown, floods to all ports except ingress.
      // Gi0/2 is shut down, so B receives nothing.
      a.send({
        kind: "ethernet",
        srcMac: macA,
        dstMac: BROADCAST,
        vlan: null,
        forwardCount: 0,
        payload: { kind: "arp", op: "request", senderMac: macA, senderIp: "10.0.0.1", targetMac: null, targetIp: "10.0.0.2" },
      });
      engine.drain();
      expect(b.frames).toHaveLength(0);

      // no shutdown restores forwarding.
      cli.exec("configure terminal");
      cli.exec("interface Gi0/2");
      cli.exec("no shutdown");
      cli.exec("end");

      a.frames.length = 0;
      b.frames.length = 0;
      a.send({
        kind: "ethernet",
        srcMac: macA,
        dstMac: BROADCAST,
        vlan: null,
        forwardCount: 0,
        payload: { kind: "arp", op: "request", senderMac: macA, senderIp: "10.0.0.1", targetMac: null, targetIp: "10.0.0.2" },
      });
      engine.drain();
      expect(b.frames).toHaveLength(1);
    });

    it("description shows in show interfaces", () => {
      const sw = new Switch("sw1");
      const cli = makeSwitchCli(sw);
      cli.exec("enable");
      cli.exec("configure terminal");
      cli.exec("interface Gi0/1");
      cli.exec("description Uplink-R1");
      cli.exec("end");

      const out = cli.exec("show interfaces");
      expect(out).toContain("Uplink-R1");
      expect(out).toContain("Gi0/1");
    });
  });
});
