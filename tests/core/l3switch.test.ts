/**
 * L3 switch with SVIs (P3): `interface Vlan10` + `ip address` gives the
 * switch a layer-3 gateway, so two VLANs route through it (no external
 * router), while L2 switching continues to work inside each VLAN.
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import type { SwitchState } from "../../src/core/devices/switch";
import type { PcState } from "../../src/core/devices/pc";

function ok(res: WorkerResponse): Extract<WorkerResponse, { ok: true }> {
  if (!res.ok) throw new Error(res.error);
  return res;
}

function cli(host: SimHost, deviceId: string, line: string): string {
  return ok(host.handle({ id: 0, type: "cli", deviceId, line })).cliOutput ?? "";
}

function advance(host: SimHost, ms: number): void {
  ok(host.handle({ id: 0, type: "advance", ms }));
}

function pcState(host: SimHost, id: string): PcState {
  const snap = ok(host.handle({ id: 0, type: "snapshot" })).snapshot;
  return snap.devices.find((d) => d.id === id)!.state as PcState;
}

/**
 * PC-A (VLAN 10) — L3SW (SVI 10 + SVI 20) — PC-B (VLAN 20).
 */
function l3Lab(): SimHost {
  const host = new SimHost();
  ok(
    host.handle({
      id: 0,
      type: "init",
      topology: {
        devices: [
          { id: "PC-A", kind: "pc" },
          { id: "SW1", kind: "switch" },
          { id: "PC-B", kind: "pc" },
        ],
        links: [
          { a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "SW1", port: "Gi0/1" } },
          { a: { deviceId: "PC-B", port: "Eth0" }, b: { deviceId: "SW1", port: "Gi0/2" } },
        ],
      },
    }),
  );
  for (const line of [
    "enable",
    "configure terminal",
    "interface Gi0/1",
    "switchport mode access",
    "switchport access vlan 10",
    "exit",
    "interface Gi0/2",
    "switchport mode access",
    "switchport access vlan 20",
    "exit",
    "interface Vlan10",
    "ip address 10.0.10.1 255.255.255.0",
    "exit",
    "interface Vlan20",
    "ip address 10.0.20.1 255.255.255.0",
    "end",
  ]) {
    cli(host, "SW1", line);
  }
  cli(host, "PC-A", "ip address 10.0.10.10 255.255.255.0");
  cli(host, "PC-A", "ip default-gateway 10.0.10.1");
  cli(host, "PC-B", "ip address 10.0.20.10 255.255.255.0");
  cli(host, "PC-B", "ip default-gateway 10.0.20.1");
  advance(host, 500);
  return host;
}

describe("L3 switch + SVI", () => {
  it("creates SVIs with addresses", () => {
    const host = l3Lab();
    const sw = (ok(host.handle({ id: 0, type: "snapshot" })).snapshot.devices.find(
      (d) => d.id === "SW1",
    )!.state as SwitchState & { svi?: { vlan: number; ip: string }[] });
    expect(sw.svi).toEqual([
      { vlan: 10, ip: "10.0.10.1", mask: "255.255.255.0" },
      { vlan: 20, ip: "10.0.20.1", mask: "255.255.255.0" },
    ]);
  });

  it("routes between the two VLANs through the SVIs", () => {
    const host = l3Lab();
    // First ping pays the ARP warm-up on both SVI hops (echoes sent while
    // the next hop resolves are dropped, like a real first ping).
    cli(host, "PC-A", "ping 10.0.20.10");
    advance(host, 1000);
    // The converged result is deterministic: every echo has its next hop.
    const out = cli(host, "PC-A", "ping 10.0.20.10");
    expect(out).toContain("Success rate is 100 percent");
  });

  it("L2 switching still works inside one VLAN", () => {
    const host = l3Lab();
    // PC-B pinged by its own SVI gateway address (same subnet, ARP path).
    const out = cli(host, "PC-B", "ping 10.0.20.1");
    expect(out).toContain("Success rate is 100 percent");
  });

  it("PCs keep their own configuration (no router needed)", () => {
    const host = l3Lab();
    expect(pcState(host, "PC-A").gateway).toBe("10.0.10.1");
    expect(pcState(host, "PC-B").gateway).toBe("10.0.20.1");
  });
});