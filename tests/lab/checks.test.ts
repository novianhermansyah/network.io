import { describe, expect, it } from "vitest";
import type { SimSnapshot } from "../../src/core/snapshot";
import { deriveMac } from "../../src/core/types";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import { evaluateCheck, evaluateLab } from "../../src/lab/checks";
import { evalPath } from "../../src/lab/paths";
import type { LabCheck, LabObjective } from "../../src/lab/schema";

type CheckOp = Exclude<LabCheck, { type: "connectivity" }>["op"];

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

/** A wired PC pair, both addressed: PC-A 10.0.0.1 <-> PC-B 10.0.0.2. */
function wiredPcPair(): SimHost {
  const host = new SimHost();
  ok(host.handle({
    id: 1,
    type: "init",
    topology: {
      devices: [
        { id: "PC-A", kind: "pc" },
        { id: "PC-B", kind: "pc" },
      ],
      links: [
        { a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "PC-B", port: "Eth0" } },
      ],
    },
  }));
  cli(host, "PC-A", "ip address 10.0.0.1 255.255.255.0");
  cli(host, "PC-B", "ip address 10.0.0.2 255.255.255.0");
  return host;
}

/**
 * PC-A — SW1 — R1 — PC-B, everything configured through the CLI:
 * SW1 Gi0/1 = access VLAN 10, Gi0/2 = trunk [10,20], Gi0/3 = trunk ALL;
 * R1 Gi0/0.10 = 10.0.10.1/24 (encap 10) plus static route 10.0.99.0/24
 * via 10.0.10.2; PC-A = 10.0.10.10 gw 10.0.10.1. PC-B stays UNCONFIGURED
 * on purpose (the no-ip connectivity case).
 */
function configuredWorld(): SimHost {
  const host = new SimHost();
  ok(host.handle({
    id: 1,
    type: "init",
    topology: {
      devices: [
        { id: "PC-A", kind: "pc" },
        { id: "SW1", kind: "switch" },
        { id: "R1", kind: "router" },
        { id: "PC-B", kind: "pc" },
      ],
      links: [
        { a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "SW1", port: "Gi0/1" } },
        { a: { deviceId: "SW1", port: "Gi0/2" }, b: { deviceId: "R1", port: "Gi0/0" } },
        { a: { deviceId: "R1", port: "Gi0/1" }, b: { deviceId: "PC-B", port: "Eth0" } },
      ],
    },
  }));
  cli(host, "PC-A", "ip address 10.0.10.10 255.255.255.0");
  cli(host, "PC-A", "ip default-gateway 10.0.10.1");
  for (const line of [
    "enable",
    "configure terminal",
    "interface Gi0/1",
    "switchport mode access",
    "switchport access vlan 10",
    "exit",
    "interface Gi0/2",
    "switchport mode trunk",
    "switchport trunk allowed vlan 10,20",
    "exit",
    "interface Gi0/3",
    "switchport mode trunk",
    "switchport trunk allowed vlan all",
    "end",
  ]) cli(host, "SW1", line);
  for (const line of [
    "enable",
    "configure terminal",
    "interface Gi0/0.10",
    "encapsulation dot1Q 10",
    "ip address 10.0.10.1 255.255.255.0",
    "exit",
    "ip route 10.0.99.0/24 10.0.10.2",
    "end",
  ]) cli(host, "R1", line);
  return host;
}

/** Build a `state` check (the engine treats `config-match` identically). */
function state(device: string, path: string, op: CheckOp, value?: unknown): LabCheck {
  return { type: "state", device, path, op, value };
}

/** Build a minimal objective around one check. */
function objective(id: string, check: LabCheck): LabObjective {
  return { id, title: `Objective ${id}`, text: `Do thing ${id}.`, check };
}

