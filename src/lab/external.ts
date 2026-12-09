/**
 * External labs (P6): bring a `netlab/1` document in from a URL or a
 * registry, safely.
 *
 * Two rules shape this module:
 *
 * 1. **Nothing loads unvalidated.** Every path ends in `parseLab`, plus an
 *    independent byte-size guard applied BEFORE the body is read, so a
 *    hostile server cannot hand the browser a 200 MB "lab".
 * 2. **Nothing is trusted because it was fetched.** A registry entry may
 *    pin `sha256`; when it does, the fetched bytes must match or the lab
 *    is refused. Without a pin the caller gets the plain doc — the UI
 *    should surface that as "unverified".
 *
 * The module is DOM-free: it uses `fetch` (a web standard, available in
 * Node 18+ and every browser) and `crypto.subtle` (WebCrypto) only. The
 * pure parts (`normalizeUrl`, `sha256Hex`, `parseRegistry`) are unit-
 * testable without a network.
 *
 * Registry file shape (`netlabs-registry/1`), hosted as static JSON:
 *
 * ```json
 * {
 *   "schema": "netlabs-registry/1",
 *   "labs": [
 *     { "id": "vlan-basics", "title": "VLAN basics",
 *       "url": "./labs/vlan-basics.json",
 *       "sha256": "…64 hex…", "author": "…", "formatVersion": 1 }
 *   ]
 * }
 * ```
 */

import { MAX_LAB_CHARS, parseLab } from "./schema";
import type { LabDoc } from "./schema";

/** The registry file schema id. */
export const REGISTRY_SCHEMA = "netlabs-registry/1";

/** One lab entry in a registry file. */
export interface RegistryEntry {
  id: string;
  title: string;
  /** Absolute URL, or a path resolved against the registry's own URL. */
  url: string;
  /** Optional integrity pin: lowercase hex SHA-256 of the lab's bytes. */
  sha256?: string;
  author?: string;
  formatVersion?: number;
  tags?: string[];
}

/** A parsed registry document. */
export interface LabRegistry {
  schema: typeof REGISTRY_SCHEMA;
  labs: RegistryEntry[];
}

/** Thrown for every external-lab failure, with a user-facing message. */
export class ExternalLabError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExternalLabError";
  }
}

/**
 * Normalize user input into an absolute http(s) URL string, or null.
 *
 * Accepts what a learner actually pastes: a bare URL, a URL missing its
 * scheme (`example.com/lab.json` → `https://…`), or a `#fragment` that
 * points into a page (stripped). Refuses non-http(s) schemes outright.
 */
