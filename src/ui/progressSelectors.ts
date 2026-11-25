/**
 * Dashboard selectors: the pure pieces `Dashboard.tsx` composes over the
 * progress service. Kept out of the component so the pinned Task 6 surface —
 * and especially the Review Focus 1 guest-import gate — is unit-testable
 * without rendering.
 *
 * Pinned exports (Task 6): `selectStats(map)`, `activeAccountKey(userKey)`.
 * The import-prompt gate (`shouldShowImportPrompt`) is the carry-forward from
 * Task 3's review: `hydrateRememberedEntry` sets `guestAck` for ANY remembered
 * entry — including sign-in users — so the prompt gates on actual guest DATA
 * (a non-empty guest bucket), NEVER on `guestAck` alone.
 */
import { GUEST_KEY, type ProgressMap } from "../services/progressTypes";
import type { User } from "./viewState";

/** The two dashboard stat cards. */
export interface DashboardStats {
  lessonsDone: number;
  labsPassed: number;
}

/**
 * Derive the dashboard's stat counts from one account's `ProgressMap`:
 * the number of completed lessons and passed labs (entry counts — the
 * timestamp values and the per-path index are not stats).
 */
export function selectStats(map: ProgressMap): DashboardStats {
  return {
    lessonsDone: Object.keys(map.lessons).length,
    labsPassed: Object.keys(map.labs).length,
  };
}

/**
 * The bucket one account's progress lives in: the supabase user key when
 * signed in, the reserved `'guest'` bucket when signed out (`null` key).
 */
export function activeAccountKey(userKey: string | null): string {
  return userKey ?? GUEST_KEY;
}

/**
 * Whether a progress bucket holds real completions — the guest-import
 * prompt's data gate (lessons or labs entries; the index alone is not data).
 */
export function hasGuestData(map: ProgressMap): boolean {
  return Object.keys(map.lessons).length > 0 || Object.keys(map.labs).length > 0;
}

/** The observable state behind the guest-import prompt card. */
export interface ImportPromptState {
  /** True once `onGuestImportOffer` has fired for this sign-in. */
  offered: boolean;
  /** True once the prompt was answered — "No" dismisses; "Yes" imports, then dismisses. */
  dismissed: boolean;
  /** The signed-in user (`null` = guest — never prompted to import "into this account"). */
  user: User | null;
  /** The live guest bucket — the prompt's ONLY data gate (carry-forward). */
  guestMap: ProgressMap;
  /**
   * Task 3's guest-acknowledgement flag. Carried here so the pinned
   * carry-forward test can prove it is NOT a gate: `hydrateRememberedEntry`
   * sets it for sign-in users too, so it must never drive the prompt.
   */
  guestAck: boolean;
}

/**
 * Whether the guest-import prompt card shows. The gate is real guest DATA
 * (`guestMap` non-empty) plus a pending offer on a signed-in account that has
 * not answered yet — `guestAck` is deliberately ignored (see above). The
 * prompt is the ONLY bridge between buckets; it never auto-imports.
 */
export function shouldShowImportPrompt(s: ImportPromptState): boolean {
  return (
    s.offered && !s.dismissed && s.user !== null && hasGuestData(s.guestMap)
  );
}
