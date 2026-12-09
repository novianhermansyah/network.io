/**
 * The lab check engine: evaluates `LabCheck`s against a running `SimHost`.
 *
 * READ-ONLY over the simulation (Review Focus 4): the engine never
 * mutates sim or store state. Structured predicates (`config-match` and
 * `state` — identical by design, the distinction is authorial intent)
 * read the device's `getState()` mirror from a snapshot; the
 * connectivity check runs the target-resolved `ping` through the
 * `from` device's own CLI, so its traffic and its ARP / virtual-clock
 * traces are attributed exactly like a learner-typed command.
 *
 * This module is pure TypeScript and DOM-free, like `src/core/**`.
 */
import type { PcState } from "../core/devices/pc";
import type { SimSnapshot } from "../core/snapshot";
import type { SimHost } from "../core/worker/host";
import { evalPath } from "./paths";
import type { LabCheck, LabObjective } from "./schema";

/** The verdict of one check plus a human-readable, English explanation. */
export type CheckResult = { pass: boolean; detail: string };

/** One objective's identity and guide text paired with its verdict. */
export type ObjectiveResult = {
  id: string;
  title: string;
  text: string;
  result: CheckResult;
};

/** A structured predicate check (`config-match` or `state`). */
type PredicateCheck = Exclude<LabCheck, { type: "connectivity" }>;

/**
 * Correlation id for the engine's internal host requests. The checker
 * never reads response ids, so a constant keeps every evaluation a pure
 * function of the world.
 */
const REQ_ID = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural equality over JSON values (strict: 10 is not "10"). */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (isRecord(a) && isRecord(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return (
      ka.length === kb.length &&
      ka.every(
        (k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]),
      )
    );
  }
  return false;
}

