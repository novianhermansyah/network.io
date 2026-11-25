/**
 * The `netpath/1` path file format: schema types plus a strict validator.
 *
 * This is the FREEZE POINT for the curriculum format. Evolution is
 * add-only: new optional fields may appear in future documents, so unknown
 * fields here are ignored rather than rejected. `parsePath` validates the
 * SHAPE of a document only — `lab` refs are opaque non-empty strings whose
 * grammar and semantics belong to the loader (runtime resolution against
 * lab content), and lesson `body` is markdown-lite whose rendering is owned
 * elsewhere. Path-level metadata is title/subtitle/description only:
 * difficulty/tags are NOT part of netpath/1.
 *
 * This module is pure TypeScript and DOM-free, like `src/core/**`.
 */

export interface PathDoc {
  schema: "netpath/1";
  id: string;
  title: string;
  subtitle?: string;
  description: string;
  courses: PathCourse[];
}

export interface PathCourse {
  id: string;
  title: string;
  lessons: PathLesson[];
}

export type PathLesson =
  | { id: string; type: "text"; title: string; body: string }
  | { id: string; type: "lab"; title: string; lab: string; body?: string };

/** Thrown by `parsePath`, listing every problem found in one pass. */
export class PathValidationError extends Error {
  constructor(public errors: string[]) {
    super(`path validation failed with ${errors.length} problem(s): ${errors.join("; ")}`);
    this.name = "PathValidationError";
  }
}

const SCHEMA_ID = "netpath/1";
const LESSON_TYPES = ["text", "lab"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Suffix naming the offending value, or empty when the field is missing. */
function describeValue(value: unknown): string {
  return value === undefined ? "" : ` (got ${JSON.stringify(value)})`;
}

/**
 * Parse and validate a `netpath/1` path document.
 *
 * Validates the document's SHAPE only (types, required fields, and
 * referential integrity: course ids unique within the path, lesson ids
 * globally unique across all courses). `lab` refs are checked as opaque
 * non-empty strings — resolution against lab content happens in the loader.
 *
 * Throws `PathValidationError` listing ALL problems found — a document is
 * never partially loaded.
 */
export function parsePath(json: unknown): PathDoc {
  if (!isRecord(json)) {
    throw new PathValidationError(["path: must be a JSON object"]);
  }
  const errors: string[] = [];
  if (json.schema !== SCHEMA_ID) {
    errors.push(`schema: must be exactly "${SCHEMA_ID}"${describeValue(json.schema)}`);
  }
  if (!isNonEmptyString(json.id)) {
    errors.push(`id: must be a non-empty string${describeValue(json.id)}`);
  }
  if (!isNonEmptyString(json.title)) {
    errors.push(`title: must be a non-empty string${describeValue(json.title)}`);
  }
  if (json.subtitle !== undefined && typeof json.subtitle !== "string") {
    errors.push(`subtitle: must be a string${describeValue(json.subtitle)}`);
  }
  if (!isNonEmptyString(json.description)) {
    errors.push(`description: must be a non-empty string${describeValue(json.description)}`);
  }
  validateCourses(json.courses, errors);
  if (errors.length > 0) {
    throw new PathValidationError(errors);
  }
  return json as unknown as PathDoc;
}

function validateCourses(value: unknown, errors: string[]): void {
  if (!Array.isArray(value)) {
    errors.push(`courses: must be an array${describeValue(value)}`);
    return;
  }
  const courseIds = new Set<string>();
  // Lesson ids are GLOBALLY unique within the path, not just per course.
  const lessonIds = new Set<string>();
  value.forEach((course, i) => {
    const p = `courses[${i}]`;
    if (!isRecord(course)) {
      errors.push(`${p}: must be an object`);
      return;
    }
    if (!isNonEmptyString(course.id)) {
      errors.push(`${p}.id: must be a non-empty string${describeValue(course.id)}`);
    } else if (courseIds.has(course.id)) {
      errors.push(`${p}.id: duplicate course id ${JSON.stringify(course.id)}`);
    } else {
      courseIds.add(course.id);
    }
    if (!isNonEmptyString(course.title)) {
      errors.push(`${p}.title: must be a non-empty string${describeValue(course.title)}`);
    }
    validateLessons(course.lessons, p, lessonIds, errors);
  });
}

function validateLessons(
  value: unknown,
  coursePath: string,
  lessonIds: Set<string>,
  errors: string[],
): void {
  if (!Array.isArray(value)) {
    errors.push(`${coursePath}.lessons: must be an array${describeValue(value)}`);
    return;
  }
  value.forEach((lesson, i) => {
    const p = `${coursePath}.lessons[${i}]`;
    if (!isRecord(lesson)) {
      errors.push(`${p}: must be an object`);
      return;
    }
    if (!isNonEmptyString(lesson.id)) {
      errors.push(`${p}.id: must be a non-empty string${describeValue(lesson.id)}`);
    } else if (lessonIds.has(lesson.id)) {
      errors.push(`${p}.id: duplicate lesson id ${JSON.stringify(lesson.id)}`);
    } else {
      lessonIds.add(lesson.id);
    }
    if (!isNonEmptyString(lesson.title)) {
      errors.push(`${p}.title: must be a non-empty string${describeValue(lesson.title)}`);
    }
    if (lesson.type === "text") {
      if (!isNonEmptyString(lesson.body)) {
        errors.push(
          `${p}.body: is required and must be a non-empty string${describeValue(lesson.body)}`,
        );
      }
      return;
    }
    if (lesson.type === "lab") {
      // `lab` is opaque here: resolution against lab content is the loader's job.
      if (!isNonEmptyString(lesson.lab)) {
        errors.push(`${p}.lab: must be a non-empty string${describeValue(lesson.lab)}`);
      }
      if (lesson.body !== undefined && !isNonEmptyString(lesson.body)) {
        errors.push(`${p}.body: must be a non-empty string${describeValue(lesson.body)}`);
      }
      return;
    }
    errors.push(
      `${p}.type: unknown lesson type${describeValue(lesson.type)}; expected ${LESSON_TYPES.map(
        (t) => `"${t}"`,
      ).join(", ")}`,
    );
  });
}
