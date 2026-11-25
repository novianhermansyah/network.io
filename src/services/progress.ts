/**
 * The progress store: per-account completion buckets with a per-path reset
 * watermark — the local core of the Steam-style hybrid progress system
 * (Task 5 layers cloud sync on top through the injected `scheduleSync` hook;
 * the Learning Paths project consumes the module-level write-API below).
 *
 * Two pinned invariants (Review Focus 1 & 2):
 * 1. Guest and user progress NEVER mix without the explicit `importGuest`
 *    consent path — every operation is bucket-scoped by `AccountKey`.
 * 2. A reset survives stale data: `unionMerge` excludes any entry whose
 *    `completedAt` is older than its path's reset watermark (on either side
 *    of the merge), so another device's stale completions can never undo a
 *    reset.
 *
 * `createProgressService({ storage, now, scheduleSync })` is the injectable
 * seam (no DOM in the logic paths); the module-level exports are the pinned
 * surface, built over `globalThis.localStorage`.
 */
import {
  GUEST_KEY,
  type AccountKey,
  type ProgressMap,
  type SerializedProgressMap,
} from "./progressTypes";

export { GUEST_KEY } from "./progressTypes";
export type {
  AccountKey,
  ProgressMap,
  SerializedProgressMap,
} from "./progressTypes";

/** Storage seam: the `localStorage` subset the store needs. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The seams the service is built over (all optional, test-injectable). */
export interface ProgressOptions {
  /** Where buckets persist. Defaults to `globalThis.localStorage`. */
  storage?: StorageLike;
  /** Clock for `completedAt` / watermark timestamps. Defaults to `Date.now`. */
  now?: () => number;
  /** Task 5's sync scheduler, called after every local write. Default no-op. */
  scheduleSync?: (accountKey: AccountKey) => void;
}

/** The pinned per-account write-API the Learning Paths project consumes. */
export interface ProgressService {
  /** One account's bucket (a fresh copy — safe to mutate). */
  loadProgress(accountKey: AccountKey): ProgressMap;
  /** Record a completion (idempotent: first write wins on `completedAt`). */
  recordCompletion(
    accountKey: AccountKey,
    scope: "lesson" | "lab",
    id: string,
    pathId?: string,
  ): void;
  /** Reset a path: clear its lessons (+ listed labs), stamp the watermark. */
  resetPath(accountKey: AccountKey, pathId: string, labIds?: string[]): void;
  /** Explicit consent path: union the `'guest'` bucket into the account. */
  importGuest(accountKey: AccountKey): void;
  /** Shorthand for `loadProgress(GUEST_KEY)`. */
  getGuestMap(): ProgressMap;
}

/** The pinned storage key: `{ [accountKey]: SerializedProgressMap }`. */
const STORAGE_KEY = "netpath-progress";
/** The pinned serialized format version. */
const VERSION = 1;

function emptyMap(): ProgressMap {
  return { lessons: {}, labs: {}, lessonPaths: {}, pathResets: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberIndex(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "number") out[k] = v;
    }
  }
  return out;
}

function stringIndex(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "string") out[k] = v;
    }
  }
  return out;
}

/**
 * Normalize a stored entry into a fresh `ProgressMap`. Anything that is not a
 * `_v: 1` entry (missing, foreign version, corrupt shape) loads as empty.
 */
function toProgressMap(raw: unknown): ProgressMap {
  if (!isRecord(raw) || raw._v !== VERSION) return emptyMap();
  return {
    lessons: numberIndex(raw.lessons),
    labs: numberIndex(raw.labs),
    lessonPaths: stringIndex(raw.lessonPaths),
    pathResets: numberIndex(raw.pathResets),
  };
}

/** Read the whole store; corrupt or absent JSON degrades to `{}` (never throws). */
function readStore(storage: StorageLike): Record<string, unknown> {
  const text = storage.getItem(STORAGE_KEY);
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Persist one account's bucket as a versioned entry, preserving the others. */
function writeEntry(
  storage: StorageLike,
  accountKey: AccountKey,
  map: ProgressMap,
): void {
  const store = readStore(storage);
  const entry: SerializedProgressMap = { ...map, _v: 1 };
  store[accountKey] = entry;
  storage.setItem(STORAGE_KEY, JSON.stringify(store));
}

/**
 * PURE merge for Task 5's sync: the union of two maps under the reset
 * watermark. An entry is EXCLUDED when its path has a reset watermark and its
 * `completedAt` is older than that watermark — on EITHER side — so stale data
 * can never undo a reset. Surviving duplicates keep the EARLIEST
 * `completedAt` (the merge twin of `recordCompletion`'s first-write-wins).
 * The result's `pathResets` is the per-path max across `local`, `remote` and
 * `resets` (watermarks are monotonic); the per-path index is the union of
 * both maps (local wins id conflicts) so future merges can still attribute
 * excluded or re-completed ids.
 */
export function unionMerge(
  local: ProgressMap,
  remote: ProgressMap,
  resets: Record<string, number>,
): ProgressMap {
  const watermark: Record<string, number> = {};
  for (const source of [local.pathResets, remote.pathResets, resets]) {
    for (const [pathId, t] of Object.entries(source)) {
      const prev = watermark[pathId];
      watermark[pathId] = prev === undefined ? t : Math.max(prev, t);
    }
  }

  const index: Record<string, string> = {
    ...remote.lessonPaths,
    ...local.lessonPaths,
  };

  const stale = (id: string, completedAt: number): boolean => {
    const pathId = index[id];
    return (
      pathId !== undefined &&
      watermark[pathId] !== undefined &&
      completedAt < watermark[pathId]
    );
  };

  const unionKept = (
    a: Record<string, number>,
    b: Record<string, number>,
  ): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const source of [a, b]) {
      for (const [id, completedAt] of Object.entries(source)) {
        if (stale(id, completedAt)) continue;
        const prev = out[id];
        out[id] = prev === undefined ? completedAt : Math.min(prev, completedAt);
      }
    }
    return out;
  };

  return {
    lessons: unionKept(local.lessons, remote.lessons),
    labs: unionKept(local.labs, remote.labs),
    lessonPaths: index,
    pathResets: watermark,
  };
}

