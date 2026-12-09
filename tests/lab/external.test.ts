import { describe, expect, it } from "vitest";
import {
  ExternalLabError,
  REGISTRY_SCHEMA,
  fetchLabFromUrl,
  fetchRegistry,
  normalizeUrl,
  parseRegistry,
  resolveLabUrl,
  sha256Hex,
} from "../../src/lab/external";
import type { FetchLike } from "../../src/lab/external";
import { MAX_LAB_CHARS } from "../../src/lab/schema";

/** A minimal valid netlab/1 document as text. */
function validLabText(): string {
  return JSON.stringify({
    schema: "netlab/1",
    meta: { title: "External lab" },
    topology: {
      devices: [{ id: "pc-a", kind: "pc", cell: [0, 0] }],
      links: [],
    },
    objectives: [
      {
        id: "o1",
        title: "Configure",
        text: "Give PC-A an address.",
        check: { type: "config-match", device: "pc-a", path: "ip", op: "exists" },
      },
    ],
  });
}

/** A fetch stub that answers with a canned response. */
function stubFetch(
  body: string,
  opts: { status?: number; contentLength?: string | null } = {},
): FetchLike {
  return async () => ({
    ok: (opts.status ?? 200) < 400,
    status: opts.status ?? 200,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-length"
          ? (opts.contentLength ?? String(body.length))
          : null,
    },
    text: async () => body,
  });
}

describe("normalizeUrl", () => {
  it("accepts http and https, strips fragments", () => {
    expect(normalizeUrl("https://example.com/lab.json")).toBe(
      "https://example.com/lab.json",
    );
    expect(normalizeUrl("http://example.com/lab.json")).toBe(
      "http://example.com/lab.json",
    );
    expect(normalizeUrl("https://example.com/lab.json#section")).toBe(
      "https://example.com/lab.json",
    );
  });

  it("adds https to a bare host pasted by a user", () => {
    expect(normalizeUrl("example.com/lab.json")).toBe(
      "https://example.com/lab.json",
    );
  });

  it("refuses non-http(s) schemes and empty input", () => {
    expect(normalizeUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeUrl("   ")).toBeNull();
  });

  it("refuses pasted prose that only looked like a host", () => {
    // Regression: "not a url" was prefixed to https://not%20a%20url/ and
    // surfaced as a confusing fetch error instead of "not a URL".
    expect(normalizeUrl("not a url")).toBeNull();
    expect(normalizeUrl("hello world")).toBeNull();
    expect(normalizeUrl("just-some-words")).toBeNull();
  });

  it("accepts localhost and IP hosts", () => {
    expect(normalizeUrl("http://127.0.0.1:5289/lab.json")).toBe(
      "http://127.0.0.1:5289/lab.json",
    );
    expect(normalizeUrl("http://localhost:5289/lab.json")).toBe(
      "http://localhost:5289/lab.json",
    );
    // `localhost:5289/...` is parsed by the URL standard as a `localhost:`
    // scheme — ambiguous, so it is refused rather than guessed at.
    expect(normalizeUrl("localhost:5289/lab.json")).toBeNull();
  });
});

describe("resolveLabUrl", () => {
  it("resolves registry-relative entries", () => {
    expect(
      resolveLabUrl("https://example.com/labs/registry.json", "./vlan.json"),
    ).toBe("https://example.com/labs/vlan.json");
    expect(
      resolveLabUrl("https://example.com/labs/registry.json", "../a.json"),
    ).toBe("https://example.com/a.json");
  });

  it("keeps absolute entries absolute", () => {
    expect(
      resolveLabUrl("https://example.com/registry.json", "https://other.org/l.json"),
    ).toBe("https://other.org/l.json");
  });

  it("refuses non-http(s) entry urls", () => {
    expect(() =>
      resolveLabUrl("https://example.com/registry.json", "javascript:alert(1)"),
    ).toThrow(/invalid http\(s\) url/);
    expect(() =>
      resolveLabUrl("https://example.com/registry.json", "file:///etc/passwd"),
    ).toThrow(/invalid http\(s\) url/);
  });
});

