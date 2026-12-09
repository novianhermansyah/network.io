import type { Pc, PcState } from "../devices/pc";
import { PING_COUNT, PING_INTERVAL_MS, PING_TIMEOUT_MS } from "../devices/pc";
import { PROBE_TIMEOUT_MS } from "../net/transport";
import { CliEngine } from "./engine";
import { formatConnect } from "./formatConnect";
import { formatPing } from "./formatPing";
import type { CommandDef } from "./registry";
import { isIpv4 } from "./validators";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";

function formatIp(state: PcState): string {
  return [
    `IP address: ${state.ip ?? "not set"}`,
    `Subnet mask: ${state.mask ?? "not set"}`,
    `Default gateway: ${state.gateway ?? "not set"}`,
    `Address source: ${state.ipSource}`,
  ].join("\n");
}

function formatArp(state: PcState): string {
  const lines = ["IP address      MAC address"];
  for (const entry of state.arp) {
    lines.push(`${entry.ip.padEnd(16)}${entry.mac}`);
  }
  return lines.join("\n");
}

/** The PC command set: address/gateway configuration, ping, and show. */
export function pcCommands(pc: Pc): CommandDef[] {
  return [
    {
      pattern: "ip address dhcp",
      modes: ["user"],
      help: "Request an address from a DHCP server",
      run: () => {
        pc.startDhcp();
      },
    },
    {
      pattern: "ip address <ip> <mask>",
      modes: ["user"],
      help: "Set the IP address and subnet mask",
      run: (args) => {
        // Reject garbage (e.g. `ip address garbage garbage`) that would
        // otherwise be stored verbatim and yield a 0.0.0.0/0 network.
        if (!isIpv4(args.ip) || !isIpv4(args.mask)) return ERR_NOMATCH;
        pc.setIp(args.ip, args.mask);
      },
    },
    {
      pattern: "ip default-gateway <ip>",
      modes: ["user"],
      help: "Set the default gateway",
      run: (args) => {
        pc.setGateway(args.ip);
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
        const handle = pc.probeTransport("tcp", args.ip, port);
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
        const handle = pc.probeTransport("tcp", args.ip, port);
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
        const handle = pc.probeTransport("udp", args.ip, port);
        ctx.advance(PROBE_TIMEOUT_MS);
        return formatConnect("udp", args.ip, port, handle.outcome);
      },
    },
    {
      pattern: "ping <ip>",
      modes: ["user"],
      help: "Send echo messages to an IP host",
      run: (args, ctx) => {
        const job = pc.ping(args.ip);
        // The job's result is final once the last echo's outcome is:
        // (count - 1) * interval + timeout of virtual time.
        ctx.advance((PING_COUNT - 1) * PING_INTERVAL_MS + PING_TIMEOUT_MS);
        return formatPing(args.ip, job.result);
      },
    },
    {
      pattern: "show ip",
      modes: ["user"],
      help: "Show IP configuration",
      run: () => formatIp(pc.getState()),
    },
    {
      pattern: "show arp",
      modes: ["user"],
      help: "Show the ARP cache",
      run: () => formatArp(pc.getState()),
    },
  ];
}

/** A PC CLI: single user mode, no `enable` ladder. */
export function makePcCli(pc: Pc): CliEngine {
  return new CliEngine({
    name: pc.id,
    commands: pcCommands(pc),
    initialMode: "user",
    enableCommand: false,
  });
}
