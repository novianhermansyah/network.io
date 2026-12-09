/**
 * The `netlab/1` lab file format: schema types plus a strict validator.
 *
 * This is the FREEZE POINT for the community file format. Evolution is
 * add-only: new optional fields may appear in future documents, so unknown
 * fields here are ignored rather than rejected. `parseLab` validates the
 * SHAPE of a document only — check `path` strings are opaque non-empty
 * strings whose grammar and semantics belong to the check engine.
 *
 * This module is pure TypeScript and DOM-free, like `src/core/**`.
 */
import { DEVICE_KINDS, isDeviceKind } from "../core/types";
import type { DeviceKind, EndpointRef } from "../core/types";

export interface LabDoc {
  schema: "netlab/1";
  meta: {
    title: string;
    author?: string;
    difficulty?: 1 | 2 | 3 | 4 | 5;
    tags?: string[];
    /**
     * The lab format minor version the document was written against
     * (add-only evolution of `netlab/1`). Optional; readers use it to
     * warn on newer documents rather than fail them.
     */
    formatVersion?: number;
  };
  topology: {
    devices: { id: string; kind: DeviceKind; cell: [number, number]; rot?: 0 | 90 | 180 | 270 }[];
    links: { a: EndpointRef; b: EndpointRef }[];
  };
  /** deviceId → CLI lines applied when the lab starts. */
  initialConfig?: Record<string, string[]>;
  /** Ordered learning objectives, each pinned to one auto-checked check. */
  objectives: LabObjective[];
  hints?: { for: string; text: string }[];
}

export interface LabObjective {
  id: string;
  title: string;
  /** Guide instruction shown to the learner (multi-line, preserved verbatim). */
  text: string;
  check: LabCheck;
}

export type LabCheck =
  | {
      type: "connectivity";
      from: string;
      to: string;
      /** `icmp` (ping, default) or a transport probe on `port`. */
      proto?: "icmp" | "tcp" | "udp";
      /** Destination port for tcp/udp probes (required then, ignored for icmp). */
      port?: number;
      /**
       * `"pass"` (default) or `"fail"`: a fail-check passes only when the
       * probe does NOT succeed (blocked traffic), so a lab can prove a
       * deny rule actually bites.
       */
      expect?: "pass" | "fail";
    }
  | {
      type: "config-match";
      device: string;
      path: string;
      op: "eq" | "contains" | "matches" | "exists" | "gte";
      value?: unknown;
    }
  | {
      type: "state";
      device: string;
      path: string;
      op: "eq" | "contains" | "matches" | "exists" | "gte";
      value?: unknown;
    };

/** Thrown by `parseLab`, listing every problem found in one pass. */
export class LabValidationError extends Error {
  constructor(public errors: string[]) {
    super(`lab validation failed with ${errors.length} problem(s): ${errors.join("; ")}`);
    this.name = "LabValidationError";
  }
}

const SCHEMA_ID = "netlab/1";
/**
 * Upper bound on a lab document's JSON size (characters). A community lab
 * must never be able to hang the parser or exhaust memory; real labs are
 * a few tens of KB, so 1 MiB is generous.
 */
export const MAX_LAB_CHARS = 1_048_576;
const CHECK_TYPES = ["connectivity", "config-match", "state"] as const;
const CHECK_OPS = ["eq", "contains", "matches", "exists", "gte"] as const;
const ROTATIONS = [0, 90, 180, 270] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Suffix naming the offending value, or empty when the field is missing. */
function describeValue(value: unknown): string {
  return value === undefined ? "" : ` (got ${JSON.stringify(value)})`;
}

/**
 * Parse and validate a `netlab/1` lab document.
 *
 * Validates the document's SHAPE only (types, required fields, enums, and
 * referential links: link endpoints, `check.device`, connectivity
 * `check.from`/`check.to`, and `initialConfig` keys → device ids; hint
 * `for` → objective ids). Check `path` grammar is not interpreted here.
 *
 * Throws `LabValidationError` listing ALL problems found — a document is
 * never partially loaded.
 */
export function parseLab(json: unknown): LabDoc {
  if (typeof json === "string" && json.length > MAX_LAB_CHARS) {
    throw new LabValidationError([
      `lab: document exceeds the ${MAX_LAB_CHARS}-character limit (${json.length})`,
    ]);
  }
  if (!isRecord(json)) {
    throw new LabValidationError(["lab: must be a JSON object"]);
  }
  const errors: string[] = [];
  if (json.schema !== SCHEMA_ID) {
    errors.push(`schema: must be exactly "${SCHEMA_ID}"${describeValue(json.schema)}`);
  }
  validateMeta(json.meta, errors);
  const deviceIds = validateTopology(json.topology, errors);
  validateInitialConfig(json.initialConfig, deviceIds, errors);
  const objectiveIds = validateObjectives(json.objectives, deviceIds, errors);
  validateHints(json.hints, objectiveIds, errors);
  if (errors.length > 0) {
    throw new LabValidationError(errors);
  }
  return json as unknown as LabDoc;
}

