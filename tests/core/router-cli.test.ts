import { describe, expect, it } from "vitest";
import { makeRouterCli } from "../../src/core/cli/routerCommands";
import { makePcCli } from "../../src/core/cli/pcCommands";
import { Pc } from "../../src/core/devices/pc";
import { Router } from "../../src/core/devices/router";
import { SimulationEngine } from "../../src/core/engine";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";
const ERR_INCOMPLETE = "% Incomplete command.";

describe("Router CLI", () => {
  it("walks the full mode ladder and applies config", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    expect(cli.prompt).toBe("R1>");

    cli.exec("enable");
    expect(cli.prompt).toBe("R1#");

    cli.exec("configure terminal");
    expect(cli.prompt).toBe("R1(config)#");

    cli.exec("interface Gi0/0");
    expect(cli.prompt).toBe("R1(config-if)#");

    cli.exec("ip address 10.0.0.1 255.255.255.0");
    cli.exec("end");
    expect(cli.prompt).toBe("R1#");

    const runCfg = cli.exec("show running-config");
    expect(runCfg).toContain("hostname R1");
    expect(runCfg).toContain("ip address 10.0.0.1 255.255.255.0");
  });

  it("wires hostname change into RouterState", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    expect(r.getState().hostname).toBe("R1");
    cli.exec("hostname R9");
    expect(r.getState().hostname).toBe("R9");
    expect(cli.prompt).toBe("R9>");
  });

  it("show commands work in both user and privileged mode", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);

    // User mode.
    const userRoute = cli.exec("show ip route");
    expect(userRoute).not.toContain("%");
    const userIfaces = cli.exec("show interfaces");
    expect(userIfaces).not.toContain("%");
    const userRun = cli.exec("show running-config");
    expect(userRun).not.toContain("%");

    // Privileged mode.
    cli.exec("enable");
    const privRoute = cli.exec("show ip route");
    expect(privRoute).not.toContain("%");
    const privIfaces = cli.exec("show interfaces");
    expect(privIfaces).not.toContain("%");
    const privRun = cli.exec("show running-config");
    expect(privRun).not.toContain("%");
  });

  it("configures a full topology via CLI only and pings across it", () => {
    const engine = new SimulationEngine();
    const pc1 = new Pc("pc1");
    const r1 = new Router("R1");
    const pc2 = new Pc("pc2");
    engine.addDevice(pc1);
    engine.addDevice(r1);
    engine.addDevice(pc2);
    engine.addLink(
      { deviceId: "pc1", port: "Eth0" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    engine.addLink(
      { deviceId: "R1", port: "Gi0/1" },
      { deviceId: "pc2", port: "Eth0" },
    );

    // PC IPs via PC CLI.
    const pc1Cli = makePcCli(pc1);
    pc1Cli.exec("ip address 10.0.0.10 255.255.255.0");
    pc1Cli.exec("ip default-gateway 10.0.0.1");
    const pc2Cli = makePcCli(pc2);
    pc2Cli.exec("ip address 10.0.1.10 255.255.255.0");
    pc2Cli.exec("ip default-gateway 10.0.1.1");

    // Router IPs via router CLI.
    const r1Cli = makeRouterCli(r1);
    r1Cli.attachAdvance((ms) => engine.advance(ms));
    r1Cli.exec("enable");
    r1Cli.exec("configure terminal");
    r1Cli.exec("interface Gi0/0");
    r1Cli.exec("ip address 10.0.0.1 255.255.255.0");
    r1Cli.exec("no shutdown");
    r1Cli.exec("exit");
    r1Cli.exec("interface Gi0/1");
    r1Cli.exec("ip address 10.0.1.1 255.255.255.0");
    r1Cli.exec("no shutdown");
    r1Cli.exec("end");

    // Ping from router CLI to PC2 across the topology.
    const out = r1Cli.exec("ping 10.0.1.10");
    expect(out).toContain("Sending 5");
    expect(out).toContain("!");
    expect(out).toContain("Success rate is");
    // '!'-heavy: at least 4 of 5 succeeded.
    const bangs = (out.match(/!/g) || []).length;
    expect(bangs).toBeGreaterThanOrEqual(4);

    // End-to-end ping from PC1 through R1 to PC2 (CLI-only config).
    pc1Cli.attachAdvance((ms) => engine.advance(ms));
    const e2eOut = pc1Cli.exec("ping 10.0.1.10");
    expect(e2eOut).toContain("Sending 5");
    expect(e2eOut).toContain("!");
    expect(e2eOut).toContain("Success rate is");
    const e2eBangs = (e2eOut.match(/!/g) || []).length;
    expect(e2eBangs).toBeGreaterThanOrEqual(4);
  });

  it("cli_error_recovery_keeps_mode_stack_sane", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);

    // Enter privileged mode first.
    cli.exec("enable");
    expect(cli.prompt).toBe("R1#");

    // 1. interface NoSuchPort -> nomatch error, mode unchanged.
    let out = cli.exec("interface NoSuchPort");
    expect(out).toBe(ERR_NOMATCH);
    expect(cli.prompt).toBe("R1#");

    // 2. ip address garbage -> nomatch (not a valid pattern), mode unchanged.
    cli.exec("configure terminal");
    cli.exec("interface Gi0/0");
    expect(cli.prompt).toBe("R1(config-if)#");
    out = cli.exec("ip address garbage");
    expect(out).toBe(ERR_INCOMPLETE);
    expect(cli.prompt).toBe("R1(config-if)#");

    // 3. show alone -> incomplete (show commands need a subcommand).
    cli.exec("end");
    out = cli.exec("show");
    expect(out).toBe(ERR_INCOMPLETE);
    expect(cli.prompt).toBe("R1#");

    // 4. end at user mode -> nomatch error (end requires privileged+).
    const cli2 = makeRouterCli(new Router("R2"));
    out = cli2.exec("end");
    expect(out).toBe(ERR_NOMATCH);
    expect(cli2.prompt).toBe("R2>");

    // 5. Stray tokens -> nomatch error.
    out = cli.exec("frobnicate");
    expect(out).toBe(ERR_NOMATCH);
    expect(cli.prompt).toBe("R1#");

    // 6. exit at user mode -> silent no-op (prompt unchanged).
    const cli3 = makeRouterCli(new Router("R3"));
    expect(cli3.prompt).toBe("R3>");
    out = cli3.exec("exit");
    expect(out).toBe("");
    expect(cli3.prompt).toBe("R3>");

    // hostname X still works after all errors.
    cli.exec("hostname X");
    expect(cli.prompt).toBe("X#");
    expect(r.getState().hostname).toBe("X");
  });

  it("ip route accepts nextHop and interface forms", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("ip route 10.99.0.0/24 10.0.0.2");
    cli.exec("ip route 10.98.0.0/24 Gi0/0");
    cli.exec("end");

    const state = r.getState();
    expect(state.routes).toContainEqual(
      expect.objectContaining({ prefix: "10.99.0.0/24" }),
    );
    expect(state.routes).toContainEqual(
      expect.objectContaining({ prefix: "10.98.0.0/24" }),
    );
  });

  it("shutdown and no shutdown gate forwarding", () => {
    const engine = new SimulationEngine();
    const pc1 = new Pc("pc1");
    const r1 = new Router("R1");
    const pc2 = new Pc("pc2");
    engine.addDevice(pc1);
    engine.addDevice(r1);
    engine.addDevice(pc2);
    engine.addLink(
      { deviceId: "pc1", port: "Eth0" },
      { deviceId: "R1", port: "Gi0/0" },
    );
    engine.addLink(
      { deviceId: "R1", port: "Gi0/1" },
      { deviceId: "pc2", port: "Eth0" },
    );
    pc1.setIp("10.0.0.10", "255.255.255.0");
    pc1.setGateway("10.0.0.1");
    pc2.setIp("10.0.1.10", "255.255.255.0");
    pc2.setGateway("10.0.1.1");
    r1.setInterface("Gi0/0", { ip: "10.0.0.1", mask: "255.255.255.0" });
    r1.setInterface("Gi0/1", { ip: "10.0.1.1", mask: "255.255.255.0" });

    const r1Cli = makeRouterCli(r1);
    r1Cli.attachAdvance((ms) => engine.advance(ms));

    // Shutdown Gi0/1 via CLI.
    r1Cli.exec("enable");
    r1Cli.exec("configure terminal");
    r1Cli.exec("interface Gi0/1");
    r1Cli.exec("shutdown");
    r1Cli.exec("end");

    // Ping from PC1 to PC2: fails because Gi0/1 is down.
    const pc1Cli = makePcCli(pc1);
    pc1Cli.attachAdvance((ms) => engine.advance(ms));
    const failOut = pc1Cli.exec("ping 10.0.1.10");
    expect(failOut).toContain("Success rate is 0 percent");

    // No shutdown restores it.
    r1Cli.exec("configure terminal");
    r1Cli.exec("interface Gi0/1");
    r1Cli.exec("no shutdown");
    r1Cli.exec("end");

    const okOut = pc1Cli.exec("ping 10.0.1.10");
    expect(okOut).toContain("Success rate is 100 percent");
  });

  it("show ip route displays connected and static routes", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/0");
    cli.exec("ip address 10.0.0.1 255.255.255.0");
    cli.exec("exit");
    cli.exec("ip route 10.99.0.0/24 10.0.0.2");
    cli.exec("end");

    const out = cli.exec("show ip route");
    expect(out).toContain("10.0.0.0/24");
    expect(out).toContain("10.99.0.0/24");
    expect(out).toContain("Gi0/0");
    expect(out).toContain("10.0.0.2");
  });

  it("show interfaces displays IP, status", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/0");
    cli.exec("ip address 10.0.0.1 255.255.255.0");
    cli.exec("end");

    const out = cli.exec("show interfaces");
    expect(out).toContain("Gi0/0");
    expect(out).toContain("10.0.0.1");
    expect(out).toContain("up");
  });

  it("show running-config shows hostname, interfaces, and routes", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/0");
    cli.exec("ip address 10.0.0.1 255.255.255.0");
    cli.exec("exit");
    cli.exec("ip route 10.99.0.0/24 10.0.0.2");
    cli.exec("end");

    const out = cli.exec("show running-config");
    expect(out).toContain("hostname R1");
    expect(out).toContain("ip address 10.0.0.1 255.255.255.0");
    expect(out).toContain("ip route 10.99.0.0/24");
  });

  it("show running-config renders subinterface encapsulation", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/0.10");
    cli.exec("encapsulation dot1Q 10");
    cli.exec("ip address 10.0.10.1 255.255.255.0");
    cli.exec("end");

    // The learner can confirm the dot1Q binding the ROAS path relies on.
    const out = cli.exec("show running-config");
    expect(out).toContain("interface Gi0/0.10");
    expect(out).toContain("encapsulation dot1Q 10");
    expect(out).toContain("ip address 10.0.10.1 255.255.255.0");
  });

  it("rejects a typo'd ip route without bricking the router", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");

    // Typo'd static route (prefix missing /24): pinned nomatch error,
    // the mode stack is intact, and nothing is stored.
    let out = cli.exec("ip route 10.0.1.0 10.0.0.2");
    expect(out).toBe(ERR_NOMATCH);
    expect(cli.prompt).toBe("R1(config)#");

    // The very next valid config command still works (no stale error).
    cli.exec("interface Gi0/0");
    expect(cli.prompt).toBe("R1(config-if)#");
    out = cli.exec("ip address 10.0.0.1 255.255.255.0");
    expect(out).toBe("");
    cli.exec("end");

    // show ip route lists only the real connected route — no phantom 10.0.1.0.
    const routes = cli.exec("show ip route");
    expect(routes).toContain("10.0.0.0/24");
    expect(routes).not.toContain("10.0.1.0");
  });

  it("rejects garbage ip address and never installs a 0.0.0.0/0 route", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");
    cli.exec("interface Gi0/0");

    const out = cli.exec("ip address garbage garbage");
    expect(out).toBe(ERR_NOMATCH);
    cli.exec("end");

    // No phantom default route hijacks forwarding...
    const routes = cli.exec("show ip route");
    expect(routes).not.toContain("0.0.0.0/0");
    // ...and the interface never gained a garbage address.
    const gi00 = r.getState().interfaces.find((i) => i.port === "Gi0/0");
    expect(gi00?.ip).toBeNull();
  });

  it("rejects an out-of-range or non-existent ip route via", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("enable");
    cli.exec("configure terminal");
    // Bad via (octet out of range) with a good prefix.
    expect(cli.exec("ip route 10.0.9.0/24 300.300.300.300")).toBe(ERR_NOMATCH);
    // Bad via (not a real port) with a good prefix.
    expect(cli.exec("ip route 10.0.9.0/24 NoSuchPort")).toBe(ERR_NOMATCH);
    cli.exec("end");
    expect(cli.exec("show ip route")).not.toContain("10.0.9.0");
  });
});