describe("evalPath", () => {
  it("evalPath resolves the pinned bracket and dot grammar", () => {
    const sw = {
      kind: "switch",
      hostname: "SW1",
      macTable: [{ mac: "02:aa", port: "Gi0/1", vlan: 10, expiresAt: 400000 }],
      interfaces: [
        { port: "Gi0/1", mode: "access", accessVlan: 10, allowedVlans: [1] },
        { port: "Gi0/2", mode: "trunk", accessVlan: 1, allowedVlans: [10, 20] },
        { port: "Gi0/3", mode: "trunk", accessVlan: 1, allowedVlans: null },
      ],
    };
    const r1 = {
      kind: "router",
      hostname: "R1",
      interfaces: [
        { port: "Gi0/0", ip: null, mask: null, up: true, encapVlan: null },
        { port: "Gi0/0.10", ip: "10.0.10.1", mask: "255.255.255.0", up: true, encapVlan: 10 },
        { port: "Gi0/0.20", ip: null, mask: null, up: false, encapVlan: 20 },
      ],
      routes: [{ prefix: "10.0.10.0/24", via: "directly connected, Gi0/0.10" }],
    };
    const pc = {
      kind: "pc",
      ip: "10.0.0.1",
      mask: "255.255.255.0",
      gateway: "10.0.0.254",
      arp: [{ ip: "10.0.0.2", mac: "02:bb" }],
    };

    // Flat leaves.
    expect(evalPath(pc, "ip")).toEqual({ found: true, value: "10.0.0.1" });
    expect(evalPath(pc, "mask")).toEqual({ found: true, value: "255.255.255.0" });
    expect(evalPath(pc, "gateway")).toEqual({ found: true, value: "10.0.0.254" });
    expect(evalPath(sw, "hostname")).toEqual({ found: true, value: "SW1" });

    // Whole arrays come back whole (for `contains`).
    expect(evalPath(pc, "arp")).toEqual({ found: true, value: [{ ip: "10.0.0.2", mac: "02:bb" }] });
    expect(evalPath(sw, "macTable")).toEqual({ found: true, value: sw.macTable });
    expect(evalPath(r1, "routes")).toEqual({ found: true, value: r1.routes });

    // Bracket keys address `interfaces[]` entries by their `port` field.
    expect(evalPath(sw, "interfaces[Gi0/1].mode")).toEqual({ found: true, value: "access" });
    expect(evalPath(sw, "interfaces[Gi0/1].accessVlan")).toEqual({ found: true, value: 10 });
    expect(evalPath(sw, "interfaces[Gi0/2].allowedVlans")).toEqual({ found: true, value: [10, 20] });
    expect(evalPath(r1, "interfaces[Gi0/0.10].ip")).toEqual({ found: true, value: "10.0.10.1" });
    expect(evalPath(r1, "interfaces[Gi0/0.10].encapVlan")).toEqual({ found: true, value: 10 });
    expect(evalPath(r1, "interfaces[Gi0/0.20].up")).toEqual({ found: true, value: false });

    // A null leaf is FOUND — null is a real value (allowedVlans null = ALL).
    expect(evalPath(sw, "interfaces[Gi0/3].allowedVlans")).toEqual({ found: true, value: null });

    // The bracket leaf alone resolves to the whole entry.
    expect(evalPath(r1, "interfaces[Gi0/0.10]")).toEqual({ found: true, value: r1.interfaces[1] });

    // Unknown and malformed paths: found false, never throw.
    for (const path of [
      "interfaces[Gi0/9].mode",
      "ip",
      "hostname.nested",
      "hostname[x]",
      "",
      ".",
      "a..b",
      "interfaces[",
      "interfaces[]",
      "[Gi0/1]",
      "interfaces[Gi0/1]x",
      "interfaces[Gi0/1].",
    ]) {
      expect(evalPath(sw, path)).toEqual({ found: false, value: undefined });
    }
  });
});

