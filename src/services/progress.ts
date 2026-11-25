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
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabase } from "./supabase";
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
  /**
   * Task 5: called by `resetPath` so the sync layer can upsert
   * `progress_meta.reset_at` immediately (cross-device guarantee).
   */
  onReset?: (accountKey: AccountKey, pathResets: Record<string, number>) => void;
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
  const onReset = options.onReset ?? (() => {});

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
      onReset(accountKey, map.pathResets);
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
let defaultService: ProgressService = createProgressService();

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

// ---------------------------------------------------------------------------
// Task 5: cloud sync (Supabase) — createSync + triggers
// ---------------------------------------------------------------------------

/** Debounce window for `scheduleSync` (pinned constant). */
export const SYNC_DEBOUNCE_MS = 5000;

/** The five-minute interval for the periodic sync while signed in. */
const SYNC_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Task 5 sync surface. `syncNow` pushes local completions + `pathResets`
 * (as `progress_meta`) and pulls remote rows, merging via `unionMerge`.
 * `scheduleSync` debounces; `destroy` tears down listeners and timers.
 */
export interface SyncController {
  syncNow(accountKey: string, userId: string): Promise<void>;
  scheduleSync(): void;
  /**
   * Drop the current sync identity and stop the periodic interval — called on
   * sign-out so the controller never keeps syncing (or re-pushing) the previous
   * user's bucket while nominally in guest mode. Unlike `destroy`, the
   * controller stays usable for a future sign-in (`syncNow` re-arms it).
   */
  reset(): void;
  destroy(): void;
}

/** The seams `createSync` is built over (all test-injectable). */
export interface SyncDeps {
  loadProgress: (accountKey: AccountKey) => ProgressMap;
  /** Write-back seam: persist merged result WITHOUT firing scheduleSync. */
  applyMerge: (accountKey: AccountKey, merged: ProgressMap) => void;
  now: () => number;
}

// ---------------------------------------------------------------------------
// onGuestImportOffer — tiny event emitter for the Task 6 UI prompt
// ---------------------------------------------------------------------------

let guestImportCallbacks: Array<() => void> = [];
let guestImportFiredThisSignIn = false;

/**
 * Register a callback fired ONCE per sign-in when the guest bucket is
 * non-empty. Never auto-imports — the UI prompt lives in Task 6/7.
 * Returns an unsubscribe function.
 */
export function onGuestImportOffer(cb: () => void): () => void {
  guestImportCallbacks.push(cb);
  return () => {
    guestImportCallbacks = guestImportCallbacks.filter((c) => c !== cb);
  };
}

/**
 * Called by the auth-trigger wiring on sign-in. Fires the registered
 * `onGuestImportOffer` callbacks at most once per sign-in when the guest
 * bucket has entries. Never auto-imports — the UI prompt lives in Task 6/7.
 */
export function notifySignIn(): void {
  if (guestImportFiredThisSignIn) return;
  const guest = defaultService.getGuestMap();
  const hasEntries =
    Object.keys(guest.lessons).length > 0 || Object.keys(guest.labs).length > 0;
  if (!hasEntries) return;
  guestImportFiredThisSignIn = true;
  for (const cb of guestImportCallbacks) cb();
}

/** Reset the per-sign-in latch (called on sign-out / auth state change). */
export function resetGuestImportLatch(): void {
  guestImportFiredThisSignIn = false;
}

// ---------------------------------------------------------------------------
// upsertResetMeta — push pathResets to progress_meta
// ---------------------------------------------------------------------------

/**
 * Upsert `progress_meta.reset_at` rows for the given `pathResets` map.
 * Called by `resetPath`'s `onReset` hook when signed in (Review Focus 2's
 * cross-device guarantee). Failures are swallowed with a console warning.
 */
export async function upsertResetMeta(
  client: SupabaseClient,
  userId: string,
  pathResets: Record<string, number>,
): Promise<void> {
  const rows = Object.entries(pathResets).map(([pathId, t]) => ({
    user_id: userId,
    path_id: pathId,
    reset_at: new Date(t).toISOString(),
  }));
  if (rows.length === 0) return;
  try {
    const { error } = await client.from("progress_meta").upsert(rows);
    if (error) console.warn("[progress] upsertResetMeta failed:", error);
  } catch (err) {
    console.warn("[progress] upsertResetMeta failed:", err);
  }
}

