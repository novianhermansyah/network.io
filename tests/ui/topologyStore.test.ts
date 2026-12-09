import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { PcState } from "../../src/core/devices/pc";
import type { WorkerRequest } from "../../src/core/worker/protocol";
import type { EndpointRef } from "../../src/core/types";
import type { LabCheck, LabDoc, LabObjective } from "../../src/lab/schema";
import { createTopologyStore } from "../../src/ui/state/topologyStore";
import { createWorkerClient } from "../../src/ui/state/workerClient";

/**
 * A store wired to a real `SimHost` through the `createWorkerClient` seam —
 * the same injection the app uses, minus the Web Worker transport.
 */
function hostBackedStore() {
  const host = new SimHost();
  const client = createWorkerClient((req) => host.handle(req));
  return createTopologyStore(client);
}

/**
 * A host-backed store whose client records every request it receives, so
 * tests can assert that a refused `connect` sends NOTHING to the engine.
 */
function hostBackedStoreWithRequests() {
  const host = new SimHost();
  const requests: WorkerRequest[] = [];
  const client = createWorkerClient((req) => {
    requests.push(req);
    return host.handle(req);
  });
  return { store: createTopologyStore(client), requests };
}

describe("topologyStore", () => {
  it("addDevice assigns sequential ids per kind", () => {
    const store = hostBackedStore();
    const s = () => store.getState();

    expect(s().addDevice("pc")).toBe("PC-1");
    expect(s().addDevice("pc")).toBe("PC-2");
    expect(s().addDevice("switch")).toBe("SW-1");
    expect(s().addDevice("router")).toBe("R-1");

    expect(Object.keys(s().devices).sort()).toEqual(
      ["PC-1", "PC-2", "SW-1", "R-1"].sort(),
    );
  });

  it("moveDevice snaps to integer cells", () => {
    const store = hostBackedStore();
    const s = () => store.getState();

    const id = s().addDevice("pc");

    // 2.6 rounds to 3, -1.6 rounds to -2 (nearest integer).
    s().moveDevice(id, [2.6, -1.6]);
    expect(s().devices[id].cell).toEqual([3, -2]);

    // Half rounds up toward +Infinity in Math.round.
    s().moveDevice(id, [0.5, 0.5]);
    expect(s().devices[id].cell).toEqual([1, 1]);
  });

  it("sendCli reaches the host and merges the snapshot", async () => {
    const store = hostBackedStore();
    const s = () => store.getState();

    const id = s().addDevice("pc");
    await s().sendCli(id, "ip address 10.0.0.1 255.255.255.0");

    const snap = s().snapshot;
    expect(snap).not.toBeNull();
    const pc = snap!.devices.find((d) => d.id === id);
    expect(pc).toBeDefined();
    expect((pc!.state as PcState).ip).toBe("10.0.0.1");
  });

  it("sendCli resolves with the command's own output and prompt", async () => {
    const store = hostBackedStore();
    const s = () => store.getState();

    const id = s().addDevice("pc");
    await s().sendCli(id, "ip address 10.0.0.1 255.255.255.0");
    const res = await s().sendCli(id, "show ip");

    expect(res).not.toBeNull();
    expect(res!.cliOutput).toContain("10.0.0.1");
    expect(res!.prompt).toBe(`${id}>`);
  });

  it("sendCli resolves null on failure and logs the error", async () => {
    const store = hostBackedStore();
    const s = () => store.getState();

    const before = s().logs.length;
    const res = await s().sendCli("NOPE-1", "show ip");

    expect(res).toBeNull();
    expect(s().logs.length).toBe(before + 1);
    expect(s().logs[before]).toContain("NOPE-1");
  });

  it("tick advances the virtual clock and merges the snapshot", async () => {
    const { store, requests } = hostBackedStoreWithRequests();
    const s = () => store.getState();

    await s().tick(250);

    // One advance request reached the engine and the merged snapshot
    // carries the stepped virtual time.
    expect(requests.filter((r) => r.type === "advance")).toHaveLength(1);
    expect(s().snapshot).not.toBeNull();
    expect(s().snapshot!.now).toBe(250);

    await s().tick(250);
    expect(s().snapshot!.now).toBe(500);
  });

  it("connect refuses two ports on the same device", () => {
    const { store, requests } = hostBackedStoreWithRequests();
    const s = () => store.getState();

    const sw = s().addDevice("switch");

    // Two different ports, one device: refused in the store, so the
    // add-link request must never reach the client.
    s().connect(
      { deviceId: sw, port: "Gi0/1" },
      { deviceId: sw, port: "Gi0/2" },
    );

    expect(requests.filter((r) => r.type === "add-link")).toHaveLength(0);
  });

  it("connect refuses a port that already has a cable", () => {
    const { store, requests } = hostBackedStoreWithRequests();
    const s = () => store.getState();

    const pc = s().addDevice("pc");
    const pc2 = s().addDevice("pc");
    const sw = s().addDevice("switch");
    const pcEth0: EndpointRef = { deviceId: pc, port: "Eth0" };
    const swGi01: EndpointRef = { deviceId: sw, port: "Gi0/1" };

    s().connect(pcEth0, swGi01);
    expect(requests.filter((r) => r.type === "add-link")).toHaveLength(1);

    // Both endpoints are now busy: each further attempt must be refused
    // without sending an add-link request.
    s().connect(pcEth0, { deviceId: sw, port: "Gi0/2" });
    s().connect(swGi01, { deviceId: pc2, port: "Eth0" });

    expect(requests.filter((r) => r.type === "add-link")).toHaveLength(1);
  });

  it("removeDevice drops the device, clears selection, and frees its cables", () => {
    const { store, requests } = hostBackedStoreWithRequests();
    const s = () => store.getState();

    const pc = s().addDevice("pc");
    const sw = s().addDevice("switch");
    s().connect({ deviceId: pc, port: "Eth0" }, { deviceId: sw, port: "Gi0/1" });
    expect(requests.filter((r) => r.type === "add-link")).toHaveLength(1);

    // Select the device, then remove it (the Delete-key recovery path).
    s().select(pc);
    s().removeDevice(pc);
    expect(s().devices[pc]).toBeUndefined();
    expect(s().selectedId).toBeNull();
    expect(requests.filter((r) => r.type === "remove-device")).toHaveLength(1);

    // The removed device's cable is freed: sw Gi0/1 accepts a new cable.
    // If the cable had NOT been freed, connect would refuse (busy) and
    // send no add-link — a second add-link proves the port was freed.
    const pc2 = s().addDevice("pc");
    s().connect({ deviceId: sw, port: "Gi0/1" }, { deviceId: pc2, port: "Eth0" });
    expect(requests.filter((r) => r.type === "add-link")).toHaveLength(2);
  });

  it("click-attach: beginCable then completeCable connects and clears pendingPort", () => {
    const { store, requests } = hostBackedStoreWithRequests();
    const s = () => store.getState();

    const pc = s().addDevice("pc");
    const sw = s().addDevice("switch");
    const pcEth0: EndpointRef = { deviceId: pc, port: "Eth0" };
    const swGi01: EndpointRef = { deviceId: sw, port: "Gi0/1" };

    s().beginCable(pcEth0);
    expect(s().pendingPort).toEqual(pcEth0);

    s().completeCable(swGi01);
    expect(requests.filter((r) => r.type === "add-link")).toHaveLength(1);
    expect(s().pendingPort).toBeNull();
  });

  it("click-attach: cancelCable clears without any request", () => {
    const { store, requests } = hostBackedStoreWithRequests();
    const s = () => store.getState();

    const pc = s().addDevice("pc");
    const sw = s().addDevice("switch");
    const before = requests.length;

    s().beginCable({ deviceId: pc, port: "Eth0" });
    expect(s().pendingPort).not.toBeNull();

    s().cancelCable();
    expect(s().pendingPort).toBeNull();
    // Neither beginCable nor cancelCable may send anything to the engine.
    expect(requests).toHaveLength(before);
  });

  it("click-attach: beginCable on a busy port is refused", () => {
    const { store, requests } = hostBackedStoreWithRequests();
    const s = () => store.getState();

    const pc = s().addDevice("pc");
    const sw = s().addDevice("switch");
    const pcEth0: EndpointRef = { deviceId: pc, port: "Eth0" };
    const swGi01: EndpointRef = { deviceId: sw, port: "Gi0/1" };

    s().connect(pcEth0, swGi01);
    expect(requests.filter((r) => r.type === "add-link")).toHaveLength(1);

    // Both endpoints now carry a cable: each beginCable is refused with no
    // state change at all — pendingPort stays null, not even a log line.
    const beforeLogs = s().logs.length;
    const beforeRequests = requests.length;
    s().beginCable(pcEth0);
    expect(s().pendingPort).toBeNull();
    s().beginCable(swGi01);
    expect(s().pendingPort).toBeNull();
    expect(s().logs.length).toBe(beforeLogs);
    expect(requests).toHaveLength(beforeRequests);
  });
});

