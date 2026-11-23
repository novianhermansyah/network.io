import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerRequest } from "../../src/core/worker/protocol";
import type { PcState } from "../../src/core/devices/pc";

/** Build the two-PC, single-link topology used across the scenarios. */
function twoPcTopology(): WorkerRequest {
  return {
    id: 1,
    type: "init",
    topology: {
      devices: [
        { id: "pc-a", kind: "pc" },
        { id: "pc-b", kind: "pc" },
      ],
      links: [
        {
          a: { deviceId: "pc-a", port: "Eth0" },
          b: { deviceId: "pc-b", port: "Eth0" },
        },
      ],
    },
  };
}

describe("SimHost", () => {
  it("runs the full request cycle: init, cli, advance, snapshot", () => {
    const host = new SimHost();

    const init = host.handle(twoPcTopology());
    expect(init.ok).toBe(true);

    // Configure both PCs through the CLI seam.
    expect(
      host.handle({
        id: 2,
        type: "cli",
        deviceId: "pc-a",
        line: "ip address 10.0.0.1 255.255.255.0",
      }).ok,
    ).toBe(true);
    expect(
      host.handle({
        id: 3,
        type: "cli",
        deviceId: "pc-b",
        line: "ip address 10.0.0.2 255.255.255.0",
      }).ok,
    ).toBe(true);

    // Ping B from A. The ping command advances virtual time internally, so
    // this exercises the CliEngine.attachAdvance wiring end to end.
    const ping = host.handle({
      id: 4,
      type: "cli",
      deviceId: "pc-a",
      line: "ping 10.0.0.2",
    });
    expect(ping.ok).toBe(true);
    if (ping.ok) {
      expect(ping.cliOutput).toContain("!!!!!");
      expect(ping.prompt).toBe("pc-a>");
    }

    // The snapshot mirrors each device's configured IP.
    const snap = host.handle({ id: 5, type: "snapshot" });
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      const a = snap.snapshot.devices.find((d) => d.id === "pc-a");
      const b = snap.snapshot.devices.find((d) => d.id === "pc-b");
      expect((a?.state as PcState).ip).toBe("10.0.0.1");
      expect((b?.state as PcState).ip).toBe("10.0.0.2");
      expect(snap.snapshot.now).toBeGreaterThanOrEqual(0);
    }
  });

  it("returns ok:false (not throw) for unknown device and bad requests", () => {
    const host = new SimHost();
    expect(
      host.handle({
        id: 1,
        type: "init",
        topology: { devices: [{ id: "pc-a", kind: "pc" }], links: [] },
      }).ok,
    ).toBe(true);

    // Unknown device on a cli request.
    const unknownDevice = host.handle({
      id: 2,
      type: "cli",
      deviceId: "ghost",
      line: "show ip",
    });
    expect(unknownDevice.ok).toBe(false);
    if (!unknownDevice.ok) expect(unknownDevice.error).toBeTruthy();

    // remove-link targeting a port with no link.
    const noLink = host.handle({
      id: 3,
      type: "remove-link",
      a: { deviceId: "pc-a", port: "Eth0" },
    });
    expect(noLink.ok).toBe(false);

    // add-link to an unknown far device.
    const badLink = host.handle({
      id: 4,
      type: "add-link",
      spec: {
        a: { deviceId: "pc-a", port: "Eth0" },
        b: { deviceId: "ghost", port: "Eth0" },
      },
    });
    expect(badLink.ok).toBe(false);

    // Duplicate device id collides in the engine and must surface as ok:false.
    const dup = host.handle({
      id: 5,
      type: "add-device",
      spec: { id: "pc-a", kind: "pc" },
    });
    expect(dup.ok).toBe(false);
  });

  it("remove-link kills connectivity", () => {
    const host = new SimHost();
    expect(host.handle(twoPcTopology()).ok).toBe(true);
    host.handle({
      id: 2,
      type: "cli",
      deviceId: "pc-a",
      line: "ip address 10.0.0.1 255.255.255.0",
    });
    host.handle({
      id: 3,
      type: "cli",
      deviceId: "pc-b",
      line: "ip address 10.0.0.2 255.255.255.0",
    });

    // Sever the link between the two PCs.
    const rm = host.handle({
      id: 4,
      type: "remove-link",
      a: { deviceId: "pc-a", port: "Eth0" },
    });
    expect(rm.ok).toBe(true);

    // A ping can no longer reach the peer.
    const ping = host.handle({
      id: 5,
      type: "cli",
      deviceId: "pc-a",
      line: "ping 10.0.0.2",
    });
    expect(ping.ok).toBe(true);
    if (ping.ok) {
      expect(ping.cliOutput).not.toContain("!!!!!");
      expect(ping.cliOutput).toContain("0 percent");
    }

    // The severed port reports no peer in the snapshot.
    const snap = host.handle({ id: 6, type: "snapshot" });
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      const a = snap.snapshot.devices.find((d) => d.id === "pc-a");
      const eth0 = a?.ports.find((p) => p.id === "Eth0");
      expect(eth0?.peer).toBeNull();
      expect(eth0?.up).toBe(false);
    }
  });

  it("remove-device drops the device and frees its peer port", () => {
    const host = new SimHost();
    expect(host.handle(twoPcTopology()).ok).toBe(true);

    // Remove pc-b (the far end of the a<->b link).
    const rm = host.handle({ id: 2, type: "remove-device", deviceId: "pc-b" });
    expect(rm.ok).toBe(true);

    const snap = host.handle({ id: 3, type: "snapshot" });
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      // The removed device no longer appears.
      expect(snap.snapshot.devices.map((d) => d.id)).toEqual(["pc-a"]);
      // The surviving peer port reports no link (no dangling endpoint).
      const a = snap.snapshot.devices.find((d) => d.id === "pc-a");
      const eth0 = a?.ports.find((p) => p.id === "Eth0");
      expect(eth0?.peer).toBeNull();
      expect(eth0?.up).toBe(false);
    }
  });

  it("remove-device on a nonexistent device returns ok:false", () => {
    const host = new SimHost();
    expect(host.handle(twoPcTopology()).ok).toBe(true);
    const rm = host.handle({ id: 2, type: "remove-device", deviceId: "ghost" });
    expect(rm.ok).toBe(false);
    if (!rm.ok) expect(rm.error).toContain("ghost");
  });

  it("a typo'd ip route never throws into the worker and leaves the router configurable", () => {
    const host = new SimHost();
    expect(
      host.handle({
        id: 1,
        type: "init",
        topology: { devices: [{ id: "R1", kind: "router" }], links: [] },
      }).ok,
    ).toBe(true);

    // Walk into config mode first — `ip route` only exists there.
    host.handle({ id: 2, type: "cli", deviceId: "R1", line: "enable" });
    host.handle({
      id: 3,
      type: "cli",
      deviceId: "R1",
      line: "configure terminal",
    });

    // Typo'd static route (prefix missing /24), issued in config mode — the
    // real repro. Before the fix this threw 'bad prefix' out of the worker
    // as ok:false and poisoned the device; now it is a clean ok:true CLI
    // error and nothing is stored.
    const bad = host.handle({
      id: 4,
      type: "cli",
      deviceId: "R1",
      line: "ip route 10.0.1.0 10.0.0.2",
    });
    expect(bad.ok).toBe(true);
    if (bad.ok) {
      expect(bad.cliOutput).toBe("% Invalid input detected at '^' marker.");
    }

    // The very next valid config command succeeds (empty output), proving
    // the router was not bricked by a stale poisoned record.
    host.handle({ id: 5, type: "cli", deviceId: "R1", line: "interface Gi0/0" });
    const good = host.handle({
      id: 6,
      type: "cli",
      deviceId: "R1",
      line: "ip address 10.0.0.1 255.255.255.0",
    });
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.cliOutput).toBe("");
  });
});
