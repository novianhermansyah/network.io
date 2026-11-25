/**
 * Progress service tests — the pinned Review Focus 1 & 2 semantics:
 *
 * 1. Guest and user progress NEVER mix without the explicit `importGuest`
 *    consent path (guest_bucket_never_auto_unions).
 * 2. A path reset survives stale data: `unionMerge` excludes entries whose
 *    `completedAt` is older than their path's reset watermark
 *    (reset_watermark_filters_stale_completions).
 * 3. `recordCompletion` is bucket-scoped and idempotent (first write wins on
 *    `completedAt`).
 *
 * Everything runs against injected seams (`storage`, `now`, `scheduleSync`) —
 * no DOM, no real clock — plus one test that exercises the pinned module-level
 * exports over a stubbed `globalThis.localStorage`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createProgressService,
  createSync,
  initSyncWiring,
  unionMerge,
  upsertResetMeta,
  SYNC_DEBOUNCE_MS,
  type StorageLike,
} from "../../src/services/progress";
import * as api from "../../src/services/progress";
import { createAuth } from "../../src/services/auth";
import { GUEST_KEY, type ProgressMap } from "../../src/services/progressTypes";

/** An in-memory `StorageLike` stand-in with peek access to the raw store. */
function fakeStorage(): { storage: StorageLike; store: Map<string, string> } {
  const store = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => (store.has(key) ? store.get(key)! : null),
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
  return { storage, store };
}

/** A controllable clock for deterministic `completedAt` / watermark values. */
function fakeClock(start = 1000): {
  now: () => number;
  set: (t: number) => void;
} {
  let t = start;
  return {
    now: () => t,
    set: (next) => {
      t = next;
    },
  };
}

