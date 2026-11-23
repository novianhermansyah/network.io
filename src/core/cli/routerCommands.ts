import type { Router, RouterState } from "../devices/router";
import {
  PING_COUNT,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
} from "../devices/pc";
import type { PingResult } from "../devices/pc";
import { CliEngine } from "./engine";
import type { CommandDef } from "./registry";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";

function isIpv4(s: string): boolean {
  return /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(s);
}

/** Format one finished ping job as IOS-style output (same as Task 5). */
function formatPing(dst: string, result: PingResult): string {
  const marks =
    "!".repeat(result.received) + ".".repeat(PING_COUNT - result.received);
  const percent = Math.floor((result.received * 100) / PING_COUNT);
  return [
    `Sending ${PING_COUNT}, 100-byte ICMP Echos to ${dst}, timeout is ${PING_TIMEOUT_MS / 1000} seconds:`,
    marks,
    `Success rate is ${percent} percent (${result.received}/${PING_COUNT})`,
  ].join("\n");
}

function formatShowRoute(state: RouterState): string {
  const lines = ["Codes: C - connected, S - static"];
  for (const r of state.routes) {
    const code = r.via.startsWith("directly connected") ? "C" : "S";
    if (code === "C") {
      lines.push(
        `${code}    ${r.prefix} is ${r.via}`,
      );
    } else {
      lines.push(`${code}    ${r.prefix} ${r.via}`);
    }
  }
  return lines.join("\n");
}

function formatShowInterfaces(state: RouterState): string {
  const lines = ["Interface    IP address      Status"];
  for (const iface of state.interfaces) {
    const ip = iface.ip ?? "unassigned";
    const status = iface.up ? "up" : "down";
    lines.push(`${iface.port.padEnd(12)}${ip.padEnd(15)}${status}`);
  }
  return lines.join("\n");
}

function formatRunningConfig(state: RouterState): string {
  const lines: string[] = [];
  lines.push(`hostname ${state.hostname}`);
  lines.push("!");
  for (const iface of state.interfaces) {
    if (iface.ip === null && iface.mask === null && iface.up) continue;
    lines.push(`interface ${iface.port}`);
    if (iface.ip !== null && iface.mask !== null) {
      lines.push(` ip address ${iface.ip} ${iface.mask}`);
    }
    if (!iface.up) {
      lines.push(" shutdown");
    }
    lines.push("!");
  }
  for (const r of state.routes) {
    if (r.via.startsWith("directly connected")) continue;
    // Static routes: "via <nextHop>" or "via <outPort>".
    const via = r.via.replace(/^via\s+/, "");
    lines.push(`ip route ${r.prefix} ${via}`);
  }
  return lines.join("\n");
}

/** The router command set: interface config, static routes, show, ping. */
export function routerCommands(r: Router): CommandDef[] {
  return [
    {
      pattern: "interface <name>",
      modes: ["config"],
      help: "Configure an interface",
      run: (args, ctx) => {
        const valid = r.ports.some((p) => p.id === args.name);
        if (!valid) return ERR_NOMATCH;
        ctx.setMode("config-if", { interface: args.name });
      },
    },
    {
      pattern: "ip address <ip> <mask>",
      modes: ["config-if"],
      help: "Set the IP address and subnet mask",
      run: (args, ctx) => {
        const iface = ctx.currentInterface();
        if (iface !== null) r.setInterface(iface, { ip: args.ip, mask: args.mask });
      },
    },
    {
      pattern: "shutdown",
      modes: ["config-if"],
      help: "Disable an interface",
      run: (_args, ctx) => {
        const iface = ctx.currentInterface();
        if (iface !== null) r.setInterface(iface, { up: false });
      },
    },
    {
      pattern: "no shutdown",
      modes: ["config-if"],
      help: "Enable an interface",
      run: (_args, ctx) => {
        const iface = ctx.currentInterface();
        if (iface !== null) r.setInterface(iface, { up: true });
      },
    },
    {
      pattern: "ip route <prefix> <via>",
      modes: ["config"],
      help: "Add a static route",
      run: (args) => {
        const via = isIpv4(args.via)
          ? ({ nextHop: args.via } as const)
          : ({ outPort: args.via } as const);
        r.addStaticRoute(args.prefix, via);
      },
    },
    {
      pattern: "show ip route",
      modes: ["user", "privileged"],
      help: "Show the routing table",
      run: () => formatShowRoute(r.getState()),
    },
    {
      pattern: "show interfaces",
      modes: ["user", "privileged"],
      help: "Show interface status",
      run: () => formatShowInterfaces(r.getState()),
    },
    {
      pattern: "show running-config",
      modes: ["user", "privileged"],
      help: "Show the running configuration",
      run: () => formatRunningConfig(r.getState()),
    },
    {
      pattern: "ping <ip>",
      modes: ["user", "privileged"],
      help: "Send echo messages to an IP host",
      run: (args, ctx) => {
        const job = r.ping(args.ip);
        ctx.advance((PING_COUNT - 1) * PING_INTERVAL_MS + PING_TIMEOUT_MS);
        return formatPing(args.ip, job.result);
      },
    },
  ];
}

/** A router CLI: user mode with enable ladder, hostname synced to RouterState. */
export function makeRouterCli(r: Router): CliEngine {
  return new CliEngine({
    name: r.hostname,
    commands: routerCommands(r),
    initialMode: "user",
    enableCommand: true,
    onHostnameChange: (name) => {
      r.hostname = name;
    },
  });
}
