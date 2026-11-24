import { describe, expect, it } from "vitest";
import { makeRouterCli } from "../../src/core/cli/routerCommands";
import {
  Pc,
  PING_COUNT,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
} from "../../src/core/devices/pc";
import { Router } from "../../src/core/devices/router";
import { Switch } from "../../src/core/devices/switch";
import { SimulationEngine } from "../../src/core/engine";
import type {
  DeviceContext,
  DeviceModel,
  PortInfo,
} from "../../src/core/device";
import type { EthernetFrame } from "../../src/core/frame";
import type { DeviceKind, Mac, PortId } from "../../src/core/types";
import { deriveMac } from "../../src/core/types";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";
const BROADCAST: Mac = "ff:ff:ff:ff:ff:ff";

/** Virtual time from ping start until the last echo's outcome is final. */
function pingJobMs(): number {
  return (PING_COUNT - 1) * PING_INTERVAL_MS + PING_TIMEOUT_MS;
}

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

/** Build a broadcast ARP request frame, optionally tagged. */
function arpRequest(
  srcMac: Mac,
  senderIp: string,
  targetIp: string,
  vlan: number | null,
): EthernetFrame {
  return {
    kind: "ethernet",
    srcMac,
    dstMac: BROADCAST,
    vlan,
    forwardCount: 0,
    payload: {
      kind: "arp",
      op: "request",
      senderMac: srcMac,
      senderIp,
      targetMac: null,
      targetIp,
    },
  };
}

