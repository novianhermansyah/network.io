/**
 * Path-progress selectors: the pure pieces `PathsView` composes over the
 * progress service + a parsed `PathDoc`. Mirrors `src/ui/progressSelectors.ts`
 * (the dashboard's) — data in, view state out, no component code.
 *
 * The reset-watermark rule (Review Focus 3, inherited from the progress
 * service): a lesson completion is VOID when its path was reset after it was
 * recorded — `completedAt` strictly earlier than the watermark. A completion
 * exactly at the watermark still counts (the service stamps the watermark
 * AFTER clearing, so a same-tick completion is not older).
 */
import type { ProgressMap } from "../services/progressTypes";
import type { PathDoc } from "../paths/schema";

/** `lessonId -> done` for the given lesson ids, watermark-respected. */
export function selectLessonDone(
  map: ProgressMap,
  pathId: string,
  lessonIds: string[],
): Record<string, boolean> {
  const watermark = map.pathResets[pathId];
  const done: Record<string, boolean> = {};
  for (const id of lessonIds) {
    const at = map.lessons[id];
    done[id] = at !== undefined && (watermark === undefined || at >= watermark);
  }
  return done;
}

/** Flatten a path's lesson ids in course order (the "order" the path teaches). */
function pathLessonIds(path: PathDoc): string[] {
  const ids: string[] = [];
  for (const course of path.courses) {
    for (const lesson of course.lessons) ids.push(lesson.id);
  }
  return ids;
}

/**
 * The first incomplete lesson in course order — "Continue learning" jumps
 * here. `null` when every lesson is already done.
 */
export function continueTarget(
  path: PathDoc,
  done: Record<string, boolean>,
): { courseId: string; lessonId: string } | null {
  for (const course of path.courses) {
    for (const lesson of course.lessons) {
      if (!done[lesson.id]) return { courseId: course.id, lessonId: lesson.id };
    }
  }
  return null;
}

/**
 * The ids of the labs this path's lab-lessons reference, in course order.
 * Feeds the "K hands-on labs" badge and `resetPath`'s lab clearing — the
 * path's lab lessons are the only rows a reset should clear.
 */
export function pathLabIds(path: PathDoc): string[] {
  const ids: string[] = [];
  for (const course of path.courses) {
    for (const lesson of course.lessons) {
      if (lesson.type === "lab") ids.push(lesson.lab);
    }
  }
  return ids;
}

/** Counts shown in the path hero badges. */
export function pathBadgeCounts(path: PathDoc): {
  lessons: number;
  courses: number;
  labs: number;
} {
  return {
    lessons: path.courses.reduce((sum, course) => sum + course.lessons.length, 0),
    courses: path.courses.length,
    labs: pathLabIds(path).length,
  };
}

/** The path's headline stats: done/total lesson counts + an integer percent. */
export function pathStats(
  path: PathDoc,
  done: Record<string, boolean>,
): { lessonsDone: number; lessonsTotal: number; percent: number } {
  const lessonIds = pathLessonIds(path);
  const total = lessonIds.length;
  const doneCount = lessonIds.filter((id) => done[id]).length;
  const percent = total === 0 ? 0 : Math.round((doneCount / total) * 100);
  return { lessonsDone: doneCount, lessonsTotal: total, percent };
}
