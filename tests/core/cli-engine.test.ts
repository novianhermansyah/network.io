import { describe, expect, it } from "vitest";
import { CliEngine } from "../../src/core/cli/engine";
import type { CommandDef } from "../../src/core/cli/registry";

const ipAddr: CommandDef = {
  pattern: "ip address <ip> <mask>",
  modes: ["user"],
  help: "Set the IP address and subnet mask",
  run: (args) => `ip=${args.ip} mask=${args.mask}`,
};

const showAny: CommandDef = {
  pattern: "show <topic>",
  modes: ["user"],
  help: "Show a topic",
  run: (args) => `topic=${args.topic}`,
};

const showIp: CommandDef = {
  pattern: "show ip",
  modes: ["user"],
  help: "Show IP settings",
  run: () => "ip-settings",
};

function makeEngine(commands: CommandDef[]): CliEngine {
  return new CliEngine({
    name: "X",
    commands,
    initialMode: "user",
    enableCommand: false,
  });
}

describe("CliEngine", () => {
  it("matches pattern args and reports nomatch/incomplete with the pinned error strings", () => {
    const cli = makeEngine([ipAddr, showAny, showIp]);

    // `<name>` tokens capture into args.
    expect(cli.exec("ip address 10.0.0.1 255.255.255.0")).toBe(
      "ip=10.0.0.1 mask=255.255.255.0",
    );

    // More literal tokens beat fewer: `show ip` wins over `show <topic>`.
    expect(cli.exec("show ip")).toBe("ip-settings");
    expect(cli.exec("show arp")).toBe("topic=arp");

    // Right pattern family but too few tokens.
    expect(cli.exec("ip address 10.0.0.1")).toBe("% Incomplete command.");
    expect(cli.exec("ip address")).toBe("% Incomplete command.");

    // No match at all.
    expect(cli.exec("frobnicate")).toBe("% Invalid input detected at '^' marker.");
    expect(cli.exec("ip route 10.0.0.0 10.0.0.1")).toBe(
      "% Invalid input detected at '^' marker.",
    );

    // Too many tokens for the pattern.
    expect(cli.exec("ip address 10.0.0.1 255.255.255.0 extra")).toBe(
      "% Invalid input detected at '^' marker.",
    );

    // Unknown second word is a mismatch, not an incomplete command.
    expect(cli.exec("ip frobnicate")).toBe("% Invalid input detected at '^' marker.");
  });

  it("lists commands on trailing ?", () => {
    const cli = makeEngine([ipAddr, showAny, showIp]);

    const listing = cli.exec("?");
    expect(listing).toContain("Set the IP address and subnet mask");
    expect(listing).toContain("Show a topic");
    expect(listing).toContain("Show IP settings");

    // Any line ending in `?`, and bare `help`, list the same commands.
    expect(cli.exec("ip ?")).toContain("Show IP settings");
    expect(cli.exec("help")).toContain("Show a topic");
  });

  it("pushes and pops modes via setMode/exitMode and tracks currentInterface", () => {
    const enterIf: CommandDef = {
      pattern: "interface <name>",
      modes: ["config"],
      help: "Enter interface configuration",
      run: (args, ctx) => {
        ctx.setMode("config-if", { interface: args.name });
      },
    };
    const showIf: CommandDef = {
      pattern: "show iface",
      modes: ["config-if"],
      help: "Show the current interface",
      run: (_args, ctx) => String(ctx.currentInterface()),
    };
    const cli = new CliEngine({
      name: "X",
      commands: [enterIf, showIf],
      initialMode: "user",
      enableCommand: true,
    });

    expect(cli.mode).toBe("user");
    cli.exec("enable");
    expect(cli.mode).toBe("privileged");
    cli.exec("configure terminal");
    expect(cli.mode).toBe("config");
    cli.exec("interface Gi0/1");
    expect(cli.mode).toBe("config-if");
    expect(cli.prompt).toBe("X(config-if)#");
    expect(cli.exec("show iface")).toBe("Gi0/1");

    // exit pops one level at a time and is a no-op at user mode.
    cli.exec("exit");
    expect(cli.mode).toBe("config");
    expect(cli.prompt).toBe("X(config)#");
    cli.exec("exit");
    expect(cli.mode).toBe("privileged");
    expect(cli.prompt).toBe("X#");
    cli.exec("exit");
    expect(cli.mode).toBe("user");
    expect(cli.prompt).toBe("X>");
    cli.exec("exit");
    expect(cli.mode).toBe("user");
    expect(cli.prompt).toBe("X>");
  });
});
