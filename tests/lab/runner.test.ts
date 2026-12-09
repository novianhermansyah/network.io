import { describe, expect, it } from "vitest";
import type { SimSnapshot } from "../../src/core/snapshot";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerRequest, WorkerResponse } from "../../src/core/worker/protocol";
import { LabRunner } from "../../src/lab/runner";
import type { LabCheck, LabDoc, LabObjective } from "../../src/lab/schema";

/** The ok variant of a response; throws with the host error otherwise. */
function ok(res: WorkerResponse): Extract<WorkerResponse, { ok: true }> {
  if (!res.ok) throw new Error(`request ${res.id} failed: ${res.error}`);
  return res;
}

/** A fresh snapshot of the host's world. */
function snap(host: SimHost): SimSnapshot {
  return ok(host.handle({ id: 0, type: "snapshot" })).snapshot;
}

/** Send one CLI line; throws on a host-level failure. */
function cli(host: SimHost, deviceId: string, line: string): void {
  ok(host.handle({ id: 0, type: "cli", deviceId, line }));
}

/** Wrap a real host in a recording facade (tests inspect request payloads). */
function recording(host: SimHost): { host: SimHost; requests: WorkerRequest[] } {
  const requests: WorkerRequest[] = [];
  const facade = {
    handle(req: WorkerRequest): WorkerResponse {
      requests.push(req);
      return host.handle(req);
    },
  } as unknown as SimHost;
  return { host: facade, requests };
}

/** Request payloads with the correlation `id` stripped. */
function payloads(requests: WorkerRequest[]): unknown[] {
  return requests.map((r) => {
    const { id, ...rest } = r;
    return rest;
  });
}

/** Build a minimal objective around one check. */
function objective(id: string, check: LabCheck): LabObjective {
  return { id, title: `Objective ${id}`, text: `Do thing ${id}.`, check };
}

/** A wired PC pair lab: PC-A 10.0.0.1 <-> PC-B 10.0.0.2 via initialConfig. */
function pcPairLab(objectives: LabObjective[]): LabDoc {
  return {
    schema: "netlab/1",
    meta: { title: "PC pair" },
    topology: {
      devices: [
        { id: "PC-A", kind: "pc", cell: [0, 0] },
        { id: "PC-B", kind: "pc", cell: [1, 0] },
      ],
      links: [
        { a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "PC-B", port: "Eth0" } },
      ],
    },
    initialConfig: {
      "PC-A": ["ip address 10.0.0.1 255.255.255.0"],
      "PC-B": ["ip address 10.0.0.2 255.255.255.0"],
    },
    objectives,
  };
}

