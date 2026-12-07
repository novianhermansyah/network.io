/**
 * Markdown-lite renderer for lesson and lab prose.
 *
 * Supports exactly: paragraphs, `##` headings, `- ` bullet lists, and
 * inline CODE SPANS. No HTML, images, or links (YAGNI, v1). Unknown
 * constructs render as plain text.
 *
 * `renderMarkdownLite` is pure and returns a data tree (not DOM nodes),
 * so it is testable without jsdom. `renderMarkdownLiteToReact` maps the
 * data tree to React elements.
 */
import type { ReactNode } from "react";
import { codeSpanSegments } from "../paths/glossary";

/** A block of parsed prose: a heading, paragraph, or bullet list. */
export type MarkdownLiteBlock =
  | { type: "h2"; children: InlineContent[] }
  | { type: "p"; children: InlineContent[] }
  | { type: "ul"; children: { type: "li"; children: InlineContent[] }[] };

/** Inline content: a text run or a `<code>` element. */
type InlineContent =
  | string
  | { type: "code"; children: string[] };

/**
 * Parse a markdown-lite string into blocks.
 *
 * Blocks are separated by blank lines. A `## ` line is a heading, a run of
 * `- ` lines is a single list, and everything else is a paragraph. Inline
 * code spans within a line are preserved.
 */
export function renderMarkdownLite(body: string): MarkdownLiteBlock[] {
  const blocks: MarkdownLiteBlock[] = [];
  const lines = body.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines.
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Heading: exactly two leading `#`.
    if (line.startsWith("## ")) {
      blocks.push({ type: "h2", children: inline(line.slice(3)) });
      i++;
      continue;
    }

    // Bullet list: one or more consecutive `- ` lines.
    if (line.startsWith("- ")) {
      const items: { type: "li"; children: InlineContent[] }[] = [];
      while (i < lines.length && lines[i].startsWith("- ")) {
        items.push({ type: "li", children: inline(lines[i].slice(2)) });
        i++;
      }
      blocks.push({ type: "ul", children: items });
      continue;
    }

    // Paragraph: a single non-blank, non-special line.
    blocks.push({ type: "p", children: inline(line) });
    i++;
  }

  return blocks;
}

/** Split a single line into inline segments (text runs + code spans). */
function inline(line: string): InlineContent[] {
  return codeSpanSegments(line).map((seg) =>
    seg.type === "code"
      ? { type: "code" as const, children: [seg.value] }
      : seg.value,
  );
}

/**
 * Render a markdown-lite body as React elements.
 *
 * Paragraphs → `<p>`, `## ` → `<h2>`, bullet runs → `<ul><li>`, and each
 * inline code span → `<code>`. Unknown constructs stay inert text.
 */
export function renderMarkdownLiteToReact(body: string): ReactNode[] {
  return renderMarkdownLite(body).map((block, i) => {
    const key = String(i);
    switch (block.type) {
      case "h2":
        return <h2 key={key}>{inlineToReact(block.children)}</h2>;
      case "ul":
        return (
          <ul key={key}>
            {block.children.map((item, j) => (
              <li key={j}>{inlineToReact(item.children)}</li>
            ))}
          </ul>
        );
      default:
        return <p key={key}>{inlineToReact(block.children)}</p>;
    }
  });
}

/** Map inline segments to React children. */
function inlineToReact(children: InlineContent[]): ReactNode[] {
  return children.map((child, i) =>
    typeof child === "string"
      ? child
      : <code key={i}>{child.children.join("")}</code>,
  );
}
