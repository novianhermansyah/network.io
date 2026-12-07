import { describe, expect, it } from "vitest";
import { renderMarkdownLite } from "../../src/ui/markdownLite";

describe("renderMarkdownLite", () => {
  it("returns [] for an empty body", () => {
    expect(renderMarkdownLite("")).toEqual([]);
  });

  it("renders a paragraph as a <p> with its text", () => {
    expect(renderMarkdownLite("Hello world.")).toEqual([
      { type: "p", children: ["Hello world."] },
    ]);
  });

  it("renders ## headings as <h2>", () => {
    expect(renderMarkdownLite("## Basics")).toEqual([
      { type: "h2", children: ["Basics"] },
    ]);
  });

  it("ignores unsupported heading levels but keeps the text", () => {
    // Only `##` is supported; `###` is not a heading.
    expect(renderMarkdownLite("### Third")).toEqual([
      { type: "p", children: ["### Third"] },
    ]);
  });

  it("renders `- ` bullet lines as a single <ul>", () => {
    expect(renderMarkdownLite("- one\n- two\n- three")).toEqual([
      {
        type: "ul",
        children: [
          { type: "li", children: ["one"] },
          { type: "li", children: ["two"] },
          { type: "li", children: ["three"] },
        ],
      },
    ]);
  });

  it("separates blocks with blank lines", () => {
    expect(renderMarkdownLite("## T\n\npara\n\n- a\n- b\n\ncoda")).toEqual([
      { type: "h2", children: ["T"] },
      { type: "p", children: ["para"] },
      {
        type: "ul",
        children: [
          { type: "li", children: ["a"] },
          { type: "li", children: ["b"] },
        ],
      },
      { type: "p", children: ["coda"] },
    ]);
  });

  it("renders code spans as <code> elements, verbatim", () => {
    expect(renderMarkdownLite("run `enable` now")).toEqual([
      {
        type: "p",
        children: [
          "run ",
          { type: "code", children: ["enable"] },
          " now",
        ],
      },
    ]);
  });

  it("keeps multiple code spans in one line in order", () => {
    expect(renderMarkdownLite("`show ip route` beats `ping 10.0.0.1`")).toEqual([
      {
        type: "p",
        children: [
          { type: "code", children: ["show ip route"] },
          " beats ",
          { type: "code", children: ["ping 10.0.0.1"] },
        ],
      },
    ]);
  });

  it("treats a lone backtick as literal text", () => {
    expect(renderMarkdownLite("odd ` count")).toEqual([
      { type: "p", children: ["odd ` count"] },
    ]);
  });

  it("renders unknown constructs as plain text", () => {
    // No HTML, images, or links in v1: they stay inert prose.
    expect(renderMarkdownLite("<b>bold?</b>\n![](x.png)\n[link](url)")).toEqual([
      { type: "p", children: ["<b>bold?</b>"] },
      { type: "p", children: ["![](x.png)"] },
      { type: "p", children: ["[link](url)"] },
    ]);
  });
});