function validateMeta(value: unknown, errors: string[]): void {
  if (!isRecord(value)) {
    errors.push("meta: must be an object");
    return;
  }
  if (!isNonEmptyString(value.title)) {
    errors.push(`meta.title: must be a non-empty string${describeValue(value.title)}`);
  }
  if (value.author !== undefined && typeof value.author !== "string") {
    errors.push(`meta.author: must be a string${describeValue(value.author)}`);
  }
  if (value.difficulty !== undefined) {
    const d = value.difficulty;
    if (typeof d !== "number" || !Number.isInteger(d) || d < 1 || d > 5) {
      errors.push(`meta.difficulty: must be an integer from 1 to 5${describeValue(d)}`);
    }
  }
  if (value.tags !== undefined) {
    if (!Array.isArray(value.tags) || value.tags.some((t) => typeof t !== "string")) {
      errors.push(`meta.tags: must be an array of strings${describeValue(value.tags)}`);
    }
  }
  if (value.formatVersion !== undefined) {
    const v = value.formatVersion;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
      errors.push(`meta.formatVersion: must be a positive integer${describeValue(v)}`);
    }
  }
}

function validateTopology(value: unknown, errors: string[]): Set<string> {
  const deviceIds = new Set<string>();
  if (!isRecord(value)) {
    errors.push("topology: must be an object");
    return deviceIds;
  }
  const devices = value.devices;
  if (!Array.isArray(devices)) {
    errors.push(`topology.devices: must be an array${describeValue(devices)}`);
  } else {
    devices.forEach((device, i) => {
      const p = `topology.devices[${i}]`;
      if (!isRecord(device)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (!isNonEmptyString(device.id)) {
        errors.push(`${p}.id: must be a non-empty string${describeValue(device.id)}`);
      } else if (deviceIds.has(device.id)) {
        errors.push(`${p}.id: duplicate device id ${JSON.stringify(device.id)}`);
      } else {
        deviceIds.add(device.id);
      }
      if (!isDeviceKind(device.kind)) {
        errors.push(
          `${p}.kind: must be one of ${DEVICE_KINDS.map((k) => `"${k}"`).join(", ")}${describeValue(device.kind)}`,
        );
      }
      const cell = device.cell;
      const cellOk =
        Array.isArray(cell) &&
        cell.length === 2 &&
        cell.every((c) => typeof c === "number" && Number.isInteger(c));
      if (!cellOk) {
        errors.push(`${p}.cell: must be [x, y] with integer coordinates${describeValue(cell)}`);
      }
      if (device.rot !== undefined && !ROTATIONS.includes(device.rot as (typeof ROTATIONS)[number])) {
        errors.push(`${p}.rot: must be 0, 90, 180, or 270${describeValue(device.rot)}`);
      }
    });
  }
  const links = value.links;
  if (!Array.isArray(links)) {
    errors.push(`topology.links: must be an array${describeValue(links)}`);
  } else {
    links.forEach((link, i) => {
      const p = `topology.links[${i}]`;
      if (!isRecord(link)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      validateEndpoint(link.a, `${p}.a`, deviceIds, errors);
      validateEndpoint(link.b, `${p}.b`, deviceIds, errors);
    });
  }
  return deviceIds;
}

function validateEndpoint(
  value: unknown,
  path: string,
  deviceIds: Set<string>,
  errors: string[],
): void {
  if (!isRecord(value)) {
    errors.push(`${path}: must be an object with deviceId and port`);
    return;
  }
  if (!isNonEmptyString(value.deviceId)) {
    errors.push(`${path}.deviceId: must be a non-empty string${describeValue(value.deviceId)}`);
  } else if (!deviceIds.has(value.deviceId)) {
    errors.push(`${path}.deviceId: references unknown device ${JSON.stringify(value.deviceId)}`);
  }
  if (!isNonEmptyString(value.port)) {
    errors.push(`${path}.port: must be a non-empty string${describeValue(value.port)}`);
  }
}

function validateInitialConfig(
  value: unknown,
  deviceIds: Set<string>,
  errors: string[],
): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    errors.push(`initialConfig: must be an object mapping device ids to CLI line arrays${describeValue(value)}`);
    return;
  }
  for (const [deviceId, lines] of Object.entries(value)) {
    const p = `initialConfig[${JSON.stringify(deviceId)}]`;
    if (!deviceIds.has(deviceId)) {
      errors.push(`${p}: references unknown device ${JSON.stringify(deviceId)}`);
    }
    if (!Array.isArray(lines) || lines.some((line) => typeof line !== "string")) {
      errors.push(`${p}: must be an array of strings${describeValue(lines)}`);
    }
  }
}

