/**
 * P4 new device kinds: firewall, AP, server, cloud.
 *
 * Drives the public seam (`SimHost`) exactly as the app and milestone
 * tests do — no device internals. The firewall tests are the substantive
 * ones: an ACL must actually drop transit traffic, the stateful return
 * allowance must let replies back, and ACL context must stay per-device.
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import type { ApState } from "../../src/core/devices/ap";
import type { CloudState } from "../../src/core/devices/cloud";
import type { FirewallState } from "../../src/core/devices/firewall";
import type { ServerState } from "../../src/core/devices/server";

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

function state<T>(host: SimHost, deviceId: string): T {
  const snap = ok(host.handle({ id: 0, type: "snapshot" })).snapshot;
  const dev = snap.devices.find((d) => d.id === deviceId);
  if (!dev) throw new Error(`no device ${deviceId}`);
  return dev.state as T;
}

describe("device factory + snapshot", () => {
  it("creates every new kind with its declared ports", () => {
    const host = new SimHost();
    ok(
      host.handle({
        id: 0,
        type: "init",
        topology: {
          devices: [
            { id: "FW1", kind: "firewall" },
            { id: "AP1", kind: "ap" },
            { id: "S1", kind: "server" },
            { id: "WAN1", kind: "cloud" },
          ],
          links: [],
        },
      }),
    );
    const snap = ok(host.handle({ id: 0, type: "snapshot" })).snapshot;
    const byId = new Map(snap.devices.map((d) => [d.id, d]));
    expect(byId.get("FW1")!.ports.map((p) => p.id)).toEqual([
      "Gi0/0",
      "Gi0/1",
      "Gi0/2",
      "Gi0/3",
    ]);
    expect(byId.get("AP1")!.ports.map((p) => p.id)).toEqual(["Eth0", "Radio0"]);
    expect(byId.get("S1")!.ports.map((p) => p.id)).toEqual(["Eth0"]);
    expect(byId.get("WAN1")!.ports.map((p) => p.id)).toEqual(["Wan0", "Wan1"]);
  });
});

describe("server", () => {
  it("answers ping and exposes service flags", () => {
    const host = new SimHost();
    ok(
      host.handle({
        id: 0,
        type: "init",
        topology: {
          devices: [
            { id: "PC1", kind: "pc" },
            { id: "S1", kind: "server" },
          ],
          links: [
            {
              a: { deviceId: "PC1", port: "Eth0" },
              b: { deviceId: "S1", port: "Eth0" },
            },
          ],
        },
      }),
    );
    cli(host, "PC1", "ip address 10.0.0.1 255.255.255.0");
    cli(host, "S1", "ip address 10.0.0.2 255.255.255.0");

    expect(state<ServerState>(host, "S1").services).toEqual({
      dns: false,
      http: false,
      dhcp: false,
    });

    cli(host, "S1", "service dns on");
    const after = state<ServerState>(host, "S1");
    expect(after.services.dns).toBe(true);
    expect(after.ip).toBe("10.0.0.2");

    expect(cli(host, "PC1", "ping 10.0.0.2")).toContain("100 percent");
  });

  it("rejects an unknown service name", () => {
    const host = new SimHost();
    ok(
      host.handle({
        id: 0,
        type: "init",
        topology: { devices: [{ id: "S1", kind: "server" }], links: [] },
      }),
    );
    expect(cli(host, "S1", "service ntp on")).toContain("% Invalid input");
  });
});

describe("access point", () => {
  it("only associates when the radio is on and an SSID is set", () => {
    const host = new SimHost();
    ok(
      host.handle({
        id: 0,
        type: "init",
        topology: { devices: [{ id: "AP1", kind: "ap" }], links: [] },
      }),
    );
    cli(host, "AP1", "associate aa:bb:cc:dd:ee:ff");
    expect(state<ApState>(host, "AP1").clients).toEqual([]);

    cli(host, "AP1", "ssid office");
    cli(host, "AP1", "radio on");
    cli(host, "AP1", "associate aa:bb:cc:dd:ee:ff");
    const st = state<ApState>(host, "AP1");
    expect(st.ssid).toBe("office");
    expect(st.enabled).toBe(true);
    expect(st.clients).toEqual(["aa:bb:cc:dd:ee:ff"]);
  });

  it("drops every association when the radio goes off", () => {
    const host = new SimHost();
    ok(
      host.handle({
        id: 0,
        type: "init",
        topology: { devices: [{ id: "AP1", kind: "ap" }], links: [] },
      }),
    );
    cli(host, "AP1", "ssid office");
    cli(host, "AP1", "radio on");
    cli(host, "AP1", "associate aa:bb:cc:dd:ee:ff");
    cli(host, "AP1", "radio off");
    expect(state<ApState>(host, "AP1").clients).toEqual([]);
  });
});

describe("cloud/WAN", () => {
  function wan(): SimHost {
    const host = new SimHost();
    ok(
      host.handle({
        id: 0,
        type: "init",
        topology: {
          devices: [
            { id: "PC1", kind: "pc" },
            { id: "WAN1", kind: "cloud" },
            { id: "PC2", kind: "pc" },
          ],
          links: [
            {
              a: { deviceId: "PC1", port: "Eth0" },
              b: { deviceId: "WAN1", port: "Wan0" },
            },
            {
              a: { deviceId: "WAN1", port: "Wan1" },
              b: { deviceId: "PC2", port: "Eth0" },
            },
          ],
        },
      }),
    );
    cli(host, "PC1", "ip address 10.0.0.1 255.255.255.0");
    cli(host, "PC2", "ip address 10.0.0.2 255.255.255.0");
    return host;
  }

  it("forwards between its two ports and records counters", () => {
    const host = wan();
    cli(host, "WAN1", "latency 0");
    expect(cli(host, "PC1", "ping 10.0.0.2")).toContain("100 percent");
    const st = state<CloudState>(host, "WAN1");
    expect(st.latencyMs).toBe(0);
    expect(st.forwarded).toBeGreaterThan(0);
    expect(st.dropped).toBe(0);
  });

  it("drops everything at 100% loss, deterministically", () => {
    const run = () => {
      const host = wan();
      cli(host, "WAN1", "loss 100");
      const out = cli(host, "PC1", "ping 10.0.0.2");
      return { out, st: state<CloudState>(host, "WAN1") };
    };
    const a = run();
    const b = run();
    expect(a.out).toContain("0 percent");
    expect(a.st.dropped).toBeGreaterThan(0);
    expect(a.st.dropped).toBe(b.st.dropped);
    expect(a.st.forwarded).toBe(b.st.forwarded);
  });
});

describe("firewall ACLs", () => {
  /** PC1 — FW1(Gi0/0=10.0.0.1) — FW1(Gi0/1=10.0.1.1) — PC2. */
  function topo(): SimHost {
    const host = new SimHost();
    ok(
      host.handle({
        id: 0,
        type: "init",
        topology: {
          devices: [
            { id: "PC1", kind: "pc" },
            { id: "FW1", kind: "firewall" },
            { id: "PC2", kind: "pc" },
          ],
          links: [
            {
              a: { deviceId: "PC1", port: "Eth0" },
              b: { deviceId: "FW1", port: "Gi0/0" },
            },
            {
              a: { deviceId: "FW1", port: "Gi0/1" },
              b: { deviceId: "PC2", port: "Eth0" },
            },
          ],
        },
      }),
    );
    cli(host, "PC1", "ip address 10.0.0.10 255.255.255.0");
    cli(host, "PC1", "ip default-gateway 10.0.0.1");
    cli(host, "PC2", "ip address 10.0.1.10 255.255.255.0");
    cli(host, "PC2", "ip default-gateway 10.0.1.1");
    cli(host, "FW1", "enable");
    cli(host, "FW1", "configure terminal");
    cli(host, "FW1", "interface Gi0/0");
    cli(host, "FW1", "ip address 10.0.0.1 255.255.255.0");
    cli(host, "FW1", "exit");
    cli(host, "FW1", "interface Gi0/1");
    cli(host, "FW1", "ip address 10.0.1.1 255.255.255.0");
    cli(host, "FW1", "exit");
    advance(host, 100);
    return host;
  }

  it("routes between its interfaces without any ACL", () => {
    expect(cli(topo(), "PC1", "ping 10.0.1.10")).toContain("100 percent");
  });

  it("denies transit traffic matched by an inbound ACL", () => {
    const host = topo();
    cli(host, "FW1", "ip access-list extended BLOCK");
    cli(host, "FW1", "deny icmp any any");
    cli(host, "FW1", "interface Gi0/0");
    cli(host, "FW1", "ip access-group BLOCK in");

    expect(cli(host, "PC1", "ping 10.0.1.10")).toContain("0 percent");

    const counters = state<FirewallState>(host, "FW1").aclVerdicts.find(
      (v) => v.acl === "BLOCK",
    );
    expect(counters).toBeDefined();
    expect(counters!.deny).toBeGreaterThan(0);
  });

  it("permits matched traffic and records the flow", () => {
    const host = topo();
    cli(host, "FW1", "ip access-list extended ALLOW");
    cli(host, "FW1", "permit icmp any any");
    cli(host, "FW1", "interface Gi0/0");
    cli(host, "FW1", "ip access-group ALLOW in");

    expect(cli(host, "PC1", "ping 10.0.1.10")).toContain("100 percent");
    const st = state<FirewallState>(host, "FW1");
    expect(st.flows.length).toBeGreaterThan(0);
    expect(st.aclVerdicts.find((v) => v.acl === "ALLOW")!.permit).toBeGreaterThan(0);
  });

  it("exposes ACLs and bindings in state for lab checks", () => {
    const host = topo();
    cli(host, "FW1", "ip access-list extended GUARD");
    cli(host, "FW1", "permit icmp 10.0.0.0/24 10.0.1.0/24");
    cli(host, "FW1", "interface Gi0/0");
    cli(host, "FW1", "ip access-group GUARD out");

    const st = state<FirewallState>(host, "FW1");
    expect(st.acls).toHaveLength(1);
    expect(st.acls[0].name).toBe("GUARD");
    expect(st.acls[0].rules[0]).toEqual({
      action: "permit",
      protocol: "icmp",
      source: "10.0.0.0/24",
      destination: "10.0.1.0/24",
    });
    expect(st.interfaces.find((i) => i.port === "Gi0/0")!.outAcl).toBe("GUARD");
  });

  it("refuses to bind an ACL that was never created", () => {
    const host = topo();
    cli(host, "FW1", "interface Gi0/0");
    expect(cli(host, "FW1", "ip access-group NOPE in")).toContain("% Invalid input");
  });

  it("keeps ACL context per firewall, not globally", () => {
    const host = new SimHost();
    ok(
      host.handle({
        id: 0,
        type: "init",
        topology: {
          devices: [
            { id: "FW1", kind: "firewall" },
            { id: "FW2", kind: "firewall" },
          ],
          links: [],
        },
      }),
    );
    for (const id of ["FW1", "FW2"]) {
      cli(host, id, "enable");
      cli(host, id, "configure terminal");
    }
    cli(host, "FW1", "ip access-list extended A");
    cli(host, "FW1", "permit ip any any");

    expect(
      state<FirewallState>(host, "FW1").acls.find((a) => a.name === "A")!.rules,
    ).toHaveLength(1);
    expect(
      state<FirewallState>(host, "FW2").acls.find((a) => a.name === "A"),
    ).toBeUndefined();
  });
});