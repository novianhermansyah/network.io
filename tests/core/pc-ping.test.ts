import { describe, expect, it } from "vitest";
import {
  Pc,
  PING_COUNT,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
} from "../../src/core/devices/pc";
import { SimulationEngine } from "../../src/core/engine";
import type {
  DeviceContext,
  DeviceModel,
  PortInfo,
} from "../../src/core/device";
import type { ArpPacket, EthernetFrame, Ipv4Packet } from "../../src/core/frame";
import { deriveMac } from "../../src/core/types";
import type { DeviceKind, PortId } from "../../src/core/types";

/**
 * Test-local router stub: answers ARP requests for its own IP and records
 * every frame it receives. It does not forward or answer ICMP echo.
 */
class RouterStub implements DeviceModel {
  readonly id: string;
  readonly kind: DeviceKind = "router";
  readonly ports: PortInfo[] = [{ id: "Eth0" }];
  readonly frames: EthernetFrame[] = [];
  readonly mac: string;
  private ctx?: DeviceContext;

  constructor(id: string, private readonly ip: string) {
    this.id = id;
    this.mac = deriveMac(id, "Eth0");
  }

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
  }

  onFrame(_port: PortId, frame: EthernetFrame): void {
    this.frames.push(frame);
    const p = frame.payload;
    if (p.kind === "arp" && p.op === "request" && p.targetIp === this.ip) {
      const reply: ArpPacket = {
        kind: "arp",
        op: "reply",
        senderMac: this.mac,
        senderIp: this.ip,
        targetMac: p.senderMac,
        targetIp: p.senderIp,
      };
      this.ctx?.send("Eth0", {
        kind: "ethernet",
        srcMac: this.mac,
        dstMac: p.senderMac,
        vlan: null,
        forwardCount: 0,
        payload: reply,
      });
    }
  }

  onLinkState(_port: PortId, _up: boolean): void {}

  getState(): unknown {
    return { kind: "router" };
  }
}

/** Virtual time from ping start until the last echo's outcome is final. */
function pingJobMs(): number {
  return (PING_COUNT - 1) * PING_INTERVAL_MS + PING_TIMEOUT_MS;
}

describe("Pc ping", () => {
  it("pings a directly connected PC", () => {
    const engine = new SimulationEngine();
    const a = new Pc("pc-a");
    const b = new Pc("pc-b");
    engine.addDevice(a);
    engine.addDevice(b);
    engine.addLink(
      { deviceId: "pc-a", port: "Eth0" },
      { deviceId: "pc-b", port: "Eth0" },
    );
    a.setIp("10.0.0.10", "255.255.255.0");
    b.setIp("10.0.0.20", "255.255.255.0");

    const job = a.ping("10.0.0.20");

    // Just under the deadline the job is still running.
    engine.advance(pingJobMs() - 1);
    expect(job.done).toBe(false);

    // At the deadline the last echo's outcome is final: done flips.
    engine.advance(1);
    expect(job.done).toBe(true);
    expect(job.result.sent).toBe(5);
    expect(job.result.received).toBe(5);
    expect(job.result.rtts).toHaveLength(5);
    expect(job.result.rtts.every((rtt) => rtt >= 0)).toBe(true);
  });

  it("gets zero replies when the link is down", () => {
    const engine = new SimulationEngine();
    const a = new Pc("pc-a");
    const b = new Pc("pc-b");
    engine.addDevice(a);
    engine.addDevice(b);
    const link = engine.addLink(
      { deviceId: "pc-a", port: "Eth0" },
      { deviceId: "pc-b", port: "Eth0" },
    );
    a.setIp("10.0.0.10", "255.255.255.0");
    b.setIp("10.0.0.20", "255.255.255.0");
    link.setUp(false);

    const job = a.ping("10.0.0.20");
    engine.advance(pingJobMs());

    expect(job.result.received).toBe(0);
    expect(job.done).toBe(true);
  });

  it("routes off-subnet traffic to the gateway", () => {
    const engine = new SimulationEngine();
    const pc1 = new Pc("pc1");
    const r1 = new RouterStub("R1", "10.0.0.1");
    engine.addDevice(pc1);
    engine.addDevice(r1);
    engine.addLink(
      { deviceId: "pc1", port: "Eth0" },
      { deviceId: "R1", port: "Eth0" },
    );
    pc1.setIp("10.0.0.10", "255.255.255.0");
    pc1.setGateway("10.0.0.1");

    pc1.ping("10.0.1.10");
    engine.advance(pingJobMs());

    // The echo frame reached R1 and was addressed to R1's MAC.
    const echo = r1.frames.find((f) => f.payload.kind === "ipv4");
    expect(echo).toBeDefined();
    expect(echo?.dstMac).toBe(deriveMac("R1", "Eth0"));
    const ip = echo?.payload as Ipv4Packet;
    expect(ip.dst).toBe("10.0.1.10");
    expect(ip.src).toBe("10.0.0.10");
  });
});
