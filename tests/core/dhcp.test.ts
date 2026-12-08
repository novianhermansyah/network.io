/**
 * DHCP (P3): a PC asks a router for an address and gets the lowest free
 * host in the pool. Deterministic, virtual-time only.
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import type { PcState } from "../../src/core/devices/pc";
import type { RouterState } from "../../src/core/devices/router";

function ok(res: WorkerResponse): Extract<WorkerResponse, { ok: true }> {
  if (!res.ok) throw new Error(res.error);
  return res;
}

function cli(host: SimHost, deviceId: string, line: string): string {
  return ok(host.handle({ id: 0, type: "cli", deviceId, line })).cliOutput ?? "";
}

/** Step the virtual clock (the app does this on its 250ms driver). */
function advance(host: SimHost, ms: number): void {
  ok(host.handle({ id: 0, type: "advance", ms }));
}

/** Run `ip address dhcp` and let the discover→offer→request→ack settle. */
function dhcp(host: SimHost, deviceId: string): void {
  cli(host, deviceId, "ip address dhcp");
  advance(host, 100);
}

function state<T>(host: SimHost, deviceId: string): T {
  const snap = ok(host.handle({ id: 0, type: "snapshot" })).snapshot;
  const dev = snap.devices.find((d) => d.id === deviceId);
  if (!dev) throw new Error(`no device ${deviceId}`);
  return dev.state as T;
}

/** PC-A—R1 with a DHCP pool on R1's LAN interface. */
function lan(): SimHost {
  const host = new SimHost();
  ok(
    host.handle({
      id: 0,
      type: "init",
      topology: {
        devices: [
          { id: "PC-A", kind: "pc" },
          { id: "R1", kind: "router" },
        ],
        links: [{ a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "R1", port: "Gi0/0" } }],
      },
    }),
  );
  cli(host, "R1", "enable");
  cli(host, "R1", "configure terminal");
  cli(host, "R1", "interface Gi0/0");
  cli(host, "R1", "ip address 10.0.1.1 255.255.255.0");
  cli(host, "R1", "exit");
  cli(host, "R1", "ip dhcp pool LAN");
  cli(host, "R1", "network 10.0.1.0 255.255.255.0");
  cli(host, "R1", "default-router 10.0.1.1");
  cli(host, "R1", "end");
  return host;
}

describe("DHCP", () => {
  it("a client gets the lowest free host in its pool", () => {
    const host = lan();
    dhcp(host, "PC-A");
    const pc = state<PcState>(host, "PC-A");
    // 10.0.1.1 is the router's own address, so the first lease is .2.
    expect(pc.ip).toBe("10.0.1.2");
    expect(pc.mask).toBe("255.255.255.0");
    expect(pc.gateway).toBe("10.0.1.1");
  });

  it("a second client gets the next free address", () => {
    const host = lan();
    ok(
      host.handle({
        id: 0,
        type: "add-device",
        spec: { id: "PC-B", kind: "pc" },
      }),
    );
    ok(
      host.handle({
        id: 0,
        type: "add-link",
        spec: { a: { deviceId: "PC-B", port: "Eth0" }, b: { deviceId: "R1", port: "Gi0/1" } },
      }),
    );
    // Put Gi0/1 in the same subnet so both clients share the pool.
    cli(host, "R1", "configure terminal");
    cli(host, "R1", "interface Gi0/1");
    cli(host, "R1", "ip address 10.0.1.2 255.255.255.0");
    cli(host, "R1", "end");
    // The server excludes every router interface address, so the two clients
    // get .3 and .4 in arrival order.
    dhcp(host, "PC-A");
    dhcp(host, "PC-B");
    expect(state<PcState>(host, "PC-A").ip).toBe("10.0.1.3");
    expect(state<PcState>(host, "PC-B").ip).toBe("10.0.1.4");
  });

  it("show ip reflects the leased configuration", () => {
    const host = lan();
    dhcp(host, "PC-A");
    const out = cli(host, "PC-A", "show ip");
    expect(out).toContain("10.0.1.2");
    expect(out).toContain("10.0.1.1");
  });

  it("records the lease in the router's state", () => {
    const host = lan();
    dhcp(host, "PC-A");
    const r = state<RouterState>(host, "R1");
    expect(r.dhcp.leases).toEqual([
      expect.objectContaining({ mac: expect.any(String), ip: "10.0.1.2" }),
    ]);
  });

  it("stays unaddressed when no server answers", () => {
    const host = new SimHost();
    ok(
      host.handle({
        id: 0,
        type: "init",
        topology: {
          devices: [{ id: "PC-A", kind: "pc" }],
          links: [],
        },
      }),
    );
    dhcp(host, "PC-A");
    expect(state<PcState>(host, "PC-A").ip).toBeNull();
  });
});
