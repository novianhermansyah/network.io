/**
 * A simulated stateful firewall (P4): a router with an ordered ACL per
 * interface direction.
 *
 * Model, deliberately small and deterministic:
 * - An extended ACL is an ordered list of rules matched on protocol,
 *   source prefix, and destination prefix. The first match wins; an
 *   implicit `deny ip any any` closes the list (real IOS behaviour).
 * - An ACL binds to an interface direction (`in out`). Inbound traffic
 *   is filtered on ingress, outbound on egress. Filtered packets are
 *   dropped and counted (`aclVerdicts`, surfaced in state for labs).
 * - "Stateful" is the return-traffic allowance: a permitted flow
 *   (src→dst proto) is remembered, so the matching reverse flow is
 *   permitted without an explicit rule. No TCP state machine — the flow
 *   table is keyed by the (src, dst, proto) triple the engine carries.
 * - NAT overload (PAT, P5): interfaces marked `ip nat inside`/`outside`
 *   translate a transit TCP/UDP packet's source from the inside host to
 *   the outside interface address with a deterministically allocated
 *   port; replies are translated back through the recorded entry. ICMP
 *   transits untranslated (there is no port to PAT on).
 */
import type { DeviceContext, DeviceModel, PortInfo } from "../device";
import type { EthernetFrame, Ipv4Packet, IcmpIpv4Packet } from "../frame";
import { ArpAgent } from "../net/arp";
import { Rib, networkOf, inSubnet } from "../net/rib";
import type { Ipv4, Ipv4Prefix, Mac, PortId } from "../types";
import { deriveMac } from "../types";
import { DEFAULT_TTL } from "./pc";
import { ROUTER_PORT_COUNT } from "./router";
import type { Router } from "./router";

const BROADCAST_MAC = "ff:ff:ff:ff:ff:ff";

/**
 * One extended ACL rule. `source`/`destination` are prefixes or "any".
 * `dport` (P5) restricts a tcp/udp rule to one destination port — the
 * `eq <port>` suffix of IOS extended ACL syntax.
 */
export interface FirewallRule {
  action: "permit" | "deny";
  protocol: "ip" | "icmp" | "tcp" | "udp";
  source: string;
  destination: string;
  /** Destination port match (tcp/udp rules only). */
  dport?: number;
}

/** JSON-serializable snapshot of a firewall's state. */
export interface FirewallState {
  kind: "firewall";
  hostname: string;
  interfaces: {
    port: PortId;
    ip: Ipv4 | null;
    mask: Ipv4 | null;
    up: boolean;
    /** ACL name bound inbound, or null. */
    inAcl: string | null;
    /** ACL name bound outbound, or null. */
    outAcl: string | null;
    /** NAT role of the interface ("inside"/"outside"), or null. */
    nat: "inside" | "outside" | null;
  }[];
  /**
   * Configured ACLs keyed by name, rules in evaluation order. Keyed (not
   * an array) so lab checks can address one directly:
   * `acls[GUARD].rules[0]`, `acls[GUARD].permit` — the lab path grammar
   * only indexes arrays by a `port` field, so a name-keyed map is the
   * checkable shape.
   */
  acls: Record<
    string,
    { rules: FirewallRule[]; permit: number; deny: number }
  >;
  /** Active stateful flow tuples `src>dst/proto`. */
  flows: string[];
  /**
   * NAT overload table (P5): one entry per translated flow, in allocation
   * order. `outsidePort` starts at 1024 and increments deterministically
   * per new flow; an existing (insideIp, insidePort, outsideIp, outsidePort,
   * proto) tuple is reused.
   */
  nat: {
    /** Number of active translation entries (the lab-checkable scalar). */
    count: number;
    translations: {
      proto: "tcp" | "udp";
      insideIp: Ipv4;
      insidePort: number;
      outsideIp: Ipv4;
      outsidePort: number;
      /** The remote (outside-side) destination the flow talks to. */
      remoteIp: Ipv4;
      remotePort: number;
    }[];
  };
}

interface IfaceCfg {
  ip: Ipv4 | null;
  mask: Ipv4 | null;
  up: boolean;
  inAcl: string | null;
  outAcl: string | null;
  nat: "inside" | "outside" | null;
}

interface PendingSend {
  outPort: PortId;
  pkt: Ipv4Packet;
}

