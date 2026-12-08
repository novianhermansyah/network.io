import type { Router, RouterState } from "../devices/router";
import { parseSubinterfaceKey } from "../devices/router";
import { networkOf } from "../net/rib";
import { PING_COUNT, PING_INTERVAL_MS, PING_TIMEOUT_MS } from "../devices/pc";
import { CliEngine } from "./engine";
import { formatPing } from "./formatPing";
import type { CommandDef } from "./registry";
import { isIpv4, isPrefix } from "./validators";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";

/** A VLAN id: decimal integer in 1..4094, else null. */
function parseVlanId(s: string): number | null {
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 4094 ? n : null;
}

function formatShowRoute(state: RouterState): string {
  const lines = ["Codes: C - connected, S - static, O - OSPF"];
  const ospfPrefixes = new Set(state.ospf.learnedPrefixes ?? []);
  for (const r of state.routes) {
    const code = r.via.startsWith("directly connected")
      ? "C"
      : ospfPrefixes.has(r.prefix)
        ? "O"
        : "S";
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
    if (iface.encapVlan !== null) {
      lines.push(` encapsulation dot1Q ${iface.encapVlan}`);
    }
    if (iface.ip !== null && iface.mask !== null) {
      lines.push(` ip address ${iface.ip} ${iface.mask}`);
    }
    if (!iface.up) {
      lines.push(" shutdown");
    }
    lines.push("!");
  }
  if (state.ospf.enabled) {
    lines.push(`router ospf 1`);
    for (const n of state.ospf.networks) {
      lines.push(` network ${n.prefix} area ${n.area}`);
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

function formatDhcpBindings(state: RouterState): string {
  const lines = ["MAC address        IP address      Expires (ms)"];
  for (const lease of state.dhcp.leases) {
    lines.push(`${lease.mac.padEnd(19)}${lease.ip.padEnd(16)}${lease.expiresAt}`);
  }
  if (state.dhcp.pools.length > 0) {
    lines.push("", "Pools:");
    for (const pool of state.dhcp.pools) {
      lines.push(` ${pool.name.padEnd(12)}${pool.network} ${pool.mask} router ${pool.router ?? "-"}`);
    }
  }
  return lines.join("\n");
}

/** The router command set: interface config, static routes, show, ping. */
export function routerCommands(r: Router): CommandDef[] {
  // The most recently created DHCP pool (config-mode context for the
  // following `network`/`default-router` lines). Reset by each `ip dhcp pool`.
  let activePool: string | null = null;
  return [
    {
      pattern: "interface <name>",
      modes: ["config"],
      help: "Configure an interface",
      run: (args, ctx) => {
        // Parameter values match exactly but case-insensitively: `int gi0/0`
        // finds port Gi0/0 and enters config-if scoped to the real port id.
        // A subinterface name (`Gi0/0.10`) validates its physical part exists
        // and its VLAN is in range, then scopes config-if to `Gi0/0.10`.
        const sub = parseSubinterfaceKey(args.name);
        if (sub === null) {
          const port = r.ports.find(
            (p) => p.id.toLowerCase() === args.name.toLowerCase(),
          );
          if (!port) return ERR_NOMATCH;
          ctx.setMode("config-if", { interface: port.id });
          return;
        }
        const phys = r.ports.find(
          (p) => p.id.toLowerCase() === sub.physical.toLowerCase(),
        );
        if (!phys) return ERR_NOMATCH;
        if (parseVlanId(String(sub.vlan)) === null) return ERR_NOMATCH;
        ctx.setMode("config-if", { interface: `${phys.id}.${sub.vlan}` });
      },
    },
    {
      pattern: "encapsulation dot1Q <vlan>",
      modes: ["config-if"],
      help: "Set encapsulation type and VLAN ID",
      run: (args, ctx) => {
        // The encapsulation VLAN must equal the subinterface key's own vlan
        // part (`Gi0/0.10` -> 10); a mismatch is the pinned nomatch error.
        const iface = ctx.currentInterface();
        if (iface === null) return ERR_NOMATCH;
        const sub = parseSubinterfaceKey(iface);
        if (sub === null) return ERR_NOMATCH;
        const vlan = parseVlanId(args.vlan);
        if (vlan === null || vlan !== sub.vlan) return ERR_NOMATCH;
        r.setSubinterface(sub.physical, vlan, {});
        return "";
      },
    },
    {
      pattern: "ip address <ip> <mask>",
      modes: ["config-if"],
      help: "Set the IP address and subnet mask",
      run: (args, ctx) => {
        if (!isIpv4(args.ip) || !isIpv4(args.mask)) return ERR_NOMATCH;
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
        // Reject a malformed prefix (e.g. `10.0.1.0` with no `/len`) before
        // it can poison the RIB and brick every later config command.
        if (!isPrefix(args.prefix)) return ERR_NOMATCH;
        // Via is either a strict IPv4 next hop or an existing output port.
        if (isIpv4(args.via)) {
          r.addStaticRoute(args.prefix, { nextHop: args.via });
          return;
        }
        if (r.ports.some((p) => p.id === args.via)) {
          r.addStaticRoute(args.prefix, { outPort: args.via });
          return;
        }
        return ERR_NOMATCH;
      },
    },
    {
      pattern: "router ospf <pid>",
      modes: ["config"],
      help: "Enable OSPF routing",
      run: (args) => {
        if (!/^\d+$/.test(args.pid)) return ERR_NOMATCH;
        r.enableOspf();
      },
    },
    {
      pattern: "network <prefix> area <area>",
      modes: ["config"],
      help: "Add a network to an OSPF area",
      run: (args) => {
        if (!isPrefix(args.prefix)) return ERR_NOMATCH;
        if (!/^\d+$/.test(args.area)) return ERR_NOMATCH;
        r.addOspfNetwork(args.prefix, Number(args.area));
      },
    },
    {
      pattern: "show ip ospf",
      modes: ["user", "privileged"],
      help: "Show the OSPF process",
      run: () => {
        const ospf = r.getState().ospf;
        if (!ospf.enabled) {
          return "OSPF is not enabled.";
        }
        const lines = [
          `Process 1, router id ${ospf.routerId}`,
          `Networks: ${ospf.networks.map((n) => `${n.prefix} area ${n.area}`).join(", ")}`,
          `Neighbors: ${ospf.neighbors.length}`,
        ];
        return lines.join("\n");
      },
    },
    {
      pattern: "show ip ospf neighbor",
      modes: ["user", "privileged"],
      help: "Show OSPF neighbors",
      run: () => {
        const lines = ["Neighbor        State"];
        for (const n of r.getState().ospf.neighbors) {
          lines.push(`${n.address.padEnd(16)}${n.state.toUpperCase()}`);
        }
        return lines.join("\n");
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
      pattern: "show dhcp binding",
      modes: ["user", "privileged"],
      help: "Show DHCP leases",
      run: () => formatDhcpBindings(r.getState()),
    },
    // DHCP server pools (P3). `ip dhcp pool <name>` creates the pool and
    // remembers it as the "current" pool for the next network/default-router.
    {
      pattern: "ip dhcp pool <name>",
      modes: ["config"],
      help: "Create a DHCP pool",
      run: (args) => {
        r.addDhcpPool(args.name);
        activePool = args.name;
      },
    },
    {
      pattern: "network <net> <mask>",
      modes: ["config"],
      help: "Set the DHCP pool network",
      run: (args) => {
        if (!isIpv4(args.net) || !isIpv4(args.mask)) return ERR_NOMATCH;
        if (activePool === null) return ERR_NOMATCH;
        // Store the canonical prefix (`10.0.1.0/24`) for inPool matching.
        r.configurePool(activePool, {
          network: networkOf(args.net, args.mask),
          mask: args.mask,
        });
      },
    },
    {
      pattern: "default-router <ip>",
      modes: ["config"],
      help: "Set the DHCP default router",
      run: (args) => {
        if (!isIpv4(args.ip)) return ERR_NOMATCH;
        if (activePool === null) return ERR_NOMATCH;
        r.configurePool(activePool, { router: args.ip });
      },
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
