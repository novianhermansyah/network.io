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
 * The exact P1 milestone request sequence, in order. Both tests drive
 * their `SimHost` instances with this same array, so the determinism
 * test replays byte-identical inputs.
 *
 * Topology A: PC1—SW1—PC2 on 10.0.0.0/24.
 * Topology B: PC3—R1—R2—PC4 on 10.0.1.0/24 + 10.0.2.0/24 + 10.0.3.0/24
 *   (R1 Gi0/0=10.0.1.1, Gi0/1=10.0.2.1; R2 Gi0/0=10.0.2.2, Gi0/1=10.0.3.1;
 *   PC3=10.0.1.10 gw 10.0.1.1; PC4=10.0.3.10 gw 10.0.3.1; one static
 *   route on each router).
 *
 * Every configuration line goes through `SimHost` `cli` requests (the
 * full mode ladder on R1/R2; `ip address` / `ip default-gateway` on the
 * PCs); only topology construction uses `init`.
 */
function milestoneRequests(): WorkerRequest[] {
  return [
    {
      id: 1,
      type: "init",
      topology: {
        devices: [
          { id: "PC1", kind: "pc" },
          { id: "SW1", kind: "switch" },
          { id: "PC2", kind: "pc" },
          { id: "PC3", kind: "pc" },
          { id: "R1", kind: "router" },
          { id: "R2", kind: "router" },
          { id: "PC4", kind: "pc" },
        ],
        links: [
          { a: { deviceId: "PC1", port: "Eth0" }, b: { deviceId: "SW1", port: "Gi0/1" } },
          { a: { deviceId: "PC2", port: "Eth0" }, b: { deviceId: "SW1", port: "Gi0/2" } },
          { a: { deviceId: "PC3", port: "Eth0" }, b: { deviceId: "R1", port: "Gi0/0" } },
          { a: { deviceId: "R1", port: "Gi0/1" }, b: { deviceId: "R2", port: "Gi0/0" } },
          { a: { deviceId: "R2", port: "Gi0/1" }, b: { deviceId: "PC4", port: "Eth0" } },
        ],
      },
    },
    // Topology A addressing (PC CLI, user mode).
    { id: 2, type: "cli", deviceId: "PC1", line: "ip address 10.0.0.10 255.255.255.0" },
    { id: 3, type: "cli", deviceId: "PC2", line: "ip address 10.0.0.20 255.255.255.0" },
    // Topology B host addressing (PC CLI, user mode).
    { id: 4, type: "cli", deviceId: "PC3", line: "ip address 10.0.1.10 255.255.255.0" },
    { id: 5, type: "cli", deviceId: "PC3", line: "ip default-gateway 10.0.1.1" },
    { id: 6, type: "cli", deviceId: "PC4", line: "ip address 10.0.3.10 255.255.255.0" },
    { id: 7, type: "cli", deviceId: "PC4", line: "ip default-gateway 10.0.3.1" },
    // R1: full mode ladder — enable -> configure terminal -> interfaces
    // -> static route -> end.
    { id: 8, type: "cli", deviceId: "R1", line: "enable" },
    { id: 9, type: "cli", deviceId: "R1", line: "configure terminal" },
    { id: 10, type: "cli", deviceId: "R1", line: "interface Gi0/0" },
    { id: 11, type: "cli", deviceId: "R1", line: "ip address 10.0.1.1 255.255.255.0" },
    { id: 12, type: "cli", deviceId: "R1", line: "exit" },
    { id: 13, type: "cli", deviceId: "R1", line: "interface Gi0/1" },
    { id: 14, type: "cli", deviceId: "R1", line: "ip address 10.0.2.1 255.255.255.0" },
    { id: 15, type: "cli", deviceId: "R1", line: "exit" },
    { id: 16, type: "cli", deviceId: "R1", line: "ip route 10.0.3.0/24 10.0.2.2" },
    { id: 17, type: "cli", deviceId: "R1", line: "end" },
    // R2: same ladder with its addresses and static route.
    { id: 18, type: "cli", deviceId: "R2", line: "enable" },
    { id: 19, type: "cli", deviceId: "R2", line: "configure terminal" },
    { id: 20, type: "cli", deviceId: "R2", line: "interface Gi0/0" },
    { id: 21, type: "cli", deviceId: "R2", line: "ip address 10.0.2.2 255.255.255.0" },
    { id: 22, type: "cli", deviceId: "R2", line: "exit" },
    { id: 23, type: "cli", deviceId: "R2", line: "interface Gi0/1" },
    { id: 24, type: "cli", deviceId: "R2", line: "ip address 10.0.3.1 255.255.255.0" },
    { id: 25, type: "cli", deviceId: "R2", line: "exit" },
    { id: 26, type: "cli", deviceId: "R2", line: "ip route 10.0.1.0/24 10.0.2.1" },
    { id: 27, type: "cli", deviceId: "R2", line: "end" },
    // The milestone pings: same-subnet through the switch, routed across
    // both routers with static routes.
    { id: 28, type: "cli", deviceId: "PC1", line: "ping 10.0.0.20" },
    { id: 29, type: "cli", deviceId: "PC3", line: "ping 10.0.3.10" },
    // Final state of the whole lab.
    { id: 30, type: "snapshot" },
  ];
}

describe("P1 milestone", () => {
  it("accepts the P1 milestone: two topologies configured and pinged via CLI only", () => {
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

    // PC1 -> PC2 across the switch: pinned IOS-style ping output, 5/5.
    const pingA = ok(
      res[reqs.findIndex((q) => q.type === "cli" && q.line === "ping 10.0.0.20")],
    );
    expect(pingA.cliOutput).toBe(
      [
        "Sending 5, 100-byte ICMP Echos to 10.0.0.20, timeout is 2 seconds:",
        "!!!!!",
        "Success rate is 100 percent (5/5)",
      ].join("\n"),
    );
    expect(pingA.prompt).toBe("PC1>");

    // PC3 -> PC4 across R1 and R2 with static routes: 5/5 as well.
    const pingB = ok(
      res[reqs.findIndex((q) => q.type === "cli" && q.line === "ping 10.0.3.10")],
    );
    expect(pingB.cliOutput).toBe(
      [
        "Sending 5, 100-byte ICMP Echos to 10.0.3.10, timeout is 2 seconds:",
        "!!!!!",
        "Success rate is 100 percent (5/5)",
      ].join("\n"),
    );
    expect(pingB.prompt).toBe("PC3>");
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
