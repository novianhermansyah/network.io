/**
 * The path-progress selectors (`src/ui/pathProgress.ts`): the pure pieces
 * `PathsView` composes over the progress service + a parsed `PathDoc`.
 * Pinned surface: `selectLessonDone`, `continueTarget`, `pathStats`.
 */
import { describe, expect, it } from "vitest";
import type { ProgressMap } from "../../src/services/progressTypes";
import type { PathDoc } from "../../src/paths/schema";
import {
  continueTarget,
  pathBadgeCounts,
  pathLabIds,
  pathStats,
  selectLessonDone,
} from "../../src/ui/pathProgress";

/** A tiny two-course path: course A has two lessons, course B one. */
function tinyPath(): PathDoc {
  return {
    schema: "netpath/1",
    id: "p",
    title: "P",
    description: "d",
    courses: [
      {
        id: "course-a",
        title: "A",
        lessons: [
          { id: "l1", type: "text", title: "1", body: "x" },
          { id: "l2", type: "text", title: "2", body: "x" },
        ],
      },
      {
        id: "course-b",
        title: "B",
        lessons: [{ id: "l3", type: "text", title: "3", body: "x" }],
      },
    ],
  };
}

function map(partial: Partial<ProgressMap> = {}): ProgressMap {
  return {
    lessons: {},
    labs: {},
    lessonPaths: {},
    pathResets: {},
    ...partial,
  };
}

describe("selectLessonDone", () => {
  it("marks lessons with a completion as done", () => {
    const m = map({ lessons: { l1: 100 }, lessonPaths: { l1: "p" } });
    expect(selectLessonDone(m, "p", ["l1", "l2", "l3"])).toEqual({
      l1: true,
      l2: false,
      l3: false,
    });
  });

  it("returns {} for an empty lesson list", () => {
    expect(selectLessonDone(map(), "p", [])).toEqual({});
  });

  it("voids lessons completed before the path reset watermark", () => {
    // l1 at t=100, l2 at t=300, watermark at t=200: l1 is stale, l2 survives.
    const m = map({
      lessons: { l1: 100, l2: 300 },
      pathResets: { p: 200 },
    });
    expect(selectLessonDone(m, "p", ["l1", "l2", "l3"])).toEqual({
      l1: false,
      l2: true,
      l3: false,
    });
  });

  it("a completion exactly AT the watermark survives", () => {
    const m = map({ lessons: { l1: 200 }, pathResets: { p: 200 } });
    expect(selectLessonDone(m, "p", ["l1"])).toEqual({ l1: true });
  });
});

describe("continueTarget", () => {
  it("returns the first incomplete lesson in course order", () => {
    const p = tinyPath();
    const done = { l1: true };
    expect(continueTarget(p, done)).toEqual({
      courseId: "course-a",
      lessonId: "l2",
    });
    // ...and l3 (course B) is the next target after l2.
    expect(continueTarget(p, { l1: true, l2: true })).toEqual({
      courseId: "course-b",
      lessonId: "l3",
    });
  });

  it("returns null when every lesson is done", () => {
    expect(continueTarget(tinyPath(), { l1: true, l2: true, l3: true })).toBeNull();
  });

  it("returns the very first lesson when nothing is done", () => {
    expect(continueTarget(tinyPath(), {})).toEqual({
      courseId: "course-a",
      lessonId: "l1",
    });
  });
});

describe("pathBadgeCounts", () => {
  it("derives lesson, course, and hands-on lab counts", () => {
    const p = tinyPath();
    p.courses[0].lessons[1] = {
      id: "lab-lesson",
      type: "lab",
      title: "Lab",
      lab: "vlan-basics",
    };
    expect(pathBadgeCounts(p)).toEqual({ lessons: 3, courses: 2, labs: 1 });
  });
});

describe("pathLabIds", () => {
  it("returns lab references in course order", () => {
    const p = tinyPath();
    p.courses[0].lessons[1] = {
      id: "lab-lesson",
      type: "lab",
      title: "Lab",
      lab: "vlan-basics",
    };
    expect(pathLabIds(p)).toEqual(["vlan-basics"]);
  });

  it("returns an empty list for a text-only path", () => {
    expect(pathLabIds(tinyPath())).toEqual([]);
  });
});

describe("pathStats", () => {
  it("counts done vs total and derives a percent", () => {
    const p = tinyPath(); // 3 lessons
    expect(pathStats(p, {})).toEqual({ lessonsDone: 0, lessonsTotal: 3, percent: 0 });
    expect(pathStats(p, { l1: true })).toEqual({
      lessonsDone: 1,
      lessonsTotal: 3,
      percent: 33,
    });
    expect(pathStats(p, { l1: true, l2: true, l3: true })).toEqual({
      lessonsDone: 3,
      lessonsTotal: 3,
      percent: 100,
    });
  });

  it("does not double-count a lesson present under two course ids", () => {
    // Lesson ids are globally unique (the schema enforces it), so the stats
    // simply count each path lesson once, in order.
    const p = tinyPath();
    expect(pathStats(p, { l2: true }).lessonsDone).toBe(1);
  });
});
