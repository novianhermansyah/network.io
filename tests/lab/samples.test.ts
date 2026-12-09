/**
 * The shipped sample labs: the `content/en/labs/*.json` documents behind
 * `SAMPLE_LABS`. Each one must parse under `netlab/1` (the pinned starter
 * content) and pass its own checks under `LabRunner` once a student's
 * canonical solution is applied — the labs must not pre-pass, and the
 * solution scripts live here, never in the labs themselves.
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import { LabRunner } from "../../src/lab/runner";
import { SAMPLE_LABS } from "../../src/lab/samples";
import type { LabDoc } from "../../src/lab/schema";
import { parseLab } from "../../src/lab/schema";
import staticRoutingJson from "../../content/en/labs/static-routing.json";
import successCriterionJson from "../../content/en/labs/success-criterion-inter-vlan.json";
import vlanBasicsJson from "../../content/en/labs/vlan-basics.json";
import vlanTrunkingJson from "../../content/en/labs/vlan-trunking.json";
import hostAddressingJson from "../../content/en/labs/host-addressing.json";
import firewallJson from "../../content/en/labs/firewall-protected-server.json";
import dhcpJson from "../../content/en/labs/dhcp-addressing.json";
import ospfJson from "../../content/en/labs/ospf-single-area.json";
import stpJson from "../../content/en/labs/stp-loop-prevention.json";
import wirelessJson from "../../content/en/labs/wireless-access.json";
import webServerJson from "../../content/en/labs/web-server-transport.json";
import natJson from "../../content/en/labs/nat-overload.json";
import aclDenyJson from "../../content/en/labs/acl-deny-proof.json";

/** The ok variant of a response; throws with the host error otherwise. */
function ok(res: WorkerResponse): Extract<WorkerResponse, { ok: true }> {
  if (!res.ok) throw new Error(`request ${res.id} failed: ${res.error}`);
  return res;
}

/** Send one CLI line; throws on a host-level failure. */
function cli(host: SimHost, deviceId: string, line: string): void {
  ok(host.handle({ id: 0, type: "cli", deviceId, line }));
}

/** One lab's canonical solution: the CLI lines a student would type. */
type Solution = [deviceId: string, line: string][];

/** The shipped sample with this title (the lab under test). */
function byTitle(title: string): LabDoc {
  const doc = SAMPLE_LABS.find((l) => l.meta.title === title);
  if (!doc) throw new Error(`missing sample lab ${JSON.stringify(title)}`);
  return doc;
}

/** Boot `doc` on a fresh host; a clean boot with every objective red. */
function bootAllRed(doc: LabDoc): { host: SimHost; runner: LabRunner } {
  const host = new SimHost();
  const runner = new LabRunner(doc);
  runner.start(host);
  // A shipped lab must boot clean: no offending initialConfig outputs.
  expect(runner.configErrors).toEqual({});
  // The lab leaves real work for the learner: nothing may pass at boot.
  expect(runner.refresh(host).every((r) => !r.result.pass)).toBe(true);
  return { host, runner };
}

/**
 * Apply a solution script and return the fresh verdicts.
 *
 * After the learner's commands, advance virtual time — the same thing the
 * app's 250 ms auto-advance driver does while a learner works — so
 * frame-based protocols (DHCP's four messages, OSPF hellos, a wireless
 * join) have run before grading.
 */
function solve(host: SimHost, runner: LabRunner, solution: Solution) {
  for (const [deviceId, line] of solution) cli(host, deviceId, line);
  ok(host.handle({ id: 0, type: "advance", ms: 5000 }));
  return runner.refresh(host);
}

