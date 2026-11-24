import { describe, expect, it } from "vitest";
import type { SimSnapshot } from "../../src/core/snapshot";
import { SimHost } from "../../src/core/worker/host";
import type { WorkerRequest, WorkerResponse } from "../../src/core/worker/protocol";

/** The ok variant of a response; throws with the host error otherwise. */
function ok(res: WorkerResponse): Extract<WorkerResponse, { ok: true }> {
  if (!res.ok) throw new Error(`request ${res.id} failed: ${res.error}`);
  return res;
}

/**
 * The exact inter-VLAN milestone request sequence, in order. Both tests
 * drive their `SimHost` instances with this same array, so the determinism
 * test replays byte-identical inputs.
 *
 * Topology: PC-A — SW1 — R1 — SW2 — PC-B.
 *   SW1 Gi0/1 (to PC-A) = access VLAN 10; Gi0/2 (to R1) = trunk allowed
 *   [10,20]. SW2 Gi0/1 (to PC-B) = access VLAN 20; Gi0/2 (to R1) = trunk
 *   allowed [10,20]. R1 Gi0/0 (to SW1) hosts Gi0/0.10 = 10.0.10.1/24
 *   (encap 10); R1 Gi0/1 (to SW2) hosts Gi0/1.20 = 10.0.20.1/24 (encap 20).
 *   PC-A = 10.0.10.10 gw 10.0.10.1; PC-B = 10.0.20.10 gw 10.0.20.1.
 *
 * Every configuration line goes through `SimHost` `cli` requests (the
 * full mode ladder on SW1/SW2/R1; `ip address` / `ip default-gateway` on
 * the PCs); only topology construction uses `init`.
 */
function milestoneRequests(): WorkerRequest[] {
  return [
    {
      id: 1,
      type: "init",
      topology: {
        devices: [
          { id: "PC-A", kind: "pc" },
          { id: "SW1", kind: "switch" },
          { id: "R1", kind: "router" },
          { id: "SW2", kind: "switch" },
          { id: "PC-B", kind: "pc" },
        ],
        links: [
          { a: { deviceId: "PC-A", port: "Eth0" }, b: { deviceId: "SW1", port: "Gi0/1" } },
          { a: { deviceId: "SW1", port: "Gi0/2" }, b: { deviceId: "R1", port: "Gi0/0" } },
          { a: { deviceId: "R1", port: "Gi0/1" }, b: { deviceId: "SW2", port: "Gi0/2" } },
          { a: { deviceId: "SW2", port: "Gi0/1" }, b: { deviceId: "PC-B", port: "Eth0" } },
        ],
      },
    },
    // Host addressing (PC CLI, user mode).
    { id: 2, type: "cli", deviceId: "PC-A", line: "ip address 10.0.10.10 255.255.255.0" },
    { id: 3, type: "cli", deviceId: "PC-A", line: "ip default-gateway 10.0.10.1" },
    { id: 4, type: "cli", deviceId: "PC-B", line: "ip address 10.0.20.10 255.255.255.0" },
    { id: 5, type: "cli", deviceId: "PC-B", line: "ip default-gateway 10.0.20.1" },
    // SW1: full mode ladder — enable -> configure terminal -> ports -> end.
    // Gi0/1 to PC-A is access VLAN 10; Gi0/2 to R1 is the VLAN 10,20 trunk.
    { id: 6, type: "cli", deviceId: "SW1", line: "enable" },
    { id: 7, type: "cli", deviceId: "SW1", line: "configure terminal" },
    { id: 8, type: "cli", deviceId: "SW1", line: "interface Gi0/1" },
    { id: 9, type: "cli", deviceId: "SW1", line: "switchport mode access" },
    { id: 10, type: "cli", deviceId: "SW1", line: "switchport access vlan 10" },
    { id: 11, type: "cli", deviceId: "SW1", line: "exit" },
    { id: 12, type: "cli", deviceId: "SW1", line: "interface Gi0/2" },
    { id: 13, type: "cli", deviceId: "SW1", line: "switchport mode trunk" },
    { id: 14, type: "cli", deviceId: "SW1", line: "switchport trunk allowed vlan 10,20" },
    { id: 15, type: "cli", deviceId: "SW1", line: "end" },
    // SW2: same ladder. Gi0/1 to PC-B is access VLAN 20; Gi0/2 to R1 is
    // the VLAN 10,20 trunk (both VLANs allowed so return traffic flows).
    { id: 16, type: "cli", deviceId: "SW2", line: "enable" },
    { id: 17, type: "cli", deviceId: "SW2", line: "configure terminal" },
    { id: 18, type: "cli", deviceId: "SW2", line: "interface Gi0/1" },
    { id: 19, type: "cli", deviceId: "SW2", line: "switchport mode access" },
    { id: 20, type: "cli", deviceId: "SW2", line: "switchport access vlan 20" },
    { id: 21, type: "cli", deviceId: "SW2", line: "exit" },
    { id: 22, type: "cli", deviceId: "SW2", line: "interface Gi0/2" },
    { id: 23, type: "cli", deviceId: "SW2", line: "switchport mode trunk" },
    { id: 24, type: "cli", deviceId: "SW2", line: "switchport trunk allowed vlan 10,20" },
    { id: 25, type: "cli", deviceId: "SW2", line: "end" },
    // R1: one dot1Q subinterface per physical trunk port — Gi0/0.10 (VLAN
    // 10) toward SW1, Gi0/1.20 (VLAN 20) toward SW2.
    { id: 26, type: "cli", deviceId: "R1", line: "enable" },
    { id: 27, type: "cli", deviceId: "R1", line: "configure terminal" },
    { id: 28, type: "cli", deviceId: "R1", line: "interface Gi0/0.10" },
    { id: 29, type: "cli", deviceId: "R1", line: "encapsulation dot1Q 10" },
    { id: 30, type: "cli", deviceId: "R1", line: "ip address 10.0.10.1 255.255.255.0" },
    { id: 31, type: "cli", deviceId: "R1", line: "exit" },
    { id: 32, type: "cli", deviceId: "R1", line: "interface Gi0/1.20" },
    { id: 33, type: "cli", deviceId: "R1", line: "encapsulation dot1Q 20" },
    { id: 34, type: "cli", deviceId: "R1", line: "ip address 10.0.20.1 255.255.255.0" },
    { id: 35, type: "cli", deviceId: "R1", line: "end" },
    // The milestone ping: PC-A over VLAN 10 to R1, inter-VLAN routing,
    // VLAN 20 to PC-B.
    { id: 36, type: "cli", deviceId: "PC-A", line: "ping 10.0.20.10" },
    // Final state of the whole lab.
    { id: 37, type: "snapshot" },
  ];
}