function validateObjectives(
  value: unknown,
  deviceIds: Set<string>,
  errors: string[],
): Set<string> {
  const objectiveIds = new Set<string>();
  if (!Array.isArray(value)) {
    errors.push(`objectives: must be an array${describeValue(value)}`);
    return objectiveIds;
  }
  value.forEach((objective, i) => {
    const p = `objectives[${i}]`;
    if (!isRecord(objective)) {
      errors.push(`${p}: must be an object`);
      return;
    }
    if (!isNonEmptyString(objective.id)) {
      errors.push(`${p}.id: must be a non-empty string${describeValue(objective.id)}`);
    } else if (objectiveIds.has(objective.id)) {
      errors.push(`${p}.id: duplicate objective id ${JSON.stringify(objective.id)}`);
    } else {
      objectiveIds.add(objective.id);
    }
    if (!isNonEmptyString(objective.title)) {
      errors.push(`${p}.title: must be a non-empty string${describeValue(objective.title)}`);
    }
    if (!isNonEmptyString(objective.text)) {
      errors.push(`${p}.text: is required and must be a non-empty string${describeValue(objective.text)}`);
    }
    validateCheck(objective.check, p, deviceIds, errors);
  });
  return objectiveIds;
}

function validateCheck(
  value: unknown,
  path: string,
  deviceIds: Set<string>,
  errors: string[],
): void {
  const p = `${path}.check`;
  if (!isRecord(value)) {
    errors.push(`${p}: must be an object`);
    return;
  }
  if (value.type === "connectivity") {
    if (!isNonEmptyString(value.from)) {
      errors.push(`${p}.from: must be a non-empty string${describeValue(value.from)}`);
    } else if (!deviceIds.has(value.from)) {
      errors.push(`${p}.from: references unknown device ${JSON.stringify(value.from)}`);
    }
    if (!isNonEmptyString(value.to)) {
      errors.push(`${p}.to: must be a non-empty string${describeValue(value.to)}`);
    } else if (!deviceIds.has(value.to)) {
      errors.push(`${p}.to: references unknown device ${JSON.stringify(value.to)}`);
    }
    if (
      value.proto !== undefined &&
      value.proto !== "icmp" &&
      value.proto !== "tcp" &&
      value.proto !== "udp"
    ) {
      errors.push(
        `${p}.proto: must be "icmp", "tcp", or "udp"${describeValue(value.proto)}`,
      );
    }
    const proto = value.proto ?? "icmp";
    if (proto === "tcp" || proto === "udp") {
      if (
        typeof value.port !== "number" ||
        !Number.isInteger(value.port) ||
        value.port < 1 ||
        value.port > 65535
      ) {
        errors.push(
          `${p}.port: a transport check (proto "${proto}") needs a port 1-65535${describeValue(value.port)}`,
        );
      }
    } else if (proto === "icmp" && value.port !== undefined) {
      errors.push(`${p}.port: only meaningful for "tcp"/"udp" checks`);
    }
    if (
      value.expect !== undefined &&
      value.expect !== "pass" &&
      value.expect !== "fail"
    ) {
      errors.push(
        `${p}.expect: must be "pass" or "fail"${describeValue(value.expect)}`,
      );
    }
    return;
  }
  if (value.type === "config-match" || value.type === "state") {
    if (!isNonEmptyString(value.device)) {
      errors.push(`${p}.device: must be a non-empty string${describeValue(value.device)}`);
    } else if (!deviceIds.has(value.device)) {
      errors.push(`${p}.device: references unknown device ${JSON.stringify(value.device)}`);
    }
    // `path` is opaque here: its grammar is owned by the check engine.
    if (!isNonEmptyString(value.path)) {
      errors.push(`${p}.path: must be a non-empty string${describeValue(value.path)}`);
    }
    if (!CHECK_OPS.includes(value.op as (typeof CHECK_OPS)[number])) {
      errors.push(
        `${p}.op: must be "eq", "contains", "matches", "exists", or "gte"${describeValue(value.op)}`,
      );
    }
    return;
  }
  errors.push(
    `${p}.type: unknown check type${describeValue(value.type)}; expected ${CHECK_TYPES.map((t) => `"${t}"`).join(", ")}`,
  );
}

function validateHints(value: unknown, objectiveIds: Set<string>, errors: string[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    errors.push(`hints: must be an array${describeValue(value)}`);
    return;
  }
  value.forEach((hint, i) => {
    const p = `hints[${i}]`;
    if (!isRecord(hint)) {
      errors.push(`${p}: must be an object`);
      return;
    }
    if (!isNonEmptyString(hint.for)) {
      errors.push(`${p}.for: must be a non-empty objective id${describeValue(hint.for)}`);
    } else if (!objectiveIds.has(hint.for)) {
      errors.push(`${p}.for: references unknown objective id ${JSON.stringify(hint.for)}`);
    }
    if (!isNonEmptyString(hint.text)) {
      errors.push(`${p}.text: must be a non-empty string${describeValue(hint.text)}`);
    }
  });
}
