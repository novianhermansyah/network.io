/**
 * The lab catalogue: per-locale metadata (`topic`, optional `description`)
 * for every shipped lab, keyed by lab id — the same id space as
 * `getLab(id, lang)` in `src/lab/samples.ts`. Catalogue files live at
 * `content/<lang>/catalogue.json` and never contain lab content, so the
 * loader in `samples.ts` stays the single source of truth for labs.
 *
 * Lookup merges per-entry with the `en` catalogue: an id missing in the
 * requested locale (or an entirely missing catalogue file) falls back to
 * English, mirroring the per-file fallback in the lab loader. Pure data —
 * no DOM, no store — so `filterSamples` stays unit-testable.
 */
const shippedCatalogueFiles = import.meta.glob<Record<string, unknown>>(
  "../../content/*/catalogue.json",
  { eager: true, import: "default" },
);

export interface CatalogueEntry {
  topic: string;
  description?: string;
}

function readCatalogue(lang: string): Record<string, CatalogueEntry> {
  for (const [path, module] of Object.entries(shippedCatalogueFiles)) {
    const m = /(?:^|\/)content\/([^/]+)\/catalogue\.json$/.exec(path.replace(/\\/g, "/"));
    if (m === null || m[1] !== lang) continue;
    const raw = module as unknown;
    if (typeof raw !== "object" || raw === null || !isRecordLabs(raw)) return {};
    return raw.labs;
  }
  return {};
}

function isRecordLabs(
  value: object,
): value is { labs: Record<string, CatalogueEntry> } {
  return "labs" in value && typeof (value as { labs: unknown }).labs === "object" &&
    (value as { labs: unknown }).labs !== null;
}

const EN_CATALOGUE = readCatalogue("en");

/** Catalogue entries for `lang`, English-filled for missing ids. */
export function getCatalogue(lang: string): Record<string, CatalogueEntry> {
  if (lang === "en") return EN_CATALOGUE;
  const requested = readCatalogue(lang);
  const merged: Record<string, CatalogueEntry> = {};
  for (const [id, entry] of Object.entries(EN_CATALOGUE)) {
    merged[id] = requested[id] ?? entry;
  }
  // Labs catalogued only in the requested locale still surface.
  for (const [id, entry] of Object.entries(requested)) {
    if (!(id in merged)) merged[id] = entry;
  }
  return merged;
}

/** Every distinct topic in a catalogue, in first-seen order. */
export function catalogueTopics(catalogue: Record<string, CatalogueEntry>): string[] {
  const seen = new Set<string>();
  for (const entry of Object.values(catalogue)) {
    if (entry.topic) seen.add(entry.topic);
  }
  return [...seen];
}
