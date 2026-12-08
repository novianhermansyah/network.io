import { describe, expect, it } from "vitest";
import { makeSwitchCli } from "../../src/core/cli/switchCommands";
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

/** Build an Ethernet frame with a fixed ARP payload. */
function eth(srcMac: Mac, dstMac: Mac, vlan: number | null): EthernetFrame {
  return {
    kind: "ethernet",
    srcMac,
    dstMac,
    vlan,
    forwardCount: 0,
    payload: {
      kind: "arp",
      op: "request",
      senderMac: srcMac,
      senderIp: "10.0.0.1",
      targetMac: null,
      targetIp: "10.0.0.2",
    },
  };
}

/** Wire `hosts[i]` to switch port `Gi0/${i + 1}` on a fresh engine. */
function wire(
  sw: Switch,
  hosts: TestHost[],
): { engine: SimulationEngine } {
  const engine = new SimulationEngine();
  engine.addDevice(sw);
  for (const h of hosts) engine.addDevice(h);
  hosts.forEach((h, i) => {
    engine.addLink(
      { deviceId: sw.id, port: `Gi0/${i + 1}` },
      { deviceId: h.id, port: "Eth0" },
    );
  });
  return { engine };
}

describe("VLAN forwarding matrix", () => {
  it("vlan_isolation_no_cross_vlan_leak", () => {
    // Review Focus 1: PC-A(v10)—SW—PC-B(v20) on the same switch; PC-C(v10)
    // proves the frame still reaches other VLAN 10 ports. A's broadcast must
    // reach ONLY VLAN 10 ports — B gets nothing.
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const a = new TestHost("a", macA);
    const b = new TestHost("b", deriveMac("b", "Eth0"));
    const c = new TestHost("c", deriveMac("c", "Eth0"));
    const { engine } = wire(sw, [a, b, c]);

    sw.setAccessVlan("Gi0/1", 10); // PC-A in VLAN 10
    sw.setAccessVlan("Gi0/2", 20); // PC-B in VLAN 20
    sw.setAccessVlan("Gi0/3", 10); // PC-C in VLAN 10

    a.send(eth(macA, BROADCAST, null));
    engine.drain();

    expect(c.frames).toHaveLength(1); // VLAN 10 peer reached
    expect(b.frames).toHaveLength(0); // VLAN 20 must see NOTHING

    // Learning is per (vlan, mac): A is learned in VLAN 10 only.
    const learned = sw.getState().macTable.filter((e) => e.mac === macA);
    expect(learned).toHaveLength(1);
    expect(learned[0]).toMatchObject({ port: "Gi0/1", vlan: 10 });
  });

  it("trunk_prunes_disallowed_vlan", () => {
    // Review Focus 2: a tagged VLAN 30 frame onto a trunk allowing [10,20]
    // is dropped; once 30 is allowed it is delivered to VLAN 30 ports.
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const a = new TestHost("a", macA);
    const b = new TestHost("b", deriveMac("b", "Eth0"));
    const c = new TestHost("c", deriveMac("c", "Eth0"));
    const { engine } = wire(sw, [a, b, c]);

    sw.setPortMode("Gi0/1", "trunk");
    sw.setTrunkAllowed("Gi0/1", [10, 20]);
    sw.setAccessVlan("Gi0/2", 30); // VLAN 30 host
    sw.setAccessVlan("Gi0/3", 10); // VLAN 10 host

    // Tagged VLAN 30 onto the trunk: 30 is not allowed → silently dropped.
    a.send(eth(macA, BROADCAST, 30));
    engine.drain();
    expect(b.frames).toHaveLength(0);
    expect(c.frames).toHaveLength(0);
    // A dropped frame is never learned.
    expect(sw.getState().macTable.filter((e) => e.mac === macA)).toHaveLength(0);

    // Allow 30 too: the same frame now reaches ONLY the VLAN 30 port (B),
    // and arrives UNTAGGED on the access egress.
    sw.setTrunkAllowed("Gi0/1", [10, 20, 30]);
    a.send(eth(macA, BROADCAST, 30));
    engine.drain();
    expect(b.frames).toHaveLength(1);
    expect(b.frames[0].vlan).toBeNull();
    expect(c.frames).toHaveLength(0);
    expect(sw.getState().macTable).toContainEqual(
      expect.objectContaining({ mac: macA, port: "Gi0/1", vlan: 30 }),
    );
  });

  it("access egress untags and trunk egress tags", () => {
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const macT = deriveMac("t", "Eth0");
    const a = new TestHost("a", macA);
    const t = new TestHost("t", macT);
    const c = new TestHost("c", deriveMac("c", "Eth0"));
    const { engine } = wire(sw, [a, t, c]);

    sw.setAccessVlan("Gi0/1", 10); // A: access VLAN 10
    sw.setPortMode("Gi0/2", "trunk"); // T: trunk
    sw.setTrunkAllowed("Gi0/2", [10]);
    sw.setAccessVlan("Gi0/3", 10); // C: access VLAN 10

    // A's untagged broadcast: access egress to C is UNTAGGED,
    // trunk egress to T is TAGGED with VID 10.
    a.send(eth(macA, BROADCAST, null));
    engine.drain();
    expect(c.frames).toHaveLength(1);
    expect(c.frames[0].vlan).toBeNull();
    expect(t.frames).toHaveLength(1);
    expect(t.frames[0].vlan).toBe(10);

    // Reverse: T's tagged VLAN 10 broadcast arrives UNTAGGED on both
    // access ports (access egress strips the tag).
    a.frames.length = 0;
    c.frames.length = 0;
    t.frames.length = 0;
    t.send(eth(macT, BROADCAST, 10));
    engine.drain();
    expect(a.frames).toHaveLength(1);
    expect(a.frames[0].vlan).toBeNull();
    expect(c.frames).toHaveLength(1);
    expect(c.frames[0].vlan).toBeNull();
  });

  it("default vlan 1 preserves all P1 behavior", () => {
    // No VLAN configuration at all: every port defaults to access VLAN 1.
    // The P1 learn/flood/unicast behavior must be intact.
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const macB = deriveMac("b", "Eth0");
    const a = new TestHost("a", macA);
    const b = new TestHost("b", macB);
    const c = new TestHost("c", deriveMac("c", "Eth0"));
    const { engine } = wire(sw, [a, b, c]);

    // Unknown unicast floods to every port except ingress.
    a.send(eth(macA, macB, null));
    engine.drain();
    expect(a.frames).toHaveLength(0);
    expect(b.frames).toHaveLength(1);
    expect(c.frames).toHaveLength(1);

    // B replies: both MACs are now known.
    b.send(eth(macB, macA, null));
    engine.drain();

    // Known unicast goes only to the learned port.
    a.frames.length = 0;
    b.frames.length = 0;
    c.frames.length = 0;
    a.send(eth(macA, macB, null));
    engine.drain();
    expect(b.frames).toHaveLength(1);
    expect(c.frames).toHaveLength(0);

    // Learned entries carry VLAN 1 and the default interface config is
    // access / VLAN 1 / allowed [1] on every port.
    const st = sw.getState();
    expect(st.macTable).toContainEqual(
      expect.objectContaining({ mac: macA, port: "Gi0/1", vlan: 1 }),
    );
    expect(st.macTable).toContainEqual(
      expect.objectContaining({ mac: macB, port: "Gi0/2", vlan: 1 }),
    );
    expect(st.interfaces).toHaveLength(sw.ports.length);
    expect(st.interfaces.find((i) => i.port === "Gi0/1")).toEqual({
      port: "Gi0/1",
      mode: "access",
      accessVlan: 1,
      allowedVlans: [1],
      stpRole: "designated",
    });
    expect(st.interfaces.find((i) => i.port === "Gi0/8")).toEqual({
      port: "Gi0/8",
      mode: "access",
      accessVlan: 1,
      allowedVlans: [1],
      stpRole: "designated",
    });
  });

  it("ingress on access drops tagged frames silently", () => {
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const a = new TestHost("a", macA);
    const b = new TestHost("b", deriveMac("b", "Eth0"));
    const { engine } = wire(sw, [a, b]);

    // Both ports in VLAN 10 — if the frame were accepted it would deliver.
    sw.setAccessVlan("Gi0/1", 10);
    sw.setAccessVlan("Gi0/2", 10);

    a.send(eth(macA, BROADCAST, 10)); // tagged onto an access port
    engine.drain();
    expect(b.frames).toHaveLength(0); // silently dropped
    expect(sw.getState().macTable).toHaveLength(0); // never learned
  });

  it("ingress on trunk treats untagged frames as VLAN 1", () => {
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const a = new TestHost("a", macA);
    const b = new TestHost("b", deriveMac("b", "Eth0"));
    const c = new TestHost("c", deriveMac("c", "Eth0"));
    const { engine } = wire(sw, [a, b, c]);

    sw.setPortMode("Gi0/1", "trunk");
    sw.setTrunkAllowed("Gi0/1", [10, 20]); // VLAN 1 NOT allowed
    // Gi0/2 stays default (access VLAN 1); Gi0/3 is access VLAN 10.
    sw.setAccessVlan("Gi0/3", 10);

    // Untagged on a trunk becomes VLAN 1 — dropped because 1 is not allowed.
    a.send(eth(macA, BROADCAST, null));
    engine.drain();
    expect(b.frames).toHaveLength(0);
    expect(c.frames).toHaveLength(0);

    // allowedVlans null = ALL: the same untagged frame now passes as VLAN 1
    // and reaches only the VLAN 1 port (B), not the VLAN 10 port (C).
    sw.setTrunkAllowed("Gi0/1", null);
    a.send(eth(macA, BROADCAST, null));
    engine.drain();
    expect(b.frames).toHaveLength(1);
    expect(b.frames[0].vlan).toBeNull(); // access egress is untagged
    expect(c.frames).toHaveLength(0);
    expect(sw.getState().macTable).toContainEqual(
      expect.objectContaining({ mac: macA, port: "Gi0/1", vlan: 1 }),
    );
  });

  it("egress on trunk prunes VIDs it does not allow", () => {
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const a = new TestHost("a", macA);
    const t1 = new TestHost("t1", deriveMac("t1", "Eth0"));
    const t2 = new TestHost("t2", deriveMac("t2", "Eth0"));
    const { engine } = wire(sw, [a, t1, t2]);

    sw.setAccessVlan("Gi0/1", 20); // A: access VLAN 20
    sw.setPortMode("Gi0/2", "trunk");
    sw.setTrunkAllowed("Gi0/2", [20]); // T1 carries VLAN 20
    sw.setPortMode("Gi0/3", "trunk");
    sw.setTrunkAllowed("Gi0/3", [10]); // T2 does NOT carry VLAN 20

    a.send(eth(macA, BROADCAST, null)); // enters as VID 20
    engine.drain();
    expect(t1.frames).toHaveLength(1);
    expect(t1.frames[0].vlan).toBe(20); // trunk egress is tagged
    expect(t2.frames).toHaveLength(0); // pruned: 20 not allowed on T2
  });

  it("learns and looks up per (vlan, mac)", () => {
    const sw = new Switch("sw1");
    const macX = "02:00:00:00:00:aa"; // same MAC in two VLANs
    const x10 = new TestHost("x10", macX); // macX in VLAN 10
    const x20 = new TestHost("x20", macX); // macX in VLAN 20
    const c10 = new TestHost("c10", deriveMac("c10", "Eth0"));
    const c20 = new TestHost("c20", deriveMac("c20", "Eth0"));
    const { engine } = wire(sw, [x10, x20, c10, c20]);

    sw.setAccessVlan("Gi0/1", 10);
    sw.setAccessVlan("Gi0/2", 20);
    sw.setAccessVlan("Gi0/3", 10);
    sw.setAccessVlan("Gi0/4", 20);

    // Broadcasts in both VLANs learn the same MAC twice — once per VLAN.
    x10.send(eth(macX, BROADCAST, null));
    engine.drain();
    x20.send(eth(macX, BROADCAST, null));
    engine.drain();
    const learned = sw.getState().macTable.filter((e) => e.mac === macX);
    expect(learned).toHaveLength(2);
    expect(learned).toContainEqual(
      expect.objectContaining({ mac: macX, port: "Gi0/1", vlan: 10 }),
    );
    expect(learned).toContainEqual(
      expect.objectContaining({ mac: macX, port: "Gi0/2", vlan: 20 }),
    );

    // Unicast lookups are per VLAN: each VLAN's host reaches ITS x-port.
    c10.frames.length = 0;
    c20.frames.length = 0;
    x10.frames.length = 0;
    x20.frames.length = 0;
    c10.send(eth(c10.mac, macX, null)); // VLAN 10 lookup → Gi0/1
    engine.drain();
    expect(x10.frames).toHaveLength(1);
    expect(x20.frames).toHaveLength(0);

    c20.send(eth(c20.mac, macX, null)); // VLAN 20 lookup → Gi0/2
    engine.drain();
    expect(x20.frames).toHaveLength(1);
    expect(x10.frames).toHaveLength(1); // still just the one from before
  });
});