describe("Inter-VLAN milestone", () => {
  it("accepts the success criterion: two VLANs, inter-VLAN routing, PC-A reaches PC-B", () => {
    const host = new SimHost();
    const reqs = milestoneRequests();
    const res = reqs.map((req) => host.handle(req));

    // Every request in the sequence succeeded.
    for (const r of res) ok(r);

    // Every configuration line was accepted: a rejected line would come
    // back as a pinned "% ..." error string, a config line returns "".
    for (let i = 0; i < reqs.length; i++) {
      const req = reqs[i];
      const r = ok(res[i]);
      if (req.type === "cli" && !req.line.startsWith("ping")) {
        expect(r.cliOutput).toBe("");
      }
    }

    // PC-A -> PC-B across VLANs and R1: pinned IOS-style ping output, 5/5.
    const ping = ok(
      res[reqs.findIndex((q) => q.type === "cli" && q.line === "ping 10.0.20.10")],
    );
    expect(ping.cliOutput).toBe(
      [
        "Sending 5, 100-byte ICMP Echos to 10.0.20.10, timeout is 2 seconds:",
        "!!!!!",
        "Success rate is 100 percent (5/5)",
      ].join("\n"),
    );
    expect(ping.prompt).toBe("PC-A>");
  });

  it("identical_runs_produce_identical_snapshots", () => {
    const reqs = milestoneRequests();
    const run = (): SimSnapshot => {
      const host = new SimHost();
      let final: SimSnapshot | null = null;
      for (const req of reqs) {
        const r = host.handle(req);
        expect(r.ok).toBe(true);
        if (r.ok) final = r.snapshot;
      }
      if (final === null) throw new Error("no responses");
      return final;
    };

    const a = run();
    const b = run();
    // Deep-equal, then strict text identity (also catches key order).
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
