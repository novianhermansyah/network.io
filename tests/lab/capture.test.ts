import { describe, expect, it } from "vitest";
import type { SimSnapshot } from "../../src/core/snapshot";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import { capturePredicate, suggestPaths } from "../../src/lab/capture";
import { evaluateCheck } from "../../src/lab/checks";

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

/** The `getState()` mirror of one snapshot device. */
function devState(host: SimHost, id: string): unknown {
  const device = snap(host).devices.find((d) => d.id === id);
  if (!device) throw new Error(`no device ${id}`);
  return device.state;
}

/**
 * A switch state as an author sees it: two MAC rows share one port (a
 * port is NOT a unique key for `macTable`), and Gi0/3 trunks ALL
 * (`allowedVlans: null` — null is a value).
 */
const sw = {
  kind: "switch",
  hostname: "SW1",
  macTable: [
    { mac: "02:aa", port: "Gi0/1", vlan: 10, expiresAt: 400000 },
    { mac: "02:bb", port: "Gi0/1", vlan: 10, expiresAt: 380000 },
  ],
  interfaces: [
    { port: "Gi0/1", mode: "access", accessVlan: 10, allowedVlans: [1] },
    { port: "Gi0/2", mode: "trunk", accessVlan: 1, allowedVlans: [10, 20] },
    { port: "Gi0/3", mode: "trunk", accessVlan: 1, allowedVlans: null },
  ],
};

/** SW1 (Gi0/1 = access VLAN 10) wired to R1 — the authoring sandbox. */
function authoredWorld(): SimHost {
  const host = new SimHost();
  ok(host.handle({
    id: 1,
    type: "init",
    topology: {
      devices: [
        { id: "SW1", kind: "switch" },
        { id: "R1", kind: "router" },
      ],
      links: [{ a: { deviceId: "SW1", port: "Gi0/2" }, b: { deviceId: "R1", port: "Gi0/0" } }],
    },
  }));
  for (const line of [
    "enable",
    "configure terminal",
    "interface Gi0/1",
    "switchport mode access",
    "switchport access vlan 10",
    "exit",
    "end",
  ]) cli(host, "SW1", line);
  return host;
}

describe("capturePredicate", () => {
  it("captures current value as an eq predicate", () => {
    // The pinned example: a switch port's access VLAN.
    expect(capturePredicate(sw, "interfaces[Gi0/1].accessVlan", "SW1")).toStrictEqual({
      type: "config-match",
      device: "SW1",
      path: "interfaces[Gi0/1].accessVlan",
      op: "eq",
      value: 10,
    });

    // Flat scalars and array leaves capture their current value too.
    expect(capturePredicate(sw, "hostname", "SW1")).toStrictEqual({
      type: "config-match",
      device: "SW1",
      path: "hostname",
      op: "eq",
      value: "SW1",
    });
    expect(capturePredicate(sw, "interfaces[Gi0/2].allowedVlans", "SW1")).toStrictEqual({
      type: "config-match",
      device: "SW1",
      path: "interfaces[Gi0/2].allowedVlans",
      op: "eq",
      value: [10, 20],
    });

    // null IS a value (allowedVlans null = ALL): captured as eq null.
    expect(capturePredicate(sw, "interfaces[Gi0/3].allowedVlans", "SW1")).toStrictEqual({
      type: "config-match",
      device: "SW1",
      path: "interfaces[Gi0/3].allowedVlans",
      op: "eq",
      value: null,
    });
  });

  it("captures missing leaf as an exists predicate", () => {
    // The pinned example: a bracket key that matches no interface row.
    const pred = capturePredicate(sw, "interfaces[Gi0/9].accessVlan", "SW1");
    expect(pred).toStrictEqual({
      type: "config-match",
      device: "SW1",
      path: "interfaces[Gi0/9].accessVlan",
      op: "exists",
    });
    // The exists variant carries NO value field.
    expect("value" in pred).toBe(false);

    // A field the device state genuinely lacks (a switch has no `ip`).
    expect(capturePredicate(sw, "ip", "SW1")).toStrictEqual({
      type: "config-match",
      device: "SW1",
      path: "ip",
      op: "exists",
    });

    // A malformed path is simply a missing leaf.
    expect(capturePredicate(sw, "interfaces[", "SW1")).toStrictEqual({
      type: "config-match",
      device: "SW1",
      path: "interfaces[",
      op: "exists",
    });
  });
});

