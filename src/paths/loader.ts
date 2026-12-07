/**
 * Locale-aware loader for `netpath/1` learning paths under `content/<lang>/paths/`.
 *
 * Every path file is parsed through `parsePath` at load time so malformed
 * shipped content fails loudly. Requested locales fall back per-file to `en`
 * — a missing translation never produces a blank or dropped path.
 *
 * Pure TypeScript and DOM-free (`src/paths/**`).
 */
import type { PathDoc } from "./schema";
import { parsePath } from "./schema";

const PATH_FILE_RE = /(?:^|\/)content\/([^/]+)\/paths\/([^/]+)\.json$/;

export interface PathLoader {
  loadPaths(lang: string): PathDoc[];
  getPath(id: string, lang: string): PathDoc | null;
}

/**
 * Build a path loader over a `filepath -> raw JSON` map (such as the
 * result of `import.meta.glob(..., { eager: true, import: "default" })`).
 * Exported for hermetic unit testing without touching the filesystem.
 */
export function createPathLoader(rawFiles: Record<string, unknown>): PathLoader {
  const byLang = new Map<string, Map<string, PathDoc>>();
  const allIds = new Set<string>();

  const sortedPaths = Object.keys(rawFiles).sort();
  for (const filePath of sortedPaths) {
    const match = PATH_FILE_RE.exec(filePath.replace(/\\/g, "/"));
    if (!match) continue;
    const lang = match[1];
    const doc = parsePath(rawFiles[filePath]);
    let langMap = byLang.get(lang);
    if (!langMap) {
      langMap = new Map<string, PathDoc>();
      byLang.set(lang, langMap);
    }
    langMap.set(doc.id, doc);
    allIds.add(doc.id);
  }

  const orderedIds = Array.from(allIds).sort();

  function getPath(id: string, lang: string): PathDoc | null {
    const localized = byLang.get(lang)?.get(id);
    if (localized) return localized;
    return byLang.get("en")?.get(id) ?? null;
  }

  function loadPaths(lang: string): PathDoc[] {
    const result: PathDoc[] = [];
    for (const id of orderedIds) {
      const doc = getPath(id, lang);
      if (doc) result.push(doc);
    }
    return result;
  }

  return { loadPaths, getPath };
}

// Called unguarded: Vite (build) and Vitest (SSR transform) statically replace
// `import.meta.glob`, so the call site must stay a direct call for either
// transform to match it. A `typeof` guard compiles away the guarantee and
// silently yields `{}` — empty content with no error — in any non-Vite runtime.
const shippedPathFiles = import.meta.glob<Record<string, unknown>>(
  "../../content/*/paths/*.json",
  { eager: true, import: "default" },
);

const defaultPathLoader = createPathLoader(shippedPathFiles);

/** Load all available `netpath/1` paths for `lang`, falling back per-file to `en`. */
export function loadPaths(lang: string): PathDoc[] {
  return defaultPathLoader.loadPaths(lang);
}

/** Resolve one `netpath/1` path by `id` for `lang`, falling back to `en` or `null`. */
export function getPath(id: string, lang: string): PathDoc | null {
  return defaultPathLoader.getPath(id, lang);
}
