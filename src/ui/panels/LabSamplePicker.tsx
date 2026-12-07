/**
 * The sample-lab picker: a "Load sample lab" section listing the shipped
 * sample labs (title, difficulty, and tags from each doc's `meta`) in
 * the Lab tab's RUN view — the in-app path to the starter content.
 *
 * The list follows the ACTIVE language: `listSamples`/`selectSample` read
 * `getSampleLabs(lang)` (per-file `en` fallback), defaulting to the live
 * `useLang` store so plain callers and tests keep working. Selection is
 * index-based into that localized list; `listSamples` is the pure mapping
 * (testable without the DOM) and `selectSample` is the click path, which
 * hands the chosen `LabDoc` to a `loadLab`-shaped callback.
 */
import type { CSSProperties } from "react";
import { useStore } from "zustand";
import { t, useLang } from "../../i18n";
import { getSampleLabs } from "../../lab/samples";
import type { LabDoc } from "../../lab/schema";
import { defaultStore } from "../state/topologyStore";

/** One selectable sample entry (index-based selection into the locale's list). */
export interface SampleEntry {
  index: number;
  title: string;
  difficulty?: number;
  tags?: string[];
}

/** Map the locale's sample labs onto the picker's selectable entries. */
export function listSamples(lang: string = useLang.getState().lang): SampleEntry[] {
  return getSampleLabs(lang).map((doc, index) => ({
    index,
    title: doc.meta.title,
    difficulty: doc.meta.difficulty,
    tags: doc.meta.tags,
  }));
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
 * The picker section: one row per sample (title, difficulty, tags), each
 * row a button that loads that sample's doc through the store's `loadLab`.
 */
export function LabSamplePicker() {
  // Subscribe to the active language so the list re-renders on switch.
  const lang = useStore(useLang, (s) => s.lang);
  const load = (doc: LabDoc) => defaultStore.getState().loadLab(doc);
  return (
    <div style={styles.section}>
      <p style={styles.heading}>{t("lab.sample.heading")}</p>
      <ul style={styles.list}>
        {listSamples(lang).map((entry) => (
          <li key={entry.index}>
            <button
              type="button"
              style={styles.row}
              onClick={() => selectSample(entry.index, load, lang)}
            >
              <span style={styles.title}>{entry.title}</span>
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
    </div>
  );
}
