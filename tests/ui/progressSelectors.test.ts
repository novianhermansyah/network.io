/**
 * Dashboard selector tests — Task 6's pinned surface:
 *
 * 1. `selectStats` derives the dashboard's stat cards from a `ProgressMap`
 *    (pinned: counts entries in `lessons` / `labs`).
 * 2. `activeAccountKey` resolves the bucket the dashboard reads: the supabase
 *    user key when signed in, the reserved `'guest'` bucket when signed out.
 * 3. Review Focus 1 carry-forward (Task 3): `hydrateRememberedEntry` sets
 *    `guestAck` for ANY remembered entry — including sign-in users — so the
 *    guest-import prompt MUST gate on actual guest DATA (a non-empty guest
 *    bucket), NEVER on `guestAck` alone.
 */
import { describe, expect, it } from "vitest";
import {
  activeAccountKey,
  selectStats,
  shouldShowImportPrompt,
} from "../../src/ui/progressSelectors";
import type { User } from "../../src/ui/viewState";
import { GUEST_KEY, type ProgressMap } from "../../src/services/progressTypes";

/** The empty bucket every unknown account starts from. */
function emptyMap(): ProgressMap {
  return { lessons: {}, labs: {}, lessonPaths: {}, pathResets: {} };
}

const signedIn: User = { name: "Andi", email: "andi@example.com" };

describe("progressSelectors", () => {
  it("selectStats derives counts from a ProgressMap", () => {
    // Counts ONLY the number of completed entries — the timestamps and the
    // per-path index are not stats.
    const map: ProgressMap = {
      lessons: { "lesson-1": 1000, "lesson-2": 2000 },
      labs: { "lab-1": 1500 },
      lessonPaths: { "lesson-1": "p1", "lesson-2": "p1", "lab-1": "p1" },
      pathResets: { p1: 500 },
    };
    expect(selectStats(map)).toEqual({ lessonsDone: 2, labsPassed: 1 });

    // An empty bucket reads all-zero (fresh guest / new account).
    expect(selectStats(emptyMap())).toEqual({ lessonsDone: 0, labsPassed: 0 });
  });

  it("activeAccountKey resolves the account bucket or falls back to guest", () => {
    // Signed in → the supabase user key IS the account bucket.
    expect(activeAccountKey("user-1")).toBe("user-1");
    // Signed out (null key) → the reserved guest bucket.
    expect(activeAccountKey(null)).toBe(GUEST_KEY);
    expect(activeAccountKey(null)).toBe("guest");
  });

  it("import_prompt_requires_guest_data_not_ack", () => {
    // CARRY-FORWARD (Task 3 review): `hydrateRememberedEntry` sets `guestAck`
    // for ANY remembered entry — including sign-in users — so the ack flag
    // must NEVER be the prompt's gate. The gate is actual guest DATA.
    const signInUserWithAck = {
      offered: true,
      dismissed: false,
      user: signedIn,
      guestAck: true,
    };

    // guestAck true + EMPTY guest map → NO prompt.
    expect(
      shouldShowImportPrompt({ ...signInUserWithAck, guestMap: emptyMap() }),
    ).toBe(false);

    // The same sign-in state with REAL guest data → the prompt is the one
    // explicit consent bridge (it still never auto-imports).
    const guestData: ProgressMap = {
      ...emptyMap(),
      lessons: { "guest-lesson": 1000 },
    };
    expect(
      shouldShowImportPrompt({ ...signInUserWithAck, guestMap: guestData }),
    ).toBe(true);
  });

  it("import prompt needs the offer and an account and hides once answered", () => {
    // A labs-only guest bucket counts as real guest data too.
    const guestData: ProgressMap = { ...emptyMap(), labs: { "lab-1": 1000 } };
    const base = {
      offered: true,
      dismissed: false,
      user: signedIn,
      guestMap: guestData,
      guestAck: true,
    };

    // No offer (or already answered) → hidden.
    expect(shouldShowImportPrompt({ ...base, offered: false })).toBe(false);
    expect(shouldShowImportPrompt({ ...base, dismissed: true })).toBe(false);

    // Signed out (guest) → never prompted to import "into this account".
    expect(shouldShowImportPrompt({ ...base, user: null })).toBe(false);

    // `guestAck` itself is irrelevant in BOTH directions — data is the gate.
    expect(shouldShowImportPrompt({ ...base, guestAck: false })).toBe(true);
  });
});
