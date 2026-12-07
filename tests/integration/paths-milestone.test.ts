/**
 * Learning Paths acceptance: bundled EN/ID content, lesson completion,
 * lab-to-lesson completion, reset semantics, and locale glossary integrity.
 * This stays below DOM level so it exercises the same public seams the UI uses.
 */
import { describe, expect, it } from "vitest";
import { getPath, loadPaths } from "../../src/paths/loader";
import { extractCodeSpans } from "../../src/paths/glossary";
import {
  continueTarget,
  pathStats,
  selectLessonDone,
} from "../../src/ui/pathProgress";
import {
  onLabResults,
  resetCompletionWiring,
  setActiveKeyProvider,
  setRecorder,
} from "../../src/paths/completion";
import { createProgressService } from "../../src/services/progress";
import type { ProgressMap } from "../../src/services/progressTypes";
import type { ObjectiveResult } from "../../src/lab/checks";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
}

function green(id: string): ObjectiveResult {
  return { id, title: id, text: "", result: { pass: true, detail: "ok" } };
}

function lessonBodies(path: NonNullable<ReturnType<typeof getPath>>): string[] {
  return path.courses.flatMap((course) =>
    course.lessons.map((lesson) => lesson.body ?? ""),
  );
}

describe("learning paths milestone", () => {
  it("accepts learning paths: open, study, complete, progress tracks", () => {
    const enPaths = loadPaths("en");
    expect(enPaths).toHaveLength(1);
    const en = enPaths[0];
    expect(en.schema).toBe("netpath/1");
    expect(en.id).toBe("ccna-wire-route-secure");

    const firstCourse = en.courses[0];
    const textLesson = firstCourse.lessons.find((lesson) => lesson.type === "text")!;
    const labLesson = en.courses
      .flatMap((course) => course.lessons)
      .find((lesson) => lesson.type === "lab")!;
    expect(labLesson.type).toBe("lab");

    const store = createProgressService({ storage: storage(), now: () => 100 });
    const account = "guest";
    const before: ProgressMap = store.loadProgress(account);
    expect(selectLessonDone(before, en.id, [textLesson.id, labLesson.id])).toEqual({
      [textLesson.id]: false,
      [labLesson.id]: false,
    });

    // Text lesson completion carries the path id and advances continueTarget.
    store.recordCompletion(account, "lesson", textLesson.id, en.id);
    const afterText = store.loadProgress(account);
    const textDone = selectLessonDone(afterText, en.id, [textLesson.id, labLesson.id]);
    expect(textDone[textLesson.id]).toBe(true);
    expect(continueTarget(en, textDone)?.lessonId).not.toBe(textLesson.id);

    // Wire the completion bridge to the same progress service and pass the lab.
    setActiveKeyProvider(() => account);
    setRecorder((key, scope, id, pathId) => store.recordCompletion(key, scope, id, pathId));
    onLabResults([green("objective-1")], [
      { lessonId: labLesson.id, pathId: en.id, labId: labLesson.lab },
    ]);
    const afterLab = store.loadProgress(account);
    const allDone = selectLessonDone(afterLab, en.id, [textLesson.id, labLesson.id]);
    expect(allDone[labLesson.id]).toBe(true);
    expect(afterLab.labs[labLesson.lab]).toBeDefined();
    expect(pathStats(en, allDone).lessonsDone).toBe(2);

    // Reset removes path lessons and referenced lab rows, then restarts here.
    store.resetPath(account, en.id, [labLesson.lab]);
    const afterReset = store.loadProgress(account);
    const resetDone = selectLessonDone(afterReset, en.id, [textLesson.id, labLesson.id]);
    expect(resetDone).toEqual({ [textLesson.id]: false, [labLesson.id]: false });
    expect(continueTarget(en, resetDone)?.lessonId).toBe(textLesson.id);
    resetCompletionWiring();

    // ID is a real translation, not EN fallback, and its code-span glossary is locked.
    const id = getPath(en.id, "id")!;
    expect(id.title).toBe(en.title);
    expect(id.courses[0].title).not.toBe(en.courses[0].title);
    expect(extractCodeSpans(lessonBodies(en).join("\n"))).toEqual(
      extractCodeSpans(lessonBodies(id).join("\n")),
    );
  });
});