/** A flow tuple remembered for stateful return traffic. */
function flowKey(src: Ipv4, dst: Ipv4, proto: string): string {
  return `${src}>${dst}/${proto}`;
}

/** The port carried by a tcp/udp packet (null for icmp). */
function portOf(pkt: Ipv4Packet): number | null {
  return pkt.proto === "icmp" ? null : pkt.payload.srcPort;
}

/** The destination port carried by a tcp/udp packet (null for icmp). */
function dstPortOf(pkt: Ipv4Packet): number | null {
  return pkt.proto === "icmp" ? null : pkt.payload.dstPort;
}

/** Rewrite a packet's transport source (or destination) port in place. */
function withPort(pkt: Ipv4Packet, port: number, dst: boolean): Ipv4Packet {
  if (pkt.proto === "icmp") return pkt;
  const payload = dst
    ? { ...pkt.payload, dstPort: port }
    : { ...pkt.payload, srcPort: port };
  return { ...pkt, payload } as Ipv4Packet;
}

/** Whether `ip` matches `pattern` ("any" matches everything). */
function matchesPrefix(ip: Ipv4, pattern: string): boolean {
  if (pattern === "any") return true;
  const [net, len] = pattern.split("/");
  const mask = len === undefined ? "255.255.255.255" : prefixMask(Number(len));
  return inSubnet(ip, net, mask);
}

function prefixMask(len: number): Ipv4 {
  const n = len <= 0 ? 0 : (~0 << (32 - len)) >>> 0;
  return `${(n >>> 24) & 0xff}.${(n >>> 16) & 0xff}.${(n >>> 8) & 0xff}.${n & 0xff}`;
}

/** Whether `rule` matches one packet. */
function ruleMatches(rule: FirewallRule, pkt: Ipv4Packet): boolean {
  if (rule.protocol !== "ip" && rule.protocol !== pkt.proto) return false;
  if (rule.dport !== undefined) {
    // A port-specific rule only speaks to tcp/udp traffic.
    if (pkt.proto === "icmp") return false;
    if (pkt.payload.dstPort !== rule.dport) return false;
  }
  return matchesPrefix(pkt.src, rule.source) && matchesPrefix(pkt.dst, rule.destination);
}

export class Firewall implements DeviceModel {
  readonly id: string;
  readonly kind = "firewall" as const;
  readonly ports: PortInfo[];
  hostname: string;

  private ctx: DeviceContext | null = null;
  private arpAgent: ArpAgent | null = null;
  private rib = new Rib();
  private readonly ifaces = new Map<PortId, IfaceCfg>();
  private readonly macs = new Map<PortId, Mac>();
  private readonly pending = new Map<Ipv4, PendingSend[]>();
  /** Configured ACLs, name → ordered rules. */
  private readonly acls = new Map<string, FirewallRule[]>();
  /** Per-ACL verdict counters. */
  private readonly verdicts = new Map<string, { permit: number; deny: number }>();
  /** Permitted forward flows (stateful return allowance). */
  private readonly flows = new Set<string>();
  /** NAT overload entries, in allocation order. */
  private readonly natTable: FirewallState["nat"]["translations"] = [];
  /** The next outside port to allocate (deterministic counter). */
  private nextNatPort = 1024;

  constructor(id: string, portCount: number = ROUTER_PORT_COUNT) {
    this.id = id;
    this.hostname = id;
    this.ports = Array.from({ length: portCount }, (_, i) => ({
      id: `Gi0/${i}`,
    }));
  }

  // ---- configuration -------------------------------------------------

  /** Configure `port` (exact name). Unspecified fields keep their value. */
  setInterface(
    port: PortId,
    cfg: { ip?: Ipv4; mask?: Ipv4; up?: boolean },
  ): void {
    const cur = this.iface(port);
    const next: IfaceCfg = {
      ...cur,
      ip: cfg.ip !== undefined ? cfg.ip : cur.ip,
      mask: cfg.mask !== undefined ? cfg.mask : cur.mask,
      up: cfg.up !== undefined ? cfg.up : cur.up,
    };
    this.ifaces.set(port, next);
    this.rib = this.buildRib();
  }