/** Render a value for a fail detail (JSON, with a plain fallback). */
function json(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

/** The `Success rate is ...` line of a ping output, or null when absent. */
function successRateLine(cliOutput: string): string | null {
  for (const line of cliOutput.split("\n")) {
    if (line.startsWith("Success rate is")) return line;
  }
  return null;
}

/** Read the world through the host's snapshot seam. */
function fetchSnapshot(
  host: SimHost,
): { snapshot: SimSnapshot } | { error: string } {
  const res = host.handle({ id: REQ_ID, type: "snapshot" });
  return res.ok ? { snapshot: res.snapshot } : { error: res.error };
}

/** Apply one predicate op to a resolved leaf. `found` is already true. */
function applyOp(
  path: string,
  op: PredicateCheck["op"],
  expected: unknown,
  actual: unknown,
): CheckResult {
  const okResult: CheckResult = { pass: true, detail: `path '${path}': ok` };
  if (op === "exists") return okResult; // found === true; value ignored
  if (expected === undefined) {
    return { pass: false, detail: `op '${op}' requires a value` };
  }
  switch (op) {
    case "eq":
      return deepEqual(actual, expected)
        ? okResult
        : {
            pass: false,
            detail: `path '${path}': expected ${json(expected)}, got ${json(actual)}`,
          };
    case "contains": {
      // `allowedVlans: null` means ALL — ALL contains everything (pinned).
      if (actual === null && path.split(".").pop() === "allowedVlans") {
        return okResult;
      }
      const hit = Array.isArray(actual)
        ? actual.some((member) => deepEqual(member, expected))
        : typeof actual === "string"
          ? actual.includes(String(expected))
          : false;
      return hit
        ? okResult
        : {
            pass: false,
            detail: `path '${path}': expected to contain ${json(expected)}, got ${json(actual)}`,
          };
    }
    case "matches": {
      if (typeof expected !== "string") {
        return { pass: false, detail: `op 'matches' requires a string pattern` };
      }
      let re: RegExp;
      try {
        re = new RegExp(expected);
      } catch {
        return {
          pass: false,
          detail: `path '${path}': invalid pattern ${json(expected)}`,
        };
      }
      return typeof actual === "string" && re.test(actual)
        ? okResult
        : {
            pass: false,
            detail: `path '${path}': expected to match ${json(expected)}, got ${json(actual)}`,
          };
    }
    case "gte":
      return typeof actual === "number" &&
        typeof expected === "number" &&
        actual >= expected
        ? okResult
        : {
            pass: false,
            detail: `path '${path}': expected >= ${json(expected)}, got ${json(actual)}`,
          };
  }
}

/** Evaluate a structured predicate over the device's `getState()` mirror. */
function evaluatePredicate(host: SimHost, check: PredicateCheck): CheckResult {
  const got = fetchSnapshot(host);
  if ("error" in got) {
    return { pass: false, detail: `snapshot unavailable: ${got.error}` };
  }
  const device = got.snapshot.devices.find((d) => d.id === check.device);
  if (!device) {
    return { pass: false, detail: `unknown device '${check.device}'` };
  }
  const found = evalPath(device.state, check.path);
  if (!found.found) {
    return { pass: false, detail: `path '${check.path}' not found` };
  }
  return applyOp(check.path, check.op, check.value, found.value);
}

/**
 * Evaluate connectivity: resolve `to`'s current IP from the snapshot,
 * then run `ping <ip>` on the `from` device through the CLI seam. PASS
 * iff the output contains `Success rate is 100 percent`.
 */
function evaluateConnectivity(
  host: SimHost,
  check: {
    from: string;
    to: string;
    proto?: "icmp" | "tcp" | "udp";
    port?: number;
    expect?: "pass" | "fail";
  },
): CheckResult {
  // A fail-check inverts the verdict of the underlying probe.
  if (check.expect === "fail") {
    if (check.proto === "tcp" || check.proto === "udp") {
      const inner = evaluateTransport(
        host,
        check.from,
        check.to,
        check.proto,
        check.port ?? 0,
      );
      return {
        pass: !inner.pass,
        detail: `expected FAIL: ${inner.detail}`,
      };
    }
    return {
      pass: false,
      detail: "expect \"fail\" is only supported for tcp/udp probes",
    };
  }
  if (check.proto === "tcp" || check.proto === "udp") {
    return evaluateTransport(host, check.from, check.to, check.proto, check.port ?? 0);
  }
  const got = fetchSnapshot(host);
  if ("error" in got) {
    return { pass: false, detail: `snapshot unavailable: ${got.error}` };
  }
  const devices = got.snapshot.devices;
  const from = devices.find((d) => d.id === check.from);
  if (!from) {
    return { pass: false, detail: `unknown device '${check.from}'` };
  }
  const to = devices.find((d) => d.id === check.to);
  if (!to) {
    return { pass: false, detail: `unknown device '${check.to}'` };
  }
  // Connectivity targets are end hosts: PC, laptop, and server (P4 added
  // the latter two). Infrastructure devices are not ping targets in labs.
  if (to.kind !== "pc" && to.kind !== "laptop" && to.kind !== "server") {
    return { pass: false, detail: "connectivity target must be a PC in v1" };
  }
  const toIp = (to.state as PcState).ip;
  if (toIp === null) {
    return {
      pass: false,
      detail: `connectivity target '${check.to}' has no ip configured`,
    };
  }
  // `from` pings through its own CLI (these kinds all have a `ping` command).
  if (
    from.kind !== "pc" &&
    from.kind !== "router" &&
    from.kind !== "laptop" &&
    from.kind !== "server"
  ) {
    return {
      pass: false,
      detail: `connectivity source '${check.from}' must be a pc or router`,
    };
  }
  const res = host.handle({
    id: REQ_ID,
    type: "cli",
    deviceId: check.from,
    line: `ping ${toIp}`,
  });
  if (!res.ok) {
    return { pass: false, detail: `ping ${toIp} failed: ${res.error}` };
  }
  const output = res.cliOutput ?? "";
  const line = successRateLine(output);
  return {
    pass: output.includes("Success rate is 100 percent"),
    detail: `ping ${toIp}: ${line ?? "no ping result"}`,
  };
}

/**
 * Evaluate a TCP/UDP connectivity check: resolve `to`'s current IP, run
 * one transport probe from `from`, and PASS iff a reply came back.
 */
function evaluateTransport(
  host: SimHost,
  fromId: string,
  toId: string,
  proto: "tcp" | "udp",
  port: number,
): CheckResult {
  const got = fetchSnapshot(host);
  if ("error" in got) {
    return { pass: false, detail: `snapshot unavailable: ${got.error}` };
  }
  const devices = got.snapshot.devices;
  const from = devices.find((d) => d.id === fromId);
  if (!from) return { pass: false, detail: `unknown device '${fromId}'` };
  const to = devices.find((d) => d.id === toId);
  if (!to) return { pass: false, detail: `unknown device '${toId}'` };
  if (to.kind !== "pc" && to.kind !== "laptop" && to.kind !== "server") {
    return { pass: false, detail: "transport target must be a PC, laptop, or server" };
  }
  const toIp = (to.state as PcState).ip;
  if (toIp === null) {
    return { pass: false, detail: `transport target '${toId}' has no ip configured` };
  }
  if (from.kind !== "pc" && from.kind !== "laptop" && from.kind !== "server") {
    return {
      pass: false,
      detail: `transport source '${fromId}' must be a pc, laptop, or server`,
    };
  }
  const res = host.handle({
    id: REQ_ID,
    type: "probe",
    deviceId: fromId,
    proto,
    dst: toIp,
    port,
  });
  if (!res.ok || res.probe === undefined) {
    return {
      pass: false,
      detail: `probe ${proto}/${port} failed: ${res.ok ? "no result" : res.error}`,
    };
  }
  return {
    pass: res.probe.success,
    detail: `${proto} ${toIp}:${port}: ${res.probe.received}/${res.probe.sent} replies`,
  };
}

/** Evaluate one check against the host's current world. */
export function evaluateCheck(host: SimHost, check: LabCheck): CheckResult {
  return check.type === "connectivity"
    ? evaluateConnectivity(host, check)
    : evaluatePredicate(host, check);
}

/** Evaluate every objective in order, pairing each with its verdict. */
export function evaluateLab(
  host: SimHost,
  objectives: LabObjective[],
): ObjectiveResult[] {
  return objectives.map((o) => ({
    id: o.id,
    title: o.title,
    text: o.text,
    result: evaluateCheck(host, o.check),
  }));
}