// ---------------------------------------------------------------------------
// createSync — the sync controller
// ---------------------------------------------------------------------------

/**
 * Build a `SyncController` over the injected seams. `client === null` builds
 * an inert controller (all methods no-op) — guest mode never touches the
 * network. Failures are swallowed with `console.warn`; `syncNow` NEVER throws.
 */
export function createSync(
  client: SupabaseClient | null,
  deps: SyncDeps,
): SyncController {
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let intervalTimer: ReturnType<typeof setInterval> | undefined;
  let onlineHandler: (() => void) | undefined;
  let destroyed = false;
  let lastAccountKey: string | null = null;
  let lastUserId: string | null = null;

  /** Push local completions + pathResets; pull remote; merge; write back. */
  async function doSync(accountKey: string, userId: string): Promise<void> {
    if (!client || destroyed) return;
    // Guard on a non-null current identity: never sync for a cleared user.
    if (!accountKey || !userId) return;
    try {
      const local = deps.loadProgress(accountKey);

      // --- PUSH local completions (upsert, additive) ---
      // path_id uses '' sentinel for unattributed items (labs, lessons
      // without pathId) — PK columns are NOT NULL so null would fail.
      const progressRows: Array<Record<string, unknown>> = [];
      for (const [id, t] of Object.entries(local.lessons)) {
        progressRows.push({
          user_id: userId,
          scope: "lesson",
          path_id: local.lessonPaths[id] ?? "",
          item_id: id,
          completed_at: new Date(t).toISOString(),
        });
      }
      for (const [id, t] of Object.entries(local.labs)) {
        progressRows.push({
          user_id: userId,
          scope: "lab",
          path_id: local.lessonPaths[id] ?? "",
          item_id: id,
          completed_at: new Date(t).toISOString(),
        });
      }
      if (progressRows.length > 0) {
        const { error: pushErr } = await client
          .from("progress")
          .upsert(progressRows);
        if (pushErr) console.warn("[progress] push failed:", pushErr);
      }

      // --- PUSH pathResets as progress_meta (upsert, additive) ---
      await upsertResetMeta(client, userId, local.pathResets);

      // --- PULL remote progress rows ---
      const { data: remoteRows, error: pullErr } = await client
        .from("progress")
        .select()
        .eq("user_id", userId);
      if (pullErr) console.warn("[progress] pull failed:", pullErr);

      // --- PULL remote progress_meta rows ---
      const { data: remoteMeta, error: metaErr } = await client
        .from("progress_meta")
        .select()
        .eq("user_id", userId);
      if (metaErr) console.warn("[progress] meta pull failed:", metaErr);

      // --- Build remote ProgressMap from rows ---
      const remote: ProgressMap = {
        lessons: {},
        labs: {},
        lessonPaths: {},
        pathResets: {},
      };
      for (const row of (remoteRows ?? []) as Array<{
        scope: string;
        path_id: string | null;
        item_id: string;
        completed_at: string;
      }>) {
        const t = new Date(row.completed_at).getTime();
        const bucket = row.scope === "lesson" ? remote.lessons : remote.labs;
        bucket[row.item_id] = t;
        // '' sentinel maps to no-path (unattributed); truthy path_id is indexed.
        if (row.path_id) remote.lessonPaths[row.item_id] = row.path_id;
      }
      for (const row of (remoteMeta ?? []) as Array<{
        path_id: string;
        reset_at: string;
      }>) {
        remote.pathResets[row.path_id] = new Date(row.reset_at).getTime();
      }

      // --- MERGE via unionMerge (resets = local ∪ remote watermarks) ---
      const resets: Record<string, number> = {
        ...remote.pathResets,
        ...local.pathResets,
      };
      const merged = unionMerge(local, remote, resets);

      // --- STORE result locally (no scheduleSync — avoids loop) ---
      deps.applyMerge(accountKey, merged);
    } catch (err) {
      console.warn("[progress] sync failed:", err);
    }
  }

  function cancelDebounce(): void {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
  }

  // --- Trigger: window 'online' event ---
  if (typeof window !== "undefined") {
    onlineHandler = () => {
      if (lastAccountKey && lastUserId) void doSync(lastAccountKey, lastUserId);
    };
    window.addEventListener("online", onlineHandler);
  }

  // --- Trigger: 5-min interval while "signed in" (armed on first syncNow) ---
  // The interval is started lazily on first syncNow so it only runs for
  // signed-in sessions; destroy() always tears it down.

  return {
    async syncNow(accountKey: string, userId: string): Promise<void> {
      if (destroyed) return;
      lastAccountKey = accountKey;
      lastUserId = userId;
      // Arm the periodic interval on first sync (signed-in session).
      if (intervalTimer === undefined) {
        intervalTimer = setInterval(() => {
          if (lastAccountKey && lastUserId) {
            void doSync(lastAccountKey, lastUserId);
          }
        }, SYNC_INTERVAL_MS);
      }
      await doSync(accountKey, userId);
    },

    scheduleSync(): void {
      if (destroyed) return;
      // Only schedule while a current identity exists (post-sign-out there is
      // none, so a local write must not queue a background cloud sync).
      if (!lastAccountKey || !lastUserId) return;
      cancelDebounce();
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined;
        if (lastAccountKey && lastUserId) {
          void doSync(lastAccountKey, lastUserId);
        }
      }, SYNC_DEBOUNCE_MS);
    },

    reset(): void {
      lastAccountKey = null;
      lastUserId = null;
      cancelDebounce();
      if (intervalTimer !== undefined) {
        clearInterval(intervalTimer);
        intervalTimer = undefined;
      }
    },

    destroy(): void {
      destroyed = true;
      cancelDebounce();
      if (intervalTimer !== undefined) {
        clearInterval(intervalTimer);
        intervalTimer = undefined;
      }
      if (onlineHandler && typeof window !== "undefined") {
        window.removeEventListener("online", onlineHandler);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// initSyncWiring — the production bootstrap (Finding 3)
// ---------------------------------------------------------------------------

/**
 * Wire the sync controller into the app: sign-in triggers (`onAuthStateChange`
 * → `notifySignIn` + `syncNow`), `recordCompletion`'s debounced scheduler,
 * and `resetPath`'s meta upsert. Called once from `src/ui/App.tsx`; the
 * returned function disposes all listeners and restores the default service.
 *
 * The latch for `onGuestImportOffer` is reset on sign-out or user change so
 * the offer fires once per sign-in (not once per page load).
 */
export function initSyncWiring(
  client?: SupabaseClient | null,
): () => void {
  const sb = client !== undefined ? client : getSupabase();
  if (!sb) return () => {}; // guest mode: inert

  // Track the current signed-in user for the onReset hook.
  let currentUserKey: string | null = null;

  // The sync controller over the default service's read/write seams.
  const controller = createSync(sb, {
    loadProgress: (key) => defaultService.loadProgress(key),
    applyMerge: (key, merged) => {
      // Direct write without scheduleSync (avoids sync→scheduleSync loop).
      writeEntry(defaultStorage, key, merged);
    },
    now: () => Date.now(),
  });

  // Replace defaultService with one that wires scheduleSync + onReset.
  const prevService = defaultService;
  defaultService = createProgressService({
    scheduleSync: () => controller.scheduleSync(),
    onReset: (accountKey, resets) => {
      if (currentUserKey) void upsertResetMeta(sb, currentUserKey, resets);
    },
  });

  // Auth-state triggers: sign-in → notifySignIn + syncNow; sign-out → latch reset.
  // Subscribe directly on the injected client (not the module-level export)
  // so tests can control the auth listener.
  const { data: authSub } = sb.auth.onAuthStateChange((_event, session) => {
    const user = session?.user ?? null;
    if (user) {
      const key = (user as { id?: string }).id ?? "";
      // Reset the latch when the user changes (new sign-in).
      if (currentUserKey !== key) {
        resetGuestImportLatch();
        currentUserKey = key;
      }
      notifySignIn();
      void controller.syncNow(key, key);
    } else {
      resetGuestImportLatch();
      currentUserKey = null;
      // Drop the sync identity + stop the interval so a guest's local writes
      // never re-push the previous user's bucket (privacy + wasted network).
      controller.reset();
    }
  });

  return () => {
    authSub.subscription.unsubscribe();
    controller.destroy();
    defaultService = prevService;
    currentUserKey = null;
  };
}
