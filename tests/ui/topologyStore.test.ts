import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { PcState } from "../../src/core/devices/pc";
import type { WorkerRequest } from "../../src/core/worker/protocol";
import type { EndpointRef } from "../../src/core/types";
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
