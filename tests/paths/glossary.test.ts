import { describe, expect, it } from "vitest";
import { codeSpanSegments, extractCodeSpans, findForbidden } from "../../src/paths/glossary";

describe("extractCodeSpans", () => {
  it("returns ordered, verbatim span contents", () => {
    expect(extractCodeSpans("run `enable` then `show ip route`")).toEqual([
      "enable",
      "show ip route",
    ]);
  });

  it("returns [] when there are no spans", () => {
    expect(extractCodeSpans("plain prose")).toEqual([]);
    expect(extractCodeSpans("")).toEqual([]);
  });

  it("keeps an odd trailing backtick literal (no span)", () => {
    expect(extractCodeSpans("oops `x")).toEqual([]);
  });

  it("extracts spans across lines in order", () => {
    expect(extractCodeSpans("first `a`\nsecond `b`")).toEqual(["a", "b"]);
  });

  it("preserves span contents verbatim (no trimming)", () => {
    expect(extractCodeSpans("`  padded  `")).toEqual(["  padded  "]);
  });
});

describe("codeSpanSegments", () => {
  it("alternates text and code segments", () => {
    expect(codeSpanSegments("a `x` b")).toEqual([
      { type: "text", value: "a " },
      { type: "code", value: "x" },
      { type: "text", value: " b" },
    ]);
  });

  it("drops empty text segments", () => {
    expect(codeSpanSegments("`code`")).toEqual([{ type: "code", value: "code" }]);
  });

  it("treats a lone backtick as literal text", () => {
    // No closing backtick: the backtick stays part of the text run.
    expect(codeSpanSegments("a ` b")).toEqual([{ type: "text", value: "a ` b" }]);
  });
});

describe("findForbidden", () => {
  it("flags denylist words case-insensitively", () => {
    expect(findForbidden("pakai SAKLAR ya", ["saklar"])).toEqual(["saklar"]);
  });

  it("matches whole words only", () => {
    expect(findForbidden("saklaran", ["saklar"])).toEqual([]);
    expect(findForbidden("pakai saklar", ["saklar"])).toEqual(["saklar"]);
  });

  it("returns [] when nothing is forbidden", () => {
    expect(findForbidden("gunakan switch", ["saklar", "perute"])).toEqual([]);
  });

  it("reports each hit once, in denylist order", () => {
    expect(findForbidden("ada perute dan saklar, saklar lagi", [
      "saklar",
      "perute",
    ])).toEqual(["saklar", "perute"]);
  });
});
