import { describe, expect, it } from "vitest";
import { splitLines } from "../../src/ui/panels/lineBuffer";

describe("splitLines", () => {
  it("returns no lines for an empty buffer", () => {
    expect(splitLines("")).toEqual({ lines: [], rest: "" });
  });

  it("keeps an unterminated partial line in rest", () => {
    expect(splitLines("abc")).toEqual({ lines: [], rest: "abc" });
  });

  it("returns one complete line when the buffer ends in a terminator", () => {
    expect(splitLines("abc\n")).toEqual({ lines: ["abc"], rest: "" });
  });

  it("treats CRLF as a single terminator", () => {
    expect(splitLines("abc\r\n")).toEqual({ lines: ["abc"], rest: "" });
    expect(splitLines("a\r\nb")).toEqual({ lines: ["a"], rest: "b" });
  });

  it("treats a lone CR as a terminator", () => {
    expect(splitLines("a\rb")).toEqual({ lines: ["a"], rest: "b" });
  });

  it("splits multiple complete lines and keeps the partial tail", () => {
    expect(splitLines("a\nb\nc")).toEqual({ lines: ["a", "b"], rest: "c" });
    expect(splitLines("a\r\nb\nc\r\n")).toEqual({
      lines: ["a", "b", "c"],
      rest: "",
    });
  });

  it("preserves empty lines between terminators", () => {
    expect(splitLines("a\n\nb\n")).toEqual({ lines: ["a", "", "b"], rest: "" });
    expect(splitLines("\n")).toEqual({ lines: [""], rest: "" });
  });
});
