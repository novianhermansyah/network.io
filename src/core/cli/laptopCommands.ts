import type { Laptop, LaptopState } from "../devices/laptop";
import { PING_COUNT, PING_INTERVAL_MS, PING_TIMEOUT_MS } from "../devices/pc";
import { PROBE_TIMEOUT_MS } from "../net/transport";
import { CliEngine } from "./engine";
import { formatConnect } from "./formatConnect";
import { formatPing } from "./formatPing";
import type { CommandDef } from "./registry";
import { isIpv4 } from "./validators";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";

function formatIp(state: LaptopState): string {
  return [
    `IP address: ${state.ip ?? "not set"}`,
    `Subnet mask: ${state.mask ?? "not set"}`,
    `Default gateway: ${state.gateway ?? "not set"}`,
    `Address source: ${state.ipSource}`,
  ].join("\n");
}

function formatArp(state: LaptopState): string {
  const lines = ["IP address      MAC address"];
  for (const entry of state.arp) {
    lines.push(`${entry.ip.padEnd(16)}${entry.mac}`);
  }
  return lines.join("\n");
}

/** The laptop command set: same host tools as a PC, over the radio port. */
export function laptopCommands(laptop: Laptop): CommandDef[] {
  return [
    {
      pattern: "wireless join <ssid>",
      modes: ["user"],
      help: "Join a wireless SSID",
      run: (args) => {
        laptop.joinWireless(args.ssid);
      },
    },
    {
      pattern: "ip address dhcp",
      modes: ["user"],
      help: "Request an address from a DHCP server",
      run: () => {
        laptop.startDhcp();
      },
    },
    {
      pattern: "ip address <ip> <mask>",
      modes: ["user"],
      help: "Set the IP address and subnet mask",
      run: (args) => {
        if (!isIpv4(args.ip) || !isIpv4(args.mask)) return ERR_NOMATCH;
        laptop.setIp(args.ip, args.mask);
      },
    },
    {
      pattern: "ip default-gateway <ip>",
      modes: ["user"],
      help: "Set the default gateway",
      run: (args) => {
        laptop.setGateway(args.ip);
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
        const handle = laptop.probeTransport("tcp", args.ip, port);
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
        const handle = laptop.probeTransport("tcp", args.ip, port);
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
        const handle = laptop.probeTransport("udp", args.ip, port);
        ctx.advance(PROBE_TIMEOUT_MS);
        return formatConnect("udp", args.ip, port, handle.outcome);
      },
    },
    {
      pattern: "ping <ip>",
      modes: ["user"],
      help: "Send echo messages to an IP host",
      run: (args, ctx) => {
        const job = laptop.ping(args.ip);
        ctx.advance((PING_COUNT - 1) * PING_INTERVAL_MS + PING_TIMEOUT_MS);
        return formatPing(args.ip, job.result);
      },
    },
    {
      pattern: "show ip",
      modes: ["user"],
      help: "Show IP configuration",
      run: () => formatIp(laptop.getState()),
    },
    {
      pattern: "show arp",
      modes: ["user"],
      help: "Show the ARP cache",
      run: () => formatArp(laptop.getState()),
    },
  ];
}

/** A laptop CLI: single user mode, like a PC. */
export function makeLaptopCli(laptop: Laptop): CliEngine {
  return new CliEngine({
    name: laptop.id,
    commands: laptopCommands(laptop),
    initialMode: "user",
    enableCommand: false,
  });
}