import type { Switch } from "../devices/switch";
import { CliEngine } from "./engine";
import type { CommandDef } from "./registry";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";

function formatMacTable(sw: Switch): string {
  const state = sw.getState();
  const lines = ["VLAN    MAC address       Port"];
  for (const entry of state.macTable) {
    lines.push(`1       ${entry.mac.padEnd(17)}${entry.port}`);
  }
  return lines.join("\n");
}

function formatInterfaces(sw: Switch): string {
  const lines = ["Interface    Status    Description"];
  for (const p of sw.ports) {
    const cfg = sw.getPortConfig(p.id);
    const status = cfg.up ? "up" : "down";
    const desc = cfg.description ?? "";
    lines.push(`${p.id.padEnd(12)}${status.padEnd(9)}${desc}`);
  }
  return lines.join("\n");
}

/** The switch command set: MAC table, interface display, and interface config. */
export function switchCommands(sw: Switch): CommandDef[] {
  return [
    {
      pattern: "show mac-address-table",
      modes: ["user", "privileged"],
      help: "Show the MAC address table",
      run: () => formatMacTable(sw),
    },
    {
      pattern: "show interfaces",
      modes: ["user", "privileged"],
      help: "Show interface status",
      run: () => formatInterfaces(sw),
    },
    {
      pattern: "interface <name>",
      modes: ["config"],
      help: "Configure an interface",
      run: (args, ctx) => {
        // Parameter values match exactly but case-insensitively: `int gi0/1`
        // finds port Gi0/1 and enters config-if scoped to the real port id.
        const port = sw.ports.find(
          (p) => p.id.toLowerCase() === args.name.toLowerCase(),
        );
        if (!port) return ERR_NOMATCH;
        ctx.setMode("config-if", { interface: port.id });
      },
    },
    {
      pattern: "shutdown",
      modes: ["config-if"],
      help: "Disable an interface",
      run: (_args, ctx) => {
        const iface = ctx.currentInterface();
        if (iface !== null) sw.setPortConfig(iface, { up: false });
      },
    },
    {
      pattern: "no shutdown",
      modes: ["config-if"],
      help: "Enable an interface",
      run: (_args, ctx) => {
        const iface = ctx.currentInterface();
        if (iface !== null) sw.setPortConfig(iface, { up: true });
      },
    },
    {
      pattern: "description <text>",
      modes: ["config-if"],
      help: "Set the interface description",
      run: (args, ctx) => {
        const iface = ctx.currentInterface();
        if (iface !== null) sw.setPortConfig(iface, { description: args.text });
      },
    },
  ];
}

/** A switch CLI: user mode with enable ladder, hostname synced to SwitchState. */
export function makeSwitchCli(sw: Switch): CliEngine {
  return new CliEngine({
    name: sw.hostname,
    commands: switchCommands(sw),
    initialMode: "user",
    enableCommand: true,
    onHostnameChange: (name) => {
      sw.hostname = name;
    },
  });
}