  /** Bind an ACL to a port direction. `null` clears the binding. */
  setAclBinding(port: PortId, dir: "in" | "out", acl: string | null): void {
    const cur = this.iface(port);
    this.ifaces.set(port, { ...cur, [dir === "in" ? "inAcl" : "outAcl"]: acl });
  }

  /** Mark a port's NAT role. `null` clears it. */
  setNat(port: PortId, role: "inside" | "outside" | null): void {
    const cur = this.iface(port);
    this.ifaces.set(port, { ...cur, nat: role });
  }

  /** Append a rule to (or create) the named ACL. */
  addRule(acl: string, rule: FirewallRule): void {
    let list = this.acls.get(acl);
    if (!list) {
      list = [];
      this.acls.set(acl, list);
    }
    list.push(rule);
  }

  /** Remove every rule from `acl`, keeping the ACL bound. */
  clearAcl(acl: string): void {
    this.acls.set(acl, []);
  }

  hasAcl(name: string): boolean {
    return this.acls.has(name);
  }

  // ---- engine --------------------------------------------------------

  attach(ctx: DeviceContext): void {
    this.ctx = ctx;
    this.arpAgent = new ArpAgent({
      now: () => ctx.now(),
      localMac: (ip) => {
        for (const [port, cfg] of this.ifaces) {
          if (cfg.ip === ip) return this.macOf(port);
        }
        return null;
      },
      sendTo: (port, pkt) => {
        const mac = this.macOf(port);
        if (!pkt.senderMac) pkt.senderMac = mac;
        if (!pkt.senderIp) pkt.senderIp = this.iface(port).ip ?? "0.0.0.0";
        const dstMac =
          pkt.op === "request" ? BROADCAST_MAC : (pkt.targetMac ?? BROADCAST_MAC);
        ctx.send(port, {
          kind: "ethernet",
          srcMac: mac,
          dstMac,
          vlan: null,
          forwardCount: 0,
          payload: pkt,
        });
      },
      onResolved: (ip, mac) => {
        const queue = this.pending.get(ip);
        if (queue === undefined || mac === null) return;
        this.pending.delete(ip);
        for (const { outPort, pkt } of queue) this.sendFrame(outPort, mac, pkt);
      },
    });
  }

  onFrame(port: PortId, frame: EthernetFrame): void {
    const cfg = this.iface(port);
    if (!cfg.up) return;
    if (frame.dstMac !== this.macOf(port) && frame.dstMac !== BROADCAST_MAC) {
      return;
    }
    const p = frame.payload;
    if (p.kind === "arp") {
      this.arpAgent?.onArpPacket(port, p);
      return;
    }
    if (p.kind !== "ipv4") return;

    // Reverse NAT first: a reply to a translated inside flow comes back
    // addressed to the outside interface (one of our own IPs), so rewrite
    // it to the inside host before the local-IP or transit paths.
    const inbound = this.natInbound(p);
    if (inbound !== null) {
      if (!this.permit(cfg.inAcl, inbound, "in")) return;
      this.forward(port, inbound);
      return;
    }

    const localIp = this.ipOf(p.dst);
    if (localIp !== null) {
      if (p.proto !== "icmp") return; // firewalls do not listen on TCP/UDP
      this.answerEcho(p, localIp, port);
      return;
    }
    // Transit: inbound filtering happens before routing.
    if (!this.permit(cfg.inAcl, p, "in")) return;
    this.forward(port, p);
  }

  onLinkState(_port: PortId, _up: boolean): void {
    // Link state does not affect routing decisions here.
  }

  getState(): FirewallState {
    const interfaces = this.ports.map(({ id }) => {
      const cfg = this.iface(id);
      return {
        port: id,
        ip: cfg.ip,
        mask: cfg.mask,
        up: cfg.up,
        inAcl: cfg.inAcl,
        outAcl: cfg.outAcl,
        nat: cfg.nat,
      };
    });
    const acls: FirewallState["acls"] = {};
    for (const [name, rules] of this.acls) {
      const v = this.verdicts.get(name) ?? { permit: 0, deny: 0 };
      acls[name] = {
        rules: rules.map((r) => ({ ...r })),
        permit: v.permit,
        deny: v.deny,
      };
    }
    return {
      kind: "firewall",
      hostname: this.hostname,
      interfaces,
      acls,
      flows: [...this.flows],
      nat: {
        count: this.natTable.length,
        translations: this.natTable.map((e) => ({ ...e })),
      },
    };
  }

