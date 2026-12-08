/**
 * Locale-aware sample labs. All docs flow through the single glob-fed loader
 * below, so `SAMPLE_LABS` (the pinned `en` default for back-compat) and
 * `getSampleLabs("en")` are the same source and can never diverge when
 * translations land. Requested locales fall back per-file to `en`, and every
 * locale shares one id order (the historical sample order), so index-based
 * picker selection stays stable across languages.
 */
import type { LabDoc } from "./schema";
import { parseLab } from "./schema";

export interface LabLoader {
  getSampleLabs(lang: string): LabDoc[];
  /**
   * The ordered lab ids backing `getSampleLabs(lang)`: index N here is the
   * doc at index N of that list, for every locale. Lets callers recover a
   * doc's file-stem id (which `LabDoc` does not carry).
   */
  getSampleLabIds(lang: string): string[];
  getLab(id: string, lang: string): LabDoc | null;
}

/**
 * The historical index order of the shipped `en` samples (the pre-locale
 * `SAMPLE_LABS` array): success-criterion-inter-vlan, vlan-basics,
 * static-routing. The picker selects by list index, so the shipped labs keep
 * this legacy order (new ids append alphabetically after it) and the same id
 * order is used for every locale — index N is the same lab in any language.
 */
const LEGACY_EN_ORDER = [
  "success-criterion-inter-vlan",
  "vlan-basics",
  "static-routing",
];

export function createLabLoader(rawFiles: Record<string, unknown>): LabLoader {
  const byLang = new Map<string, Map<string, LabDoc>>();
  const ids = new Set<string>();
  for (const filePath of Object.keys(rawFiles).sort()) {
    const match = /(?:^|\/)content\/([^/]+)\/labs\/([^/]+)\.json$/.exec(
      filePath.replace(/\\/g, "/"),
    );
    if (!match) continue;
    const lang = match[1];
    const id = match[2];
    let langMap = byLang.get(lang);
    if (!langMap) {
      langMap = new Map<string, LabDoc>();
      byLang.set(lang, langMap);
    }
    langMap.set(id, parseLab(rawFiles[filePath]));
    ids.add(id);
  }
  const rest = Array.from(ids)
    .filter((id) => !LEGACY_EN_ORDER.includes(id))
    .sort();
  const ordered = [...LEGACY_EN_ORDER.filter((id) => ids.has(id)), ...rest];
  return {
    getSampleLabs(lang: string): LabDoc[] {
      return ordered.flatMap((id) => {
        const doc = byLang.get(lang)?.get(id) ?? byLang.get("en")?.get(id);
        return doc ? [doc] : [];
      });
    },
    getSampleLabIds(lang: string): string[] {
      // Same inclusion rule as getSampleLabs: an id is present when it has
      // either a localized doc or an EN fallback, so the two stay in step.
      return ordered.filter(
        (id) => byLang.get(lang)?.has(id) || byLang.get("en")?.has(id),
      );
    },
    getLab(id: string, lang: string): LabDoc | null {
      return byLang.get(lang)?.get(id) ?? byLang.get("en")?.get(id) ?? null;
    },
  };
}

// Unguarded `import.meta.glob` — see the rationale in `src/paths/loader.ts`.
const shippedLabFiles = import.meta.glob<Record<string, unknown>>(
  "../../content/*/labs/*.json",
  { eager: true, import: "default" },
);
const defaultLabLoader = createLabLoader(shippedLabFiles);

export function getSampleLabs(lang: string): LabDoc[] {
  return defaultLabLoader.getSampleLabs(lang);
}

/** The ordered ids backing `getSampleLabs(lang)` — index-aligned with it. */
export function getSampleLabIds(lang: string): string[] {
  return defaultLabLoader.getSampleLabIds(lang);
}

/** Resolve one lab by filename stem for a locale, falling back to EN. */
export function getLab(id: string, lang: string): LabDoc | null {
  return defaultLabLoader.getLab(id, lang);
}

/** The shipped EN labs — the `en` view of the loader above. */
export const SAMPLE_LABS: LabDoc[] = getSampleLabs("en");
