/**
 * The lab-lesson completion bridge (`src/paths/completion.ts`): when a bound
 * lab's objectives all pass, the referencing lesson completes (carrying its
 * `pathId`) and the lab row is recorded — idempotently. Review Focus 3 & 4.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ObjectiveResult } from "../../src/lab/checks";
import {
  onLabResults,
  resetCompletionWiring,
  setActiveKeyProvider,
  setRecorder,
  type LessonBinding,
} from "../../src/paths/completion";

function green(id = "o1"): ObjectiveResult {
  return { id, title: "t", text: "x", result: { pass: true, detail: "ok" } };
}
function red(id = "o1"): ObjectiveResult {
  return { id, title: "t", text: "x", result: { pass: false, detail: "x" } };
}

const BINDING: LessonBinding = {
  lessonId: "l-lab",
  pathId: "ccna-wire-route-secure",
  labId: "vlan-basics",
};

interface Call {
  key: string;
  scope: string;
  id: string;
  pathId?: string;
}

describe("onLabResults", () => {
  let calls: Call[];
  beforeEach(() => {
    calls = [];
    setRecorder((key, scope, id, pathId) => calls.push({ key, scope, id, pathId }));
    setActiveKeyProvider(() => "user-1");
  });
  afterEach(() => {
    resetCompletionWiring();
  });

  it("lesson_completions_carry_path_id", () => {
    onLabResults([green()], [BINDING]);
    const lesson = calls.find((c) => c.scope === "lesson");
    expect(lesson).toEqual({
      key: "user-1",
      scope: "lesson",
      id: "l-lab",
      pathId: "ccna-wire-route-secure",
    });
  });

  it("lab_pass_completes_referencing_lesson", () => {
    // All objectives green → the lesson row AND the lab row are recorded.
    onLabResults([green("a"), green("b")], [BINDING]);
    expect(calls.find((c) => c.scope === "lesson")?.id).toBe("l-lab");
    const lab = calls.find((c) => c.scope === "lab");
    expect(lab?.id).toBe("vlan-basics");
    expect(lab?.key).toBe("user-1");
    // The lab row is attributed to the account, NOT a path (no pathId).
    expect(lab?.pathId).toBeUndefined();
  });

  it("partial_pass_records_nothing", () => {
    onLabResults([green("a"), red("b")], [BINDING]);
    expect(calls).toEqual([]);
  });

  it("empty_results_records_nothing", () => {
    onLabResults([], [BINDING]);
    expect(calls).toEqual([]);
  });

  it("multiple_bindings_unlock_each_referencing_lesson", () => {
    const b2: LessonBinding = {
      lessonId: "l-other",
      pathId: "ccna-wire-route-secure",
      labId: "vlan-basics",
    };
    onLabResults([green()], [BINDING, b2]);
    expect(calls.filter((c) => c.scope === "lesson").map((c) => c.id)).toEqual([
      "l-lab",
      "l-other",
    ]);
  });
});
