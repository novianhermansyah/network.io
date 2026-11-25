import { describe, expect, it } from "vitest";
import { PathValidationError, parsePath } from "../../src/paths/schema";

/** A minimal valid netpath/1 document (1 course, 1 text + 1 lab lesson). */
function minimalPath(): Record<string, any> {
  return {
    schema: "netpath/1",
    id: "ccna-wire-route-secure",
    title: "Cisco CCNA: Wire It, Route It, Secure It",
    description: "A hands-on starter path for routing and switching.",
    courses: [
      {
        id: "network-fundamentals",
        title: "Network Fundamentals",
        lessons: [
          {
            id: "what-is-a-network",
            type: "text",
            title: "What is a network?",
            body: "A network is two or more devices that exchange data.",
          },
          {
            id: "first-lab",
            type: "lab",
            title: "Your first lab",
            lab: "lab-1",
          },
        ],
      },
    ],
  };
}

/** Run parsePath and return the PathValidationError it threw (fails the test otherwise). */
function expectValidationError(path: unknown): PathValidationError {
  try {
    parsePath(path);
  } catch (err) {
    expect(err).toBeInstanceOf(PathValidationError);
    return err as PathValidationError;
  }
  throw new Error("expected parsePath to throw PathValidationError, but it returned");
}

describe("parsePath", () => {
  it("parses a minimal valid path", () => {
    const raw = minimalPath();
    const doc = parsePath(raw);
    expect(doc.schema).toBe("netpath/1");
    expect(doc.id).toBe("ccna-wire-route-secure");
    expect(doc.title).toBe("Cisco CCNA: Wire It, Route It, Secure It");
    expect(doc.description).toBe("A hands-on starter path for routing and switching.");
    expect(doc.courses).toHaveLength(1);
    expect(doc.courses[0].id).toBe("network-fundamentals");
    expect(doc.courses[0].title).toBe("Network Fundamentals");
    expect(doc.courses[0].lessons).toHaveLength(2);
    expect(doc.courses[0].lessons[0]).toEqual({
      id: "what-is-a-network",
      type: "text",
      title: "What is a network?",
      body: "A network is two or more devices that exchange data.",
    });
    expect(doc.courses[0].lessons[1]).toEqual({
      id: "first-lab",
      type: "lab",
      title: "Your first lab",
      lab: "lab-1",
    });
  });

  it("invalid_path_rejected_cleanly", () => {
    // Review Focus 5: bad schema id + duplicate lesson id + empty lab ref +
    // missing body must all land in ONE PathValidationError; nothing is
    // loaded partially.
    const raw = minimalPath();
    raw.schema = "netpath/2";
    raw.courses[0].lessons = [
      { id: "dup", type: "text", title: "Text lesson" }, // missing body
      { id: "lab-1", type: "lab", title: "Empty lab ref", lab: "" }, // empty lab ref
      { id: "dup", type: "text", title: "Duplicate id", body: "clash" }, // duplicate lesson id
    ];
    const err = expectValidationError(raw);
    expect(err.errors).toHaveLength(4);
    expect(err.errors.some((e) => e.includes("schema"))).toBe(true);
    expect(err.errors.some((e) => e.includes("courses[0].lessons[0].body"))).toBe(true);
    expect(err.errors.some((e) => e.includes("courses[0].lessons[1].lab"))).toBe(true);
    expect(err.errors.some((e) => e.includes("courses[0].lessons[2].id"))).toBe(true);
    expect(err.message).toContain("schema");
  });

  it("lesson ids must be globally unique within a path", () => {
    // The same lesson id in two DIFFERENT courses is still a collision.
    const raw = minimalPath();
    raw.courses.push({
      id: "routing-basics",
      title: "Routing Basics",
      lessons: [{ id: "what-is-a-network", type: "text", title: "Reused id", body: "clash" }],
    });
    const err = expectValidationError(raw);
    expect(err.errors).toHaveLength(1);
    expect(
      err.errors.some(
        (e) => e.includes("courses[1].lessons[0].id") && e.includes("what-is-a-network"),
      ),
    ).toBe(true);

    // Distinct ids across courses parse fine.
    raw.courses[1].lessons[0].id = "static-routing";
    expect(parsePath(raw).courses[1].lessons[0].id).toBe("static-routing");
  });

  it("rejects duplicate course ids", () => {
    const raw = minimalPath();
    raw.courses.push({ id: "network-fundamentals", title: "Clone", lessons: [] });
    const err = expectValidationError(raw);
    expect(err.errors).toHaveLength(1);
    expect(
      err.errors.some(
        (e) => e.includes("courses[1].id") && e.includes("network-fundamentals"),
      ),
    ).toBe(true);
  });

  it("rejects empty required fields", () => {
    // path id/title/description and course/lesson id/title must be non-empty.
    const raw = minimalPath();
    raw.id = "";
    raw.title = "";
    raw.description = "";
    raw.courses[0].id = "";
    raw.courses[0].title = "";
    raw.courses[0].lessons[0].id = "";
    raw.courses[0].lessons[0].title = "";
    const err = expectValidationError(raw);
    expect(err.errors).toHaveLength(7);
  });

  it("rejects empty and non-string lab refs", () => {
    for (const bad of ["", 42, null]) {
      const raw = minimalPath();
      raw.courses[0].lessons[1].lab = bad;
      const err = expectValidationError(raw);
      expect(err.errors).toHaveLength(1);
      expect(err.errors.some((e) => e.includes("courses[0].lessons[1].lab"))).toBe(true);
    }
  });

  it("body is markdown-lite and preserved verbatim", () => {
    // Wrong-typed body is rejected...
    const wrongType = minimalPath();
    wrongType.courses[0].lessons[0].body = 42;
    const err = expectValidationError(wrongType);
    expect(err.errors.some((e) => e.includes("courses[0].lessons[0].body"))).toBe(true);

    // ...empty prose is rejected ("non-empty title/description/course/lesson
    // fields") — body is a required lesson field for text lessons...
    const empty = minimalPath();
    empty.courses[0].lessons[0].body = "";
    const emptyErr = expectValidationError(empty);
    expect(emptyErr.errors.some((e) => e.includes("courses[0].lessons[0].body"))).toBe(true);

    // ...and when present it is preserved exactly, whitespace and all.
    const verbatim = "## Heading\n\n  Prose with `switchport` spans.\n";
    const ok = minimalPath();
    ok.courses[0].lessons[0].body = verbatim;
    expect(parsePath(ok).courses[0].lessons[0].body).toBe(verbatim);
  });

  it("rejects an unknown lesson type", () => {
    const raw = minimalPath();
    raw.courses[0].lessons[0].type = "video";
    const err = expectValidationError(raw);
    expect(err.errors).toHaveLength(1);
    expect(err.errors.some((e) => e.includes("courses[0].lessons[0].type"))).toBe(true);
  });

  it("subtitle and lab-lesson body are optional", () => {
    const raw = minimalPath();
    raw.subtitle = "Cisco · Associate";
    raw.courses[0].lessons[1].body = "Optional intro to the lab.";
    const doc = parsePath(raw);
    expect(doc.subtitle).toBe("Cisco · Associate");
    expect((doc.courses[0].lessons[1] as any).body).toBe("Optional intro to the lab.");

    // Optional does not mean untyped: wrong types are rejected.
    for (const bad of [5, null, ["x"]]) {
      const badSub = minimalPath();
      badSub.subtitle = bad;
      const err = expectValidationError(badSub);
      expect(err.errors).toHaveLength(1);
      expect(err.errors.some((e) => e.includes("subtitle"))).toBe(true);
    }
  });

  it("collects problems from every section into one error", () => {
    const raw = minimalPath();
    raw.schema = "netpath/x";
    raw.title = "";
    raw.courses[0].lessons.push(
      { id: "what-is-a-network", type: "text", title: "Dup", body: "clash" }, // duplicate lesson id
      { id: "broken-lab", type: "lab", title: "Broken", lab: "" }, // empty lab ref
      { id: "no-body", type: "text", title: "No body" }, // missing body
    );
    raw.courses.push({ id: "network-fundamentals", title: "Clone", lessons: [] }); // duplicate course id
    const err = expectValidationError(raw);
    expect(err.errors.length).toBeGreaterThanOrEqual(6);
  });

  it("rejects a document that is not a JSON object", () => {
    for (const bad of [null, "netpath/1", 42, []]) {
      const err = expectValidationError(bad);
      expect(err.errors).toHaveLength(1);
      expect(err.errors[0]).toContain("path");
    }
  });
});
