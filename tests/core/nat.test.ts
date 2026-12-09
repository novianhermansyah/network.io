/**
 * NAT overload (PAT) on the firewall (P5): traffic from a marked inside
 * interface to a marked outside interface gets its TCP/UDP source
 * translated to the outside interface address with a deterministic
 * allocated port; the reverse direction is translated back through the
 * recorded entry. ICMP is routed without translation.
 *
 * Drives the public `SimHost` seam exactly as the app does.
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

function probe(
  host: SimHost,
  deviceId: string,
  proto: "tcp" | "udp",
  dst: string,
  port: number,
) {
  return ok(host.handle({ id: 0, type: "probe", deviceId, proto, dst, port })).probe!;
}

/** Mark both firewall interfaces for NAT inside/outside. */
function markNat(host: SimHost): void {
  cli(host, "FW1", "configure terminal");
  cli(host, "FW1", "interface Gi0/0");
  cli(host, "FW1", "ip nat inside");
  cli(host, "FW1", "exit");
  cli(host, "FW1", "interface Gi0/1");
  cli(host, "FW1", "ip nat outside");
  cli(host, "FW1", "end");
}

/** PC1 -- FW1 -- SRV1, addressed, with the server's HTTP service on. */
function natLab(): SimHost {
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
  cli(host, "SRV1", "service http on");
  return host;
}

describe("firewall NAT overload", () => {
  it("without NAT, the server cannot reply to the private inside address", () => {
    const host = natLab();
    // The server has NO default gateway (only its local subnet): a reply
    // addressed to the private 10.0.0.10 cannot be routed, so the probe
    // dies. This is exactly the problem NAT overload solves.
    expect(probe(host, "PC1", "tcp", "203.0.113.10", 80).success).toBe(false);
    expect(state<FirewallState>(host, "FW1").nat.translations).toEqual([]);
  });

  it("with inside/outside marked, PAT translates the source and back", () => {
    const host = natLab();
    markNat(host);

    const res = probe(host, "PC1", "tcp", "203.0.113.10", 80);
    expect(res.success).toBe(true);

    // One translation, recorded in allocation order.
    const st = state<FirewallState>(host, "FW1");
    expect(st.nat.translations).toHaveLength(1);
    const t = st.nat.translations[0];
    expect(t.proto).toBe("tcp");
    expect(t.insideIp).toBe("10.0.0.10");
    expect(t.outsideIp).toBe("203.0.113.1");
    expect(t.outsidePort).toBe(1024); // deterministic first allocation

    // A second probe uses a fresh client source port, so PAT allocates a
    // second entry: that IS overload (one IP, many flows).
    expect(probe(host, "PC1", "tcp", "203.0.113.10", 80).success).toBe(true);
    const after = state<FirewallState>(host, "FW1");
    expect(after.nat.translations).toHaveLength(2);
    expect(after.nat.translations[1].outsidePort).toBe(1025);
  });

  it("a second flow gets the next port deterministically", () => {
    const host = natLab();
    markNat(host);
    cli(host, "SRV1", "service dns on");

    probe(host, "PC1", "tcp", "203.0.113.10", 80);
    // Different dst port = different flow tuple.
    probe(host, "PC1", "udp", "203.0.113.10", 53);

    const st = state<FirewallState>(host, "FW1");
    expect(st.nat.translations).toHaveLength(2);
    const [t1, t2] = st.nat.translations;
    expect(t1.outsidePort).toBe(1024);
    expect(t2.outsidePort).toBe(1025);
    expect(t2.proto).toBe("udp");
  });

  it("show ip nat translations renders the table", () => {
    const host = natLab();
    markNat(host);
    probe(host, "PC1", "udp", "203.0.113.10", 53);

    const out = cli(host, "FW1", "show ip nat translations");
    expect(out).toContain("udp 10.0.0.10");
    expect(out).toContain("203.0.113.1");
  });

  it("marks surface in interface state", () => {
    const host = natLab();
    cli(host, "FW1", "configure terminal");
    cli(host, "FW1", "interface Gi0/0");
    cli(host, "FW1", "ip nat inside");
    cli(host, "FW1", "end");
    const st = state<FirewallState>(host, "FW1");
    const gi00 = st.interfaces.find((i) => i.port === "Gi0/0");
    expect(gi00?.nat).toBe("inside");
    expect(st.interfaces.find((i) => i.port === "Gi0/1")?.nat).toBeNull();
  });
});