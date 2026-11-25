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
  unionMerge,
  type StorageLike,
} from "../../src/services/progress";
import * as api from "../../src/services/progress";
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