describe("sha256Hex", () => {
  it("returns the known hash of an empty string", async () => {
    expect(await sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("is stable and differs for different input", async () => {
    const a = await sha256Hex("abc");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await sha256Hex("abc")).toBe(a);
    expect(await sha256Hex("abd")).not.toBe(a);
  });
});

describe("fetchLabFromUrl", () => {
  it("fetches and validates a lab, returning its sha256", async () => {
    const text = validLabText();
    const { doc, sha256 } = await fetchLabFromUrl("https://x/lab.json", {
      fetchImpl: stubFetch(text),
    });
    expect(doc.meta.title).toBe("External lab");
    expect(sha256).toBe(await sha256Hex(text));
  });

  it("refuses a body whose hash does not match the pin", async () => {
    const text = validLabText();
    await expect(
      fetchLabFromUrl("https://x/lab.json", {
        fetchImpl: stubFetch(text),
        expectedSha256: "0".repeat(64),
      }),
    ).rejects.toThrow(/integrity check failed/);
  });

  it("accepts a body whose hash matches the pin", async () => {
    const text = validLabText();
    const { doc } = await fetchLabFromUrl("https://x/lab.json", {
      fetchImpl: stubFetch(text),
      expectedSha256: await sha256Hex(text),
    });
    expect(doc.meta.title).toBe("External lab");
  });

  it("rejects an oversized Content-Length before reading", async () => {
    await expect(
      fetchLabFromUrl("https://x/lab.json", {
        fetchImpl: stubFetch(validLabText(), {
          contentLength: String(MAX_LAB_CHARS + 1),
        }),
      }),
    ).rejects.toThrow(ExternalLabError);
  });

  it("rejects an oversized body when no header is present", async () => {
    const huge = validLabText() + " ".repeat(MAX_LAB_CHARS);
    await expect(
      fetchLabFromUrl("https://x/lab.json", {
        fetchImpl: stubFetch(huge, { contentLength: null }),
      }),
    ).rejects.toThrow(/too large/);
  });

  it("surfaces HTTP failures and invalid JSON with clear messages", async () => {
    await expect(
      fetchLabFromUrl("https://x/lab.json", { fetchImpl: stubFetch("{}", { status: 404 }) }),
    ).rejects.toThrow(/HTTP 404/);
    await expect(
      fetchLabFromUrl("https://x/lab.json", { fetchImpl: stubFetch("not json") }),
    ).rejects.toThrow(/not valid JSON/);
  });

  it("propagates lab validation problems verbatim", async () => {
    const bad = JSON.stringify({ schema: "netlab/1", meta: {}, topology: {}, objectives: [] });
    await expect(
      fetchLabFromUrl("https://x/lab.json", { fetchImpl: stubFetch(bad) }),
    ).rejects.toThrow(/meta\.title/);
  });
});

describe("parseRegistry", () => {
  const entry = (over: Record<string, unknown> = {}) => ({
    id: "vlan-basics",
    title: "VLAN basics",
    url: "./labs/vlan-basics.json",
    ...over,
  });

  it("parses a valid registry", () => {
    const registry = parseRegistry({
      schema: REGISTRY_SCHEMA,
      labs: [entry(), entry({ id: "ospf", sha256: "a".repeat(64) })],
    });
    expect(registry.labs).toHaveLength(2);
    expect(registry.labs[1].sha256).toBe("a".repeat(64));
  });

  it("rejects a wrong schema id", () => {
    expect(() => parseRegistry({ schema: "other", labs: [] })).toThrow(
      /registry validation failed/,
    );
  });

  it("rejects duplicate ids and malformed entries in one pass", () => {
    try {
      parseRegistry({
        schema: REGISTRY_SCHEMA,
        labs: [entry(), entry(), { id: "", title: 1, url: "", sha256: "short" }],
      });
      throw new Error("expected a throw");
    } catch (err) {
      expect(err).toBeInstanceOf(ExternalLabError);
      const msg = (err as Error).message;
      expect(msg).toContain("duplicate id");
      expect(msg).toContain("labs[2].title");
      expect(msg).toContain("labs[2].sha256");
    }
  });

  it("rejects a non-array labs field", () => {
    expect(() => parseRegistry({ schema: REGISTRY_SCHEMA, labs: {} })).toThrow(
      /labs: must be an array/,
    );
  });
});

describe("fetchRegistry", () => {
  it("fetches and parses a registry document", async () => {
    const text = JSON.stringify({
      schema: REGISTRY_SCHEMA,
      labs: [{ id: "a", title: "A", url: "https://x/a.json" }],
    });
    const registry = await fetchRegistry("https://x/registry.json", {
      fetchImpl: stubFetch(text),
    });
    expect(registry.labs.map((l) => l.id)).toEqual(["a"]);
  });

  it("surfaces an HTTP failure", async () => {
    await expect(
      fetchRegistry("https://x/registry.json", {
        fetchImpl: stubFetch("{}", { status: 500 }),
      }),
    ).rejects.toThrow(/HTTP 500/);
  });
});