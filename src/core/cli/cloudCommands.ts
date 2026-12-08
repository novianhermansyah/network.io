import type { Cloud } from "../devices/cloud";
import { CliEngine } from "./engine";
import type { CommandDef } from "./registry";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";

/** The cloud command set: latency and loss configuration, plus show. */
export function makeCloudCli(cloud: Cloud): CliEngine {
  const commands: CommandDef[] = [
    {
      pattern: "latency <ms>",
      modes: ["user"],
      help: "Set one-way latency in milliseconds",
      run: (args) => {
        if (!/^\d+$/.test(args.ms)) return ERR_NOMATCH;
        cloud.setLatency(Number(args.ms));
      },
    },
    {
      pattern: "loss <pct>",
      modes: ["user"],
      help: "Set packet loss percentage (0-100)",
      run: (args) => {
        if (!/^\d+$/.test(args.pct)) return ERR_NOMATCH;
        const pct = Number(args.pct);
        if (pct > 100) return ERR_NOMATCH;
        cloud.setLoss(pct);
      },
    },
    {
      pattern: "show cloud",
      modes: ["user"],
      help: "Show cloud configuration and counters",
      run: () => {
        const st = cloud.getState();
        return [
          `latency: ${st.latencyMs} ms`,
          `loss: ${st.lossPct}%`,
          `forwarded: ${st.forwarded}`,
          `dropped: ${st.dropped}`,
        ].join("\n");
      },
    },
  ];

  return new CliEngine({
    name: cloud.id,
    commands,
    initialMode: "user",
    enableCommand: false,
  });
}