  // ---- internals -----------------------------------------------------

  private iface(port: PortId): IfaceCfg {
    return (
      this.ifaces.get(port) ?? {
        ip: null,
        mask: null,
        up: true,
        inAcl: null,
        outAcl: null,
        nat: null,
      }
    );
  }

  private macOf(port: PortId): Mac {
    let mac = this.macs.get(port);
    if (!mac) {
      mac = deriveMac(this.id, port);
      this.macs.set(port, mac);
    }
    return mac;
  }

  private ipOf(ip: Ipv4): PortId | null {
    for (const [port, cfg] of this.ifaces) {
      if (cfg.ip === ip) return port;
    }
    return null;
  }

  private buildRib(): Rib {
    const rib = new Rib();
    for (const [port, cfg] of this.ifaces) {
      if (cfg.ip !== null && cfg.mask !== null) {
        rib.addConnected(networkOf(cfg.ip, cfg.mask), port);
      }
    }
    return rib;
  }

  /**
   * Evaluate the ACL bound to `dir` for `pkt`. A null ACL permits (no
   * filtering configured). An ACL is stateful: a permitted flow's reverse
   * direction is permitted even if the ACL would deny it, and the reverse
   * flow is recorded when the forward one passes.
   */
  private permit(acl: string | null, pkt: Ipv4Packet, dir: "in" | "out"): boolean {
    if (acl === null) return true;
    const rules = this.acls.get(acl) ?? [];
    const reverse = flowKey(pkt.dst, pkt.src, pkt.proto);
    if (this.flows.has(reverse)) {
      this.count(acl, true);
      return true;
    }
    for (const rule of rules) {
      if (!ruleMatches(rule, pkt)) continue;
      if (rule.action === "deny") {
        this.count(acl, false);
        return false;
      }
      this.flows.add(flowKey(pkt.src, pkt.dst, pkt.proto));
      this.count(acl, true);
      return true;
    }
    // Implicit deny at the end of every ACL.
    this.count(acl, false);
    return false;
  }

  private count(acl: string, ok: boolean): void {
    const v = this.verdicts.get(acl) ?? { permit: 0, deny: 0 };
    if (ok) v.permit += 1;
    else v.deny += 1;
    this.verdicts.set(acl, v);
  }

  
  private forward(_inPort: PortId, pkt: Ipv4Packet): void {
    const route = this.rib.lookup(pkt.dst);
    if (route === null) {
      this.ctx?.log("no route to " + pkt.dst);
      return;
    }
    const ttl = pkt.ttl - 1;
    if (ttl <= 0) {
      this.ctx?.log("ttl expired");
      return;
    }
    const egress = this.egressFor(pkt.dst);
    if (egress === null) {
      this.ctx?.log("no route to " + pkt.dst);
      return;
    }
    // Outbound filtering applies to transit traffic leaving the box.
    if (!this.permit(this.iface(egress.outPort).outAcl, pkt, "out")) return;
    // NAT overload when the packet leaves an outside port bound for
    // outside while it came from an inside one.
    const translated = this.natOutbound(_inPort, egress.outPort, pkt);
    this.sendIp(egress.outPort, egress.nextHop, { ...translated, ttl });
  }

  // ---- NAT overload (PAT) --------------------------------------------

  /**
   * Outbound translation: packet leaving `outPort` (marked outside) that
   * arrived on `inPort` (marked inside) gets its source address/port
   * rewritten to the outside interface and a deterministic port. Returns
   * the packet unchanged when translation does not apply (icmp, same
   * side, unmarked ports).
   */
  private natOutbound(
    inPort: PortId,
    outPort: PortId,
    pkt: Ipv4Packet,
  ): Ipv4Packet {
    const src = this.iface(inPort);
    const dst = this.iface(outPort);
    if (src.nat !== "inside" || dst.nat !== "outside") return pkt;
    const insidePort = portOf(pkt);
    if (insidePort === null || pkt.proto === "icmp") return pkt;
    const outsideIp = dst.ip;
    if (outsideIp === null) return pkt;
    const remotePort = dstPortOf(pkt) as number;

    // Reuse an existing entry for the same flow tuple.
    let entry = this.natTable.find(
      (e) =>
        e.proto === pkt.proto &&
        e.insideIp === pkt.src &&
        e.insidePort === insidePort &&
        e.outsideIp === outsideIp &&
        e.remoteIp === pkt.dst &&
        e.remotePort === remotePort,
    );
    if (!entry) {
      entry = {
        proto: pkt.proto,
        insideIp: pkt.src,
        insidePort,
        outsideIp,
        outsidePort: this.nextNatPort++,
        remoteIp: pkt.dst,
        remotePort,
      };
      this.natTable.push(entry);
    }
    const moved = withPort(pkt, entry.outsidePort, false);
    return { ...moved, src: outsideIp } as Ipv4Packet;
  }