/** The empty bucket every unknown account starts from. */
function empty(): ProgressMap {
  return { lessons: {}, labs: {}, lessonPaths: {}, pathResets: {} };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("progress", () => {
  it("guest_bucket_never_auto_unions", () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const progress = createProgressService({ storage, now: clock.now });

    // Guest completions land ONLY in the guest bucket.
    progress.recordCompletion(GUEST_KEY, "lesson", "lesson-1", "p1");
    progress.recordCompletion(GUEST_KEY, "lab", "lab-1", "p1");

    // A signed-in account sees an empty bucket — nothing auto-unions.
    expect(progress.loadProgress("user-1")).toEqual(empty());
    expect(progress.loadProgress("user-2")).toEqual(empty());

    // The guest bucket is readable on its own (getGuestMap shorthand).
    expect(progress.getGuestMap()).toEqual({
      lessons: { "lesson-1": 1000 },
      labs: { "lab-1": 1000 },
      lessonPaths: { "lesson-1": "p1", "lab-1": "p1" },
      pathResets: {},
    });

    // importGuest is the explicit consent path: NOW the guest data comes over.
    progress.importGuest("user-1");
    expect(progress.loadProgress("user-1")).toEqual({
      lessons: { "lesson-1": 1000 },
      labs: { "lab-1": 1000 },
      lessonPaths: { "lesson-1": "p1", "lab-1": "p1" },
      pathResets: {},
    });

    // The guest bucket and other accounts stay untouched by the import.
    expect(progress.getGuestMap().lessons).toEqual({ "lesson-1": 1000 });
    expect(progress.loadProgress("user-2")).toEqual(empty());
  });

  it("reset_watermark_filters_stale_completions", () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const progress = createProgressService({ storage, now: clock.now });

    // A device completes a lesson and a lab of path p1...
    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");
    clock.set(2000);
    progress.recordCompletion("user-1", "lab", "lab-1", "p1");
    // ...then resets the path at t=5000 (lab-1 explicitly listed).
    clock.set(5000);
    progress.resetPath("user-1", "p1", ["lab-1"]);

    const local = progress.loadProgress("user-1");
    expect(local.lessons).toEqual({});
    expect(local.labs).toEqual({});
    expect(local.pathResets).toEqual({ p1: 5000 });

    // A second device syncs a STALE bucket: the same completions timestamped
    // before the watermark. unionMerge must exclude them — the reset survives.
    const remote: ProgressMap = {
      lessons: { "lesson-1": 1500 },
      labs: { "lab-1": 1500 },
      lessonPaths: { "lesson-1": "p1", "lab-1": "p1" },
      pathResets: {},
    };
    const merged = unionMerge(local, remote, {});
    expect(merged.lessons).toEqual({});
    expect(merged.labs).toEqual({});
    expect(merged.pathResets).toEqual({ p1: 5000 });

    // A completion from AFTER the reset is not stale and survives the merge.
    const remoteFresh: ProgressMap = {
      lessons: { "lesson-1": 6000 },
      labs: { "lab-1": 6000 },
      lessonPaths: { "lesson-1": "p1", "lab-1": "p1" },
      pathResets: {},
    };
    expect(unionMerge(local, remoteFresh, {}).lessons).toEqual({
      "lesson-1": 6000,
    });
    expect(unionMerge(local, remoteFresh, {}).labs).toEqual({ "lab-1": 6000 });
  });

  it("recordCompletion is bucket-scoped and idempotent", () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const progress = createProgressService({ storage, now: clock.now });

    // Bucket-scoped: per account, and lessons/labs are separate buckets.
    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");
    progress.recordCompletion("user-1", "lab", "lab-1", "p1");
    expect(progress.loadProgress("user-1").lessons).toEqual({ "lesson-1": 1000 });
    expect(progress.loadProgress("user-1").labs).toEqual({ "lab-1": 1000 });
    expect(progress.loadProgress("user-2")).toEqual(empty());
    expect(progress.getGuestMap()).toEqual(empty());

    // Idempotent: first write wins on completedAt — re-recording later never
    // moves the timestamp.
    clock.set(9000);
    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");
    progress.recordCompletion("user-1", "lesson", "lesson-1");
    expect(progress.loadProgress("user-1").lessons).toEqual({ "lesson-1": 1000 });

    // Re-recording with a different pathId keeps the first index entry.
    progress.recordCompletion("user-1", "lesson", "lesson-1", "p2");
    expect(progress.loadProgress("user-1").lessonPaths).toEqual({
      "lesson-1": "p1",
      "lab-1": "p1",
    });

    // Returned maps are fresh copies: mutating one cannot corrupt the store.
    const m = progress.loadProgress("user-1");
    m.lessons["hacked"] = 123;
    delete m.lessonPaths["lesson-1"];
    expect(progress.loadProgress("user-1")).toEqual({
      lessons: { "lesson-1": 1000 },
      labs: { "lab-1": 1000 },
      lessonPaths: { "lesson-1": "p1", "lab-1": "p1" },
      pathResets: {},
    });
  });

  it("resetPath_clears_the_path_lessons_and_only_listed_labs", () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const progress = createProgressService({ storage, now: clock.now });

    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");
    progress.recordCompletion("user-1", "lesson", "lesson-2", "p2");
    progress.recordCompletion("user-1", "lab", "lab-1", "p1");
    progress.recordCompletion("user-1", "lab", "lab-2", "p1");

    clock.set(5000);
    progress.resetPath("user-1", "p1", ["lab-1"]);

    // p1's lessons (found via the per-path index) and the listed lab are
    // cleared; other paths' lessons and unlisted labs are untouched. The
    // index entries are kept so future merges can still attribute stale ids.
    expect(progress.loadProgress("user-1")).toEqual({
      lessons: { "lesson-2": 1000 },
      labs: { "lab-2": 1000 },
      lessonPaths: {
        "lesson-1": "p1",
        "lesson-2": "p2",
        "lab-1": "p1",
        "lab-2": "p1",
      },
      pathResets: { p1: 5000 },
    });

    // Resetting again without labIds only clears the path's lessons and
    // refreshes the watermark.
    clock.set(6000);
    progress.resetPath("user-1", "p2");
    expect(progress.loadProgress("user-1").lessons).toEqual({});
    expect(progress.loadProgress("user-1").labs).toEqual({ "lab-2": 1000 });
    expect(progress.loadProgress("user-1").pathResets).toEqual({
      p1: 5000,
      p2: 6000,
    });
  });

  it("importGuest_unions_completions_and_takes_max_path_resets", () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const progress = createProgressService({ storage, now: clock.now });

    // The account completes two lessons at t=1000. The guest bucket then
    // resets p1 (t=2000) and completes its own p1 lesson (t=3000).
    progress.recordCompletion("user-1", "lesson", "user-lesson", "p2");
    progress.recordCompletion("user-1", "lesson", "stale-lesson", "p1");
    clock.set(2000);
    progress.resetPath(GUEST_KEY, "p1");
    clock.set(3000);
    progress.recordCompletion(GUEST_KEY, "lesson", "guest-lesson", "p1");

    clock.set(4000);
    progress.importGuest("user-1");

    expect(progress.loadProgress("user-1")).toEqual({
      // guest-lesson comes over via the consent path; stale-lesson is void —
      // the guest's p1 reset watermark (2000) is honored across buckets.
      lessons: { "user-lesson": 1000, "guest-lesson": 3000 },
      labs: {},
      lessonPaths: {
        "user-lesson": "p2",
        "stale-lesson": "p1",
        "guest-lesson": "p1",
      },
      pathResets: { p1: 2000 },
    });

    // The guest bucket itself is not consumed by the import.
    expect(progress.getGuestMap().lessons).toEqual({ "guest-lesson": 3000 });
  });

  it("unionMerge_unions_keeps_first_completion_and_takes_max_watermarks", () => {
    const local: ProgressMap = {
      lessons: { a: 200, c: 400 },
      labs: {},
      lessonPaths: { a: "p1", c: "p2" },
      pathResets: { p1: 50 },
    };
    const remote: ProgressMap = {
      lessons: { a: 100, b: 300 },
      labs: { d: 450 },
      lessonPaths: { a: "p1", b: "p1", d: "p2" },
      pathResets: {},
    };
    const merged = unionMerge(local, remote, { p2: 500 });

    // a survives on both sides → earliest completedAt wins (first write wins);
    // b is a plain union addition; c is STALE on the local side (400 < p2:500)
    // and is excluded just like stale remote data (d, 450 < 500) — the
    // watermark filter covers BOTH sides of the merge.
    expect(merged.lessons).toEqual({ a: 100, b: 300 });
    expect(merged.labs).toEqual({});

    // Watermarks merge per-path by max across local/remote/resets.
    expect(merged.pathResets).toEqual({ p1: 50, p2: 500 });

    // The per-path index still attributes every id (for future merges).
    expect(merged.lessonPaths).toEqual({ a: "p1", b: "p1", c: "p2", d: "p2" });
  });

  it("unionMerge_is_pure_and_deterministic", () => {
    const local: ProgressMap = {
      lessons: { a: 200 },
      labs: { c: 400 },
      lessonPaths: { a: "p1", c: "p2" },
      pathResets: { p1: 50 },
    };
    const remote: ProgressMap = {
      lessons: { a: 100, b: 300 },
      labs: {},
      lessonPaths: { a: "p1", b: "p1" },
      pathResets: {},
    };
    const resets = { p2: 500 };
    const before = JSON.stringify({ local, remote, resets });

    const first = unionMerge(local, remote, resets);
    const second = unionMerge(local, remote, resets);

    // Inputs untouched (pure); result is fresh and repeatable.
    expect(JSON.stringify({ local, remote, resets })).toBe(before);
    expect(first).toEqual(second);
    expect(first).not.toBe(local);
    expect(first).not.toBe(remote);
  });

  it("local_writes_fire_the_scheduleSync_hook", () => {
    const { storage } = fakeStorage();
    const scheduleSync = vi.fn();
    const progress = createProgressService({
      storage,
      now: () => 1000,
      scheduleSync,
    });

    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");
    progress.resetPath("user-1", "p1");
    progress.importGuest("user-1");

    // Every local write schedules a sync for THAT bucket (Task 5's seam).
    expect(scheduleSync.mock.calls).toEqual([
      ["user-1"],
      ["user-1"],
      ["user-1"],
    ]);
  });

  it("buckets_persist_under_the_versioned_netpath_progress_key", () => {
    const { storage, store } = fakeStorage();
    const progress = createProgressService({ storage, now: () => 1000 });

    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");

    // Pinned storage shape: one versioned entry per account under the key.
    expect(JSON.parse(store.get("netpath-progress")!)).toEqual({
      "user-1": {
        lessons: { "lesson-1": 1000 },
        labs: {},
        lessonPaths: { "lesson-1": "p1" },
        pathResets: {},
        _v: 1,
      },
    });

    // A second service over the same storage sees the same bucket...
    const other = createProgressService({ storage, now: () => 1000 });
    expect(other.loadProgress("user-1").lessons).toEqual({ "lesson-1": 1000 });

    // ...while an entry stamped with a foreign version loads as empty.
    const raw = JSON.parse(store.get("netpath-progress")!) as Record<
      string,
      unknown
    >;
    raw["user-1"] = {
      lessons: { "lesson-1": 1000 },
      labs: {},
      lessonPaths: {},
      pathResets: {},
      _v: 2,
    };
    store.set("netpath-progress", JSON.stringify(raw));
    expect(other.loadProgress("user-1")).toEqual(empty());

    // Corrupt JSON degrades to an empty store instead of throwing.
    store.set("netpath-progress", "{corrupt");
    expect(other.loadProgress("user-1")).toEqual(empty());
  });

  it("pinned_module_exports_run_over_global_localStorage", () => {
    const { storage, store } = fakeStorage();
    vi.stubGlobal("localStorage", storage);
    vi.useFakeTimers();
    vi.setSystemTime(4242);

    api.recordCompletion("user-9", "lesson", "lesson-1", "p1");

    expect(api.loadProgress("user-9")).toEqual({
      lessons: { "lesson-1": 4242 },
      labs: {},
      lessonPaths: { "lesson-1": "p1" },
      pathResets: {},
    });
    expect(api.getGuestMap()).toEqual(empty());
    expect(store.has("netpath-progress")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Sync tests (Task 5) — createSync with a fake Supabase client (no network).
// ---------------------------------------------------------------------------

/**
 * A minimal Supabase-shaped fake: `from(table)` returns a thenable builder
 * with `select`, `upsert`, `eq`. Each call's rows / result are recorded so
 * tests can assert what was pushed and what the pull returns.
 */
function fakeSupabase() {
  const tables: Record<string, Array<Record<string, unknown>>> = {
    progress: [],
    progress_meta: [],
  };
  const upserts: Array<{ table: string; rows: unknown[] }> = [];
  const eqFilters: Array<{ table: string; col: string; val: unknown }> = [];
  const pk = (table: string, row: Record<string, unknown>): string =>
    table === "progress"
      ? `${row.user_id}|${row.scope}|${row.path_id}|${row.item_id}`
      : `${row.user_id}|${row.path_id}`;

  const upsertRows = (
    table: string,
    rows: Array<Record<string, unknown>>,
  ): void => {
    for (const row of rows) {
      const key = pk(table, row);
      const hit = tables[table].find((r) => pk(table, r) === key);
      if (hit) Object.assign(hit, row);
      else tables[table].push({ ...row });
    }
  };

  function from(table: string) {
    const filters: Array<{ col: string; val: unknown }> = [];
    const builder = {
      select: () => builder,
      upsert: (rows: unknown[]) => {
        upserts.push({ table, rows });
        upsertRows(table, rows as Array<Record<string, unknown>>);
        return Promise.resolve({ error: null });
      },
      eq: (col: string, val: unknown) => {
        filters.push({ col, val });
        eqFilters.push({ table, col, val });
        return builder;
      },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve({
          data: tables[table].filter((r) =>
            filters.every((f) => r[f.col] === f.val),
          ),
          error: null,
        }).then(resolve, reject),
    };
    return builder;
  }
  return {
    from,
    upserts,
    eqFilters,
    /** The "server side" contents of one table (defensive copies). */
    rows: (table: string) => tables[table].map((r) => ({ ...r })),
    /** Seed a table's rows (replaces the store) — the test's remote data. */
    seed: (table: string, rows: Array<Record<string, unknown>>) => {
      tables[table] = rows.map((r) => ({ ...r }));
    },
  };
}

describe("progress sync", () => {
  it("stale_completions_do_not_resurrect_reset_path", async () => {
    const { storage, store } = fakeStorage();
    const clock = fakeClock(1000);
    const sb = fakeSupabase();
    const progress = createProgressService({ storage, now: clock.now });

    // Device A: complete then reset p1 at t=5000.
    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");
    clock.set(5000);
    progress.resetPath("user-1", "p1");

    // Fake remote pull returns stale rows from device B (completedAt < reset_at).
    sb.seed("progress", [
      {
        user_id: "uuid-1",
        scope: "lesson",
        path_id: "p1",
        item_id: "lesson-1",
        completed_at: new Date(1500).toISOString(),
      },
    ]);
    // Remote progress_meta has no additional resets.
    sb.seed("progress_meta", []);

    // applyMerge writes the merged result directly to storage (no scheduleSync).
    const sync = createSync(sb as never, {
      loadProgress: progress.loadProgress,
      applyMerge: (key, merged) => {
        const raw = JSON.parse(storage.getItem("netpath-progress") ?? "{}");
        raw[key] = { ...merged, _v: 1 };
        storage.setItem("netpath-progress", JSON.stringify(raw));
      },
      now: clock.now,
    });

    await sync.syncNow("user-1", "uuid-1");
    sync.destroy();

    // The stale remote row (t=1500 < 5000) was excluded — the reset survives.
    expect(progress.loadProgress("user-1").lessons).toEqual({});
  });

  it("sync_failure_keeps_local_progress", async () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const progress = createProgressService({ storage, now: clock.now });
    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");

    // A client whose every operation rejects.
    const badClient = {
      from: () => {
        throw new Error("network down");
      },
    };
    const sync = createSync(badClient as never, {
      loadProgress: progress.loadProgress,
      applyMerge: () => {},
      now: clock.now,
    });

    // syncNow must NOT throw — it swallows failures and resolves.
    await expect(sync.syncNow("user-1", "uuid-1")).resolves.toBeUndefined();
    sync.destroy();

    // Local progress is intact.
    expect(progress.loadProgress("user-1").lessons).toEqual({ "lesson-1": 1000 });
  });

  it("signin_import_is_explicit_only", async () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const sb = fakeSupabase();

    // Use the module-level API over stubbed localStorage so notifySignIn
    // (which reads defaultService.getGuestMap()) sees the same data.
    vi.stubGlobal("localStorage", storage);
    api.recordCompletion(GUEST_KEY, "lesson", "guest-lesson", "p1");

    // A supabase-shaped fake with auth state listener support.
    const authUnsub = vi.fn();
    let authCb: ((event: string, session: unknown) => void) | null = null;
    const authClient = {
      auth: {
        onAuthStateChange: vi.fn((cb: (event: string, session: unknown) => void) => {
          authCb = cb;
          return { data: { subscription: { unsubscribe: authUnsub } } };
        }),
      },
      from: sb.from,
    };
    const auth = createAuth(authClient as never);

    const sync = createSync(authClient as never, {
      loadProgress: api.loadProgress,
      applyMerge: () => {},
      now: clock.now,
    });

    const importOffer = vi.fn();
    const unsubOffer = api.onGuestImportOffer(importOffer);

    // Wire auth state change → syncNow + guest-import offer (production wiring).
    const unsubAuth = auth.onAuthStateChange((u) => {
      if (u) {
        void sync.syncNow(u.key, u.key);
        api.notifySignIn();
      }
    });

    // Simulate sign-in.
    (authCb as unknown as (e: string, s: unknown) => void)("SIGNED_IN", {
      user: { id: "uuid-1", email: "u@x.com", user_metadata: {} },
    });

    // The import offer fires because the guest bucket is non-empty.
    expect(importOffer).toHaveBeenCalledTimes(1);

    // The user's bucket is NOT auto-unioned — the guest data stays separate.
    expect(api.loadProgress("uuid-1").lessons).toEqual({});

    unsubAuth();
    unsubOffer();
    sync.destroy();
  });

  it("recordCompletion_triggers_debounced_sync", async () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const sb = fakeSupabase();
    const progress = createProgressService({ storage, now: clock.now });
    vi.useFakeTimers();
    const sync = createSync(sb as never, {
      loadProgress: progress.loadProgress,
      applyMerge: () => {},
      now: clock.now,
    });

    // Establish lastAccountKey/lastUserId so the debounce callback has a target.
    await sync.syncNow("user-1", "uuid-1");
    const before = sb.upserts.length;

    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");
    sync.scheduleSync();

    // Not yet fired at 4999ms.
    vi.advanceTimersByTime(SYNC_DEBOUNCE_MS - 1);
    expect(sb.upserts.length).toBe(before);

    // Fires at 5000ms.
    vi.advanceTimersByTime(1);
    expect(sb.upserts.length).toBeGreaterThan(before);
    sync.destroy();
  });

  it("online_event_triggers_sync", async () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const sb = fakeSupabase();
    const progress = createProgressService({ storage, now: clock.now });

    // Stub window for the online-event listener.
    const listeners: Record<string, Array<() => void>> = {};
    const fakeWindow = {
      addEventListener: (ev: string, fn: () => void) => {
        (listeners[ev] ??= []).push(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        listeners[ev] = (listeners[ev] ?? []).filter((f) => f !== fn);
      },
    };
    vi.stubGlobal("window", fakeWindow);

    const sync = createSync(sb as never, {
      loadProgress: progress.loadProgress,
      applyMerge: () => {},
      now: clock.now,
    });

    // Record a completion and establish lastAccountKey/lastUserId via syncNow
    // so the online handler has something to push.
    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");
    await sync.syncNow("user-1", "uuid-1");
    const before = sb.upserts.length;

    // Fire the 'online' event.
    for (const fn of listeners["online"] ?? []) fn();
    await new Promise((r) => setTimeout(r, 0));

    // The online listener triggered a sync (more upserts than before).
    expect(sb.upserts.length).toBeGreaterThan(before);
    sync.destroy();
  });

  it("resetPath_upserts_progress_meta", async () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const sb = fakeSupabase();
    const progress = createProgressService({
      storage,
      now: clock.now,
      onReset: (key, resets) => {
        void upsertResetMeta(sb as never, "uuid-1", resets);
      },
    });

    clock.set(5000);
    progress.resetPath("user-1", "p1");

    // The onReset hook fired and upserted to progress_meta.
    const metaUpserts = sb.upserts.filter((u) => u.table === "progress_meta");
    expect(metaUpserts.length).toBe(1);
    expect(metaUpserts[0].rows).toEqual([
      { user_id: "uuid-1", path_id: "p1", reset_at: new Date(5000).toISOString() },
    ]);
  });

  // --- Fix round 1: Finding 1 — path_id sentinel for PK ---

  it("lab_completion_round_trips_without_path_id", async () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const sb = fakeSupabase();
    const progress = createProgressService({ storage, now: clock.now });

    // Record a lab completion with NO pathId (the reachable null-path case).
    progress.recordCompletion("user-1", "lab", "lab-1");

    const sync = createSync(sb as never, {
      loadProgress: progress.loadProgress,
      applyMerge: (key, merged) => {
        const raw = JSON.parse(storage.getItem("netpath-progress") ?? "{}");
        raw[key] = { ...merged, _v: 1 };
        storage.setItem("netpath-progress", JSON.stringify(raw));
      },
      now: clock.now,
    });

    await sync.syncNow("user-1", "uuid-1");

    // The push used path_id: '' (sentinel, NOT null) so the PK accepts it.
    const progressUpserts = sb.upserts.filter((u) => u.table === "progress");
    expect(progressUpserts.length).toBe(1);
    expect(progressUpserts[0].rows).toEqual([
      {
        user_id: "uuid-1",
        scope: "lab",
        path_id: "",
        item_id: "lab-1",
        completed_at: new Date(1000).toISOString(),
      },
    ]);

    // Pull side: remote path_id '' maps to no-path (not in lessonPaths).
    // Simulate the server echoing the pushed row back.
    sb.seed("progress", [
      {
        user_id: "uuid-1",
        scope: "lab",
        path_id: "",
        item_id: "lab-1",
        completed_at: new Date(1000).toISOString(),
      },
    ]);
    sb.seed("progress_meta", []);

    await sync.syncNow("user-1", "uuid-1");
    sync.destroy();

    // The merged result has the lab, but no lessonPaths entry for it.
    const merged = progress.loadProgress("user-1");
    expect(merged.labs["lab-1"]).toBe(1000);
    expect(merged.lessonPaths["lab-1"]).toBeUndefined();
  });

  // --- Fix round 1: Finding 2 — {error} results are logged ---

  it("sync_error_result_logs_warning", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const progress = createProgressService({ storage, now: clock.now });
    progress.recordCompletion("user-1", "lesson", "lesson-1", "p1");

    // A client that resolves with { error } instead of rejecting.
    const errorClient = {
      from: () => ({
        upsert: () => Promise.resolve({ error: { message: "RLS denied" } }),
        select: () => ({
          eq: () =>
            Promise.resolve({ data: null, error: { message: "RLS denied" } }),
        }),
      }),
    };
    const sync = createSync(errorClient as never, {
      loadProgress: progress.loadProgress,
      applyMerge: () => {},
      now: clock.now,
    });

    // syncNow must NOT throw — it logs {error} results and resolves.
    await expect(sync.syncNow("user-1", "uuid-1")).resolves.toBeUndefined();
    sync.destroy();

    // The error was logged via console.warn.
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  // --- Fix round 1: Finding 3 — latch resets per sign-in + initSyncWiring ---

  it("guest_import_offer_resets_per_sign_in", async () => {
    const { storage } = fakeStorage();
    const clock = fakeClock(1000);
    const sb = fakeSupabase();

    vi.stubGlobal("localStorage", storage);
    api.recordCompletion(GUEST_KEY, "lesson", "guest-lesson", "p1");

    // Fake auth with a controllable state listener.
    let authCb: ((event: string, session: unknown) => void) | null = null;
    const authClient = {
      auth: {
        onAuthStateChange: vi.fn(
          (cb: (event: string, session: unknown) => void) => {
            authCb = cb;
            return { data: { subscription: { unsubscribe: vi.fn() } } };
          },
        ),
      },
      from: sb.from,
    };

    const importOffer = vi.fn();
    const unsubOffer = api.onGuestImportOffer(importOffer);

    // initSyncWiring wires everything (sign-in triggers, latch reset, etc).
    const dispose = initSyncWiring(authClient as never);

    // First sign-in: offer fires.
    (authCb as unknown as (e: string, s: unknown) => void)("SIGNED_IN", {
      user: { id: "u1", email: "a@x.com", user_metadata: {} },
    });
    expect(importOffer).toHaveBeenCalledTimes(1);

    // Sign out: latch resets.
    (authCb as unknown as (e: string, s: unknown) => void)("SIGNED_OUT", null);

    // Second sign-in: offer fires AGAIN (latch was reset on sign-out).
    (authCb as unknown as (e: string, s: unknown) => void)("SIGNED_IN", {
      user: { id: "u1", email: "a@x.com", user_metadata: {} },
    });
    expect(importOffer).toHaveBeenCalledTimes(2);

    unsubOffer();
    dispose();
  });

  it("sign_out_stops_sync_no_guest_write_cloud_upsert", async () => {
    const { storage } = fakeStorage();
    vi.useFakeTimers();
    vi.stubGlobal("localStorage", storage);

    // Populate the soon-to-be-signed-in user's bucket BEFORE wiring (a plain
    // local write — the default service has no scheduler yet).
    api.recordCompletion("uuid-1", "lesson", "lesson-1", "p1");

    // A minimal fake: auth listener + upsert recording (empty pulls).
    const upserts: Array<{ table: string; rows: unknown[] }> = [];
    let authCb: ((event: string, session: unknown) => void) | null = null;
    const client = {
      auth: {
        onAuthStateChange: vi.fn(
          (cb: (event: string, session: unknown) => void) => {
            authCb = cb;
            return { data: { subscription: { unsubscribe: vi.fn() } } };
          },
        ),
      },
      from: (table: string) => {
        const builder = {
          select: () => builder,
          upsert: (rows: unknown[]) => {
            upserts.push({ table, rows });
            return Promise.resolve({ error: null });
          },
          eq: () => builder,
          then: (
            resolve: (v: unknown) => unknown,
            reject?: (e: unknown) => unknown,
          ) => Promise.resolve({ data: [], error: null }).then(resolve, reject),
        };
        return builder;
      },
    };

    const dispose = initSyncWiring(client as never);

    // Sign in: syncNow pushes the user's bucket to the cloud.
    (authCb as unknown as (e: string, s: unknown) => void)("SIGNED_IN", {
      user: { id: "uuid-1", email: "u@x.com", user_metadata: {} },
    });
    await vi.advanceTimersByTimeAsync(0); // settle syncNow
    const countAfterSignIn = upserts.length;
    expect(countAfterSignIn).toBeGreaterThan(0); // the push happened

    // Sign out: the sync identity must reset (interval stopped, keys cleared).
    (authCb as unknown as (e: string, s: unknown) => void)("SIGNED_OUT", null);

    // A GUEST local write after sign-out must NOT trigger any cloud upsert —
    // the previous user's identity must not linger in the sync controller.
    api.recordCompletion(GUEST_KEY, "lesson", "guest-lesson", "p1");
    await vi.advanceTimersByTimeAsync(SYNC_DEBOUNCE_MS + 10); // fire any debounce

    expect(upserts.length).toBe(countAfterSignIn); // no new upsert
    dispose();
  });
});
