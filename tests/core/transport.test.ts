/**
 * P5 transport layer (TCP/UDP): a server's service listeners answer
 * probes; closed ports stay silent; labs can grade reachability through
 * the `connectivity` check with `proto: "tcp" | "udp"` and a port.
 *
 * Drives the public `SimHost` seam exactly as the app does.
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";
import type { ServerState } from "../../src/core/devices/server";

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

/** PC at 10.0.0.1 and server at 10.0.0.2, cabled to one switch. */
function pcServerLab(): SimHost {
  const host = new SimHost();
  ok(
    host.handle({
      id: 0,
      type: "init",
      topology: {
        devices: [
          { id: "PC-A", kind: "pc" },
          { id: "SRV", kind: "server" },
          { id: "SW1", kind: "switch" },
        ],
        links: [
          { a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "SW1", port: "Gi0/1" } },
          { a: { deviceId: "SRV", port: "Eth0" }, b: { deviceId: "SW1", port: "Gi0/2" } },
        ],
      },
    }),
  );
  cli(host, "PC-A", "ip address 10.0.0.1 255.255.255.0");
  cli(host, "SRV", "ip address 10.0.0.2 255.255.255.0");
  return host;
}

describe("transport listeners", () => {
  it("a running http service answers a TCP 80 probe; a stopped one does not", () => {
    const host = pcServerLab();
    // Service off: port 80 is closed and the probe times out.
    expect(probe(host, "PC-A", "tcp", "10.0.0.2", 80).success).toBe(false);

    cli(host, "SRV", "service http on");
    const open = probe(host, "PC-A", "tcp", "10.0.0.2", 80);
    expect(open.success).toBe(true);
    expect(open.sent).toBe(1);
    expect(open.received).toBe(1);

    // A closed port on a started service stays silent (no wildcard).
    expect(probe(host, "PC-A", "tcp", "10.0.0.2", 443).success).toBe(false);

    cli(host, "SRV", "service http off");
    expect(probe(host, "PC-A", "tcp", "10.0.0.2", 80).success).toBe(false);
  });

  it("dns listens on BOTH tcp and udp 53", () => {
    const host = pcServerLab();
    cli(host, "SRV", "service dns on");
    expect(probe(host, "PC-A", "tcp", "10.0.0.2", 53).success).toBe(true);
    expect(probe(host, "PC-A", "udp", "10.0.0.2", 53).success).toBe(true);
  });

  it("exposes listener state for labs, sorted by port", () => {
    const host = pcServerLab();
    cli(host, "SRV", "service http on");
    cli(host, "SRV", "service dns on");
    const st = state<ServerState>(host, "SRV");
    expect(st.listeners.tcp).toEqual(["53:dns", "80:http"]);
    expect(st.listeners.udp).toEqual(["53:dns"]);

    // The CLI shows them too.
    expect(cli(host, "SRV", "show listeners")).toContain("port 80");

    // Stopping a service removes only its listeners.
    cli(host, "SRV", "service http off");
    expect(state<ServerState>(host, "SRV").listeners.tcp).toEqual(["53:dns"]);
  });

  it("a UDP probe to a closed port times out without error", () => {
    const host = pcServerLab();
    const res = probe(host, "PC-A", "udp", "10.0.0.2", 7);
    expect(res.sent).toBe(1);
    expect(res.received).toBe(0);
    expect(res.success).toBe(false);
  });
});