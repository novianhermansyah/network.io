import type { Firewall, FirewallRule } from "../devices/firewall";
import { parsePort } from "../frame";
import { CliEngine } from "./engine";
import type { CommandDef } from "./registry";
import { isIpv4, isPrefix } from "./validators";

const ERR_NOMATCH = "% Invalid input detected at '^' marker.";

/** Accept `any`, a prefix, or a bare IPv4 (normalized to /32). */
function normPrefix(s: string): string | null {
  if (s === "any") return "any";
  if (isPrefix(s)) return s;
  if (isIpv4(s)) return `${s}/32`;
  return null;
}

/**
 * The firewall command set: interface addressing, extended-ACL authoring
 * and binding, plus show commands. ACL rules attach to the ACL name most
 * recently opened with `ip access-list extended <name>`; that context is
 * per-CLI (closed over here), never module-global, so two firewalls in
 * one topology cannot cross-contaminate.
 */
export function makeFirewallCli(fw: Firewall): CliEngine {
  /** The ACL that `permit`/`deny` rules attach to (per-CLI context). */
  let currentAcl: string | null = null;

  /** Parse + append one rule to the current ACL. */
  function addRule(
    action: "permit" | "deny",
    args: Record<string, string>,
  ): string | void {
    if (currentAcl === null) return ERR_NOMATCH;
    const proto = args.proto;
    if (proto !== "ip" && proto !== "icmp" && proto !== "tcp" && proto !== "udp") {
      return ERR_NOMATCH;
    }
    const source = normPrefix(args.src);
    const destination = normPrefix(args.dst);
    if (source === null || destination === null) return ERR_NOMATCH;
    const rule: FirewallRule = {
      action,
      protocol: proto,
      source,
      destination,
    };
    // `eq <port>` suffix restricts tcp/udp rules to a destination port.
    if (args.op === "eq" && (proto === "tcp" || proto === "udp")) {
      const port = parsePort(args.dport ?? "");
      if (port === null) return ERR_NOMATCH;
      rule.dport = port;
    }
    fw.addRule(currentAcl, rule);
  }

  const commands: CommandDef[] = [
    {
      pattern: "interface <name>",
      modes: ["config"],
      help: "Select an interface",
      run: (args, ctx) => {
        if (!fw.ports.some((p) => p.id === args.name)) return ERR_NOMATCH;
        ctx.setMode("config-if", { interface: args.name });
      },
    },
    {
      pattern: "ip address <ip> <mask>",
      modes: ["config-if"],
      help: "Set the interface IP address",
      run: (args, ctx) => {
        const port = ctx.currentInterface();
        if (port === null) return ERR_NOMATCH;
        if (!isIpv4(args.ip) || !isIpv4(args.mask)) return ERR_NOMATCH;
        fw.setInterface(port, { ip: args.ip, mask: args.mask });
      },
    },
    {
      pattern: "ip nat inside",
      modes: ["config-if"],
      help: "Mark the interface as NAT inside",
      run: (_args, ctx) => {
        const port = ctx.currentInterface();
        if (port === null) return ERR_NOMATCH;
        fw.setNat(port, "inside");
      },
    },
    {
      pattern: "ip nat outside",
      modes: ["config-if"],
      help: "Mark the interface as NAT outside",
      run: (_args, ctx) => {
        const port = ctx.currentInterface();
        if (port === null) return ERR_NOMATCH;
        fw.setNat(port, "outside");
      },
    },
    {
      pattern: "ip access-group <acl> <dir>",
      modes: ["config-if"],
      help: "Bind an ACL to the interface (in|out)",
      run: (args, ctx) => {
        const port = ctx.currentInterface();
        if (port === null) return ERR_NOMATCH;
        if (args.dir !== "in" && args.dir !== "out") return ERR_NOMATCH;
        if (!fw.hasAcl(args.acl)) return ERR_NOMATCH;
        fw.setAclBinding(port, args.dir, args.acl);
      },
    },
    {
      pattern: "ip access-list extended <name>",
      modes: ["config"],
      help: "Create or clear an extended ACL",
      run: (args) => {
        if (!fw.hasAcl(args.name)) fw.clearAcl(args.name);
        currentAcl = args.name;
      },
    },
    {
      pattern: "permit <proto> <src> <dst>",
      modes: ["config"],
      help: "Append a permit rule to the current ACL",
      run: (args) => addRule("permit", args),
    },
    {
      pattern: "deny <proto> <src> <dst>",
      modes: ["config"],
      help: "Append a deny rule to the current ACL",
      run: (args) => addRule("deny", args),
    },
    {
      pattern: "permit port <proto> <src> <dst> <dport>",
      modes: ["config"],
      help: "Append a port-restricted permit rule",
      run: (args) => addRule("permit", { ...args, op: "eq" }),
    },
    {
      pattern: "deny port <proto> <src> <dst> <dport>",
      modes: ["config"],
      help: "Append a port-restricted deny rule",
      run: (args) => addRule("deny", { ...args, op: "eq" }),
    },
    {
      pattern: "show access-lists",
      modes: ["user", "privileged"],
      help: "Show configured ACLs",
      run: () => {
        const st = fw.getState();
        const names = Object.keys(st.acls);
        if (names.length === 0) return "No access lists configured.";
        return names
          .map((name) => {
            const rules = st.acls[name].rules.map(
              (r) =>
                `${r.action} ${r.protocol} ${r.source} ${r.destination}` +
                (r.dport !== undefined ? ` eq ${r.dport}` : ""),
            );
            return `${name}:\n${rules.join("\n")}`;
          })
          .join("\n");
      },
    },
    {
      pattern: "show access-lists counters",
      modes: ["user", "privileged"],
      help: "Show per-ACL permit/deny counters",
      run: () => {
        const st = fw.getState();
        const names = Object.keys(st.acls);
        if (names.length === 0) return "No ACL counters.";
        return names
          .map((n) => `${n}: permit ${st.acls[n].permit}, deny ${st.acls[n].deny}`)
          .join("\n");
      },
    },
    {
      pattern: "show ip nat translations",
      modes: ["user", "privileged"],
      help: "Show the NAT overload translation table",
      run: () => {
        const rows = fw.getState().nat.translations;
        if (rows.length === 0) return "No NAT translations.";
        return rows
          .map(
            (t) =>
              `${t.proto} ${t.insideIp}:${t.insidePort} -> ${t.outsideIp}:${t.outsidePort}  (${t.remoteIp}:${t.remotePort})`,
          )
          .join("\n");
      },
    },
    {
      pattern: "show ip interface brief",
      modes: ["user", "privileged"],
      help: "Show interface addresses",
      run: () =>
        fw
          .getState()
          .interfaces.map(
            (i) =>
              `${i.port.padEnd(8)} ${i.ip ?? "unassigned"}/${i.mask ?? ""} ${
                i.up ? "up" : "down"
              }`,
          )
          .join("\n"),
    },
  ];

  return new CliEngine({
    name: fw.hostname,
    commands,
    initialMode: "user",
    enableCommand: true,
    onHostnameChange: (n) => {
      fw.hostname = n;
    },
  });
}