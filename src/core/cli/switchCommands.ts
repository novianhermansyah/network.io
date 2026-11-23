import type { Switch } from "../devices/switch";
import { CliEngine } from "./engine";
import type { CommandDef } from "./registry";

function formatMacTable(sw: Switch): string {
  const state = sw.getState();
  const lines = ["VLAN    MAC address       Port"];
  for (const entry of state.macTable) {
    lines.push(`1       ${entry.mac.padEnd(17)}${entry.port}`);
  }
  return lines.join("\n");
}

function formatInterfaces(sw: Switch): string {
  const lines = ["Interface    Status"];
  for (const p of sw.ports) {
    lines.push(`${p.id.padEnd(12)}up`);
  }
  return lines.join("\n");
}

/** The switch command set: MAC table and interface display. */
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
