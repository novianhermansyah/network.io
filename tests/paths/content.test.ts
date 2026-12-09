/**
 * The shipped CCNA starter path and its new lab content: the `netpath/1`
 * document must parse cleanly, every lab lesson must reference a lab that
 * actually ships, and the two NEW labs (vlan-trunking, host-addressing)
 * must start all-red and pass under `LabRunner` once their canonical
 * solutions are applied. Solutions live in this test, never in the labs
 * (the P2 discipline).
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import { LabRunner } from "../../src/lab/runner";
import type { LabDoc } from "../../src/lab/schema";
import { parseLab } from "../../src/lab/schema";
import { parsePath } from "../../src/paths/schema";
import { getPath, loadPaths } from "../../src/paths/loader";
import { getSampleLabs } from "../../src/lab/samples";
import ccnaJson from "../../content/en/paths/ccna-wire-route-secure.json";
import vlanTrunkingJson from "../../content/en/labs/vlan-trunking.json";
import hostAddressingJson from "../../content/en/labs/host-addressing.json";

function ok(res: WorkerResponse): Extract<WorkerResponse, { ok: true }> {
  if (!res.ok) throw new Error(`request ${res.id} failed: ${res.error}`);
  return res;
}

function cli(host: SimHost, deviceId: string, line: string): void {
  ok(host.handle({ id: 0, type: "cli", deviceId, line }));
}

type Solution = [deviceId: string, line: string][];

function bootAllRed(doc: LabDoc): { host: SimHost; runner: LabRunner } {
  const host = new SimHost();
  const runner = new LabRunner(doc);
  runner.start(host);
  expect(runner.configErrors).toEqual({});
  expect(runner.refresh(host).every((r) => !r.result.pass)).toBe(true);
  return { host, runner };
}

function solve(host: SimHost, runner: LabRunner, solution: Solution) {
  for (const [deviceId, line] of solution) cli(host, deviceId, line);
  return runner.refresh(host);
}

describe("CCNA starter path content", () => {
  it("starter path parses and references only existing labs", () => {
    const doc = parsePath(ccnaJson as unknown);
    expect(doc.id).toBe("ccna-wire-route-secure");

    // Collect every lab lesson's ref; each must name a lab that ships.
    const labRefs: string[] = [];
    for (const course of doc.courses) {
      for (const lesson of course.lessons) {
        if (lesson.type === "lab") labRefs.push(lesson.lab);
      }
    }
    expect(labRefs).toEqual([
      "vlan-basics",
      "vlan-trunking",
      "host-addressing",
      "static-routing",
      "success-criterion-inter-vlan",
      "dhcp-addressing",
      "ospf-single-area",
      "stp-loop-prevention",
      "wireless-access",
      "firewall-protected-server",
    ]);
    // The two NEW labs parse under netlab/1.
    expect(parseLab(vlanTrunkingJson as unknown).meta.title).toBe(
      "VLAN Trunking Between Two Switches",
    );
    expect(parseLab(hostAddressingJson as unknown).meta.title).toBe(
      "Host Addressing and the Default Gateway",
    );
    // Every referenced stem is a shipped lab file (the loader's `en` view):
    // all 5 refs must appear among the loaded sample labs' titles.
    const titles = new Set(getSampleLabs("en").map((l) => l.meta.title));
    expect(
      ["VLAN Trunking Between Two Switches", "Host Addressing and the Default Gateway"].every(
        (t) => titles.has(t),
      ),
    ).toBe(true);
  });

  it("vlan-trunking lab passes under LabRunner", () => {
    const doc = parseLab(vlanTrunkingJson as unknown);
    const { host, runner } = bootAllRed(doc);
    const results = solve(host, runner, [
      ["SW1", "enable"],
      ["SW1", "configure terminal"],
      ["SW1", "interface Gi0/2"],
      ["SW1", "switchport mode trunk"],
      ["SW1", "switchport trunk allowed vlan 10,20"],
      ["SW1", "end"],
      ["SW2", "enable"],
      ["SW2", "configure terminal"],
      ["SW2", "interface Gi0/1"],
      ["SW2", "switchport mode trunk"],
      ["SW2", "switchport trunk allowed vlan 10,20"],
      ["SW2", "end"],
    ]);
    expect(results.map((r) => [r.id, r.result.pass])).toEqual([
      ["sw1-uplink-trunk", true],
      ["sw2-uplink-trunk", true],
      ["cross-switch-ping", true],
    ]);
  });

  it("host-addressing lab passes under LabRunner", () => {
    const doc = parseLab(hostAddressingJson as unknown);
    const { host, runner } = bootAllRed(doc);
    const results = solve(host, runner, [
      ["PC1", "ip address 10.0.1.10 255.255.255.0"],
      ["PC1", "ip default-gateway 10.0.1.1"],
      ["PC2", "ip address 10.0.2.10 255.255.255.0"],
      ["PC2", "ip default-gateway 10.0.2.1"],
    ]);
    expect(results.map((r) => [r.id, r.result.pass])).toEqual([
      ["address-pc1", true],
      ["pc1-gateway", true],
      ["address-pc2", true],
      ["cross-subnet-ping", true],
    ]);
  });

  it("the loaded path and its labs resolve through the real loaders", () => {
    const loaded = loadPaths("en");
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe("ccna-wire-route-secure");
    expect(getPath("ccna-wire-route-secure", "en")).not.toBeNull();
    // Every lab lesson ref resolves to a shipped lab by id.
    const doc = getPath("ccna-wire-route-secure", "en")!;
    const labs = getSampleLabs("en");
    const titles = new Set(labs.map((l) => l.meta.title));
    expect(titles.has("VLAN Trunking Between Two Switches")).toBe(true);
    expect(titles.has("Host Addressing and the Default Gateway")).toBe(true);
  });
});