describe("suggestPaths", () => {
  it("suggestPaths lists bracket-keyed interface paths", () => {
    // The pinned example: bracket keys address `interfaces[]` entries by
    // their `port` field. Arrays are leaves — `macTable` is terminal even
    // though its rows carry `port` (a port is not unique there).
    expect(suggestPaths(sw)).toEqual([
      "hostname",
      "interfaces[Gi0/1].accessVlan",
      "interfaces[Gi0/1].allowedVlans",
      "interfaces[Gi0/1].mode",
      "interfaces[Gi0/1].port",
      "interfaces[Gi0/2].accessVlan",
      "interfaces[Gi0/2].allowedVlans",
      "interfaces[Gi0/2].mode",
      "interfaces[Gi0/2].port",
      "interfaces[Gi0/3].accessVlan",
      "interfaces[Gi0/3].allowedVlans",
      "interfaces[Gi0/3].mode",
      "interfaces[Gi0/3].port",
      "kind",
      "macTable",
    ]);
    expect(suggestPaths(sw).some((p) => p.startsWith("macTable["))).toBe(false);
  });

  it("suggestPaths covers router and pc leaves", () => {
    const r1 = {
      kind: "router",
      hostname: "R1",
      interfaces: [
        { port: "Gi0/0", ip: null, mask: null, up: true, encapVlan: null },
        { port: "Gi0/0.10", ip: "10.0.10.1", mask: "255.255.255.0", up: true, encapVlan: 10 },
      ],
      routes: [{ prefix: "10.0.10.0/24", via: "directly connected, Gi0/0.10" }],
    };
    const paths = suggestPaths(r1);
    expect(paths).toContain("interfaces[Gi0/0.10].ip");
    expect(paths).toContain("interfaces[Gi0/0.10].encapVlan");
    expect(paths).toContain("interfaces[Gi0/0].up");
    expect(paths).toContain("routes"); // terminal array leaf
    expect(paths.some((p) => p.startsWith("routes["))).toBe(false);
    expect(paths).toEqual([...new Set(paths)].sort()); // sorted + unique

    const pc = { kind: "pc", ip: "10.0.0.1", mask: "255.255.255.0", gateway: null, arp: [] };
    expect(suggestPaths(pc)).toEqual(["arp", "gateway", "ip", "kind", "mask"]);
  });

  it("suggestPaths is capped at 200 sorted unique leaf paths", () => {
    const interfaces = Array.from({ length: 60 }, (_, i) => ({
      port: `Gi0/${i}`,
      mode: "access",
      accessVlan: 1,
      allowedVlans: [1],
    }));
    const big = { kind: "switch", hostname: "BIG", macTable: [], interfaces };
    const paths = suggestPaths(big);
    expect(paths).toHaveLength(200);
    expect(paths).toEqual([...new Set(paths)].sort());
    // The cap keeps the FIRST 200 leaf paths in sorted order.
    const everyLeaf = [
      "hostname",
      "kind",
      "macTable",
      ...interfaces.flatMap((e) =>
        ["accessVlan", "allowedVlans", "mode", "port"].map((f) => `interfaces[${e.port}].${f}`),
      ),
    ]
      .sort()
      .slice(0, 200);
    expect(paths).toEqual(everyLeaf);
  });

  it("capture round-trips through the check engine", () => {
    const host = authoredWorld();

    // eq: capturing the device's current answer grades as PASS on that world.
    const eq = capturePredicate(devState(host, "SW1"), "interfaces[Gi0/1].accessVlan", "SW1");
    expect(evaluateCheck(host, eq)).toEqual({
      pass: true,
      detail: "path 'interfaces[Gi0/1].accessVlan': ok",
    });

    // exists: capturing a leaf that is not there yet grades as FAIL until
    // the learner creates it — then the captured goal is met.
    const ex = capturePredicate(devState(host, "R1"), "interfaces[Gi0/0.30].ip", "R1");
    expect(ex).toStrictEqual({
      type: "config-match",
      device: "R1",
      path: "interfaces[Gi0/0.30].ip",
      op: "exists",
    });
    expect(evaluateCheck(host, ex).pass).toBe(false);
    for (const line of [
      "enable",
      "configure terminal",
      "interface Gi0/0.30",
      "encapsulation dot1Q 30",
      "end",
    ]) cli(host, "R1", line);
    expect(evaluateCheck(host, ex).pass).toBe(true);
  });
});
