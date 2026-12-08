/**
 * OSPF single-area (P3): two routers sharing a link exchange hellos, form
 * an adjacency, and each installs an O route for the other's networks.
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import type { RouterState } from "../../src/core/devices/router";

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

function routerState(host: SimHost, id: string): RouterState {
  const snap = ok(host.handle({ id: 0, type: "snapshot" })).snapshot;
  return snap.devices.find((d) => d.id === id)!.state as RouterState;
}

/**
 * R1 (10.0.1.1/24, 10.0.12.1/24) — R2 (10.0.12.2/24, 10.0.2.1/24),
 * with OSPF area 0 on the shared link and each LAN.
 */
function twoRouters(): SimHost {
  const host = new SimHost();
  ok(
    host.handle({
      id: 0,
      type: "init",
      topology: {
        devices: [
          { id: "R1", kind: "router" },
          { id: "R2", kind: "router" },
        ],
        links: [{ a: { deviceId: "R1", port: "Gi0/1" }, b: { deviceId: "R2", port: "Gi0/0" } }],
      },
    }),
  );
  for (const [dev, commands] of [
    [
      "R1",
      [
        "enable",
        "configure terminal",
        "interface Gi0/0",
        "ip address 10.0.1.1 255.255.255.0",
        "exit",
        "interface Gi0/1",
        "ip address 10.0.12.1 255.255.255.0",
        "exit",
        "router ospf 1",
        "network 10.0.1.0/24 area 0",
        "network 10.0.12.0/24 area 0",
        "end",
      ],
    ],
    [
      "R2",
      [
        "enable",
        "configure terminal",
        "interface Gi0/0",
        "ip address 10.0.12.2 255.255.255.0",
        "exit",
        "interface Gi0/1",
        "ip address 10.0.2.1 255.255.255.0",
        "exit",
        "router ospf 1",
        "network 10.0.12.0/24 area 0",
        "network 10.0.2.0/24 area 0",
        "end",
      ],
    ],
  ] as const) {
    for (const line of commands) cli(host, dev, line);
  }
  advance(host, 2000);
  return host;
}

describe("OSPF", () => {
  it("two routers form an adjacency", () => {
    const host = twoRouters();
    expect(routerState(host, "R1").ospf.neighbors).toEqual([
      expect.objectContaining({ state: "full", address: "10.0.12.2" }),
    ]);
    expect(routerState(host, "R2").ospf.neighbors).toEqual([
      expect.objectContaining({ state: "full", address: "10.0.12.1" }),
    ]);
  });

  it("each router learns the other's remote LAN as an O route", () => {
    const host = twoRouters();
    const r1 = routerState(host, "R1");
    expect(r1.routes).toContainEqual({
      prefix: "10.0.2.0/24",
      via: "via 10.0.12.2",
    });
    const r2 = routerState(host, "R2");
    expect(r2.routes).toContainEqual({
      prefix: "10.0.1.0/24",
      via: "via 10.0.12.1",
    });
  });

  it("show ip route marks learned routes with O", () => {
    const host = twoRouters();
    const out = cli(host, "R1", "show ip route");
    expect(out).toMatch(/O .*10\.0\.2\.0\/24/);
  });

  it("show ip ospf neighbor lists the peer as FULL", () => {
    const host = twoRouters();
    const out = cli(host, "R1", "show ip ospf neighbor");
    expect(out).toContain("10.0.12.2");
    expect(out).toContain("FULL");
  });

  it("no adjacency without a shared OSPF-enabled link", () => {
    const host = new SimHost();
    ok(
      host.handle({
        id: 0,
        type: "init",
        topology: {
          devices: [
            { id: "R1", kind: "router" },
            { id: "R2", kind: "router" },
          ],
          links: [{ a: { deviceId: "R1", port: "Gi0/1" }, b: { deviceId: "R2", port: "Gi0/0" } }],
        },
      }),
    );
    for (const [dev, cmds] of [
      [
        "R1",
        [
          "enable",
          "configure terminal",
          "interface Gi0/1",
          "ip address 10.0.12.1 255.255.255.0",
          "exit",
          "router ospf 1",
          "network 10.0.1.0/24 area 0",
          "end",
        ],
      ],
      [
        "R2",
        [
          "enable",
          "configure terminal",
          "interface Gi0/0",
          "ip address 10.0.12.2 255.255.255.0",
          "exit",
          "router ospf 1",
          "network 10.0.12.0/24 area 0",
          "end",
        ],
      ],
    ] as const) {
      for (const line of cmds) cli(host, dev, line);
    }
    advance(host, 2000);
    // R1's OSPF-enabled network (10.0.1.0/24) does not include the shared
    // link, so the routers never become neighbors.
    expect(routerState(host, "R1").ospf.neighbors).toEqual([]);
  });
});