describe("LabRunner", () => {
  it("start applies topology and initialConfig via cli", () => {
    const doc: LabDoc = {
      schema: "netlab/1",
      meta: { title: "Two PCs" },
      topology: {
        devices: [
          { id: "PC-A", kind: "pc", cell: [0, 0], rot: 90 },
          { id: "PC-B", kind: "pc", cell: [1, 0] },
        ],
        links: [
          { a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "PC-B", port: "Eth0" } },
        ],
      },
      initialConfig: {
        "PC-A": ["ip address 10.0.0.1 255.255.255.0", "ip default-gateway 10.0.0.2"],
        "PC-B": ["ip address 10.0.0.2 255.255.255.0"],
      },
      objectives: [objective("reach", { type: "connectivity", from: "PC-A", to: "PC-B" })],
    };
    const real = new SimHost();
    const { host, requests } = recording(real);
    const runner = new LabRunner(doc);
    runner.start(host);

    // ONE init whose specs carry identity only: `cell`/`rot` are UI placement.
    expect(requests.filter((r) => r.type === "init")).toHaveLength(1);
    expect(payloads(requests.slice(0, 1))).toEqual([
      {
        type: "init",
        topology: {
          devices: [
            { id: "PC-A", kind: "pc" },
            { id: "PC-B", kind: "pc" },
          ],
          links: [
            {
              a: { deviceId: "PC-A", port: "Eth0" },
              b: { deviceId: "PC-B", port: "Eth0" },
            },
          ],
        },
      },
    ]);
    // initialConfig applies as cli lines, in given order per device, then a
    // single settle advance gives frame-based protocols (OSPF, STP, DHCP)
    // time to converge before the first grade.
    expect(payloads(requests.slice(1))).toEqual([
      { type: "cli", deviceId: "PC-A", line: "ip address 10.0.0.1 255.255.255.0" },
      { type: "cli", deviceId: "PC-A", line: "ip default-gateway 10.0.0.2" },
      { type: "cli", deviceId: "PC-B", line: "ip address 10.0.0.2 255.255.255.0" },
      { type: "advance", ms: 6000 },
    ]);

    // The snapshot shows the world the lab asked for: IPs and the link.
    const world = snap(real);
    expect(world.devices.map((d) => [d.id, d.kind])).toEqual([
      ["PC-A", "pc"],
      ["PC-B", "pc"],
    ]);
    expect(world.devices.find((d) => d.id === "PC-A")?.state).toMatchObject({
      ip: "10.0.0.1",
      mask: "255.255.255.0",
      gateway: "10.0.0.2",
    });
    expect(world.devices.find((d) => d.id === "PC-B")?.state).toMatchObject({
      ip: "10.0.0.2",
    });
    expect(world.devices.find((d) => d.id === "PC-A")?.ports).toEqual([
      { id: "Eth0", up: true, peer: { deviceId: "PC-B", port: "Eth0" } },
    ]);
    // All config lines were clean.
    expect(runner.configErrors).toEqual({});
  });

  it("refresh re-evaluates objectives without mutating state", () => {
    const doc = pcPairLab([
      objective("ip-a", { type: "state", device: "PC-A", path: "ip", op: "eq", value: "10.0.0.1" }),
      objective("ip-b", {
        type: "config-match",
        device: "PC-B",
        path: "ip",
        op: "eq",
        value: "9.9.9.9",
      }),
    ]);
    const host = new SimHost();
    const runner = new LabRunner(doc);
    runner.start(host);

    const before = snap(host);
    const first = runner.refresh(host);
    const middle = snap(host);
    const second = runner.refresh(host);
    const after = snap(host);

    // Re-evaluated verdicts: the passing check passes, the stale one fails.
    expect(first.map((r) => r.result.pass)).toEqual([true, false]);
    // Two refresh calls with no world changes: identical verdicts,
    // identical snapshots (refresh mutates nothing).
    expect(second).toEqual(first);
    expect(middle).toEqual(before);
    expect(after).toEqual(before);
  });

  it("reset restores the lab to its initial state", () => {
    const doc = pcPairLab([
      objective("reach", { type: "connectivity", from: "PC-A", to: "PC-B" }),
    ]);
    const host = new SimHost();
    const runner = new LabRunner(doc);
    runner.start(host);
    expect(runner.refresh(host)[0].result.pass).toBe(true);

    // Break connectivity the way a learner would.
    ok(host.handle({ id: 0, type: "remove-link", a: { deviceId: "PC-A", port: "Eth0" } }));
    expect(runner.refresh(host)[0].result.pass).toBe(false);

    // Reset rebuilds the world: link and config back, ping passes again.
    runner.reset(host);
    expect(runner.refresh(host)[0].result.pass).toBe(true);
    const world = snap(host);
    expect(world.devices.find((d) => d.id === "PC-A")?.ports).toEqual([
      { id: "Eth0", up: true, peer: { deviceId: "PC-B", port: "Eth0" } },
    ]);
    expect(world.devices.find((d) => d.id === "PC-A")?.state).toMatchObject({
      ip: "10.0.0.1",
    });
    expect(runner.configErrors).toEqual({});
  });

  it("configErrors records offending line outputs per device", () => {
    const doc: LabDoc = {
      schema: "netlab/1",
      meta: { title: "Bad config" },
      topology: {
        devices: [
          { id: "PC-A", kind: "pc", cell: [0, 0] },
          { id: "PC-B", kind: "pc", cell: [1, 0] },
        ],
        links: [
          { a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "PC-B", port: "Eth0" } },
        ],
      },
      initialConfig: {
        "PC-A": [
          "ip address 10.0.0.1 255.255.255.0",
          "ip address garbage garbage",
          "ip address 10.0.0.9",
        ],
        "PC-B": ["ip address 10.0.0.2 255.255.255.0"],
      },
      objectives: [],
    };
    const host = new SimHost();
    const runner = new LabRunner(doc);
    runner.start(host);

    // Device id -> offending line outputs, in given order; clean devices absent.
    expect(runner.configErrors).toEqual({
      "PC-A": ["% Invalid input detected at '^' marker.", "% Incomplete command."],
    });
    // The valid line still applied.
    expect(snap(host).devices.find((d) => d.id === "PC-A")?.state).toMatchObject({
      ip: "10.0.0.1",
    });
  });

  it("logs accumulate from config lines and check runs; reset opens a fresh window", () => {
    // PC-A pings PC-B's address through R1, which has no route to it:
    // every dropped echo is an engine-log entry. The ping during
    // initialConfig covers config-line responses; the connectivity check
    // covers the checker's own requests.
    const doc: LabDoc = {
      schema: "netlab/1",
      meta: { title: "Unroutable" },
      topology: {
        devices: [
          { id: "PC-A", kind: "pc", cell: [0, 0] },
          { id: "PC-B", kind: "pc", cell: [1, 0] },
          { id: "R1", kind: "router", cell: [2, 0] },
        ],
        links: [
          { a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "R1", port: "Gi0/0" } },
        ],
      },
      initialConfig: {
        // Key order IS the application order: R1 must answer ARP before
        // PC-A's ping can reach it and log "no route to".
        "R1": [
          "enable",
          "configure terminal",
          "interface Gi0/0",
          "ip address 10.0.0.2 255.255.255.0",
          "end",
        ],
        "PC-B": ["ip address 10.0.99.2 255.255.255.0"],
        "PC-A": [
          "ip address 10.0.0.1 255.255.255.0",
          "ip default-gateway 10.0.0.2",
          "ping 10.0.99.2",
        ],
      },
      objectives: [objective("reach", { type: "connectivity", from: "PC-A", to: "PC-B" })],
    };
    const host = new SimHost();
    const runner = new LabRunner(doc);
    runner.start(host);

    // The config-line ping made the router drop packets: those engine logs
    // are in the window, not lost between the host's responses.
    const bootLogs = runner.logs;
    expect(bootLogs.length).toBeGreaterThan(0);
    expect(bootLogs).toContain("no route to 10.0.99.2");

    // The check's own ping logs through the checker's internal requests...
    const results = runner.refresh(host);
    expect(results[0].result.pass).toBe(false);
    expect(runner.logs.length).toBeGreaterThan(bootLogs.length);
    expect(runner.logs).toContain("no route to 10.0.99.2");

    // ...and reset opens a fresh window holding only the new boot's entries.
    runner.reset(host);
    expect(runner.logs).toEqual(bootLogs);
    // Literal pin: ANY non-empty cliOutput is a config error — the ping's
    // report included.
    expect(runner.configErrors["PC-A"]).toHaveLength(1);
    expect(runner.configErrors["PC-A"][0]).toContain("Success rate is 0 percent");
  });

  it("info exposes the lab's display data without checks", () => {
    const doc: LabDoc = {
      schema: "netlab/1",
      meta: { title: "VLAN basics" },
      topology: {
        devices: [{ id: "SW1", kind: "switch", cell: [0, 0] }],
        links: [],
      },
      objectives: [
        objective("o1", {
          type: "config-match",
          device: "SW1",
          path: "interfaces[Gi0/1].accessVlan",
          op: "eq",
          value: 10,
        }),
        objective("o2", {
          type: "state",
          device: "SW1",
          path: "interfaces[Gi0/1].mode",
          op: "eq",
          value: "access",
        }),
      ],
      hints: [{ for: "o1", text: "Use switchport access vlan 10." }],
    };
    expect(new LabRunner(doc).info).toEqual({
      title: "VLAN basics",
      objectives: [
        { id: "o1", title: "Objective o1", text: "Do thing o1." },
        { id: "o2", title: "Objective o2", text: "Do thing o2." },
      ],
      hints: [{ for: "o1", text: "Use switchport access vlan 10." }],
    });
    // Hints default to an empty list.
    const { hints, ...withoutHints } = doc;
    expect(new LabRunner(withoutHints).info.hints).toEqual([]);
  });

  it("start fails fast when the host cannot load the lab", () => {
    // PC-A's link names a port the PC does not have: init cannot succeed.
    const doc: LabDoc = {
      schema: "netlab/1",
      meta: { title: "Broken link" },
      topology: {
        devices: [{ id: "PC-A", kind: "pc", cell: [0, 0] }],
        links: [
          { a: { deviceId: "PC-A", port: "Gi0/1" }, b: { deviceId: "PC-A", port: "Eth0" } },
        ],
      },
      objectives: [],
    };
    expect(() => new LabRunner(doc).start(new SimHost())).toThrow(/unknown port/);
  });
});
