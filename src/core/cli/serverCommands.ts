import type { Server, ServerState } from "../devices/server";
import { SERVER_SERVICES } from "../devices/server";
import { PING_COUNT, PING_INTERVAL_MS, PING_TIMEOUT_MS } from "../devices/pc";
import { PROBE_TIMEOUT_MS } from "../net/transport";
import { CliEngine } from "./engine";
import { formatConnect } from "./formatConnect";
import { formatPing } from "./formatPing";
import type { CommandDef } from "./registry";
import { isIpv4 } from "./validators";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";

function formatIp(state: ServerState): string {
  return [
    `IP address: ${state.ip ?? "not set"}`,
    `Subnet mask: ${state.mask ?? "not set"}`,
    `Default gateway: ${state.gateway ?? "not set"}`,
  ].join("\n");
}

/** The server command set: addressing, ping, services, and show. */
export function makeServerCli(server: Server): CliEngine {
  const commands: CommandDef[] = [
    {
      pattern: "ip address <ip> <mask>",
      modes: ["user"],
      help: "Set the IP address and subnet mask",
      run: (args) => {
        if (!isIpv4(args.ip) || !isIpv4(args.mask)) return ERR_NOMATCH;
        server.setIp(args.ip, args.mask);
      },
    },
    {
      pattern: "ip default-gateway <ip>",
      modes: ["user"],
      help: "Set the default gateway",
      run: (args) => server.setGateway(args.ip),
    },
    {
      pattern: "service <name> on",
      modes: ["user"],
      help: "Start a service (dns|http|dhcp)",
      run: (args) => {
        if (!(SERVER_SERVICES as readonly string[]).includes(args.name)) {
          return ERR_NOMATCH;
        }
        server.setService(args.name as (typeof SERVER_SERVICES)[number], true);
      },
    },
    {
      pattern: "service <name> off",
      modes: ["user"],
      help: "Stop a service (dns|http|dhcp)",
      run: (args) => {
        if (!(SERVER_SERVICES as readonly string[]).includes(args.name)) {
          return ERR_NOMATCH;
        }
        server.setService(args.name as (typeof SERVER_SERVICES)[number], false);
      },
    },
    {
      pattern: "connect <ip> <port>",
      modes: ["user"],
      help: "Open a TCP probe to a host port",
      run: (args, ctx) => {
        if (!isIpv4(args.ip)) return ERR_NOMATCH;
        const port = Number(args.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return ERR_NOMATCH;
        const handle = server.probeTransport("tcp", args.ip, port);
        ctx.advance(PROBE_TIMEOUT_MS);
        return formatConnect("tcp", args.ip, port, handle.outcome);
      },
    },
    {
      pattern: "connect tcp <ip> <port>",
      modes: ["user"],
      help: "Open a TCP probe to a host port",
      run: (args, ctx) => {
        if (!isIpv4(args.ip)) return ERR_NOMATCH;
        const port = Number(args.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return ERR_NOMATCH;
        const handle = server.probeTransport("tcp", args.ip, port);
        ctx.advance(PROBE_TIMEOUT_MS);
        return formatConnect("tcp", args.ip, port, handle.outcome);
      },
    },
    {
      pattern: "connect udp <ip> <port>",
      modes: ["user"],
      help: "Open a UDP probe to a host port",
      run: (args, ctx) => {
        if (!isIpv4(args.ip)) return ERR_NOMATCH;
        const port = Number(args.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return ERR_NOMATCH;
        const handle = server.probeTransport("udp", args.ip, port);
        ctx.advance(PROBE_TIMEOUT_MS);
        return formatConnect("udp", args.ip, port, handle.outcome);
      },
    },
    {
      pattern: "ping <ip>",
      modes: ["user"],
      help: "Send echo messages to an IP host",
      run: (args, ctx) => {
        const job = server.ping(args.ip);
        ctx.advance((PING_COUNT - 1) * PING_INTERVAL_MS + PING_TIMEOUT_MS);
        return formatPing(args.ip, job.result);
      },
    },
    {
      pattern: "show ip",
      modes: ["user"],
      help: "Show IP configuration",
      run: () => formatIp(server.getState()),
    },
    {
      pattern: "show listeners",
      modes: ["user"],
      help: "Show transport listeners (TCP and UDP)",
      run: () => {
        const st = server.getState();
        const tcp = st.listeners.tcp.map((e) => Number(e.split(":")[0])).sort();
        const udp = st.listeners.udp.map((e) => Number(e.split(":")[0])).sort();
        const lines = ["TCP listeners:"];
        for (const p of tcp) lines.push(`  port ${p}`);
        lines.push("UDP listeners:");
        for (const p of udp) lines.push(`  port ${p}`);
        return lines.join("\n") || "  (none)";
      },
    },
    {
      pattern: "show arp",
      modes: ["user"],
      help: "Show the ARP cache",
      run: () => {
        const st = server.getState();
        const lines = ["IP address      MAC address"];
        for (const e of st.arp) lines.push(`${e.ip.padEnd(16)}${e.mac}`);
        return lines.join("\n");
      },
    },
  ];

  return new CliEngine({
    name: server.id,
    commands,
    initialMode: "user",
    enableCommand: false,
  });
}