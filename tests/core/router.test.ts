import { describe, expect, it } from "vitest";
import {
  Pc,
  PING_COUNT,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
} from "../../src/core/devices/pc";
import { Router } from "../../src/core/devices/router";
import { Rib } from "../../src/core/net/rib";
import { SimulationEngine } from "../../src/core/engine";
import type {
  DeviceContext,
  DeviceModel,
  PortInfo,
} from "../../src/core/device";
import type { ArpPacket, EthernetFrame } from "../../src/core/frame";
import { deriveMac } from "../../src/core/types";
import type { DeviceKind, PortId } from "../../src/core/types";

/**
 * Test-local capture stub: records every frame it receives and does not
 * answer ARP or ICMP, so the router's outgoing frames can be inspected.
 */
class Recorder implements DeviceModel {
  readonly id: string;
  readonly kind: DeviceKind = "pc";
  readonly ports: PortInfo[] = [{ id: "Eth0" }];
  readonly frames: EthernetFrame[] = [];

  constructor(id: string) {
    this.id = id;
  }

  attach(_ctx: DeviceContext): void {}

  onFrame(_port: PortId, frame: EthernetFrame): void {
    this.frames.push(frame);
  }

  onLinkState(_port: PortId, _up: boolean): void {}

  getState(): unknown {
    return {};
  }
}

/** Virtual time from ping start until the last echo's outcome is final. */
function pingJobMs(): number {
  return (PING_COUNT - 1) * PING_INTERVAL_MS + PING_TIMEOUT_MS;
}

