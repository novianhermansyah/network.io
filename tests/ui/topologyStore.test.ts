import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { PcState } from "../../src/core/devices/pc";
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
});
