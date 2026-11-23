import { describe, expect, it } from "vitest";
import { ArpAgent, ARP_TIMEOUT_MS } from "../../src/core/net/arp";
import { Pc } from "../../src/core/devices/pc";
import { SimulationEngine } from "../../src/core/engine";
import { deriveMac } from "../../src/core/types";
import type { ArpPacket } from "../../src/core/frame";
import type { Ipv4, Mac, PortId } from "../../src/core/types";

describe("ArpAgent", () => {
  it("resolves a peer MAC and caches it", () => {
    // Two PCs on a direct link: the first ping triggers an ARP
    // request/reply exchange and both caches end up non-empty.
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

    a.ping("10.0.0.20");
    // Enough for request (1ms) + reply (1ms) + echo round trip.
    engine.advance(100);

    // pc-a learned pc-b's MAC from the ARP reply.
    expect(a.getState().arp).toContainEqual({
      ip: "10.0.0.20",
      mac: deriveMac("pc-b", "Eth0"),
    });
    // pc-b learned pc-a's MAC from the ARP request.
    expect(b.getState().arp).toContainEqual({
      ip: "10.0.0.10",
      mac: deriveMac("pc-a", "Eth0"),
    });
  });

  it("expires cache entries after ARP_TIMEOUT_MS", () => {
    // Cache expiry is lazy: nothing ticks, but the first lookup after the
    // timeout drops the stale entry and returns null.
    let t = 0;
    const resolved: { ip: Ipv4; mac: Mac | null }[] = [];
    const sent: ArpPacket[] = [];
    const myMac = "02:00:00:00:00:0a";
    const agent = new ArpAgent({
      now: () => t,
      localMac: (ip: Ipv4) => (ip === "10.0.0.10" ? myMac : null),
      sendTo: (port: PortId, pkt: ArpPacket) => {
        sent.push(pkt);
      },
      onResolved: (ip: Ipv4, mac: Mac | null) => {
        resolved.push({ ip, mac });
      },
    });

    // A reply from 10.0.0.20 fills the cache.
    agent.onArpPacket("Eth0", {
      kind: "arp",
      op: "reply",
      senderMac: "02:00:00:00:00:14",
      senderIp: "10.0.0.20",
      targetMac: myMac,
      targetIp: "10.0.0.10",
    });
    expect(agent.lookup("10.0.0.20")).toBe("02:00:00:00:00:14");

    // Advance past ARP_TIMEOUT_MS: the lookup path expires the entry.
    t = ARP_TIMEOUT_MS + 1;
    expect(agent.lookup("10.0.0.20")).toBeNull();
  });
});
