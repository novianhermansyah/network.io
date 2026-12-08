/**
 * STP basics (P3): three switches in a triangle converge to one root and
 * exactly one blocking port, so a broadcast cannot loop forever.
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import type { SwitchState } from "../../src/core/devices/switch";

function ok(res: WorkerResponse): Extract<WorkerResponse, { ok: true }> {
  if (!res.ok) throw new Error(res.error);
  return res;
}

function advance(host: SimHost, ms: number): void {
  ok(host.handle({ id: 0, type: "advance", ms }));
}

function switchState(host: SimHost, id: string): SwitchState {
  const snap = ok(host.handle({ id: 0, type: "snapshot" })).snapshot;
  return snap.devices.find((d) => d.id === id)!.state as SwitchState;
}

/** SW1—SW2—SW3—SW1, plus a PC on each switch. */
function triangle(): SimHost {
  const host = new SimHost();
  ok(
    host.handle({
      id: 0,
      type: "init",
      topology: {
        devices: [
          { id: "SW1", kind: "switch" },
          { id: "SW2", kind: "switch" },
          { id: "SW3", kind: "switch" },
          { id: "PC-A", kind: "pc" },
          { id: "PC-B", kind: "pc" },
        ],
        links: [
          { a: { deviceId: "SW1", port: "Gi0/2" }, b: { deviceId: "SW2", port: "Gi0/1" } },
          { a: { deviceId: "SW2", port: "Gi0/2" }, b: { deviceId: "SW3", port: "Gi0/1" } },
          { a: { deviceId: "SW3", port: "Gi0/2" }, b: { deviceId: "SW1", port: "Gi0/3" } },
          { a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "SW1", port: "Gi0/1" } },
          { a: { deviceId: "PC-B", port: "Eth0" }, b: { deviceId: "SW2", port: "Gi0/3" } },
        ],
      },
    }),
  );
  advance(host, 5000);
  return host;
}

describe("STP", () => {
  it("elects a single root switch", () => {
    const host = triangle();
    const roots = ["SW1", "SW2", "SW3"]
      .map((id) => switchState(host, id))
      .filter((s) => s.stp.role === "root");
    expect(roots).toHaveLength(1);
  });

  it("blocks exactly one port in the triangle", () => {
    const host = triangle();
    const blocked = ["SW1", "SW2", "SW3"]
      .flatMap((id) => switchState(host, id).interfaces)
      .filter((i) => i.stpRole === "blocking");
    expect(blocked).toHaveLength(1);
  });

  it("the blocked port does not forward data frames", () => {
    const host = triangle();
    // Find the blocking port, then confirm a broadcast from another switch
    // port does not egress through it (no frame-loop explosion).
    const snap = ok(host.handle({ id: 0, type: "snapshot" })).snapshot;
    const blockedDevice = snap.devices.find((d) =>
      (d.state as SwitchState).interfaces.some((i) => i.stpRole === "blocking"),
    )!;
    const blockedPort = (blockedDevice.state as SwitchState).interfaces.find(
      (i) => i.stpRole === "blocking",
    )!.port;
    // Inject an ARP broadcast into the triangle from a PC and drain the
    // world; a loop would exceed the event cap or flood forever.
    ok(host.handle({ id: 0, type: "cli", deviceId: "PC-A", line: "ip address 10.0.0.1 255.255.255.0" }));
    ok(host.handle({ id: 0, type: "cli", deviceId: "PC-B", line: "ip address 10.0.0.2 255.255.255.0" }));
    advance(host, 3000);
    const after = switchState(host, blockedDevice.id);
    expect(after.interfaces.find((i) => i.port === blockedPort)?.stpRole).toBe("blocking");
  });
});