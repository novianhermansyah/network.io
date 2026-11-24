/**
 * The lab check field-path grammar (netlab/1): dot paths over a device's
 * `getState()` JSON, with bracket keys addressing `interfaces[]` entries
 * by their `port` field — uniform across switches and routers.
 *
 * Pinned grammar examples: `hostname`, `interfaces[Gi0/1].mode`,
 * `interfaces[Gi0/1].accessVlan`, `interfaces[Gi0/0.10].ip`,
 * `interfaces[Gi0/0.10].encapVlan`, `interfaces[Gi0/0.10].up`, `routes`,
 * `macTable`, `arp`, `ip`, `mask`, `gateway`. Deep fields work
 * generically (`macTable` returns the whole array for `contains`), and a
 * bracket key may itself contain dots (`Gi0/0.10`).
 *
 * `found` is true exactly when the path resolves to a defined value;
 * `null` IS a value (e.g. `allowedVlans: null` means ALL,
 * `encapVlan: null` means a physical interface). Unknown or malformed
 * paths return `{ found: false, value: undefined }` — never throw.
 *
 * This module is pure TypeScript and DOM-free, like `src/core/**`.
 */

/** The outcome of resolving one field path against a state object. */
export interface PathResult {
  found: boolean;
  value: unknown;
}

/** One resolved step: a named field, optionally an array entry by port. */
interface PathSegment {
  name: string;
  /** Bracket key: the `port` value of the array entry to select. */
  key: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const NOT_FOUND: PathResult = { found: false, value: undefined };

/**
 * Split a path into segments, or null when the syntax is malformed.
 * Dots inside bracket keys belong to the key (`interfaces[Gi0/0.10]`).
 */
function parsePath(path: string): PathSegment[] | null {
  const segments: PathSegment[] = [];
  let i = 0;
  while (i < path.length) {
    let name = "";
    while (i < path.length && path[i] !== "." && path[i] !== "[") {
      name += path[i];
      i += 1;
    }
    if (name === "") return null;
    let key: string | undefined;
    if (path[i] === "[") {
      const close = path.indexOf("]", i + 1);
      if (close < 0) return null;
      key = path.slice(i + 1, close);
      if (key === "") return null;
      i = close + 1;
    }
    segments.push({ name, key });
    if (i < path.length) {
      if (path[i] !== ".") return null;
      i += 1;
      if (i >= path.length) return null;
    }
  }
  return segments.length > 0 ? segments : null;
}

/**
 * Resolve `path` against `state` (a device's `getState()` JSON).
 *
 * Each plain segment reads one own property; each bracket key selects
 * the entry of the array at that property whose `port` field equals the
 * key. Any step that cannot resolve (missing property, missing array
 * entry, wrong container kind, malformed syntax) yields
 * `{ found: false, value: undefined }`.
 */
export function evalPath(state: unknown, path: string): PathResult {
  const segments = parsePath(path);
  if (segments === null) return NOT_FOUND;
  let current: unknown = state;
  for (const seg of segments) {
    if (!isRecord(current)) return NOT_FOUND;
    if (!Object.prototype.hasOwnProperty.call(current, seg.name)) return NOT_FOUND;
    current = current[seg.name];
    if (current === undefined) return NOT_FOUND;
    if (seg.key !== undefined) {
      if (!Array.isArray(current)) return NOT_FOUND;
      const entry = current.find((e) => isRecord(e) && e.port === seg.key);
      if (entry === undefined) return NOT_FOUND;
      current = entry;
    }
  }
  return { found: true, value: current };
}