describe("VLAN CLI commands", () => {
  const ERR_NOMATCH = "% Invalid input detected at '^' marker.";

  it("configures access and trunk via CLI and shows vlan table", () => {
    const sw = new Switch("sw1");
    const cli = makeSwitchCli(sw);
    // Ladder to config-if on Gi0/1 and assign it to VLAN 10.
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/1");
    expect(cli.exec("switchport mode access")).toBe("");
    expect(cli.exec("switchport access vlan 10")).toBe("");
    // Second port: a trunk carrying VLANs 10 and 20.
    cli.exec("exit");
    cli.exec("interface Gi0/2");
    expect(cli.exec("switchport mode trunk")).toBe("");
    expect(cli.exec("switchport trunk allowed vlan 10,20")).toBe("");
    cli.exec("end");

    // The configured VLAN shows in the vlan table.
    const out = cli.exec("show vlan");
    expect(out).toContain("10");

    // The config landed on the model.
    const st = sw.getState();
    expect(st.interfaces.find((i) => i.port === "Gi0/1")).toMatchObject({
      mode: "access",
      accessVlan: 10,
    });
    expect(st.interfaces.find((i) => i.port === "Gi0/2")).toMatchObject({
      mode: "trunk",
      allowedVlans: [10, 20],
    });
  });

  it("switchport trunk allowed vlan 10,20 parses the list; all stores ALL", () => {
    const sw = new Switch("sw1");
    const cli = makeSwitchCli(sw);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/1");
    cli.exec("switchport mode trunk");

    // Comma list parses to the exact number[].
    expect(cli.exec("switchport trunk allowed vlan 10,20")).toBe("");
    expect(sw.getState().interfaces[0].allowedVlans).toEqual([10, 20]);
    cli.exec("end");
    // show vlan renders lists comma-joined.
    expect(cli.exec("show vlan")).toContain("10,20");

    // `all` stores null (= ALL) and renders as ALL.
    cli.exec("configure terminal");
    cli.exec("interface Gi0/1");
    expect(cli.exec("switchport trunk allowed vlan all")).toBe("");
    expect(sw.getState().interfaces[0].allowedVlans).toBeNull();
    cli.exec("end");
    expect(cli.exec("show vlan")).toContain("ALL");
  });

  it("rejects bad vlan ids with the pinned error", () => {
    const sw = new Switch("sw1");
    const cli = makeSwitchCli(sw);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/1");

    expect(cli.exec("switchport access vlan 5000")).toBe(ERR_NOMATCH);
    expect(cli.exec("switchport access vlan 0")).toBe(ERR_NOMATCH);
    expect(cli.exec("switchport access vlan abc")).toBe(ERR_NOMATCH);
    expect(cli.exec("switchport trunk allowed vlan 10,5000")).toBe(ERR_NOMATCH);

    // Nothing was stored: still the default access VLAN 1.
    expect(sw.getState().interfaces[0]).toMatchObject({ accessVlan: 1 });
  });

  it("show mac-address-table renders the entry vlan per row", () => {
    const sw = new Switch("sw1");
    const macA = deriveMac("a", "Eth0");
    const a = new TestHost("a", macA);
    const b = new TestHost("b", deriveMac("b", "Eth0"));
    const { engine } = wire(sw, [a, b]);

    // Put the two hosts in different VLANs through the CLI.
    const cli = makeSwitchCli(sw);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/1");
    cli.exec("switchport access vlan 10");
    cli.exec("exit");
    cli.exec("interface Gi0/2");
    cli.exec("switchport access vlan 20");
    cli.exec("end");

    // Learn one MAC per VLAN (broadcasts stay inside their VLAN).
    a.send(eth(macA, BROADCAST, null));
    b.send(eth(b.mac, BROADCAST, null));
    engine.drain();

    // Each row carries ITS entry's VLAN, not a hardcoded 1.
    const out = cli.exec("show mac-address-table");
    const rowA = out.split("\n").find((l) => l.includes(macA)) ?? "";
    expect(rowA).toMatch(/^10\s/);
    const rowB = out.split("\n").find((l) => l.includes(b.mac)) ?? "";
    expect(rowB).toMatch(/^20\s/);
  });

  it("show interfaces shows mode and vlan columns with ALL/NONE allowed", () => {
    const sw = new Switch("sw1");
    const cli = makeSwitchCli(sw);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/1");
    cli.exec("switchport mode access");
    cli.exec("switchport access vlan 10");
    cli.exec("exit");
    cli.exec("interface Gi0/2");
    cli.exec("switchport mode trunk");
    cli.exec("switchport trunk allowed vlan 10,20");
    cli.exec("end");

    const row = (out: string, port: string) =>
      out.split("\n").find((l) => l.includes(port)) ?? "";
    let out = cli.exec("show interfaces");
    expect(row(out, "Gi0/1")).toContain("access");
    expect(row(out, "Gi0/1")).toContain("10");
    expect(row(out, "Gi0/2")).toContain("trunk");
    expect(row(out, "Gi0/2")).toContain("10,20");

    // allowedVlans: null renders ALL, [] renders NONE.
    sw.setTrunkAllowed("Gi0/2", null);
    expect(row(cli.exec("show interfaces"), "Gi0/2")).toContain("ALL");
    sw.setTrunkAllowed("Gi0/2", []);
    expect(row(cli.exec("show interfaces"), "Gi0/2")).toContain("NONE");
  });

  it("switchport commands abbreviate through the registry", () => {
    const sw = new Switch("sw1");
    const cli = makeSwitchCli(sw);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("int gi0/1");
    expect(cli.exec("sw mo acc")).toBe("");
    expect(cli.exec("sw ac vl 10")).toBe("");
    cli.exec("end");
    expect(sw.getState().interfaces[0]).toMatchObject({
      mode: "access",
      accessVlan: 10,
    });
    expect(cli.exec("sh vl")).toContain("10");
  });
});
