/**
 * The lab→lesson completion bridge. When a lesson references a lab, finishing
 * that lab (every objective green) should complete the referencing lesson —
 * AND record the lab row. This module is the thin, injectable seam between
 * the `LabRunner` verdicts and the progress service:
 *
 *   - `setRecorder` / `setActiveKeyProvider` are the wiring seams. The module
 *     is INERT by default (no-op recorder, `"guest"` key) so merely importing
 *     it has no side effects; Task 9 wires the real progress service + the
 *     active account key here.
 *   - `onLabResults` fires only when a lab's objectives are ALL green, then
 *     records `recordCompletion(key, 'lesson', lessonId, pathId)` for every
 *     referencing binding plus `recordCompletion(key, 'lab', labId)`.
 *
 * Idempotency is the progress service's guarantee (`recordCompletion` is
 * first-write-wins), so re-firing on a still-green refresh is harmless.
 *
 * Pure TypeScript and DOM-free, like `src/paths/**`.
 */
import type { ObjectiveResult } from "../lab/checks";

/** A lesson that references a lab, plus the progress row the pass should write. */
export interface LessonBinding {
  lessonId: string;
  pathId: string;
  labId: string;
}

type Recorder = (
  key: string,
  scope: "lesson" | "lab",
  id: string,
  pathId?: string,
) => void;

/** Default: inert — importing this module records nothing. */
let recorder: Recorder = () => {};
/** Default: the reserved guest key, overridable via `setActiveKeyProvider`. */
let activeKeyProvider: () => string = () => "guest";

/** Wire the completion recorder (Task 9: the real progress service). */
export function setRecorder(fn: Recorder): void {
  recorder = fn;
}

/** Wire which account key completions are recorded under. */
export function setActiveKeyProvider(fn: () => string): void {
  activeKeyProvider = fn;
}

/** Restore the inert defaults (used by tests and on teardown). */
export function resetCompletionWiring(): void {
  recorder = () => {};
  activeKeyProvider = () => "guest";
}

/**
 * When `results` are ALL green, record the lesson + lab rows for every
 * `bindings` entry. Partial passes (or an empty result set) record nothing.
 */
export function onLabResults(
  results: ObjectiveResult[],
  bindings: LessonBinding[],
): void {
  if (results.length === 0) return;
  if (!results.every((r) => r.result.pass)) return;
  const key = activeKeyProvider();
  for (const b of bindings) {
    recorder(key, "lesson", b.lessonId, b.pathId);
    recorder(key, "lab", b.labId);
  }
}