export function normalizeUrl(input: string, base?: string): string | null {
  const raw = input.trim();
  if (raw === "") return null;
  // Strip a fragment (a `#` in a URL is never part of the fetch).
  const noHash = raw.split("#", 1)[0];
  let url: URL;
  try {
    url = new URL(noHash);
  } catch {
    // No scheme: retry with https, or against the supplied base.
    const prefixed = /^[a-z][a-z0-9+.-]*:/i.test(noHash)
      ? noHash // has SOME scheme — let URL reject it below
      : `https://${noHash}`;
    try {
      url = new URL(prefixed, base);
    } catch {
      return null;
    }
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // A URL is only useful if its host looks like a host: `localhost`, an
  // IPv4 literal, or a dotted name. Without this, pasted prose gets
  // silently prefixed (`"not a url"` → `https://not%20a%20url/`) and
  // fails later at fetch time with a confusing network error.
  const host = url.hostname;
  const hostOk =
    host === "localhost" ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(host);
  if (!hostOk) return null;
  return url.toString();
}

/** Resolve a registry entry's `url` against the registry's own URL. */
export function resolveLabUrl(registryUrl: string, entryUrl: string): string {
  try {
    const url = new URL(entryUrl, registryUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("unsupported protocol");
    }
    return url.toString();
  } catch {
    throw new ExternalLabError(`registry entry has an invalid http(s) url: ${entryUrl}`);
  }
}

/** Lowercase hex SHA-256 of a string's UTF-8 bytes (WebCrypto). */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Everything an external fetch needs, injectable for tests. */
export interface FetchLike {
  (url: string): Promise<{
    ok: boolean;
    status: number;
    headers: { get(name: string): string | null };
    text(): Promise<string>;
  }>;
}

/**
 * Fetch and validate one lab document from `url`.
 *
 * Order matters: size is checked from `Content-Length` (when present)
 * before reading the body, then the body length is checked again, then
 * JSON.parse, then `parseLab`. `expectedSha256` is verified against the
 * raw text AFTER reading but BEFORE parsing — a mismatch never reaches
 * the parser, so a tampered body cannot even probe it.
 *
 * Returns `{ doc, sha256 }`; the hash lets the caller show/pin integrity.
 */
export async function fetchLabFromUrl(
  url: string,
  opts: { expectedSha256?: string; fetchImpl?: FetchLike } = {},
): Promise<{ doc: LabDoc; sha256: string }> {
  const doFetch = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const response = await doFetch(url).catch((err: unknown) => {
    throw new ExternalLabError(`could not reach ${url}: ${String(err)}`);
  });
  if (!response.ok) {
    throw new ExternalLabError(`fetch failed: HTTP ${response.status} for ${url}`);
  }

  // Pre-read size guard from the header when the server sends one.
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_LAB_CHARS) {
    throw new ExternalLabError(
      `lab is too large (${declared} > ${MAX_LAB_CHARS} characters)`,
    );
  }

  const text = await response.text();
  if (text.length > MAX_LAB_CHARS) {
    throw new ExternalLabError(
      `lab is too large (${text.length} > ${MAX_LAB_CHARS} characters)`,
    );
  }

  const sha256 = await sha256Hex(text);
  if (
    opts.expectedSha256 !== undefined &&
    opts.expectedSha256.toLowerCase() !== sha256
  ) {
    throw new ExternalLabError(
      "integrity check failed: the lab's contents do not match the registry's sha256",
    );
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new ExternalLabError(
      `not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // parseLab throws LabValidationError — let it through unchanged so the
  // UI can list every problem verbatim.
  return { doc: parseLab(json), sha256 };
}

/** Validate one registry entry's shape; returns problems, not throws. */
function registryEntryErrors(raw: unknown, index: number): string[] {
  const errors: string[] = [];
  const p = `labs[${index}]`;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return [`${p}: must be an object`];
  }
  const entry = raw as Record<string, unknown>;
  if (typeof entry.id !== "string" || entry.id === "") {
    errors.push(`${p}.id: must be a non-empty string`);
  }
  if (typeof entry.title !== "string" || entry.title === "") {
    errors.push(`${p}.title: must be a non-empty string`);
  }
  if (typeof entry.url !== "string" || entry.url === "") {
    errors.push(`${p}.url: must be a non-empty string`);
  }
  if (entry.sha256 !== undefined) {
    if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(entry.sha256)) {
      errors.push(`${p}.sha256: must be 64 hex characters when present`);
    }
  }
  if (entry.author !== undefined && typeof entry.author !== "string") {
    errors.push(`${p}.author: must be a string`);
  }
  if (entry.formatVersion !== undefined) {
    const v = entry.formatVersion;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
      errors.push(`${p}.formatVersion: must be a positive integer`);
    }
  }
  if (
    entry.tags !== undefined &&
    (!Array.isArray(entry.tags) || entry.tags.some((t) => typeof t !== "string"))
  ) {
    errors.push(`${p}.tags: must be an array of strings`);
  }
  return errors;
}

/**
 * Parse a registry document (`netlabs-registry/1`). Throws
 * `ExternalLabError` listing every problem in one pass.
 */
export function parseRegistry(json: unknown): LabRegistry {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new ExternalLabError("registry: must be a JSON object");
  }
  const raw = json as Record<string, unknown>;
  const errors: string[] = [];
  if (raw.schema !== REGISTRY_SCHEMA) {
    errors.push(`schema: must be exactly "${REGISTRY_SCHEMA}"`);
  }
  if (!Array.isArray(raw.labs)) {
    errors.push("labs: must be an array");
    throw new ExternalLabError(`registry validation failed: ${errors.join("; ")}`);
  }
  const ids = new Set<string>();
  raw.labs.forEach((entry, i) => {
    errors.push(...registryEntryErrors(entry, i));
    const id = (entry as Record<string, unknown> | null)?.id;
    if (typeof id === "string" && id !== "") {
      if (ids.has(id)) errors.push(`labs[${i}].id: duplicate id ${JSON.stringify(id)}`);
      ids.add(id);
    }
  });
  if (errors.length > 0) {
    throw new ExternalLabError(`registry validation failed: ${errors.join("; ")}`);
  }
  return { schema: REGISTRY_SCHEMA, labs: raw.labs as RegistryEntry[] };
}

/** Fetch and parse a registry document from `url`. */
export async function fetchRegistry(
  url: string,
  opts: { fetchImpl?: FetchLike } = {},
): Promise<LabRegistry> {
  const doFetch = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const response = await doFetch(url).catch((err: unknown) => {
    throw new ExternalLabError(`could not reach ${url}: ${String(err)}`);
  });
  if (!response.ok) {
    throw new ExternalLabError(`fetch failed: HTTP ${response.status} for ${url}`);
  }
  const text = await response.text();
  if (text.length > MAX_LAB_CHARS) {
    throw new ExternalLabError(
      `registry is too large (${text.length} > ${MAX_LAB_CHARS} characters)`,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new ExternalLabError(
      `registry is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return parseRegistry(json);
}