/** Build a minimal objective around one check. */
function objective(id: string, check: LabCheck): LabObjective {
  return { id, title: `Objective ${id}`, text: `Do thing ${id}.`, check };
}

/** A wired PC pair whose initialConfig gives PC-A the ip 10.0.0.1. */
function pcPairDoc(objectives: LabObjective[]): LabDoc {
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

/**
 * A lab whose boot itself generates engine-log entries: PC-A's ping to
 * PC-B's unroutable address crosses R1 (no route), so every dropped echo
 * logs "no route to 10.0.99.2" on the config-line response.
 */
function unroutableDoc(objectives: LabObjective[]): LabDoc {
  return {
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
    objectives,
  };
}

describe("topologyStore packet-trace slice", () => {
  /** Two PCs on a link, IPs configurable through the CLI. */
  function tracedStore() {
    const { store, requests } = hostBackedStoreWithRequests();
    const s = () => store.getState();
    const pcA = s().addDevice("pc");
    const pcB = s().addDevice("pc");
    s().connect({ deviceId: pcA, port: "Eth0" }, { deviceId: pcB, port: "Eth0" });
    return { store, requests, pcA, pcB };
  }

  it("cli responses refresh the trace ring", async () => {
    const { pcA, pcB, store } = tracedStore();
    const s = () => store.getState();
    expect(s().trace).toEqual([]);

    await s().sendCli(pcA, "ip address 10.0.0.1 255.255.255.0");
    await s().sendCli(pcB, "ip address 10.0.0.2 255.255.255.0");
    await s().sendCli(pcA, "ping 10.0.0.2");
    // Let the follow-up trace re-read settle.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(s().trace.length).toBeGreaterThan(0);
    expect(s().tracePending).toBe(0);
    for (const e of s().trace) {
      expect(e.from.deviceId).toBeTruthy();
      expect(e.to.deviceId).not.toBe(e.from.deviceId);
    }
  });

  it("selectTrace sets a valid index and refuses out-of-range ones", async () => {
    const { pcA, pcB, store } = tracedStore();
    const s = () => store.getState();
    await s().sendCli(pcA, "ip address 10.0.0.1 255.255.255.0");
    await s().sendCli(pcB, "ip address 10.0.0.2 255.255.255.0");
    await s().sendCli(pcA, "ping 10.0.0.2");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(s().trace.length).toBeGreaterThan(0);
    s().selectTrace(0);
    expect(s().selectedTrace).toBe(0);

    s().selectTrace(s().trace.length);
    expect(s().selectedTrace).toBeNull();
    s().selectTrace(-1);
    expect(s().selectedTrace).toBeNull();
    s().selectTrace(null);
    expect(s().selectedTrace).toBeNull();
  });

  it("clearTrace empties the ring and the selection", async () => {
    const { pcA, pcB, store } = tracedStore();
    const s = () => store.getState();
    await s().sendCli(pcA, "ip address 10.0.0.1 255.255.255.0");
    await s().sendCli(pcB, "ip address 10.0.0.2 255.255.255.0");
    await s().sendCli(pcA, "ping 10.0.0.2");
    await new Promise((resolve) => setTimeout(resolve, 0));
    s().selectTrace(0);
    expect(s().trace.length).toBeGreaterThan(0);

    await s().clearTrace();
    expect(s().trace).toEqual([]);
    expect(s().selectedTrace).toBeNull();
    expect(s().tracePending).toBe(0);
  });

  it("loading a lab resets the trace to the new world", async () => {
    const { pcA, pcB, store } = tracedStore();
    const s = () => store.getState();
    await s().sendCli(pcA, "ip address 10.0.0.1 255.255.255.0");
    await s().sendCli(pcB, "ip address 10.0.0.2 255.255.255.0");
    await s().sendCli(pcA, "ping 10.0.0.2");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(s().trace.length).toBeGreaterThan(0);

    s().loadLab(pcPairDoc([]));
    // The trace clears synchronously with the lab swap (the boot's own
    // deliveries land in the NEW ring through the normal re-read).
    expect(s().trace).toEqual([]);
    expect(s().selectedTrace).toBeNull();
  });
});

describe("topologyStore lab slice", () => {
  it("loadLab stores the doc and refreshLab returns per-objective results", async () => {
    const store = hostBackedStore();
    const s = () => store.getState();
    const doc = pcPairDoc([
      objective("ok", {
        type: "config-match",
        device: "PC-A",
        path: "ip",
        op: "eq",
        value: "10.0.0.1",
      }),
      objective("no", {
        type: "config-match",
        device: "PC-A",
        path: "ip",
        op: "eq",
        value: "10.9.9.9",
      }),
    ]);

    s().loadLab(doc);
    expect(s().labDoc).toBe(doc);

    await s().refreshLab();
    const results = s().labResults;
    expect(results.map((r) => r.id)).toEqual(["ok", "no"]);
    expect(results[0].result.pass).toBe(true);
    expect(results[1].result.pass).toBe(false);
    expect(results[1].result.detail).toContain("expected");
  });

  it("resetLab re-inits and clears results", async () => {
    const store = hostBackedStore();
    const s = () => store.getState();
    const doc = pcPairDoc([
      objective("goal", {
        type: "config-match",
        device: "PC-A",
        path: "ip",
        op: "eq",
        value: "10.0.0.9",
      }),
    ]);

    s().loadLab(doc);
    await s().refreshLab();
    expect(s().labResults[0].result.pass).toBe(false);

    // The learner reaches the goal through the ordinary CLI path.
    await s().sendCli("PC-A", "ip address 10.0.0.9 255.255.255.0");
    await s().refreshLab();
    expect(s().labResults[0].result.pass).toBe(true);

    // Reset clears the stale verdicts at once, then re-inits the world:
    // the learner's change is gone and the goal is red again.
    const done = s().resetLab();
    expect(s().labResults).toEqual([]);
    await done;

    const pc = s().snapshot!.devices.find((d) => d.id === "PC-A");
    expect((pc!.state as PcState).ip).toBe("10.0.0.1");
    expect(s().labResults[0].result.pass).toBe(false);
  });

  it("store responses re-grade a loaded lab without an explicit refresh", async () => {
    const store = hostBackedStore();
    const s = () => store.getState();
    const doc = pcPairDoc([
      objective("goal", {
        type: "config-match",
        device: "PC-A",
        path: "ip",
        op: "eq",
        value: "10.0.0.9",
      }),
    ]);

    s().loadLab(doc);
    await s().refreshLab();
    expect(s().labResults[0].result.pass).toBe(false);

    await s().sendCli("PC-A", "ip address 10.0.0.9 255.255.255.0");
    // The response's own merge schedules the re-grade; let the queue drain.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(s().labResults[0].result.pass).toBe(true);
  });

  it("log feed keeps both lab-boot and learner engine entries", async () => {
    const store = hostBackedStore();
    const s = () => store.getState();
    const doc = unroutableDoc([
      objective("ip-b", {
        type: "config-match",
        device: "PC-B",
        path: "ip",
        op: "eq",
        value: "10.0.99.2",
      }),
    ]);

    s().loadLab(doc);
    await s().refreshLab();

    // Boot's config-line ping logged "no route to" — those entries are in
    // the runner's window AND in the shared feed (never lost).
    expect(s().logs).toContain("no route to 10.0.99.2");
    const entry = "no route to 10.0.99.2";
    const labBefore = s().labLogs.filter((l) => l === entry).length;
    expect(labBefore).toBeGreaterThan(0);

    // A learner CLI provokes more engine entries, which bypass the
    // runner's window but must still reach the shared feed.
    await s().sendCli("PC-A", "ping 10.0.99.2");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(s().labLogs.filter((l) => l === entry).length).toBe(labBefore);
    expect(s().logs.filter((l) => l === entry).length).toBeGreaterThan(labBefore);
  });

  it("loadLab fences addDevice ids past the lab's own device ids", async () => {
    // A lab may carry counter-style ids (PC-1, SW-1 — e.g. exported from
    // the AUTHOR view in an earlier session). Minting must never hand
    // those ids out again: one "Add PC" would otherwise clobber the lab
    // device's map entry (cell/kind reset) and send the engine a
    // duplicate-id add-device request with no rollback.
    const { store, requests } = hostBackedStoreWithRequests();
    const s = () => store.getState();
    const doc: LabDoc = {
      schema: "netlab/1",
      meta: { title: "Counter ids" },
      topology: {
        devices: [
          { id: "PC-1", kind: "pc", cell: [1, 2] },
          { id: "SW-1", kind: "switch", cell: [3, 4] },
        ],
        links: [],
      },
      objectives: [],
    };

    s().loadLab(doc);
    await s().refreshLab();

    const pc = s().addDevice("pc");
    expect(pc).toBe("PC-2");
    const sw = s().addDevice("switch");
    expect(sw).toBe("SW-2");
    // Deterministic: the same call sequence keeps stepping.
    expect(s().addDevice("pc")).toBe("PC-3");

    // The lab's own entries are untouched.
    expect(s().devices["PC-1"]).toEqual({ id: "PC-1", kind: "pc", cell: [1, 2] });
    expect(s().devices["SW-1"]).toEqual({ id: "SW-1", kind: "switch", cell: [3, 4] });

    // No duplicate-id add-device request ever reaches the engine.
    const addIds = requests
      .filter((r) => r.type === "add-device")
      .map((r) => r.spec.id);
    expect(addIds).toEqual(["PC-2", "SW-2", "PC-3"]);
    expect(addIds).not.toContain("PC-1");
    expect(addIds).not.toContain("SW-1");
  });
});
