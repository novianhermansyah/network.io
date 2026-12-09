import { useState } from "react";
import type { CSSProperties } from "react";
import { useStore } from "zustand";
import { t } from "../../i18n";
import type { LabDoc } from "../../lab/schema";
import { defaultStore } from "../state/topologyStore";
import { viewStore } from "../viewState";
import { LabFileButtons } from "./LabFileButtons";
import { LabSamplePicker } from "./LabSamplePicker";
import { LabUrlImport } from "./LabUrlImport";
import { LabRegistry } from "./LabRegistry";

const styles: Record<string, CSSProperties> = {
  box: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  placeholder: {
    color: "var(--text-mute)",
    fontSize: "12px",
    margin: "0 0 4px",
  },
  title: {
    margin: "0 0 4px",
    fontSize: "14px",
    fontWeight: 600,
  },
  description: {
    margin: "0 0 8px",
    fontSize: "12px",
    color: "var(--text-dim)",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  banner: {
    margin: "0 0 8px",
    padding: "6px 10px",
    background: "var(--ok-bg)",
    border: "1px solid var(--ok)",
    borderRadius: "var(--radius-sm)",
    color: "var(--ok)",
    fontSize: "13px",
    fontWeight: 600,
  },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  row: {
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "8px",
  },
  rowHead: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
  },
  mark: {
    fontSize: "13px",
    fontWeight: 700,
    flexShrink: 0,
  },
  rowTitle: {
    flex: 1,
    fontSize: "12px",
    fontWeight: 600,
  },
  hintButton: {
    background: "var(--panel)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "2px 8px",
    fontSize: "11px",
    cursor: "pointer",
    flexShrink: 0,
  },
  text: {
    margin: "4px 0 0",
    fontSize: "12px",
    color: "var(--text-dim)",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  detail: {
    margin: "4px 0 0",
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: "11px",
    color: "var(--text-mute)",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  hint: {
    margin: "6px 0 0",
    padding: "4px 8px",
    background: "var(--warn-bg)",
    border: "1px solid var(--warn)",
    borderRadius: "var(--radius-sm)",
    fontSize: "12px",
    color: "var(--warn)",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  actions: {
    display: "flex",
    gap: "8px",
    marginTop: "10px",
  },
  button: {
    background: "var(--panel)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "4px 10px",
    fontSize: "12px",
    cursor: "pointer",
    flexShrink: 0,
  },
  logs: {
    marginTop: "10px",
  },
  logsSummary: {
    cursor: "pointer",
    fontSize: "11px",
    color: "var(--text-mute)",
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  logsBox: {
    margin: "6px 0 0",
    maxHeight: "140px",
    overflowY: "auto",
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: "11px",
    lineHeight: "1.5",
    color: "var(--text-dim)",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
};

/** `meta.description` is an optional add-only field the schema ignores. */
type LabMeta = LabDoc["meta"] & { description?: string };

/**
 * The Lab tab's RUN view: the loaded lab's guide. Objectives render in
 * order as checklist rows (live green/red), instruction `text` is shown
 * verbatim with line breaks preserved, a failing row shows the engine's
 * failure `detail` in muted text and offers its hint on click, and a
 * "Lab passed" banner appears when every row is green.
 * Verdicts re-grade on every store response (the store schedules it) and
 * on demand via Re-check; Reset lab boots the world back to its start.
 */
export function LabPanel() {
  const labDoc = useStore(defaultStore, (s) => s.labDoc);
  const labResults = useStore(defaultStore, (s) => s.labResults);
  const labLogs = useStore(defaultStore, (s) => s.labLogs);
  const lessonBindings = useStore(defaultStore, (s) => s.lessonBindings);
  const [hintFor, setHintFor] = useState<string | null>(null);

  const importDoc = (doc: LabDoc) => defaultStore.getState().loadLab(doc);

  if (!labDoc) {
    return (
      <div style={styles.box}>
        <p style={styles.placeholder}>{t("lab.run.empty")}</p>
        <LabSamplePicker />
        <LabFileButtons getDoc={() => null} onImported={importDoc} />
        <p style={styles.placeholder}>{t("lab.external.heading")}</p>
        <LabUrlImport onImported={importDoc} />
        <LabRegistry onImported={importDoc} />
      </div>
    );
  }

  const meta = labDoc.meta as LabMeta;
  const resultsById = new Map(labResults.map((r) => [r.id, r]));
  const allGreen = labResults.length > 0 && labResults.every((r) => r.result.pass);

  return (
    <div style={styles.box}>
      {lessonBindings.length > 0 && (
        <button
          type="button"
          style={styles.button}
          onClick={() => {
            viewStore.getState().setView("paths");
            viewStore.getState().setLessonRoute({
              pathId: lessonBindings[0].pathId,
              courseId: "",
              lessonId: lessonBindings[0].lessonId,
            });
          }}
        >
          ← {t("lesson.backToPath")}
        </button>
      )}
      <h3 style={styles.title}>{labDoc.meta.title}</h3>
      {meta.description && <p style={styles.description}>{meta.description}</p>}
      {allGreen && (
        <p style={styles.banner} role="status">
          {t("lab.run.passed")}
        </p>
      )}
      <ol style={styles.list}>
        {labDoc.objectives.map((o, i) => {
          const result = resultsById.get(o.id);
          const pass = result?.result.pass ?? false;
          const failing = result !== undefined && !pass;
          const failDetail =
            result !== undefined && !result.result.pass ? result.result.detail : "";
          const hints = (labDoc.hints ?? []).filter((h) => h.for === o.id);
          return (
            <li key={o.id} style={styles.row}>
              <div style={styles.rowHead}>
                <span
                  style={{
                    ...styles.mark,
                    color: pass ? "var(--ok)" : "var(--danger)",
                  }}
                  aria-label={pass ? t("lab.run.markPassed") : t("lab.run.markNotPassed")}
                >
                  {pass ? "✓" : "✗"}
                </span>
                <span style={styles.rowTitle}>
                  {i + 1}. {o.title}
                </span>
                {failing && hints.length > 0 && (
                  <button
                    type="button"
                    style={styles.hintButton}
                    onClick={() => setHintFor(hintFor === o.id ? null : o.id)}
                  >
                    {hintFor === o.id ? t("lab.run.hintHide") : t("lab.run.hintShow")}
                  </button>
                )}
              </div>
              <p style={styles.text}>{o.text}</p>
              {failDetail !== "" && <p style={styles.detail}>{failDetail}</p>}
              {failing &&
                hintFor === o.id &&
                hints.map((h) => (
                  <p key={h.text} style={styles.hint}>
                    {h.text}
                  </p>
                ))}
            </li>
          );
        })}
      </ol>
      <div style={styles.actions}>
        <button
          type="button"
          style={styles.button}
          onClick={() => void defaultStore.getState().refreshLab()}
        >
          {t("lab.run.recheck")}
        </button>
        <button
          type="button"
          style={styles.button}
          onClick={() => void defaultStore.getState().resetLab()}
        >
          {t("lab.run.reset")}
        </button>
      </div>
      <LabSamplePicker />
      <LabFileButtons getDoc={() => labDoc} onImported={importDoc} />
      <p style={styles.placeholder}>{t("lab.external.heading")}</p>
      <LabUrlImport onImported={importDoc} />
      <LabRegistry onImported={importDoc} />
      <details style={styles.logs}>
        <summary style={styles.logsSummary}>{t("lab.run.engineLog")}</summary>
        <pre style={styles.logsBox}>{labLogs.join("\n")}</pre>
      </details>
    </div>
  );
}
