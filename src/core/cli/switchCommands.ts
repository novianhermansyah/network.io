import type { Switch } from "../devices/switch";
import { CliEngine } from "./engine";
import { isIpv4 } from "./validators";
import type { CommandDef } from "./registry";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";

/** A VLAN id: decimal integer in 1..4094, else null. */
function parseVlanId(s: string): number | null {
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 4094 ? n : null;
}

/**
 * Parse `all` (→ null = ALL) or a comma list of VLAN ids (`10,20`).
 * undefined = invalid input (bad id or malformed list).
 */
function parseVlanList(s: string): number[] | null | undefined {
  if (s.toLowerCase() === "all") return null;
  const vlans: number[] = [];
  for (const part of s.split(",")) {
    const vlan = parseVlanId(part);
    if (vlan === null) return undefined;
    vlans.push(vlan);
  }
  return vlans;
}

/** Render an allowed-VLAN list: null = ALL, [] = NONE, else comma-joined. */
function formatAllowed(allowed: number[] | null): string {
  if (allowed === null) return "ALL";
  if (allowed.length === 0) return "NONE";
  return allowed.join(",");
}

function formatMacTable(sw: Switch): string {
  const state = sw.getState();
  const lines = ["VLAN    MAC address       Port"];
  for (const entry of state.macTable) {
    lines.push(`${String(entry.vlan).padEnd(8)}${entry.mac.padEnd(17)}${entry.port}`);
  }
  return lines.join("\n");
}

function formatInterfaces(sw: Switch): string {
  const state = sw.getState();
  const lines = ["Interface    Status    Mode      Access    Allowed    Description"];
  for (const p of sw.ports) {
    const cfg = sw.getPortConfig(p.id);
    const status = cfg.up ? "up" : "down";
    const v = state.interfaces.find((i) => i.port === p.id)!;
    const desc = cfg.description ?? "";
    lines.push(
      `${p.id.padEnd(12)}${status.padEnd(9)}${v.mode.padEnd(9)}` +
        `${String(v.accessVlan).padEnd(9)}${formatAllowed(v.allowedVlans).padEnd(10)}${desc}`,
    );
  }
  return lines.join("\n");
}

/** Interfaces grouped by access VLAN, with trunk ports listed separately. */
function formatVlanTable(sw: Switch): string {
  const state = sw.getState();
  const accessByVlan = new Map<number, string[]>();
  const trunks: string[] = [];
  for (const i of state.interfaces) {
    if (i.mode === "trunk") {
      trunks.push(`${i.port.padEnd(8)}allowed ${formatAllowed(i.allowedVlans)}`);
    } else {
      const ports = accessByVlan.get(i.accessVlan) ?? [];
      ports.push(i.port);
      accessByVlan.set(i.accessVlan, ports);
    }
  }
  const lines = ["VLAN    Ports"];
  for (const vlan of [...accessByVlan.keys()].sort((a, b) => a - b)) {
    lines.push(`${String(vlan).padEnd(8)}${accessByVlan.get(vlan)!.join(", ")}`);
  }
  if (trunks.length > 0) {
    lines.push("Trunk ports:");
    lines.push(...trunks);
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
      pattern: "show spanning-tree",
      modes: ["user", "privileged"],
      help: "Show spanning-tree state",
      run: () => {
        const st = sw.getState();
        const lines = [
          `Bridge ${st.stp.bridgeId}`,
          `Root ${st.stp.rootId} cost ${st.stp.rootCost}`,
          `This bridge is ${st.stp.role === "root" ? "the root" : "non-root"}`,
          "",
          "Port      Role          Mode      VLAN",
        ];
        for (const i of st.interfaces) {
          lines.push(
            `${i.port.padEnd(10)}${i.stpRole.padEnd(14)}${i.mode.padEnd(10)}${i.accessVlan}`,
          );
        }
        return lines.join("\n");
      },
    },
    {
      pattern: "show vlan",
      modes: ["user", "privileged"],
      help: "Show VLAN port assignments",
      run: () => formatVlanTable(sw),
    },
    {
      pattern: "interface <name>",
      modes: ["config"],
      help: "Configure an interface",
      run: (args, ctx) => {
        // `interface Vlan10` enters config-if scoped to the SVI (P3). The
        // SVI is created lazily the first time `ip address` runs on it.
        const svi = /^vlan(\d+)$/i.exec(args.name);
        if (svi) {
          const vlan = parseVlanId(svi[1]);
          if (vlan === null) return ERR_NOMATCH;
          ctx.setMode("config-if", { interface: `Vlan${vlan}` });
          return;
        }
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
      pattern: "ip address <ip> <mask>",
      modes: ["config-if"],
      help: "Set an SVI IP address and mask",
      run: (args, ctx) => {
        const iface = ctx.currentInterface();
        const vlan = iface ? /^Vlan(\d+)$/.exec(iface) : null;
        if (!vlan) return ERR_NOMATCH;
        if (!isIpv4(args.ip) || !isIpv4(args.mask)) return ERR_NOMATCH;
        sw.setSvi(Number(vlan[1]), { ip: args.ip, mask: args.mask });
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
    {
      pattern: "switchport mode access",
      modes: ["config-if"],
      help: "Set the port to access mode",
      run: (_args, ctx) => {
        const iface = ctx.currentInterface();
        if (iface !== null) sw.setPortMode(iface, "access");
      },
    },
    {
      pattern: "switchport mode trunk",
      modes: ["config-if"],
      help: "Set the port to trunk mode",
      run: (_args, ctx) => {
        const iface = ctx.currentInterface();
        if (iface !== null) sw.setPortMode(iface, "trunk");
      },
    },
    {
      pattern: "switchport access vlan <id>",
      modes: ["config-if"],
      help: "Assign the access VLAN (1-4094)",
      run: (args, ctx) => {
        const vlan = parseVlanId(args.id);
        if (vlan === null) return ERR_NOMATCH;
        const iface = ctx.currentInterface();
        if (iface !== null) sw.setAccessVlan(iface, vlan);
      },
    },
    {
      pattern: "switchport trunk allowed vlan <ids>",
      modes: ["config-if"],
      help: "Set allowed VLANs on the trunk (list or 'all')",
      run: (args, ctx) => {
        const vlans = parseVlanList(args.ids);
        if (vlans === undefined) return ERR_NOMATCH;
        const iface = ctx.currentInterface();
        if (iface !== null) sw.setTrunkAllowed(iface, vlans);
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
