/**
 * The app-shell milestone acceptance: the shell closes the loop end to end
 * against a fake Supabase client, driven through the SERVICE API (never the
 * DOM):
 *
 * 1) Guest boot — no config means `authAvailable` is false and progress is
 *    local-first: completing an item lands in the guest bucket, and the
 *    dashboard's selectors and the sample-lab loader read the same surface.
 * 2) Sign-in — `initSyncWiring` over a fake client: `syncNow` pushes the
 *    local completions to the fake cloud, and the guest-import path is
 *    AVAILABLE but NOT automatic (`onGuestImportOffer` fires; the user
 *    bucket stays empty until the explicit `importGuest`).
 * 3) Reset survival (Review Focus 2) — a reset on "device A" excludes the
 *    stale completions "device B" pushed (completedAt < watermark) through
 *    the real sync merge, while fresh completions survive.
 *
 * Hermetic by construction: fresh module graph (no `.env` leakage), stubbed
 * `localStorage`, a controllable clock (`toFake: ["Date"]` — real timers
 * keep working), and an in-memory fake of the two schema.sql tables.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

type AuthModule = typeof import("../../src/services/auth");
type SupabaseModule = typeof import("../../src/services/supabase");
type ProgressModule = typeof import("../../src/services/progress");

/** Stub the Vite env to "no Supabase configured" (hermetic against real .env). */
function stubUnconfiguredEnv(): void {
  vi.stubEnv("VITE_SUPABASE_URL", "");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "");
}

/** A localStorage stand-in over a peekable map (same pattern as the service tests). */
function fakeStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  });
  return store;
}

/** Fresh module graph (clears the supabase client memo + progress wiring state). */
async function importFresh(): Promise<{
  auth: AuthModule;
  supabase: SupabaseModule;
  progress: ProgressModule;
}> {
  vi.resetModules();
  const supabase = await import("../../src/services/supabase");
  const auth = await import("../../src/services/auth");
  const progress = await import("../../src/services/progress");
  return { auth, supabase, progress };
}

/** One fake row, looser than the schema (the fake keys it by its PK columns). */
type Row = Record<string, unknown>;

/**
 * An in-memory fake of the two `supabase/schema.sql` tables: PK upserts
 * (`progress` keys on user/scope/path/item, `progress_meta` on user/path)
 * and `select().eq()` pulls. `push` simulates ANOTHER device writing
 * straight to the cloud — device B in the reset-survival leg.
 */
function fakeCloud() {
  const tables: Record<string, Row[]> = { progress: [], progress_meta: [] };
  const pk = (table: string, row: Row): string =>
    table === "progress"
      ? `${row.user_id}|${row.scope}|${row.path_id}|${row.item_id}`
      : `${row.user_id}|${row.path_id}`;

  const upsertRows = (table: string, rows: Row[]): void => {
    for (const row of rows) {
      const key = pk(table, row);
      const hit = tables[table].find((r) => pk(table, r) === key);
      if (hit) Object.assign(hit, row);
      else tables[table].push({ ...row });
    }
  };

  return {
    /** The "server side" contents of one table. */
    rows: (table: string): Row[] => tables[table].map((r) => ({ ...r })),
    /** Another device's write straight into the cloud. */
    push: (table: string, row: Row): void => upsertRows(table, [row]),
    /** The `from(table)` builder `createSync` drives (select/eq/upsert). */
    from(table: string) {
      const filters: Array<{ col: string; val: unknown }> = [];
      const builder = {
        select: () => builder,
        eq: (col: string, val: unknown) => {
          filters.push({ col, val });
          return builder;
        },
        upsert: (rows: Row[]) => {
          upsertRows(table, rows);
          return Promise.resolve({ error: null });
        },
        then: (
          resolve: (v: unknown) => unknown,
          reject?: (e: unknown) => unknown,
        ) =>
          Promise.resolve({
            data: tables[table].filter((r) =>
              filters.every((f) => r[f.col] === f.val),
            ),
            error: null,
          }).then(resolve, reject),
      };
      return builder;
    },
  };
}

/** A supabase-shaped fake: controllable auth listener + the fake tables. */
function fakeClient() {
  const cloud = fakeCloud();
  let authCb: ((event: string, session: unknown) => void) | null = null;
  const unsubscribe = vi.fn();
  const client = {
    auth: {
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        authCb = cb;
        return { data: { subscription: { unsubscribe } } };
      },
    },
    from: cloud.from,
  };
  return {
    cloud,
    client,
    /** Fire an auth event at the wiring's listener (sign-in, refresh, ...). */
    fire(event: string, user: Row | null): void {
      (authCb as (e: string, s: unknown) => void)(
        event,
        user ? { user } : null,
      );
    },
    unsubscribe,
  };
}