describe("Router subinterfaces (router-on-a-stick)", () => {
  it("subinterface_and_physical_coexist", () => {
    // Review Focus 3: config Gi0/0 ip AND Gi0/0.10 ip; neither clobbers the
    // other; each serves its own subnet.
    const engine = new SimulationEngine();
    const pcA = new Pc("pcA");
    const sw = new Switch("sw");
    const r1 = new Router("R1");
    engine.addDevice(pcA);
    engine.addDevice(sw);
    engine.addDevice(r1);
    engine.addLink(
      { deviceId: "pcA", port: "Eth0" },
      { deviceId: "sw", port: "Gi0/1" },
    );
    engine.addLink(
      { deviceId: "sw", port: "Gi0/2" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    sw.setAccessVlan("Gi0/1", 10);
    sw.setPortMode("Gi0/2", "trunk");
    sw.setTrunkAllowed("Gi0/2", [10]);
    pcA.setIp("10.0.10.10", "255.255.255.0");
    pcA.setGateway("10.0.10.1");

    // Configure the physical Gi0/0 AND the subinterface Gi0/0.10. Neither
    // clobbers the other.
    r1.setInterface("Gi0/0", { ip: "10.0.0.1", mask: "255.255.255.0" });
    r1.setSubinterface("Gi0/0", 10, {
      ip: "10.0.10.1",
      mask: "255.255.255.0",
    });

    // Neither clobbers: both rows carry their own config + encapVlan.
    const st = r1.getState();
    expect(st.interfaces).toContainEqual({
      port: "Gi0/0",
      ip: "10.0.0.1",
      mask: "255.255.255.0",
      up: true,
      encapVlan: null,
    });
    expect(st.interfaces).toContainEqual({
      port: "Gi0/0.10",
      ip: "10.0.10.1",
      mask: "255.255.255.0",
      up: true,
      encapVlan: 10,
    });

    // Each serves its own subnet: both connected routes are present.
    expect(st.routes).toContainEqual({
      prefix: "10.0.0.0/24",
      via: "directly connected, Gi0/0",
    });
    expect(st.routes).toContainEqual({
      prefix: "10.0.10.0/24",
      via: "directly connected, Gi0/0.10",
    });

    // Functional: the subinterface serves its own subnet (VLAN 10 host
    // reaches its gateway Gi0/0.10 through the trunk).
    const job = pcA.ping("10.0.10.1");
    engine.advance(pingJobMs());
    expect(job.done).toBe(true);
    expect(job.result.received).toBe(5);
  });

  it("routes between two VLANs via router-on-a-stick", () => {
    // PC-A(v10)—SW—Gi0/0.10 R Gi0/0.20—SW—PC-B(v20); ping 5/5.
    const engine = new SimulationEngine();
    const pcA = new Pc("pcA");
    const pcB = new Pc("pcB");
    const sw = new Switch("sw");
    const r1 = new Router("R1");
    engine.addDevice(pcA);
    engine.addDevice(sw);
    engine.addDevice(r1);
    engine.addDevice(pcB);
    engine.addLink(
      { deviceId: "pcA", port: "Eth0" },
      { deviceId: "sw", port: "Gi0/1" },
    );
    engine.addLink(
      { deviceId: "sw", port: "Gi0/2" },
      { deviceId: "pcB", port: "Eth0" },
    );
    engine.addLink(
      { deviceId: "sw", port: "Gi0/3" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    sw.setAccessVlan("Gi0/1", 10);
    sw.setAccessVlan("Gi0/2", 20);
    sw.setPortMode("Gi0/3", "trunk");
    sw.setTrunkAllowed("Gi0/3", [10, 20]);
    pcA.setIp("10.0.10.10", "255.255.255.0");
    pcA.setGateway("10.0.10.1");
    pcB.setIp("10.0.20.10", "255.255.255.0");
    pcB.setGateway("10.0.20.1");

    // Router-on-a-stick: one physical Gi0/0, two dot1Q subinterfaces.
    r1.setSubinterface("Gi0/0", 10, {
      ip: "10.0.10.1",
      mask: "255.255.255.0",
    });
    r1.setSubinterface("Gi0/0", 20, {
      ip: "10.0.20.1",
      mask: "255.255.255.0",
    });

    const job = pcA.ping("10.0.20.10");
    engine.advance(pingJobMs());
    expect(job.done).toBe(true);
    expect(job.result.sent).toBe(5);
    expect(job.result.received).toBe(5);
  });

  it("encapsulation vlan mismatch rejected", () => {
    // interface Gi0/0.10 -> encapsulation dot1Q 20 -> pinned nomatch error.
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/0.10");

    // The encapsulation VLAN must equal the subinterface key's own vlan part.
    expect(cli.exec("encapsulation dot1Q 20")).toBe(ERR_NOMATCH);

    // The matching VLAN is accepted and binds the subinterface.
    expect(cli.exec("encapsulation dot1Q 10")).toBe("");
    const row = r.getState().interfaces.find((i) => i.port === "Gi0/0.10");
    expect(row?.encapVlan).toBe(10);
    expect(row?.up).toBe(true);
  });

  it("frame tagging matrix: untagged to physical, tagged to subinterface", () => {
    // Frame tagging matrix on one physical Gi0/0: an untagged ARP is served
    // by the physical Gi0/0 (answered untagged, Gi0/0's MAC); a tagged VID 10
    // ARP by subinterface Gi0/0.10 (answered tagged VID 10, Gi0/0.10's MAC);
    // VID 20 by Gi0/0.20.
    const engine = new SimulationEngine();
    const r1 = new Router("R1");
    const host = new TestHost("h", deriveMac("h", "Eth0"));
    engine.addDevice(r1);
    engine.addDevice(host);
    engine.addLink(
      { deviceId: "h", port: "Eth0" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    r1.setInterface("Gi0/0", { ip: "10.0.0.1", mask: "255.255.255.0" });
    r1.setSubinterface("Gi0/0", 10, {
      ip: "10.0.10.1",
      mask: "255.255.255.0",
    });
    r1.setSubinterface("Gi0/0", 20, {
      ip: "10.0.20.1",
      mask: "255.255.255.0",
    });

    // Untagged -> physical Gi0/0: answered UNTAGGED with Gi0/0's MAC.
    host.send(arpRequest(host.mac, "10.0.0.99", "10.0.0.1", null));
    engine.drain();
    const replyPhys = host.frames.find(
      (f) => f.payload.kind === "arp" && f.payload.op === "reply",
    );
    expect(replyPhys?.vlan).toBeNull();
    expect(replyPhys?.srcMac).toBe(deriveMac("R1", "Gi0/0"));

    // Tagged VID 10 -> Gi0/0.10: answered TAGGED VID 10 with Gi0/0.10's MAC.
    host.frames.length = 0;
    host.send(arpRequest(host.mac, "10.0.10.99", "10.0.10.1", 10));
    engine.drain();
    const reply10 = host.frames.find(
      (f) => f.payload.kind === "arp" && f.payload.op === "reply",
    );
    expect(reply10?.vlan).toBe(10);
    expect(reply10?.srcMac).toBe(deriveMac("R1", "Gi0/0.10"));
    if (reply10?.payload.kind === "arp") {
      expect(reply10.payload.senderIp).toBe("10.0.10.1");
    }

    // Tagged VID 20 -> Gi0/0.20: answered TAGGED VID 20 with Gi0/0.20's MAC.
    host.frames.length = 0;
    host.send(arpRequest(host.mac, "10.0.20.99", "10.0.20.1", 20));
    engine.drain();
    const reply20 = host.frames.find(
      (f) => f.payload.kind === "arp" && f.payload.op === "reply",
    );
    expect(reply20?.vlan).toBe(20);
    expect(reply20?.srcMac).toBe(deriveMac("R1", "Gi0/0.20"));
    if (reply20?.payload.kind === "arp") {
      expect(reply20.payload.senderIp).toBe("10.0.20.1");
    }
  });

  it("show commands list subinterface rows with encapVlan", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/0.10");
    cli.exec("encapsulation dot1Q 10");
    cli.exec("ip address 10.0.10.1 255.255.255.0");
    cli.exec("end");

    // show ip route lists the subinterface as Gi0/0.10.
    const routes = cli.exec("show ip route");
    expect(routes).toContain("10.0.10.0/24");
    expect(routes).toContain("Gi0/0.10");

    // show interfaces lists the Gi0/0.10 row.
    const ifaces = cli.exec("show interfaces");
    expect(ifaces).toContain("Gi0/0.10");
    expect(ifaces).toContain("10.0.10.1");
  });
});

describe("Split-registry abbreviation resolution", () => {
  // The split-registry ruling: builtin + device candidate pools must merge
  // before ambiguity resolution, so `en` in config-if is ambiguous between
  // `end` (builtin) and `encapsulation` (device).
  function routerConfigIfCli() {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/0.10");
    return { r, cli };
  }

  it("en is ambiguous across builtin end and device encapsulation", () => {
    const { cli } = routerConfigIfCli();
    // `en` prefix-matches both `end` and `encapsulation` -> pinned error.
    expect(cli.exec("en")).toBe('% Ambiguous command: "en"');
  });

  it("end wins exactly over encapsulation", () => {
    const { cli } = routerConfigIfCli();
    // The exact keyword `end` runs even though `en` is ambiguous.
    expect(cli.exec("end")).toBe("");
    expect(cli.prompt).toBe("R1#");
  });

  it("enc resolves to encapsulation", () => {
    const { r, cli } = routerConfigIfCli();
    // `enc` prefix-matches only `encapsulation` (not `end`), so it resolves
    // and runs with its arguments.
    expect(cli.exec("enc dot1Q 10")).toBe("");
    expect(
      r.getState().interfaces.find((i) => i.port === "Gi0/0.10")?.encapVlan,
    ).toBe(10);
  });
});
