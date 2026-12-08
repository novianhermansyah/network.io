/**
 * The sample-lab gallery: a searchable, topic-filtered list of the shipped
 * labs (title, difficulty, tags, and the catalogue's topic/description) in
 * the Lab tab — the in-app path to the starter content.
 *
 * The list follows the ACTIVE language: `listSamples`/`selectSample` read
 * `getSampleLabs(lang)` (per-file `en` fallback), defaulting to the live
 * `useLang` store so plain callers and tests keep working. Selection is
 * index-based into the FULL localized list, so filtering never changes what
 * a click loads.
 */
import type { CSSProperties } from "react";
import { useState } from "react";
import { useStore } from "zustand";
import { t, useLang } from "../../i18n";
import { getSampleLabIds, getSampleLabs } from "../../lab/samples";
import type { LabDoc } from "../../lab/schema";
import { catalogueTopics, getCatalogue } from "../catalogue";
import type { CatalogueEntry } from "../catalogue";
import { defaultStore } from "../state/topologyStore";

/** One selectable sample entry (index-based selection into the locale's list). */
export interface SampleEntry {
  index: number;
  id: string;
  title: string;
  difficulty?: number;
  tags?: string[];
  topic: string;
  description?: string;
}

/** Map the locale's sample labs onto the gallery's selectable entries. */
export function listSamples(lang: string = useLang.getState().lang): SampleEntry[] {
  const catalogue = getCatalogue(lang);
  // The loader's id list is index-aligned with getSampleLabs(lang), so each
  // doc's catalogue entry is simply catalogue[id].
  const ids = getSampleLabIds(lang);
  return getSampleLabs(lang).map((doc, index) => {
    const id = ids[index] ?? doc.meta.title;
    const entry: CatalogueEntry | undefined = catalogue[id];
    return {
      index,
      id,
      title: doc.meta.title,
      difficulty: doc.meta.difficulty,
      tags: doc.meta.tags,
      topic: entry?.topic ?? "",
      description: entry?.description,
    };
  });
}

/**
 * Filter entries by a free-text query (title/topic/description) and an
 * optional topic. Pure, so the search behaviour is unit-testable without
 * the DOM; an empty query and null topic keep every entry.
 */
export function filterSamples(
  entries: SampleEntry[],
  query: string,
  topic: string | null,
): SampleEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((e) => {
    if (topic !== null && e.topic !== topic) return false;
    if (q === "") return true;
    return (
      e.title.toLowerCase().includes(q) ||
      e.topic.toLowerCase().includes(q) ||
      (e.description !== undefined && e.description.toLowerCase().includes(q))
    );
  });
}

/** Selection path for one entry: `load` (a `loadLab` seam) gets the doc. */
export function selectSample(
  index: number,
  load: (doc: LabDoc) => void,
  lang: string = useLang.getState().lang,
): void {
  const doc = getSampleLabs(lang)[index];
  if (doc !== undefined) load(doc);
}

const styles: Record<string, CSSProperties> = {
  section: {
    marginTop: "10px",
  },
  heading: {
    margin: "0 0 6px",
    fontSize: "11px",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    color: "var(--text-mute)",
  },
  search: {
    width: "100%",
    boxSizing: "border-box",
    margin: "0 0 6px",
    padding: "4px 8px",
    fontSize: "12px",
    fontFamily: "inherit",
    color: "var(--text)",
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
  },
  topics: {
    display: "flex",
    gap: "4px",
    flexWrap: "wrap",
    margin: "0 0 8px",
  },
  topic: {
    padding: "1px 8px",
    fontSize: "10px",
    fontFamily: "inherit",
    background: "var(--panel)",
    color: "var(--text-dim)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    cursor: "pointer",
  },
  topicActive: {
    background: "var(--bg)",
    color: "var(--text)",
    borderColor: "var(--text-mute)",
  },
  empty: {
    margin: "4px 0",
    fontSize: "11px",
    color: "var(--text-mute)",
  },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  row: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    width: "100%",
    boxSizing: "border-box",
    textAlign: "left",
    background: "var(--bg)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "8px",
    fontSize: "12px",
    cursor: "pointer",
    fontFamily: "inherit",
  },
  title: {
    fontWeight: 600,
  },
  description: {
    fontSize: "11px",
    color: "var(--text-dim)",
  },
  meta: {
    fontSize: "11px",
    color: "var(--text-mute)",
  },
  tags: {
    display: "flex",
    gap: "4px",
    flexWrap: "wrap",
    marginTop: "2px",
  },
  tag: {
    background: "var(--panel)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "1px 6px",
    fontSize: "10px",
    color: "var(--text-dim)",
  },
};

/**
 * The gallery: a search box and topic chips over one row per sample
 * (title, topic/description, difficulty, tags), each row a button that
 * loads that sample's doc through the store's `loadLab`.
 */
export function LabSamplePicker() {
  // Subscribe to the active language so the list re-renders on switch.
  const lang = useStore(useLang, (s) => s.lang);
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState<string | null>(null);

  const all = listSamples(lang);
  const topics = catalogueTopics(getCatalogue(lang));
  const shown = filterSamples(all, query, topic);
  const load = (doc: LabDoc) => defaultStore.getState().loadLab(doc);

  return (
    <div style={styles.section}>
      <p style={styles.heading}>{t("lab.sample.heading")}</p>
      <input
        type="search"
        style={styles.search}
        placeholder={t("lab.sample.search")}
        aria-label={t("lab.sample.search")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {topics.length > 0 && (
        <div style={styles.topics}>
          {topics.map((name) => (
            <button
              key={name}
              type="button"
              style={topic === name ? { ...styles.topic, ...styles.topicActive } : styles.topic}
              aria-pressed={topic === name}
              onClick={() => setTopic(topic === name ? null : name)}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <p style={styles.empty}>{t("lab.sample.empty")}</p>
      ) : (
        <ul style={styles.list}>
          {shown.map((entry) => (
            <li key={entry.index}>
              <button
                type="button"
                style={styles.row}
                onClick={() => selectSample(entry.index, load, lang)}
              >
                <span style={styles.title}>{entry.title}</span>
                {entry.description !== undefined && (
                  <span style={styles.description}>{entry.description}</span>
                )}
                {entry.difficulty !== undefined && (
                  <span style={styles.meta}>
                    {t("lab.sample.difficulty")} {entry.difficulty}
                  </span>
                )}
                {entry.tags !== undefined && entry.tags.length > 0 && (
                  <span style={styles.tags}>
                    {entry.tags.map((tag) => (
                      <span key={tag} style={styles.tag}>
                        {tag}
                      </span>
                    ))}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}