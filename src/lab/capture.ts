/**
 * The lab authoring capture helpers: turn a device's current state into
 * check predicates — "configure the device right once, capture the
 * answer" — and list the leaf paths an author can pick from.
 *
 * Both functions are pure and operate on a device's `getState()` JSON
 * (the same mirror the check engine grades over), so a captured
 * predicate round-trips through `evaluateCheck`.
 *
 * This module is pure TypeScript and DOM-free, like `src/core/**`.
 */
import { evalPath } from "./paths";
import type { LabCheck } from "./schema";

/**
 * Capture the CURRENT value at `path` as a `config-match` `eq`
 * predicate, pinned to `device`. When the leaf is missing (unknown or
 * malformed path included), capture the goal "this path must exist" as
 * an `exists` predicate instead — with NO `value` field.
 */
export function capturePredicate(
  state: unknown,
  path: string,
  device: string,
): LabCheck {
  const got = evalPath(state, path);
  return got.found
    ? { type: "config-match", device, path, op: "eq", value: got.value }
    : { type: "config-match", device, path, op: "exists" };
}

/** Suggestion cap for the author-UI path picker. */
const MAX_PATHS = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Leaves are scalars (`null` is a value) and whole arrays. */
function isLeaf(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    Array.isArray(value)
  );
}

/** One `interfaces[]` row: a record addressed by its `port` field. */
function isPortRow(value: unknown): value is Record<string, unknown> & { port: string } {
  return (
    isRecord(value) &&
    typeof value.port === "string" &&
    value.port.length > 0
  );
}

/**
 * Walk one record, adding each leaf path to `out`.
 *
 * Arrays are leaves — `macTable`, `routes`, `arp`, `allowedVlans` are
 * terminal for suggestion purposes (authors can still hand-edit deeper).
 * The one exception is `interfaces[]`: bracket keys address its entries
 * by their `port` field (the pinned grammar), so each row expands to
 * `interfaces[<port>].<field>` leaves.
 */
function collectLeaves(
  record: Record<string, unknown>,
  prefix: string,
  out: Set<string>,
): void {
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (key === "interfaces" && Array.isArray(value) && value.every(isPortRow)) {
      for (const row of value) {
        const rowPath = `interfaces[${row.port}]`;
        for (const [field, fieldValue] of Object.entries(row)) {
          if (fieldValue === undefined) continue;
          const fieldPath = `${rowPath}.${field}`;
          if (isLeaf(fieldValue)) {
            out.add(fieldPath);
          } else if (isRecord(fieldValue)) {
            collectLeaves(fieldValue, fieldPath, out);
          }
        }
      }
    } else if (isRecord(value)) {
      collectLeaves(value, path, out);
    } else if (isLeaf(value)) {
      out.add(path);
    }
  }
}

/**
 * Sorted unique leaf paths of a device state, capped at 200, for the
 * author-UI picker. Non-record states suggest nothing.
 */
export function suggestPaths(state: unknown): string[] {
  if (!isRecord(state)) return [];
  const out = new Set<string>();
  collectLeaves(state, "", out);
  return [...out].sort().slice(0, MAX_PATHS);
}
