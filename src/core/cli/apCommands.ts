import type { Ap } from "../devices/ap";
import { CliEngine } from "./engine";
import type { CommandDef } from "./registry";

/**
 * The AP command set: SSID configuration, radio on/off, and client
 * association. Association stands in for the 802.11 join handshake; the
 * lab author wires a PC's MAC to the AP so the lab can check that the
 * wireless client is on the network.
 */
export function makeApCli(ap: Ap): CliEngine {
  const commands: CommandDef[] = [
    {
      pattern: "ssid <name>",
      modes: ["user"],
      help: "Set the wireless SSID",
      run: (args) => {
        ap.setSsid(args.name);
      },
    },
    {
      pattern: "radio on",
      modes: ["user"],
      help: "Enable the radio",
      run: () => {
        ap.setEnabled(true);
      },
    },
    {
      pattern: "radio off",
      modes: ["user"],
      help: "Disable the radio (drops associations)",
      run: () => {
        ap.setEnabled(false);
      },
    },
    {
      pattern: "associate <mac>",
      modes: ["user"],
      help: "Associate a wireless client by MAC",
      run: (args) => {
        const ok = ap.associate(args.mac);
        if (!ok) return "% AP radio is off or has no SSID.";
      },
    },
    {
      pattern: "dissociate <mac>",
      modes: ["user"],
      help: "Disassociate a wireless client",
      run: (args) => {
        ap.dissociate(args.mac);
      },
    },
    {
      pattern: "show wireless",
      modes: ["user"],
      help: "Show AP status",
      run: () => {
        const st = ap.getState();
        return [
          `SSID: ${st.ssid || "(not set)"}`,
          `Radio: ${st.enabled ? "enabled" : "disabled"}`,
          `Clients: ${st.clients.length === 0 ? "none" : st.clients.join(", ")}`,
        ].join("\n");
      },
    },
  ];

  return new CliEngine({
    name: ap.id,
    commands,
    initialMode: "user",
    enableCommand: false,
  });
}