/** Let the fire-and-forget async wiring (syncNow, upsertResetMeta) settle. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("app shell milestone", () => {
  it("accepts the shell: guest boot, complete an item, sign-in sync path works against a fake client", async () => {
    // --- Hermetic boot: no config, controlled clock, stubbed storage ---
    stubUnconfiguredEnv();
    fakeStorage();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);

    const { auth, supabase, progress: api } = await importFresh();
    const { selectStats, activeAccountKey } = await import(
      "../../src/ui/progressSelectors"
    );
    const { listSamples } = await import("../../src/ui/panels/LabSamplePicker");

    // --- 1) Guest boot: no config, progress records locally (guest bucket) ---
    expect(supabase.getSupabase()).toBeNull();
    expect(auth.authAvailable).toBe(false);

    const guestKey = activeAccountKey(null);
    expect(guestKey).toBe(api.GUEST_KEY);

    // "Complete an item": it lands ONLY in the guest bucket, local-first.
    api.recordCompletion(guestKey, "lesson", "lesson-1", "p1");
    expect(api.loadProgress(guestKey).lessons).toEqual({ "lesson-1": 1_000_000 });
    expect(api.loadProgress("uuid-1")).toEqual({
      lessons: {},
      labs: {},
      lessonPaths: {},
      pathResets: {},
    });

    // The dashboard's stats and the sample-lab loader run over the same surface.
    expect(selectStats(api.loadProgress(guestKey))).toEqual({
      lessonsDone: 1,
      labsPassed: 0,
    });
    const samples = listSamples();
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.every((s) => s.title.length > 0)).toBe(true);

    // --- 2) Sign-in sync path against the fake client ---
    const fake = fakeClient();
    const importOffer = vi.fn();
    const unsubOffer = api.onGuestImportOffer(importOffer);
    const dispose = api.initSyncWiring(fake.client as never);

    fake.fire("SIGNED_IN", {
      id: "uuid-1",
      email: "learner@example.com",
      user_metadata: {},
    });
    await flush();

    // The explicit guest-import path is AVAILABLE (offered once)...
    expect(importOffer).toHaveBeenCalledTimes(1);
    // ...but NOT automatic: the user bucket is empty until `importGuest`.
    expect(api.loadProgress("uuid-1").lessons).toEqual({});
    // And the guest bucket never leaks into the account's cloud rows.
    expect(fake.cloud.rows("progress")).toEqual([]);

    // The explicit consent path is what moves guest progress over.
    api.importGuest("uuid-1");
    expect(api.loadProgress("uuid-1").lessons).toEqual({
      "lesson-1": 1_000_000,
    });

    // syncNow (re-triggered by the next auth event) pushes those completions.
    fake.fire("TOKEN_REFRESHED", {
      id: "uuid-1",
      email: "learner@example.com",
      user_metadata: {},
    });
    await flush();
    expect(fake.cloud.rows("progress")).toEqual([
      {
        user_id: "uuid-1",
        scope: "lesson",
        path_id: "p1",
        item_id: "lesson-1",
        completed_at: new Date(1_000_000).toISOString(),
      },
    ]);

    // --- 3) Reset on "device A" survives "device B"'s stale push ---
    vi.setSystemTime(5_000_000);
    api.resetPath("uuid-1", "p1");
    await flush(); // onReset → upsertResetMeta reaches the fake cloud

    // The reset watermark is on the cloud too (the cross-device guarantee)...
    expect(fake.cloud.rows("progress_meta")).toEqual([
      {
        user_id: "uuid-1",
        path_id: "p1",
        reset_at: new Date(5_000_000).toISOString(),
      },
    ]);
    // ...and device A's local bucket is clean.
    expect(api.loadProgress("uuid-1").lessons).toEqual({});

    // Device B pushes into the same cloud: one STALE completion (before the
    // reset) and one FRESH one (after it).
    fake.cloud.push("progress", {
      user_id: "uuid-1",
      scope: "lesson",
      path_id: "p1",
      item_id: "lesson-2",
      completed_at: new Date(1_500_000).toISOString(),
    });
    fake.cloud.push("progress", {
      user_id: "uuid-1",
      scope: "lesson",
      path_id: "p1",
      item_id: "lesson-4",
      completed_at: new Date(6_000_000).toISOString(),
    });

    // Device A syncs again; the merge excludes every pre-reset completion
    // (device A's own old cloud copy of lesson-1 AND device B's stale
    // lesson-2) and keeps the fresh one — the reset survives, stale data
    // cannot resurrect it.
    fake.fire("TOKEN_REFRESHED", {
      id: "uuid-1",
      email: "learner@example.com",
      user_metadata: {},
    });
    await flush();
    const merged = api.loadProgress("uuid-1");
    expect(merged.lessons).toEqual({ "lesson-4": 6_000_000 });
    expect(merged.pathResets).toEqual({ p1: 5_000_000 });

    // The offer stayed once-per-sign-in across the extra auth events.
    expect(importOffer).toHaveBeenCalledTimes(1);

    unsubOffer();
    dispose();
  });
});