describe("sample labs", () => {
  it("all sample labs parse cleanly", () => {
    // The shipped JSON files are valid netlab/1 documents (a problem throws).
    const docs = [
      successCriterionJson,
      vlanBasicsJson,
      staticRoutingJson,
      vlanTrunkingJson,
      hostAddressingJson,
      firewallJson,
      dhcpJson,
      ospfJson,
      stpJson,
      wirelessJson,
      webServerJson,
      natJson,
    ].map((json) => parseLab(json));
    // SAMPLE_LABS parses each at module load and holds exactly these twelve.
    expect(SAMPLE_LABS).toHaveLength(13);
    for (const doc of docs) expect(SAMPLE_LABS).toContainEqual(doc);

    // Pinned starter content: the success-criterion lab (Task 7's topology).
    const interVlan = byTitle("Inter-VLAN Routing with Router-on-a-Stick");
    expect(interVlan.meta.difficulty).toBe(3);
    expect(interVlan.meta.tags).toEqual(["vlan", "inter-vlan"]);
    expect(interVlan.objectives.map((o) => o.check)).toEqual([
      {
        type: "state",
        device: "R1",
        path: "interfaces[Gi0/0.10].up",
        op: "eq",
        value: true,
      },
      { type: "connectivity", from: "PC-A", to: "PC-B" },
      {
        type: "config-match",
        device: "R1",
        path: "interfaces[Gi0/0.10].encapVlan",
        op: "eq",
        value: 10,
      },
      {
        type: "state",
        device: "R1",
        path: "interfaces[Gi0/1.20].up",
        op: "eq",
        value: true,
      },
    ]);

    // vlan-basics: 2 PCs + switch, one access-VLAN pin per port + a
    // same-VLAN ping (work order: configure the VLANs first, then verify
    // the ping).
    const vlanBasics = byTitle("VLAN Basics: PC-to-PC Connectivity");
    expect(vlanBasics.meta.difficulty).toBe(1);
    expect(vlanBasics.objectives.map((o) => o.check)).toEqual([
      {
        type: "config-match",
        device: "SW1",
        path: "interfaces[Gi0/1].accessVlan",
        op: "eq",
        value: 10,
      },
      {
        type: "config-match",
        device: "SW1",
        path: "interfaces[Gi0/2].accessVlan",
        op: "eq",
        value: 10,
      },
      { type: "connectivity", from: "PC-A", to: "PC-B" },
    ]);

    // static-routing: PC1—R1—R2—PC2 with ip route objectives.
    const staticRouting = byTitle("Static Routing Between Two LANs");
    expect(staticRouting.meta.difficulty).toBe(2);
    expect(staticRouting.objectives.map((o) => o.check)).toEqual([
      {
        type: "config-match",
        device: "R1",
        path: "routes",
        op: "contains",
        value: { prefix: "10.0.2.0/24", via: "via 10.0.12.2" },
      },
      {
        type: "config-match",
        device: "R2",
        path: "routes",
        op: "contains",
        value: { prefix: "10.0.1.0/24", via: "via 10.0.12.1" },
      },
    ]);

    // vlan-trunking: two uplinks → trunks carrying VLANs 10,20, then a
    // cross-switch same-VLAN ping (the trunks are the work; PCs/switches
    // come pre-addressed in initialConfig).
    const vlanTrunking = byTitle("VLAN Trunking Between Two Switches");
    expect(vlanTrunking.meta.difficulty).toBe(2);
    expect(vlanTrunking.meta.tags).toEqual(["vlan", "trunk"]);
    expect(vlanTrunking.objectives.map((o) => o.check)).toEqual([
      {
        type: "state",
        device: "SW1",
        path: "interfaces[Gi0/2].mode",
        op: "eq",
        value: "trunk",
      },
      {
        type: "state",
        device: "SW2",
        path: "interfaces[Gi0/1].mode",
        op: "eq",
        value: "trunk",
      },
      { type: "connectivity", from: "PC-A", to: "PC-B" },
    ]);

    // host-addressing: PCs are unaddressed; give each its ip + gateway,
    // then verify the cross-subnet ping (routers come pre-routed).
    const hostAddressing = byTitle("Host Addressing and the Default Gateway");
    expect(hostAddressing.meta.difficulty).toBe(1);
    expect(hostAddressing.meta.tags).toEqual(["addressing", "gateway"]);
    expect(hostAddressing.objectives.map((o) => o.check)).toEqual([
      { type: "state", device: "PC1", path: "ip", op: "eq", value: "10.0.1.10" },
      {
        type: "state",
        device: "PC1",
        path: "gateway",
        op: "eq",
        value: "10.0.1.1",
      },
      { type: "state", device: "PC2", path: "ip", op: "eq", value: "10.0.2.10" },
      { type: "connectivity", from: "PC1", to: "PC2" },
    ]);

    // Real multi-line guide text per objective, plus at least one hint each.
    for (const doc of [interVlan, vlanBasics, staticRouting, vlanTrunking, hostAddressing]) {
      for (const o of doc.objectives) {
        expect(o.text.split("\n").length).toBeGreaterThan(1);
        expect(doc.hints?.some((h) => h.for === o.id)).toBe(true);
      }
    }
  });

  it("success-criterion lab passes under LabRunner", () => {
    const doc = byTitle("Inter-VLAN Routing with Router-on-a-Stick");
    const { host, runner } = bootAllRed(doc);
    // The canonical student solution: R1 as the inter-VLAN gateway (the
    // PCs and switches come pre-configured in initialConfig).
    const results = solve(host, runner, [
      ["R1", "enable"],
      ["R1", "configure terminal"],
      ["R1", "interface Gi0/0.10"],
      ["R1", "encapsulation dot1Q 10"],
      ["R1", "ip address 10.0.10.1 255.255.255.0"],
      ["R1", "exit"],
      ["R1", "interface Gi0/1.20"],
      ["R1", "encapsulation dot1Q 20"],
      ["R1", "ip address 10.0.20.1 255.255.255.0"],
      ["R1", "end"],
    ]);
    expect(results.map((r) => [r.id, r.result.pass])).toEqual([
      ["cable-and-configure", true],
      ["verify-connectivity", true],
      ["encapsulation-vlan-10", true],
      ["vlan-20-subinterface", true],
    ]);
  });

  it("vlan-basics and static-routing labs pass under LabRunner", () => {
    // vlan-basics: the switch ports into VLAN 10, then address the PCs.
    const vlanBasics = byTitle("VLAN Basics: PC-to-PC Connectivity");
    const wired = bootAllRed(vlanBasics);
    expect(
      solve(wired.host, wired.runner, [
        ["SW1", "enable"],
        ["SW1", "configure terminal"],
        ["SW1", "interface Gi0/1"],
        ["SW1", "switchport mode access"],
        ["SW1", "switchport access vlan 10"],
        ["SW1", "exit"],
        ["SW1", "interface Gi0/2"],
        ["SW1", "switchport mode access"],
        ["SW1", "switchport access vlan 10"],
        ["SW1", "end"],
        ["PC-A", "ip address 10.0.10.10 255.255.255.0"],
        ["PC-B", "ip address 10.0.10.11 255.255.255.0"],
      ]).map((r) => [r.id, r.result.pass]),
    ).toEqual([
      ["access-vlan-gi0-1", true],
      ["access-vlan-gi0-2", true],
      ["same-vlan-ping", true],
    ]);

    // static-routing: one ip route per router (interfaces come addressed).
    const routing = bootAllRed(byTitle("Static Routing Between Two LANs"));
    expect(
      solve(routing.host, routing.runner, [
        ["R1", "enable"],
        ["R1", "configure terminal"],
        ["R1", "ip route 10.0.2.0/24 10.0.12.2"],
        ["R1", "end"],
        ["R2", "enable"],
        ["R2", "configure terminal"],
        ["R2", "ip route 10.0.1.0/24 10.0.12.1"],
        ["R2", "end"],
      ]).map((r) => [r.id, r.result.pass]),
    ).toEqual([
      ["r1-static-route", true],
      ["r2-static-route", true],
    ]);
  });

  it("dhcp lab solves under its reference script", () => {
    const { host, runner } = bootAllRed(byTitle("Automatic Addressing with DHCP"));
    const results = solve(host, runner, [
      ["R1", "enable"],
      ["R1", "configure terminal"],
      ["R1", "ip dhcp pool LAN"],
      ["R1", "network 10.0.10.0 255.255.255.0"],
      ["R1", "default-router 10.0.10.1"],
      ["R1", "end"],
      ["PC1", "ip address dhcp"],
      ["PC2", "ip address dhcp"],
    ]);
    expect(results.every((r) => r.result.pass)).toBe(true);
  });

  it("ospf lab solves under its reference script", () => {
    const { host, runner } = bootAllRed(byTitle("Dynamic Routing with OSPF"));
    const results = solve(host, runner, [
      ["R1", "enable"],
      ["R1", "configure terminal"],
      ["R1", "router ospf 1"],
      ["R1", "network 10.0.1.0/24 area 0"],
      ["R1", "network 10.0.12.0/24 area 0"],
      ["R1", "end"],
      ["R2", "enable"],
      ["R2", "configure terminal"],
      ["R2", "router ospf 1"],
      ["R2", "network 10.0.2.0/24 area 0"],
      ["R2", "network 10.0.12.0/24 area 0"],
      ["R2", "end"],
    ]);
    expect(results.every((r) => r.result.pass)).toBe(true);
  });

  it("stp lab solves under its reference script", () => {
    const { host, runner } = bootAllRed(byTitle("Spanning Tree and Loop Prevention"));
    const results = solve(host, runner, [
      ["PC-A", "ip address 10.0.0.1 255.255.255.0"],
      ["PC-B", "ip address 10.0.0.2 255.255.255.0"],
    ]);
    expect(results.map((r) => [r.id, r.result.pass])).toEqual([
      ["pc-a-address", true],
      ["pc-b-address", true],
      ["hosts-reach", true],
    ]);
  });

  it("wireless lab solves under its reference script", () => {
    const { host, runner } = bootAllRed(byTitle("Wireless Access: SSID and Client Join"));
    const results = solve(host, runner, [
      ["AP1", "ssid office"],
      ["AP1", "radio on"],
      ["LT1", "wireless join office"],
      ["LT1", "ip address 10.0.50.20 255.255.255.0"],
    ]);
    expect(results.every((r) => r.result.pass)).toBe(true);
  });

  it("firewall lab boots red and solves under its reference script", () => {
    const { host, runner } = bootAllRed(byTitle("Protect a Server with a Firewall"));
    const results = solve(
      host,
      runner,
      [
        ["SRV1", "ip address 10.0.1.10 255.255.255.0"],
        ["SRV1", "ip default-gateway 10.0.1.1"],
        ["FW1", "enable"],
        ["FW1", "configure terminal"],
        ["FW1", "ip access-list extended GUARD"],
        ["FW1", "permit icmp 10.0.0.0/24 any"],
        ["FW1", "interface Gi0/0"],
        ["FW1", "ip access-group GUARD in"],
        ["FW1", "end"],
      ],
    );
    expect(results.map((r) => [r.id, r.result.pass])).toEqual([
      ["server-ip", true],
      ["acl-exists", true],
      ["acl-permit-rule", true],
      ["acl-bound", true],
      ["server-reachable", true],
      ["counters-moved", true],
    ]);
  });

  it("transport lab boots red and solves under its reference script", () => {
    const { host, runner } = bootAllRed(byTitle("Web Server Availability (TCP/UDP)"));
    const results = solve(host, runner, [
      ["SRV1", "service http on"],
      ["SRV1", "service dns on"],
    ]);
    expect(results.map((r) => [r.id, r.result.pass])).toEqual([
      ["http-on", true],
      ["dns-on", true],
      ["tcp-reach", true],
      ["udp-reach", true],
    ]);
  });

  it("nat lab boots red and solves under its reference script", () => {
    const { host, runner } = bootAllRed(byTitle("NAT Overload (PAT) at the Edge"));
    const results = solve(host, runner, [
      ["FW1", "enable"],
      ["FW1", "configure terminal"],
      ["FW1", "interface Gi0/0"],
      ["FW1", "ip nat inside"],
      ["FW1", "exit"],
      ["FW1", "interface Gi0/1"],
      ["FW1", "ip nat outside"],
      ["FW1", "end"],
    ]);
    expect(results.map((r) => [r.id, r.result.pass])).toEqual([
      ["nat-inside", true],
      ["nat-outside", true],
      ["pat-reach", true],
      ["translations", true],
    ]);
  });

  it("acl-deny lab boots red and solves under its reference script", () => {
    const { host, runner } = bootAllRed(byTitle("Prove a Deny ACL Works"));
    const results = solve(host, runner, [
      ["FW1", "enable"],
      ["FW1", "configure terminal"],
      ["FW1", "ip access-list extended NOWEB"],
      ["FW1", "deny port tcp 10.0.0.0/24 any 80"],
      ["FW1", "interface Gi0/0"],
      ["FW1", "ip access-group NOWEB in"],
      ["FW1", "end"],
      ["PC1", "connect 203.0.113.10 80"],
    ]);
    expect(results.map((r) => [r.id, r.result.pass])).toEqual([
      ["acl-created", true],
      ["deny-tcp-80", true],
      ["acl-bound", true],
      ["probe-blocked", true],
      ["counters-moved", true],
    ]);
  });
});
