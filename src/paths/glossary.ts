/**
 * Glossary helpers for the learning-paths content discipline.
 *
 * The glossary rule (anti-goal of the plan): technical terms NEVER
 * translate — CLI commands, device names, protocol names stay English in
 * every locale, and they ride inline CODE SPANS in lesson/lab prose.
 * These pure helpers power two enforcement points:
 *   - `extractCodeSpans` / `codeSpanSegments`: the parity test asserts the
 *     sequence of code-span contents is identical across locales, and the
 *     markdown-lite renderer consumes the segments.
 *   - `findForbidden`: the denylist test proves a translation never
 *     rendered a locked term as a localized word (e.g. switchport → "saklar").
 *
 * This module is pure TypeScript and DOM-free, like `src/core/**`.
 */

/** A run of prose or one inline code span, in order. */
export type CodeSpanSegment =
  | { type: "text"; value: string }
  | { type: "code"; value: string };

/**
 * Split a prose string into ordered segments alternating between plain text
 * runs and inline `` `...` `` code spans.
 *
 * A code span is exactly a pair of backticks around content; an unmatched
 * trailing backtick stays part of the text (it is not a span). Empty text
 * runs are dropped so a leading span yields `[code]`, not `[text(""), code]`.
 */
export function codeSpanSegments(body: string): CodeSpanSegment[] {
  const segments: CodeSpanSegment[] = [];
  let i = 0;
  let textStart = 0;
  while (i < body.length) {
    if (body[i] === "`") {
      const close = body.indexOf("`", i + 1);
      if (close === -1) {
        // No closing backtick: the rest (including the opener) is literal.
        segments.push({ type: "text", value: body.slice(textStart) });
        textStart = body.length;
        break;
      }
      const between = body.slice(textStart, i);
      if (between !== "") {
        segments.push({ type: "text", value: between });
      }
      segments.push({ type: "code", value: body.slice(i + 1, close) });
      i = close + 1;
      textStart = i;
    } else {
      i++;
    }
  }
  const tail = body.slice(textStart);
  if (tail !== "") {
    segments.push({ type: "text", value: tail });
  }
  return segments;
}

/** Ordered, verbatim contents of every inline code span in `body`. */
export function extractCodeSpans(body: string): string[] {
  return codeSpanSegments(body)
    .filter((s): s is { type: "code"; value: string } => s.type === "code")
    .map((s) => s.value);
}

function wordBoundaryPattern(word: string): RegExp {
  // \b around a literal word: whole-word match, case-insensitive.
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i");
}

/**
 * Whole-word, case-insensitive denylist check. Returns the denylist entries
 * (in order, deduped) that occur in `text`. A missing/empty entry is
 * ignored — it can never match, and reporting it would be noise.
 */
export function findForbidden(text: string, denylist: string[]): string[] {
  const found = new Set<string>();
  const hits: string[] = [];
  for (const word of denylist) {
    if (word === "" || found.has(word)) continue;
    if (wordBoundaryPattern(word).test(text)) {
      found.add(word);
      hits.push(word);
    }
  }
  return hits;
}