/**
 * Build the progress surface over the injected seams. With no options the
 * surface persists to `globalThis.localStorage`, timestamps with `Date.now`
 * and never schedules a sync (Task 5 injects the real scheduler).
 */
export function createProgressService(
  options: ProgressOptions = {},
): ProgressService {
  const storage: StorageLike = options.storage ?? defaultStorage;
  // Resolve `Date.now` at call time (not captured), so clock stubs apply.
  const now = options.now ?? (() => Date.now());
  const scheduleSync = options.scheduleSync ?? (() => {});

  const load = (accountKey: AccountKey): ProgressMap =>
    toProgressMap(readStore(storage)[accountKey]);

  const save = (accountKey: AccountKey, map: ProgressMap): void => {
    writeEntry(storage, accountKey, map);
    scheduleSync(accountKey);
  };

  return {
    loadProgress: load,

    recordCompletion(accountKey, scope, id, pathId) {
      const map = load(accountKey);
      const bucket = scope === "lesson" ? map.lessons : map.labs;
      // Idempotent: first write wins on completedAt.
      if (bucket[id] === undefined) bucket[id] = now();
      // Per-path index: first write wins; feeds resetPath + the watermark.
      if (pathId !== undefined && map.lessonPaths[id] === undefined) {
        map.lessonPaths[id] = pathId;
      }
      save(accountKey, map);
    },

    resetPath(accountKey, pathId, labIds) {
      const map = load(accountKey);
      // Clear the path's lessons via the per-path index. Labs are cleared
      // ONLY when the caller lists their ids (the index attributes them but
      // does not clear them); index entries are kept so later merges can
      // still attribute stale ids to this watermark.
      for (const [id, owner] of Object.entries(map.lessonPaths)) {
        if (owner === pathId) delete map.lessons[id];
      }
      for (const labId of labIds ?? []) delete map.labs[labId];
      // The watermark: everything completed on this path before NOW is void.
      map.pathResets[pathId] = now();
      save(accountKey, map);
    },

    importGuest(accountKey) {
      // Explicit consent path: union the guest bucket in (the guest's own
      // pathResets join the max-merge inside unionMerge).
      const merged = unionMerge(load(accountKey), load(GUEST_KEY), {});
      save(accountKey, merged);
    },

    getGuestMap: () => load(GUEST_KEY),
  };
}

/**
 * The default seam: delegate to `globalThis.localStorage` at call time (so
 * test stubs and browser state are always current; without a `localStorage`
 * the surface is inert — reads see empty buckets, writes no-op).
 */
const defaultStorage: StorageLike = {
  getItem: (key) => globalThis.localStorage?.getItem(key) ?? null,
  setItem: (key, value) => {
    globalThis.localStorage?.setItem(key, value);
  },
};

/**
 * The app-wide progress surface over `globalThis.localStorage`. These are the
 * pinned exports — the Learning Paths write-API — plus the pure `unionMerge`
 * primitive Task 5 builds sync on (exported above).
 */
const defaultService: ProgressService = createProgressService();

/** One account's bucket (a fresh copy — safe to mutate). */
export const loadProgress = (accountKey: AccountKey): ProgressMap =>
  defaultService.loadProgress(accountKey);
/** Record a completion (idempotent: first write wins on `completedAt`). */
export const recordCompletion = (
  accountKey: AccountKey,
  scope: "lesson" | "lab",
  id: string,
  pathId?: string,
): void => defaultService.recordCompletion(accountKey, scope, id, pathId);
/** Reset a path: clear its lessons (+ listed labs), stamp the watermark. */
export const resetPath = (
  accountKey: AccountKey,
  pathId: string,
  labIds?: string[],
): void => defaultService.resetPath(accountKey, pathId, labIds);
/** Explicit consent path: union the `'guest'` bucket into the account. */
export const importGuest = (accountKey: AccountKey): void =>
  defaultService.importGuest(accountKey);
/** Shorthand for `loadProgress(GUEST_KEY)`. */
export const getGuestMap = (): ProgressMap => defaultService.getGuestMap();