describe("Router", () => {
  it("routes between two subnets (PC1-R1-PC2) with connected routes", () => {
    const engine = new SimulationEngine();
    const pc1 = new Pc("pc1");
    const r1 = new Router("R1");
    const pc2 = new Pc("pc2");
    engine.addDevice(pc1);
    engine.addDevice(r1);
    engine.addDevice(pc2);
    engine.addLink(
      { deviceId: "pc1", port: "Eth0" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    engine.addLink(
      { deviceId: "R1", port: "Gi0/1" },
      { deviceId: "pc2", port: "Eth0" },
    );
    pc1.setIp("10.0.0.10", "255.255.255.0");
    pc1.setGateway("10.0.0.1");
    pc2.setIp("10.0.1.10", "255.255.255.0");
    pc2.setGateway("10.0.1.1");
    r1.setInterface("Gi0/0", { ip: "10.0.0.1", mask: "255.255.255.0" });
    r1.setInterface("Gi0/1", { ip: "10.0.1.1", mask: "255.255.255.0" });

    const job = pc1.ping("10.0.1.10");
    engine.advance(pingJobMs());

    expect(job.done).toBe(true);
    expect(job.result.sent).toBe(5);
    expect(job.result.received).toBe(5);

    // RouterState shape (pinned for Tasks 8-13).
    const st = r1.getState();
    expect(st.kind).toBe("router");
    expect(st.hostname).toBe("R1");
    expect(st.interfaces).toContainEqual({
      port: "Gi0/0",
      ip: "10.0.0.1",
      mask: "255.255.255.0",
      up: true,
      encapVlan: null,
    });
    expect(st.interfaces).toContainEqual({
      port: "Gi0/1",
      ip: "10.0.1.1",
      mask: "255.255.255.0",
      up: true,
      encapVlan: null,
    });
    expect(st.routes).toContainEqual({
      prefix: "10.0.0.0/24",
      via: "directly connected, Gi0/0",
    });
    expect(st.routes).toContainEqual({
      prefix: "10.0.1.0/24",
      via: "directly connected, Gi0/1",
    });
  });

  it("forwards across two routers using static routes", () => {
    const engine = new SimulationEngine();
    const pc1 = new Pc("pc1");
    const r1 = new Router("R1");
    const r2 = new Router("R2");
    const pc2 = new Pc("pc2");
    engine.addDevice(pc1);
    engine.addDevice(r1);
    engine.addDevice(r2);
    engine.addDevice(pc2);
    engine.addLink(
      { deviceId: "pc1", port: "Eth0" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    engine.addLink(
      { deviceId: "R1", port: "Gi0/1" },
      { deviceId: "R2", port: "Gi0/0" },
    );
    engine.addLink(
      { deviceId: "R2", port: "Gi0/1" },
      { deviceId: "pc2", port: "Eth0" },
    );
    pc1.setIp("10.0.0.10", "255.255.255.0");
    pc1.setGateway("10.0.0.1");
    pc2.setIp("10.0.1.10", "255.255.255.0");
    pc2.setGateway("10.0.1.1");
    r1.setInterface("Gi0/0", { ip: "10.0.0.1", mask: "255.255.255.0" });
    r1.setInterface("Gi0/1", { ip: "10.0.2.1", mask: "255.255.255.0" });
    r2.setInterface("Gi0/0", { ip: "10.0.2.2", mask: "255.255.255.0" });
    r2.setInterface("Gi0/1", { ip: "10.0.1.1", mask: "255.255.255.0" });
    r1.addStaticRoute("10.0.1.0/24", { nextHop: "10.0.2.2" });
    r2.addStaticRoute("10.0.0.0/24", { nextHop: "10.0.2.1" });

    const job = pc1.ping("10.0.1.10");
    engine.advance(pingJobMs());

    expect(job.done).toBe(true);
    expect(job.result.sent).toBe(5);
    expect(job.result.received).toBe(5);

    // Static routes surface in RouterState.
    const st = r1.getState();
    expect(st.routes).toContainEqual({ prefix: "10.0.1.0/24", via: "via 10.0.2.2" });
  });

  it("longest prefix match wins", () => {
    // /24 beats /16 even when the more specific route is connected
    // and the less specific one is static.
    const a = new Rib();
    a.addStatic("10.0.0.0/16", { nextHop: "10.0.0.2" });
    a.addConnected("10.0.1.0/24", "Gi0/0");
    expect(a.lookup("10.0.1.5")).toEqual({
      prefix: "10.0.1.0/24",
      via: { outPort: "Gi0/0" },
    });

    // ...and when the more specific route is static.
    const b = new Rib();
    b.addConnected("10.0.0.0/16", "Gi0/0");
    b.addStatic("10.0.1.0/24", { nextHop: "10.0.0.2" });
    expect(b.lookup("10.0.1.5")).toEqual({
      prefix: "10.0.1.0/24",
      via: { nextHop: "10.0.0.2" },
    });
    expect(b.lookup("10.0.2.5")).toEqual({
      prefix: "10.0.0.0/16",
      via: { outPort: "Gi0/0" },
    });
    expect(b.lookup("10.1.0.5")).toBeNull();

    // Equal prefix: static beats connected.
    b.addConnected("10.0.3.0/24", "Gi0/1");
    b.addStatic("10.0.3.0/24", { outPort: "Gi0/2" });
    expect(b.lookup("10.0.3.9")).toEqual({
      prefix: "10.0.3.0/24",
      via: { outPort: "Gi0/2" },
    });
  });

  it("drops packets when TTL reaches zero (routing loop)", () => {
    const engine = new SimulationEngine();
    const pc1 = new Pc("pc1");
    const r1 = new Router("R1");
    const r2 = new Router("R2");
    engine.addDevice(pc1);
    engine.addDevice(r1);
    engine.addDevice(r2);
    engine.addLink(
      { deviceId: "pc1", port: "Eth0" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    engine.addLink(
      { deviceId: "R1", port: "Gi0/1" },
      { deviceId: "R2", port: "Gi0/0" },
    );
    pc1.setIp("10.0.0.10", "255.255.255.0");
    pc1.setGateway("10.0.0.1");
    r1.setInterface("Gi0/0", { ip: "10.0.0.1", mask: "255.255.255.0" });
    r1.setInterface("Gi0/1", { ip: "10.0.2.1", mask: "255.255.255.0" });
    r2.setInterface("Gi0/0", { ip: "10.0.2.2", mask: "255.255.255.0" });
    // R1 and R2 are static-routed at each other for the destination.
    r1.addStaticRoute("10.0.9.0/24", { nextHop: "10.0.2.2" });
    r2.addStaticRoute("10.0.9.0/24", { nextHop: "10.0.2.1" });

    const job = pc1.ping("10.0.9.9");
    engine.advance(pingJobMs());

    expect(job.done).toBe(true);
    expect(job.result.received).toBe(0);
    expect(engine.getLogs()).toContain("ttl expired");
  });

  it("answers ICMP echo addressed to an interface IP", () => {
    const engine = new SimulationEngine();
    const pc1 = new Pc("pc1");
    const r1 = new Router("R1");
    engine.addDevice(pc1);
    engine.addDevice(r1);
    engine.addLink(
      { deviceId: "pc1", port: "Eth0" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    pc1.setIp("10.0.0.10", "255.255.255.0");
    r1.setInterface("Gi0/0", { ip: "10.0.0.1", mask: "255.255.255.0" });

    // Ping R1's own interface address.
    const job = pc1.ping("10.0.0.1");
    engine.advance(pingJobMs());

    expect(job.done).toBe(true);
    expect(job.result.sent).toBe(5);
    expect(job.result.received).toBe(5);
  });

  it("stamps ARP requests with the sending interface identity", () => {
    // Carry-forward from Task 4's review: ArpAgent drafts requests with
    // empty senderMac/senderIp; the router's sendTo hook must stamp both
    // with the sending interface's MAC and IP before the frame goes out.
    const engine = new SimulationEngine();
    const pc1 = new Pc("pc1");
    const r1 = new Router("R1");
    const rec = new Recorder("rec");
    engine.addDevice(pc1);
    engine.addDevice(r1);
    engine.addDevice(rec);
    engine.addLink(
      { deviceId: "pc1", port: "Eth0" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    engine.addLink(
      { deviceId: "R1", port: "Gi0/1" },
      { deviceId: "rec", port: "Eth0" },
    );
    pc1.setIp("10.0.0.10", "255.255.255.0");
    pc1.setGateway("10.0.0.1");
    r1.setInterface("Gi0/0", { ip: "10.0.0.1", mask: "255.255.255.0" });
    r1.setInterface("Gi0/1", { ip: "10.0.1.1", mask: "255.255.255.0" });

    // 10.0.1.50 is on-subnet of Gi0/1 but nobody answers, so the router
    // keeps sending (stamped) ARP requests out of Gi0/1.
    pc1.ping("10.0.1.50");
    engine.advance(pingJobMs());

    const requests = rec.frames
      .map((f) => f.payload)
      .filter((p): p is ArpPacket => p.kind === "arp" && p.op === "request");
    expect(requests.length).toBeGreaterThan(0);
    for (const req of requests) {
      expect(req.senderMac).not.toBe("");
      expect(req.senderIp).not.toBe("");
      expect(req.senderMac).toBe(deriveMac("R1", "Gi0/1"));
      expect(req.senderIp).toBe("10.0.1.1");
      expect(req.targetIp).toBe("10.0.1.50");
    }
    // The surrounding Ethernet frame carries the same interface MAC.
    for (const f of rec.frames) {
      if (f.payload.kind === "arp" && f.payload.op === "request") {
        expect(f.srcMac).toBe(deriveMac("R1", "Gi0/1"));
        expect(f.dstMac).toBe("ff:ff:ff:ff:ff:ff");
      }
    }
  });

  it("stops forwarding and ARP out of an admin-down interface until it is enabled", () => {
    const engine = new SimulationEngine();
    const pc1 = new Pc("pc1");
    const r1 = new Router("R1");
    const pc2 = new Pc("pc2");
    engine.addDevice(pc1);
    engine.addDevice(r1);
    engine.addDevice(pc2);
    engine.addLink(
      { deviceId: "pc1", port: "Eth0" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    engine.addLink(
      { deviceId: "R1", port: "Gi0/1" },
      { deviceId: "pc2", port: "Eth0" },
    );
    pc1.setIp("10.0.0.10", "255.255.255.0");
    pc1.setGateway("10.0.0.1");
    pc2.setIp("10.0.1.10", "255.255.255.0");
    pc2.setGateway("10.0.1.1");
    r1.setInterface("Gi0/0", { ip: "10.0.0.1", mask: "255.255.255.0" });
    // Gi0/1 is admin-down.
    r1.setInterface("Gi0/1", {
      ip: "10.0.1.1",
      mask: "255.255.255.0",
      up: false,
    });

    const down = pc1.ping("10.0.1.10");
    engine.advance(pingJobMs());
    expect(down.done).toBe(true);
    expect(down.result.received).toBe(0);
    // Not even an ARP request escaped the admin-down port.
    expect(pc2.getState().arp).toEqual([]);

    r1.setInterface("Gi0/1", { up: true });
    const up = pc1.ping("10.0.1.10");
    engine.advance(pingJobMs());
    expect(up.done).toBe(true);
    expect(up.result.received).toBe(5);
  });

  it("drops frames arriving on an admin-down interface", () => {
    const engine = new SimulationEngine();
    const pc1 = new Pc("pc1");
    const r1 = new Router("R1");
    const pc2 = new Pc("pc2");
    engine.addDevice(pc1);
    engine.addDevice(r1);
    engine.addDevice(pc2);
    engine.addLink(
      { deviceId: "pc1", port: "Eth0" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    engine.addLink(
      { deviceId: "R1", port: "Gi0/1" },
      { deviceId: "pc2", port: "Eth0" },
    );
    pc1.setIp("10.0.0.10", "255.255.255.0");
    pc1.setGateway("10.0.0.1");
    pc2.setIp("10.0.1.10", "255.255.255.0");
    pc2.setGateway("10.0.1.1");
    r1.setInterface("Gi0/0", { ip: "10.0.0.1", mask: "255.255.255.0" });
    r1.setInterface("Gi0/1", { ip: "10.0.1.1", mask: "255.255.255.0" });

    // Warm-up: routing works and PC2 caches its gateway's MAC, so the
    // later echoes really reach the router's Gi0/1.
    const warm = pc2.ping("10.0.0.10");
    engine.advance(pingJobMs());
    expect(warm.result.received).toBe(5);

    r1.setInterface("Gi0/1", { up: false });

    // Transit frame arriving on the admin-down port must be dropped.
    const transit = pc2.ping("10.0.0.10");
    engine.advance(pingJobMs());
    expect(transit.result.received).toBe(0);

    // Even dst matching the down interface's IP gets no local delivery.
    const local = pc2.ping("10.0.1.1");
    engine.advance(pingJobMs());
    expect(local.result.received).toBe(0);
  });
});
