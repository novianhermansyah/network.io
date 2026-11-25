/**
 * Progress data shapes for the Steam-style hybrid progress store.
 *
 * `ProgressMap` is one account's bucket: what they completed, which path each
 * completion belongs to, and when each path was last reset. The
 * timestamp-capable shape (`Record<id, completedAt>` rather than `Set`s) is
 * what makes the reset watermark possible: a completion is void when its path
 * was reset after it was completed.
 *
 * `lessonPaths` is the per-path index (`completion id -> pathId`) that
 * `resetPath` uses to find a path's lessons and `unionMerge` uses to
 * attribute entries to a reset watermark. Lesson ids are always indexed when
 * the caller passes `pathId` to `recordCompletion`; lab ids are indexed the
 * same way so stale labs can be watermark-filtered too (labs are only
 * *cleared* by `resetPath` when the caller lists their ids — the index is for
 * attribution, not for clearing).
 */

/** An opaque account identity: the reserved `'guest'` key or a user id. */
export type AccountKey = string;

/** The reserved bucket key for signed-out play. */
export const GUEST_KEY: AccountKey = "guest";

/**
 * One account's progress. `lessons` / `labs` values are `completedAt` ms
 * timestamps; `pathResets` values are reset-watermark ms timestamps (any
 * completion of that path older than the watermark is void).
 */
export interface ProgressMap {
  lessons: Record<string, number>;
  labs: Record<string, number>;
  lessonPaths: Record<string, string>;
  pathResets: Record<string, number>;
}

/**
 * The JSON storage form of a `ProgressMap` (plain records serialize
 * directly), tagged with the pinned format version `_v: 1`.
 */
export interface SerializedProgressMap extends ProgressMap {
  _v: 1;
}
