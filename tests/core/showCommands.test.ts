/**
 * P3 show commands: `show spanning-tree`, `show ip ospf`, `show dhcp binding`
 * on their owning devices.
 */
import { describe, expect, it } from "vitest";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerResponse } from "../../src/core/worker/protocol";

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

describe("P3 show commands", () => {
  it("show spanning-tree reports the bridge and root", () => {
    const host = new SimHost();
    ok(host.handle({ id: 0, type: "init", topology: {
      devices: [{ id: "SW1", kind: "switch" }],
      links: [],
    }}));
    const out = cli(host, "SW1", "show spanning-tree");
    expect(out).toContain("Bridge ");
    expect(out).toContain("This bridge is the root");
  });

  it("show ip ospf reports the process state", () => {
    const host = new SimHost();
    ok(host.handle({ id: 0, type: "init", topology: {
      devices: [{ id: "R1", kind: "router" }],
      links: [],
    }}));
    expect(cli(host, "R1", "show ip ospf")).toContain("not enabled");
    cli(host, "R1", "enable");
    cli(host, "R1", "configure terminal");
    cli(host, "R1", "router ospf 1");
    cli(host, "R1", "network 10.0.0.0/24 area 0");
    cli(host, "R1", "end");
    const out = cli(host, "R1", "show ip ospf");
    expect(out).toContain("10.0.0.0/24");
  });

  it("show dhcp binding lists pools and leases", () => {
    const host = new SimHost();
    ok(host.handle({ id: 0, type: "init", topology: {
      devices: [{ id: "R1", kind: "router" }],
      links: [],
    }}));
    cli(host, "R1", "enable");
    cli(host, "R1", "configure terminal");
    cli(host, "R1", "ip dhcp pool LAN");
    cli(host, "R1", "network 10.0.0.0 255.255.255.0");
    cli(host, "R1", "default-router 10.0.0.1");
    cli(host, "R1", "end");
    const out = cli(host, "R1", "show dhcp binding");
    expect(out).toContain("LAN");
    expect(out).toContain("10.0.0.0/24");
  });
});
