/**
 * The P2 milestone acceptance: guided labs close the loop end to end.
 *
 * Import the success-criterion lab FRESH (a pristine copy of the shipped
 * sample JSON, as a learner's "Import lab JSON" would), boot it on a new
 * `SimHost`, apply the canonical solution through the CLI, and every
 * objective must go green. Then a BROKEN VARIANT: one solution line — a
 * config line inside the interface ladder — is omitted, and exactly the
 * affected objective stays red until that line is applied (verdicts
 * track reality).
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import { LabRunner } from "../../src/lab/runner";
import { parseLab } from "../../src/lab/schema";
import successCriterionJson from "../../content/en/labs/success-criterion-inter-vlan.json";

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

/** The canonical R1 solution (the same lines the samples suite applies). */
const SOLUTION: Solution = [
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
];

/** Apply a solution script and return the fresh verdicts. */
function solve(host: SimHost, runner: LabRunner, solution: Solution) {
  for (const [deviceId, line] of solution) cli(host, deviceId, line);
  return runner.refresh(host);
}

/** Boot the freshly imported sample on a new host; all objectives red. */
function bootFreshImport() {
  // A fresh copy of the shipped JSON, exactly what an import parses.
  const doc = parseLab(structuredClone(successCriterionJson));
  const host = new SimHost();
  const runner = new LabRunner(doc);
  runner.start(host);
  expect(runner.configErrors).toEqual({});
  return { host, runner };
}

describe("P2 milestone", () => {
  it("accepts P2: import the success-criterion lab fresh and pass it", () => {
    // Phase 1: fresh import, canonical solution, every objective green.
    const first = bootFreshImport();
    const verdicts = solve(first.host, first.runner, SOLUTION);
    expect(verdicts.map((r) => [r.id, r.result.pass])).toEqual([
      ["cable-and-configure", true],
      ["verify-connectivity", true],
      ["encapsulation-vlan-10", true],
      ["vlan-20-subinterface", true],
    ]);

    // Phase 2 (BROKEN VARIANT): omit ONE solution line — a config line
    // inside the interface ladder (`ip address` on Gi0/1.20), never a
    // base `enable`/`configure terminal` line. Verdicts track reality:
    // exactly the affected objective (the connectivity one) is red, the
    // other three stay green.
    const omitted = "ip address 10.0.20.1 255.255.255.0";
    const broken = bootFreshImport();
    const partial = solve(
      broken.host,
      broken.runner,
      SOLUTION.filter(([, line]) => line !== omitted),
    );
    expect(partial.map((r) => [r.id, r.result.pass])).toEqual([
      ["cable-and-configure", true],
      ["verify-connectivity", false],
      ["encapsulation-vlan-10", true],
      ["vlan-20-subinterface", true],
    ]);

    // Apply the missing line and the red objective flips green.
    for (const [deviceId, line] of [
      ["R1", "configure terminal"],
      ["R1", "interface Gi0/1.20"],
      ["R1", omitted],
      ["R1", "end"],
    ] as Solution) {
      cli(broken.host, deviceId, line);
    }
    const fixed = broken.runner.refresh(broken.host);
    expect(fixed.map((r) => [r.id, r.result.pass])).toEqual([
      ["cable-and-configure", true],
      ["verify-connectivity", true],
      ["encapsulation-vlan-10", true],
      ["vlan-20-subinterface", true],
    ]);
  });
});
