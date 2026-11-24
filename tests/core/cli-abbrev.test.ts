import { describe, expect, it } from "vitest";
import { CliEngine } from "../../src/core/cli/engine";
import type { CommandDef } from "../../src/core/cli/registry";
import { makePcCli } from "../../src/core/cli/pcCommands";
import { makeRouterCli } from "../../src/core/cli/routerCommands";
import { makeSwitchCli } from "../../src/core/cli/switchCommands";
import { Pc } from "../../src/core/devices/pc";
import { Router } from "../../src/core/devices/router";
import { Switch } from "../../src/core/devices/switch";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";
const ERR_INCOMPLETE = "% Incomplete command.";

/**
 * The plan's worked example: a `config-if` mode holding `show`, `shutdown`
 * and `no shutdown`, where `sh` is ambiguous but `sho`/`shut` are not.
 */
function makeConfigIfCli(): CliEngine {
  const show: CommandDef = {
    pattern: "show",
    modes: ["config-if"],
    help: "Show interface state",
    run: () => "showing",
  };
  const shutdown: CommandDef = {
    pattern: "shutdown",
    modes: ["config-if"],
    help: "Disable the interface",
    run: () => "shut",
  };
  const noShutdown: CommandDef = {
    pattern: "no shutdown",
    modes: ["config-if"],
    help: "Enable the interface",
    run: () => "no-shut",
  };
  return new CliEngine({
    name: "X",
    commands: [show, shutdown, noShutdown],
    initialMode: "config-if",
    enableCommand: false,
  });
}

describe("CLI abbreviations", () => {
  it("abbreviates unique keywords: en, conf t, sh ip route", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);

    // `sh ip route` prints the routing table (prefix of `show ip route`).
    const routes = cli.exec("sh ip route");
    expect(routes).toContain("Codes:");

    // `en` runs `enable`: user -> privileged.
    expect(cli.exec("en")).toBe("");
    expect(cli.prompt).toBe("R1#");

    // `conf t` runs `configure terminal`: privileged -> config.
    expect(cli.exec("conf t")).toBe("");
    expect(cli.prompt).toBe("R1(config)#");
  });

  it("parameter names match case-insensitively: int gi0/0", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("en");
    cli.exec("conf t");

    // `int` abbreviates `interface`; the parameter `gi0/0` finds port Gi0/0.
    expect(cli.exec("int gi0/0")).toBe("");
    expect(cli.prompt).toBe("R1(config-if)#");

    // The config landed on the real Gi0/0 port, not a lowercase ghost.
    expect(cli.exec("ip address 10.0.0.1 255.255.255.0")).toBe("");
    cli.exec("end");
    const gi00 = r.getState().interfaces.find((i) => i.port === "Gi0/0");
    expect(gi00?.ip).toBe("10.0.0.1");
  });

  it("ambiguous abbreviation reports the pinned error", () => {
    const cli = makeConfigIfCli();

    // `sh` prefix-matches both `show` and `shutdown` -> pinned error.
    expect(cli.exec("sh")).toBe('% Ambiguous command: "sh"');

    // Unambiguous prefixes still resolve (worked example).
    expect(cli.exec("shut")).toBe("shut");
    expect(cli.exec("no sh")).toBe("no-shut");
  });

  it("exact match wins over prefix candidates", () => {
    const cli = makeConfigIfCli();

    // The exact keyword `show` runs even though `sh` is ambiguous.
    expect(cli.exec("show")).toBe("showing");
    // `sho` uniquely resolves to `show` (worked example).
    expect(cli.exec("sho")).toBe("showing");

    // Discriminating fixture: `showcase` is a strict-prefix candidate of the
    // typed `show`. The exact-full-literal match must win and run `show`'s
    // handler — while `sho` (two prefix candidates, no exact winner) must be
    // ambiguous.
    const vsPrefix = new CliEngine({
      name: "Y",
      initialMode: "user",
      enableCommand: false,
      commands: [
        {
          pattern: "show",
          modes: ["user"],
          help: "Show state",
          run: () => "shown",
        },
        {
          pattern: "showcase",
          modes: ["user"],
          help: "Show the case",
          run: () => "cased",
        },
      ],
    });
    expect(vsPrefix.exec("show")).toBe("shown");
    expect(vsPrefix.exec("sho")).toBe('% Ambiguous command: "sho"');
  });

  it("no shut abbreviates to no shutdown", () => {
    const r = new Router("R1");
    const cli = makeRouterCli(r);
    cli.exec("en");
    cli.exec("conf t");
    cli.exec("interface Gi0/0");

    // `shut` brings the interface down...
    expect(cli.exec("shut")).toBe("");
    cli.exec("end");
    expect(r.getState().interfaces.find((i) => i.port === "Gi0/0")?.up).toBe(
      false,
    );

    // ...and `no shut` brings it back up.
    cli.exec("conf t");
    cli.exec("interface Gi0/0");
    expect(cli.exec("no shut")).toBe("");
    cli.exec("end");
    expect(r.getState().interfaces.find((i) => i.port === "Gi0/0")?.up).toBe(
      true,
    );
  });

  it("all P1 CLI suites stay green unchanged", () => {
    // Fully-typed commands keep byte-identical P1 behavior on every CLI.
    const pcCli = makePcCli(new Pc("pc1"));
    pcCli.exec("ip address 10.0.0.10 255.255.255.0");
    expect(pcCli.exec("show ip")).toContain("10.0.0.10");
    expect(pcCli.exec("frobnicate")).toBe(ERR_NOMATCH);

    const swCli = makeSwitchCli(new Switch("sw1"));
    swCli.exec("enable");
    swCli.exec("configure terminal");
    swCli.exec("interface Gi0/1");
    expect(swCli.prompt).toBe("sw1(config-if)#");
    swCli.exec("shutdown");
    swCli.exec("end");
    expect(swCli.exec("show interfaces")).toContain("down");

    const cli = makeRouterCli(new Router("R1"));
    expect(cli.exec("show")).toBe(ERR_INCOMPLETE);
    expect(cli.exec("frobnicate")).toBe(ERR_NOMATCH);
    expect(cli.exec("enable")).toBe("");
    expect(cli.prompt).toBe("R1#");
  });
});
