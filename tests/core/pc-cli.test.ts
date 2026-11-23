import { describe, expect, it } from "vitest";
import { CliEngine } from "../../src/core/cli/engine";
import { makePcCli } from "../../src/core/cli/pcCommands";
import { Pc } from "../../src/core/devices/pc";
import { SimulationEngine } from "../../src/core/engine";

describe("PC CLI", () => {
  it("configures an IP and shows it", () => {
    const pc = new Pc("pc1");
    const cli = makePcCli(pc);

    cli.exec("ip address 10.0.0.10 255.255.255.0");
    cli.exec("ip default-gateway 10.0.0.1");

    const out = cli.exec("show ip");
    expect(out).toContain("10.0.0.10");
    expect(out).toContain("255.255.255.0");
    expect(out).toContain("10.0.0.1");

    // Empty ARP cache still prints its header.
    const arp = cli.exec("show arp");
    expect(arp).toContain("MAC address");
  });

  it("runs a ping and prints IOS-style output", () => {
    const engine = new SimulationEngine();
    const a = new Pc("pc-a");
    const b = new Pc("pc-b");
    engine.addDevice(a);
    engine.addDevice(b);
    engine.addLink(
      { deviceId: "pc-a", port: "Eth0" },
      { deviceId: "pc-b", port: "Eth0" },
    );
    a.setIp("10.0.0.1", "255.255.255.0");
    b.setIp("10.0.0.2", "255.255.255.0");

    const cli = makePcCli(a);
    cli.attachAdvance((ms) => engine.advance(ms));

    expect(cli.exec("ping 10.0.0.2")).toBe(
      "Sending 5, 100-byte ICMP Echos to 10.0.0.2, timeout is 2 seconds:\n!!!!!\nSuccess rate is 100 percent (5/5)",
    );

    // The ping ARP-resolved the peer, so the cache is populated.
    const arp = cli.exec("show arp");
    expect(arp).toContain("10.0.0.2");
    expect(arp).toContain(b.mac);
  });

  it("rejects unknown commands with the pinned error", () => {
    const cli = makePcCli(new Pc("pc1"));
    expect(cli.exec("frobnicate")).toBe("% Invalid input detected at '^' marker.");
  });

  it("rejects garbage ip address and stores nothing", () => {
    const pc = new Pc("pc1");
    const cli = makePcCli(pc);
    const out = cli.exec("ip address garbage garbage");
    expect(out).toBe("% Invalid input detected at '^' marker.");
    // State gained nothing — no garbage ip/mask, so no 0.0.0.0/0 network.
    expect(pc.getState().ip).toBeNull();
    expect(pc.getState().mask).toBeNull();
  });

  it("walks the mode ladder and prompts follow", () => {
    const cli = new CliEngine({
      name: "X",
      commands: [],
      initialMode: "user",
      enableCommand: true,
    });
    expect(cli.prompt).toBe("X>");
    cli.exec("enable");
    expect(cli.prompt).toBe("X#");
    cli.exec("configure terminal");
    expect(cli.prompt).toBe("X(config)#");
    cli.exec("end");
    expect(cli.prompt).toBe("X#");
    cli.exec("hostname R1");
    expect(cli.prompt).toBe("R1#");

    // PC-style engine: the IOS mode ladder is not available.
    const pcCli = makePcCli(new Pc("pc1"));
    expect(pcCli.exec("enable")).toBe("% Invalid input detected at '^' marker.");
    expect(pcCli.exec("configure terminal")).toBe(
      "% Invalid input detected at '^' marker.",
    );
    expect(pcCli.exec("end")).toBe("% Invalid input detected at '^' marker.");
    expect(pcCli.prompt).toBe("pc1>");
  });
});