describe("evaluateCheck", () => {
  it("config-match and state predicates evaluate over getState()", () => {
    const host = configuredWorld();

    // The pinned example: a switch port's access VLAN. `config-match` and
    // `state` evaluate IDENTICALLY over getState().
    const accessVlanCheck = {
      type: "config-match" as const,
      device: "SW1",
      path: "interfaces[Gi0/1].accessVlan",
      op: "eq" as const,
      value: 10,
    };
    const accessVlan: LabCheck = accessVlanCheck;
    expect(evaluateCheck(host, accessVlan)).toEqual({
      pass: true,
      detail: "path 'interfaces[Gi0/1].accessVlan': ok",
    });
    const asState: LabCheck = { ...accessVlanCheck, type: "state" };
    expect(evaluateCheck(host, asState)).toEqual(evaluateCheck(host, accessVlan));

    // config-match over switch and router configuration fields.
    expect(evaluateCheck(host, { type: "config-match", device: "SW1", path: "interfaces[Gi0/1].mode", op: "eq", value: "access" }).pass).toBe(true);
    expect(evaluateCheck(host, { type: "config-match", device: "SW1", path: "hostname", op: "eq", value: "SW1" }).pass).toBe(true);
    expect(evaluateCheck(host, { type: "config-match", device: "R1", path: "interfaces[Gi0/0.10].ip", op: "eq", value: "10.0.10.1" }).pass).toBe(true);
    expect(evaluateCheck(host, { type: "config-match", device: "R1", path: "interfaces[Gi0/0.10].encapVlan", op: "eq", value: 10 }).pass).toBe(true);

    // state over derived tables and link state.
    expect(evaluateCheck(host, state("R1", "interfaces[Gi0/0.10].up", "eq", true)).pass).toBe(true);
    expect(evaluateCheck(host, state("R1", "routes", "contains", { prefix: "10.0.99.0/24", via: "via 10.0.10.2" })).pass).toBe(true);
    expect(evaluateCheck(host, state("SW1", "macTable", "exists")).pass).toBe(true);

    // PC flat fields.
    expect(evaluateCheck(host, { type: "config-match", device: "PC-A", path: "ip", op: "eq", value: "10.0.10.10" }).pass).toBe(true);
    expect(evaluateCheck(host, { type: "config-match", device: "PC-A", path: "mask", op: "eq", value: "255.255.255.0" }).pass).toBe(true);
    expect(evaluateCheck(host, { type: "config-match", device: "PC-A", path: "gateway", op: "eq", value: "10.0.10.1" }).pass).toBe(true);

    // evaluateLab maps objectives to ordered, verbatim ObjectiveResults.
    const results = evaluateLab(host, [
      { id: "o1", title: "Title 1", text: "Text 1", check: accessVlan },
      { id: "o2", title: "Title 2", text: "Text 2", check: state("PC-A", "ip", "eq", "10.0.10.10") },
    ]);
    expect(results.map((r) => ({ id: r.id, title: r.title, text: r.text }))).toEqual([
      { id: "o1", title: "Title 1", text: "Text 1" },
      { id: "o2", title: "Title 2", text: "Text 2" },
    ]);
    expect(results.every((r) => r.result.pass)).toBe(true);
  });

  it("all five ops apply with pinned semantics", () => {
    const host = configuredWorld();

    // eq: deep-equal — a whole interface entry matches regardless of key
    // order (JSON.stringify-based equality would fail here).
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/1]", "eq", { accessVlan: 10, mode: "access", port: "Gi0/1", allowedVlans: [1], stpRole: "designated" })).pass).toBe(true);
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/1].accessVlan", "eq", 20))).toEqual({
      pass: false,
      detail: "path 'interfaces[Gi0/1].accessVlan': expected 20, got 10",
    });
    // eq on a null leaf: null is a value.
    expect(evaluateCheck(host, state("R1", "interfaces[Gi0/0].encapVlan", "eq", null)).pass).toBe(true);

    // contains: array-contains-value.
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/2].allowedVlans", "contains", 20)).pass).toBe(true);
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/2].allowedVlans", "contains", 30))).toEqual({
      pass: false,
      detail: "path 'interfaces[Gi0/2].allowedVlans': expected to contain 30, got [10,20]",
    });
    // contains on allowedVlans: null (= ALL) is ALWAYS true (pinned ruling).
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/3].allowedVlans", "contains", 5000)).pass).toBe(true);
    // contains: object members deep-equal (routes).
    expect(evaluateCheck(host, state("R1", "routes", "contains", { prefix: "10.0.99.0/24", via: "via 10.0.10.2" })).pass).toBe(true);
    expect(evaluateCheck(host, state("R1", "routes", "contains", { prefix: "10.0.99.0/24", via: "via 10.0.99.1" })).pass).toBe(false);
    // contains: string-contains-substring.
    expect(evaluateCheck(host, state("SW1", "hostname", "contains", "SW")).pass).toBe(true);
    expect(evaluateCheck(host, state("SW1", "hostname", "contains", "R1")).pass).toBe(false);
    // contains on a scalar leaf is not array-or-string containment.
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/1].accessVlan", "contains", 1)).pass).toBe(false);

    // matches: RegExp test on string leaves only.
    expect(evaluateCheck(host, state("R1", "interfaces[Gi0/0.10].ip", "matches", "^10\\.0\\.10\\.")).pass).toBe(true);
    expect(evaluateCheck(host, state("R1", "interfaces[Gi0/0.10].ip", "matches", "99"))).toEqual({
      pass: false,
      detail: "path 'interfaces[Gi0/0.10].ip': expected to match \"99\", got \"10.0.10.1\"",
    });
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/1].accessVlan", "matches", "10")).pass).toBe(false);
    expect(evaluateCheck(host, state("R1", "hostname", "matches", "("))).toEqual({
      pass: false,
      detail: "path 'hostname': invalid pattern \"(\"",
    });
    expect(evaluateCheck(host, state("R1", "hostname", "matches", 5)).detail).toBe("op 'matches' requires a string pattern");

    // exists: found === true, value ignored.
    expect(evaluateCheck(host, state("R1", "interfaces[Gi0/0.10]", "exists")).pass).toBe(true);
    expect(evaluateCheck(host, state("SW1", "hostname", "exists", "ignored junk")).pass).toBe(true);

    // gte: numeric >= only (no coercion).
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/1].accessVlan", "gte", 5)).pass).toBe(true);
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/1].accessVlan", "gte", 10)).pass).toBe(true);
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/1].accessVlan", "gte", 11))).toEqual({
      pass: false,
      detail: "path 'interfaces[Gi0/1].accessVlan': expected >= 11, got 10",
    });
    expect(evaluateCheck(host, state("SW1", "hostname", "gte", 5))).toEqual({
      pass: false,
      detail: "path 'hostname': expected >= 5, got \"SW1\"",
    });

    // A missing value is an authoring error on every value-taking op.
    for (const op of ["eq", "contains", "matches", "gte"] as const) {
      expect(evaluateCheck(host, state("SW1", "hostname", op)).detail).toBe(`op '${op}' requires a value`);
    }
  });

  it("unknown path yields fail with helpful detail", () => {
    const host = configuredWorld();

    // The pinned example: a bracket key that matches no interface row.
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/9].ip", "eq", "x"))).toEqual({
      pass: false,
      detail: "path 'interfaces[Gi0/9].ip' not found",
    });
    // exists fails the same way on an unknown path.
    expect(evaluateCheck(host, state("SW1", "interfaces[Gi0/9].ip", "exists"))).toEqual({
      pass: false,
      detail: "path 'interfaces[Gi0/9].ip' not found",
    });

    // A leaf the device state genuinely lacks (a switch has no `ip`).
    expect(evaluateCheck(host, state("SW1", "ip", "eq", "x")).detail).toBe("path 'ip' not found");

    // Created vs missing subinterface: Gi0/0.10 exists, Gi0/0.30 does not.
    expect(evaluateCheck(host, state("R1", "interfaces[Gi0/0.10]", "exists")).pass).toBe(true);
    expect(evaluateCheck(host, state("R1", "interfaces[Gi0/0.30]", "exists")).detail).toBe(
      "path 'interfaces[Gi0/0.30]' not found",
    );

    // Malformed paths are unknown paths (the raw path is echoed back).
    for (const path of ["", "interfaces[", "interfaces[Gi0/1]x", "a..b", "hostname.nested"]) {
      expect(evaluateCheck(host, state("SW1", path, "exists"))).toEqual({
        pass: false,
        detail: `path '${path}' not found`,
      });
    }

    // A check against a device the host does not know.
    expect(evaluateCheck(host, state("ghost", "ip", "exists"))).toEqual({
      pass: false,
      detail: "unknown device 'ghost'",
    });
  });

  it("connectivity passes on a wired pair and fails on a broken link", () => {
    const host = wiredPcPair();
    const check = { type: "connectivity" as const, from: "PC-A", to: "PC-B" };

    // Wired pair: the pinned pass condition over real cli ping output.
    const wired = evaluateCheck(host, check);
    expect(wired.pass).toBe(true);
    expect(wired.detail).toBe("ping 10.0.0.2: Success rate is 100 percent (5/5)");

    // proto 'icmp' is the only protocol and changes nothing.
    expect(evaluateCheck(host, { ...check, proto: "icmp" }).pass).toBe(true);

    // The ping's ARP learning is visible state: PC-A knows PC-B's MAC.
    expect(
      evaluateCheck(
        host,
        state("PC-A", "arp", "contains", { ip: "10.0.0.2", mac: deriveMac("PC-B", "Eth0") }),
      ).pass,
    ).toBe(true);

    // Sever the link: the same check now fails.
    ok(host.handle({ id: 9, type: "remove-link", a: { deviceId: "PC-A", port: "Eth0" } }));
    const broken = evaluateCheck(host, check);
    expect(broken.pass).toBe(false);
    expect(broken.detail).toBe("ping 10.0.0.2: Success rate is 0 percent (0/5)");
  });

  it("connectivity edges: router sources ping, non-PC targets fail v1", () => {
    // Router-as-source: `from` may be any device with a CLI (pc or router).
    const host = new SimHost();
    ok(host.handle({
      id: 1,
      type: "init",
      topology: {
        devices: [
          { id: "R1", kind: "router" },
          { id: "PC-B", kind: "pc" },
        ],
        links: [
          { a: { deviceId: "R1", port: "Gi0/0" }, b: { deviceId: "PC-B", port: "Eth0" } },
        ],
      },
    }));
    cli(host, "R1", "enable");
    cli(host, "R1", "configure terminal");
    cli(host, "R1", "interface Gi0/0");
    cli(host, "R1", "ip address 10.0.0.1 255.255.255.0");
    cli(host, "R1", "end");
    cli(host, "PC-B", "ip address 10.0.0.2 255.255.255.0");
    expect(evaluateCheck(host, { type: "connectivity", from: "R1", to: "PC-B" }).pass).toBe(true);

    // Non-PC targets fail v1 with the pinned error detail.
    const w = configuredWorld();
    expect(evaluateCheck(w, { type: "connectivity", from: "PC-A", to: "R1" })).toEqual({
      pass: false,
      detail: "connectivity target must be a PC in v1",
    });
    expect(evaluateCheck(w, { type: "connectivity", from: "PC-A", to: "SW1" })).toEqual({
      pass: false,
      detail: "connectivity target must be a PC in v1",
    });

    // A PC target with no address is a helpful fail (no ping attempted).
    expect(evaluateCheck(w, { type: "connectivity", from: "PC-A", to: "PC-B" })).toEqual({
      pass: false,
      detail: "connectivity target 'PC-B' has no ip configured",
    });

    // A switch cannot source a ping.
    expect(evaluateCheck(w, { type: "connectivity", from: "SW1", to: "PC-A" })).toEqual({
      pass: false,
      detail: "connectivity source 'SW1' must be a pc or router",
    });

    // Unknown device ids.
    expect(evaluateCheck(w, { type: "connectivity", from: "ghost", to: "PC-A" })).toEqual({
      pass: false,
      detail: "unknown device 'ghost'",
    });
  });

  it("checks_are_readonly_and_idempotent", () => {
    // Review Focus 4: evaluateLab twice -> identical verdicts AND
    // identical snapshot JSON.

    // (1) READ-ONLY, strict: config-match + state predicates are pure
    // readers — two passes over one world leave the full snapshot JSON
    // byte-identical (virtual clock included).
    const host = wiredPcPair();
    const predicates: LabObjective[] = [
      objective("p1", { type: "config-match", device: "PC-A", path: "ip", op: "eq", value: "10.0.0.1" }),
      objective("p2", state("PC-B", "mask", "eq", "255.255.255.0")),
    ];
    const before = JSON.stringify(snap(host));
    const v1 = evaluateLab(host, predicates);
    const v2 = evaluateLab(host, predicates);
    expect(v2).toEqual(v1);
    expect(JSON.stringify(snap(host))).toBe(before);

    // (2) IDEMPOTENT with the full lab (incl. the pinned connectivity
    // ping): two passes on one world yield identical verdicts and
    // byte-identical device state — the second pass changes nothing. The
    // ping's virtual-clock tick is its one residue, identical to the
    // trace a learner-typed `ping` leaves.
    const full: LabObjective[] = [
      objective("c1", { type: "connectivity", from: "PC-A", to: "PC-B" }),
      ...predicates,
    ];
    const one = wiredPcPair();
    const f1 = evaluateLab(one, full);
    const d1 = JSON.stringify(snap(one).devices);
    const f2 = evaluateLab(one, full);
    const d2 = JSON.stringify(snap(one).devices);
    expect(f2).toEqual(f1);
    expect(d2).toBe(d1);

    // (3) DETERMINISTIC (the milestone pattern): the full lab graded in
    // two identical fresh worlds yields identical verdicts AND identical
    // snapshot JSON byte-for-byte.
    const run = (): { verdicts: ReturnType<typeof evaluateLab>; json: string } => {
      const h = wiredPcPair();
      const verdicts = evaluateLab(h, full);
      return { verdicts, json: JSON.stringify(snap(h)) };
    };
    const a = run();
    const b = run();
    expect(b.verdicts).toEqual(a.verdicts);
    expect(b.json).toBe(a.json);
  });
});
