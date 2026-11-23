import type { Pc, PcState, PingResult } from "../devices/pc";
import {
  PING_COUNT,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
} from "../devices/pc";
import { CliEngine } from "./engine";
import type { CommandDef } from "./registry";

/** Format one finished ping job as IOS-style output. */
function formatPing(dst: string, result: PingResult): string {
  // `!` per reply, `.` per timeout. PingResult carries no per-seq
  // outcomes, so replies are listed first.
  const marks =
    "!".repeat(result.received) + ".".repeat(PING_COUNT - result.received);
  const percent = Math.floor((result.received * 100) / PING_COUNT);
  return [
    `Sending ${PING_COUNT}, 100-byte ICMP Echos to ${dst}, timeout is ${PING_TIMEOUT_MS / 1000} seconds:`,
    marks,
    `Success rate is ${percent} percent (${result.received}/${PING_COUNT})`,
  ].join("\n");
}

function formatIp(state: PcState): string {
  return [
    `IP address: ${state.ip ?? "not set"}`,
    `Subnet mask: ${state.mask ?? "not set"}`,
    `Default gateway: ${state.gateway ?? "not set"}`,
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
      pattern: "ip address <ip> <mask>",
      modes: ["user"],
      help: "Set the IP address and subnet mask",
      run: (args) => {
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
