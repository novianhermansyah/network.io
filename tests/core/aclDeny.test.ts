/**
 * TCP/UDP-aware firewall ACLs + the `connect` host command: a learner can
 * prove a deny rule works by probing a port and watching the ACL's deny
 * counter move. Covers the engine (rule matching on tcp), the CLI output,
 * and the state labs grade.
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import type { FirewallState } from "../../src/core/devices/firewall";

function ok(res: WorkerResponse): Extract<WorkerResponse, { ok: true }> {
  if (!res.ok) throw new Error(res.error);
  return res;
}

function cli(host: SimHost, deviceId: string, line: string): string {
  return ok(host.handle({ id: 0, type: "cli", deviceId, line })).cliOutput ?? "";
}

function state<T>(host: SimHost, deviceId: string): T {
  const snap = ok(host.handle({ id: 0, type: "snapshot" })).snapshot;
  const dev = snap.devices.find((d) => d.id === deviceId);
  if (!dev) throw new Error(`no device ${deviceId}`);
  return dev.state as T;
}

/** PC1 -- FW1 -- SRV1, addressed; server http on, no ACL yet. */
function guardLab(): SimHost {
  const host = new SimHost();
  ok(
    host.handle({
      id: 0,
      type: "init",
      topology: {
        devices: [
          { id: "PC1", kind: "pc" },
          { id: "FW1", kind: "firewall" },
          { id: "SRV1", kind: "server" },
        ],
        links: [
          { a: { deviceId: "PC1", port: "Eth0" }, b: { deviceId: "FW1", port: "Gi0/0" } },
          { a: { deviceId: "FW1", port: "Gi0/1" }, b: { deviceId: "SRV1", port: "Eth0" } },
        ],
      },
    }),
  );
  cli(host, "PC1", "ip address 10.0.0.10 255.255.255.0");
  cli(host, "PC1", "ip default-gateway 10.0.0.1");
  cli(host, "FW1", "enable");
  cli(host, "FW1", "configure terminal");
  cli(host, "FW1", "interface Gi0/0");
  cli(host, "FW1", "ip address 10.0.0.1 255.255.255.0");
  cli(host, "FW1", "exit");
  cli(host, "FW1", "interface Gi0/1");
  cli(host, "FW1", "ip address 203.0.113.1 255.255.255.0");
  cli(host, "FW1", "end");
  cli(host, "SRV1", "ip address 203.0.113.10 255.255.255.0");
  cli(host, "SRV1", "ip default-gateway 203.0.113.1");
  cli(host, "SRV1", "service http on");
  return host;
}

function bindGuard(host: SimHost): void {
  cli(host, "FW1", "enable");
  cli(host, "FW1", "configure terminal");
  cli(host, "FW1", "interface Gi0/0");
  cli(host, "FW1", "ip access-group GUARD in");
  cli(host, "FW1", "end");
}

describe("tcp/udp ACL rules and connect", () => {
  it("a deny tcp rule drops a TCP probe and counts the deny", () => {
    const host = guardLab();
    cli(host, "FW1", "enable");
    cli(host, "FW1", "configure terminal");
    cli(host, "FW1", "ip access-list extended GUARD");
    cli(host, "FW1", "deny tcp 10.0.0.0/24 any");
    bindGuard(host);

    // Learner proves it with `connect`.
    const out = cli(host, "PC1", "connect 203.0.113.10 80");
    expect(out).toContain("timed out");

    const st = state<FirewallState>(host, "FW1");
    expect(st.acls.GUARD.deny).toBeGreaterThan(0);
    expect(st.acls.GUARD.rules[0]).toEqual({
      action: "deny",
      protocol: "tcp",
      source: "10.0.0.0/24",
      destination: "any",
    });
  });

  it("a permit tcp rule lets the probe through and reports open", () => {
    const host = guardLab();
    cli(host, "FW1", "enable");
    cli(host, "FW1", "configure terminal");
    cli(host, "FW1", "ip access-list extended GUARD");
    cli(host, "FW1", "permit tcp 10.0.0.0/24 any");
    bindGuard(host);

    const out = cli(host, "PC1", "connect 203.0.113.10 80");
    expect(out).toContain("[Open]");
    const st = state<FirewallState>(host, "FW1");
    expect(st.acls.GUARD.permit).toBeGreaterThan(0);
    expect(st.acls.GUARD.deny).toBe(0);
  });

  it("protocol tcp rules do not filter udp probes (implicit deny still applies)", () => {
    const host = guardLab();
    cli(host, "FW1", "enable");
    cli(host, "FW1", "configure terminal");
    cli(host, "FW1", "ip access-list extended GUARD");
    cli(host, "FW1", "deny tcp 10.0.0.0/24 any");
    bindGuard(host);

    // UDP 53: the tcp-only deny does not match; the implicit deny at the
    // end of the list still drops the packet.
    const out = cli(host, "PC1", "connect udp 203.0.113.10 53");
    expect(out).toContain("timed out");
    expect(state<FirewallState>(host, "FW1").acls.GUARD.deny).toBeGreaterThan(0);
  });

  it("connect from a server console works too", () => {
    const host = guardLab();
    const out = cli(host, "SRV1", "connect 10.0.0.10 80");
    // Nothing listens on the PC: closed port times out.
    expect(out).toContain("timed out");
  });
});