  /**
   * Inbound translation: a packet destined to the outside interface's
   * address (or any of our addresses) whose (proto, dstPort) matches a
   * produced outside port is a reply to a translated inside flow; rewrite
   * the destination back to the inside host and port. Returns null when
   * no entry matches (the packet is not NAT-return traffic).
   */
  private natInbound(pkt: Ipv4Packet): Ipv4Packet | null {
    if (pkt.proto === "icmp") return null;
    const dstPort = dstPortOf(pkt) as number;
    const entry = this.natTable.find(
      (e) =>
        e.proto === pkt.proto &&
        e.outsideIp === pkt.dst &&
        e.outsidePort === dstPort &&
        e.remoteIp === pkt.src,
    );
    if (!entry) return null;
    const moved = withPort(pkt, entry.insidePort, true);
    return { ...moved, dst: entry.insideIp } as Ipv4Packet;
  }

  /** Which port serves `dst`, and the next hop to ARP for. */
  private egressFor(dst: Ipv4): { outPort: PortId; nextHop: Ipv4 } | null {
    const route = this.rib.lookup(dst);
    if (route === null) return null;
    if ("outPort" in route.via) {
      const cfg = this.iface(route.via.outPort);
      if (cfg.ip === null || cfg.mask === null) return null;
      return { outPort: route.via.outPort, nextHop: dst };
    }
    // via nextHop: find the port whose subnet contains the next hop.
    for (const [port, cfg] of this.ifaces) {
      if (cfg.ip !== null && cfg.mask !== null && inSubnet(route.via.nextHop, cfg.ip, cfg.mask)) {
        return { outPort: port, nextHop: route.via.nextHop };
      }
    }
    return null;
  }

  private sendIp(outPort: PortId, nextHop: Ipv4, pkt: Ipv4Packet): void {
    const mac = this.arpAgent?.lookup(nextHop) ?? null;
    if (mac === null) {
      let queue = this.pending.get(nextHop);
      if (!queue) {
        queue = [];
        this.pending.set(nextHop, queue);
      }
      queue.push({ outPort, pkt });
      this.arpAgent?.resolve(outPort, nextHop);
      return;
    }
    this.sendFrame(outPort, mac, pkt);
  }

  /**
   * Emit one IPv4 packet to an already-resolved `dstMac`. ARP-resolution
   * callbacks report the resolved MAC as their second argument, so the
   * queued path calls this with a real MAC.
   */
  private sendFrame(outPort: PortId, dstMac: Mac, pkt: Ipv4Packet): void {
    this.ctx?.send(outPort, {
      kind: "ethernet",
      srcMac: this.macOf(outPort),
      dstMac,
      vlan: null,
      forwardCount: 0,
      payload: pkt,
    });
  }

  /** Answer an echo request addressed to one of our interface IPs. */
  private answerEcho(req: IcmpIpv4Packet, localIp: Ipv4, port: PortId): void {
    const mac = this.arpAgent?.lookup(req.src) ?? null;
    if (mac === null) {
      // Resolve the requester first; the reply is not time-critical and
      // ARP clears immediately on a directly-connected peer.
      this.arpAgent?.resolve(port, req.src);
      this.ctx?.log(`firewall ${this.id}: arp pending for echo to ${req.src}`);
      return;
    }
    this.sendFrame(port, mac, {
      kind: "ipv4",
      src: localIp,
      dst: req.src,
      ttl: DEFAULT_TTL,
      proto: "icmp",
      payload: {
        kind: "icmp-echo",
        id: req.payload.id,
        seq: req.payload.seq,
      },
    });
  }
}