import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useStore } from "zustand";
import type { SimSnapshot } from "../../core/snapshot";
import type { EndpointRef } from "../../core/types";
import { t } from "../../i18n";
import { capturePredicate, suggestPaths } from "../../lab/capture";
import type { LabCheck, LabDoc } from "../../lab/schema";
import { defaultStore } from "../state/topologyStore";
import type { DeviceEntry } from "../state/topologyStore";
import { LabFileButtons } from "./LabFileButtons";

const styles: Record<string, CSSProperties> = {
  box: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  label: {
    display: "block",
    fontSize: "11px",
    color: "var(--text-mute)",
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    margin: "0 0 2px",
  },
  input: {
    width: "100%",
    boxSizing: "border-box",
    background: "var(--bg)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "4px 8px",
    fontSize: "12px",
    fontFamily: "system-ui, sans-serif",
  },
  textarea: {
    width: "100%",
    boxSizing: "border-box",
    background: "var(--bg)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "4px 8px",
    fontSize: "12px",
    fontFamily: "system-ui, sans-serif",
    minHeight: "48px",
    resize: "vertical",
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
  rowTitle: {
    flex: 1,
    fontSize: "12px",
    fontWeight: 600,
  },
  check: {
    margin: "4px 0 0",
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: "11px",
    color: "var(--text-mute)",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  text: {
    margin: "4px 0 0",
    fontSize: "12px",
    color: "var(--text-dim)",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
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
  removeButton: {
    background: "transparent",
    color: "var(--danger)",
    border: "1px solid var(--danger)",
    borderRadius: "var(--radius-sm)",
    padding: "2px 8px",
    fontSize: "11px",
    cursor: "pointer",
    flexShrink: 0,
  },
  section: {
    borderTop: "1px solid var(--border)",
    paddingTop: "8px",
  },
  hint: {
    fontSize: "11px",
    color: "var(--text-mute)",
    margin: "2px 0 0",
  },
  formGrid: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  inline: {
    display: "flex",
    gap: "6px",
    alignItems: "flex-end",
  },
  actions: {
    display: "flex",
    gap: "8px",
    flexWrap: "wrap",
  },
};

/** The check ops a manual predicate can use. */
const OPS = ["eq", "contains", "matches", "exists", "gte"] as const;
type Op = (typeof OPS)[number];

/** `meta.description` is an optional add-only field the schema ignores. */
type LabMeta = LabDoc["meta"] & { description?: string };

/** One authored objective: identity, guide text, and its pinned check. */
export interface ObjectiveRow {
  id: string;
  title: string;
  text: string;
  check: LabCheck;
}

/** The authoring form state `buildAuthorDoc` exports. */
export interface AuthorDraft {
  title: string;
  description: string;
  rows: ObjectiveRow[];
  hints: { for: string; text: string }[];
  initialConfig: Record<string, string[]> | undefined;
}

function checkSummary(check: LabCheck): string {
  if (check.type === "connectivity") {
    return `connectivity ${check.from} -> ${check.to}`;
  }
  const value = check.op === "exists" ? "" : ` ${JSON.stringify(check.value)}`;
  return `${check.type} ${check.device} ${check.path} ${check.op}${value}`;
}

/** Manual values parse as JSON when they can (`10`, `true`, `"vlan"`), else raw. */
function parseCheckValue(op: Op, raw: string): unknown {
  if (op === "matches") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * Compose the export document: the draft over the sandbox's current
 * topology (`devices` placement and `snapshot` port peers). The LOADED
 * lab's fields spread through — `meta` extras, device `rot`, objective,
 * link, and top-level unknown fields — with the form's fields as
 * overrides, so an import→export round trip loses nothing (the `netlab/1`
 * compatibility promise).
 */
export function buildAuthorDoc(
  loaded: LabDoc | null,
  draft: AuthorDraft,
  devices: DeviceEntry[],
  snapshot: SimSnapshot | null,
): LabDoc {
  // Devices: live placement (id/kind/cell) over the loaded entry's `rot`
  // and any unknown fields.
  const outDevices = devices.map((d) => {
    const prior = loaded?.topology.devices.find((ld) => ld.id === d.id);
    return { ...(prior ?? {}), id: d.id, kind: d.kind, cell: d.cell };
  });
  const deviceIds = new Set(outDevices.map((d) => d.id));
  // Links from the snapshot's port peers, deduped per unordered pair; the
  // loaded link on the same pair spreads its extras through.
  const seen = new Set<string>();
  const links: { a: EndpointRef; b: EndpointRef }[] = [];
  const pairKey = (l: { a: EndpointRef; b: EndpointRef }) =>
    [`${l.a.deviceId}/${l.a.port}`, `${l.b.deviceId}/${l.b.port}`].sort().join("|");
  for (const dev of snapshot?.devices ?? []) {
    for (const p of dev.ports) {
      if (!p.peer) continue;
      const key = [`${dev.id}/${p.id}`, `${p.peer.deviceId}/${p.peer.port}`]
        .sort()
        .join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      const prior = loaded?.topology.links.find((l) => pairKey(l) === key);
      links.push({
        ...(prior ?? {}),
        a: { deviceId: dev.id, port: p.id },
        b: p.peer,
      });
    }
  }
  // Meta: the loaded `meta` (author/difficulty/tags/unknown fields) under
  // the form's title/description overrides.
  const meta: LabMeta = { ...(loaded?.meta ?? {}), title: draft.title };
  if (draft.description.trim() !== "") {
    meta.description = draft.description;
  } else {
    delete meta.description;
  }
  // Objectives: the rows over their loaded counterparts' extras.
  const objectives = draft.rows.map((r) => {
    const prior = loaded?.objectives.find((o) => o.id === r.id);
    return { ...(prior ?? {}), id: r.id, title: r.title, text: r.text, check: r.check };
  });
  const doc: LabDoc = {
    ...(loaded ?? {}),
    schema: "netlab/1",
    meta,
    topology: { ...(loaded?.topology ?? {}), devices: outDevices, links },
    objectives,
  };
  const keptHints = draft.hints.filter((h) => draft.rows.some((r) => r.id === h.for));
  if (keptHints.length > 0) doc.hints = keptHints;
  else delete doc.hints;
  const keptConfig: Record<string, string[]> = {};
  for (const [device, lines] of Object.entries(draft.initialConfig ?? {})) {
    if (deviceIds.has(device)) keptConfig[device] = lines;
  }
  if (Object.keys(keptConfig).length > 0) doc.initialConfig = keptConfig;
  else delete doc.initialConfig;
  return doc;
}

/**
 * The Lab tab's AUTHOR view: a title/description pair plus an objective
 * list builder. Checks come from capturing the SELECTED device's current
 * state (`suggestPaths` picker + `capturePredicate`) or from manual path
 * entry with an op selector; connectivity objectives take from/to device
 * ids. Export downloads a `netlab/1` JSON of the draft over the CURRENT
 * sandbox topology; import round-trips through `loadLab` (this form
 * re-seeds from the loaded lab). Everything the form does not edit is
 * preserved on export (`hints`/`initialConfig`, pruned to live
 * objective/device ids, plus `meta` extras, device `rot`, and unknown
 * fields) — those are authored by hand-editing the JSON in v1.
 */
export function LabAuthorPanel() {
  const labDoc = useStore(defaultStore, (s) => s.labDoc);
  const selectedId = useStore(defaultStore, (s) => s.selectedId);
  const snapshot = useStore(defaultStore, (s) => s.snapshot);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [rows, setRows] = useState<ObjectiveRow[]>([]);
  const [hints, setHints] = useState<{ for: string; text: string }[]>([]);
  const [initialConfig, setInitialConfig] = useState<
    Record<string, string[]> | undefined
  >(undefined);

  const [formTitle, setFormTitle] = useState("");
  const [formText, setFormText] = useState("");
  const [formKind, setFormKind] = useState<"predicate" | "connectivity">("predicate");
  const [formPath, setFormPath] = useState("");
  const [formOp, setFormOp] = useState<Op>("eq");
  const [formValue, setFormValue] = useState("");
  const [formFrom, setFormFrom] = useState("");
  const [formTo, setFormTo] = useState("");

  const nextNum = useRef(1);

  // Re-seed the draft whenever a lab is loaded (import from either view).
  useEffect(() => {
    if (!labDoc) return;
    const meta = labDoc.meta as LabMeta;
    setTitle(labDoc.meta.title);
    setDescription(meta.description ?? "");
    setRows(
      labDoc.objectives.map((o) => ({
        id: o.id,
        title: o.title,
        text: o.text,
        check: o.check,
      })),
    );
    setHints(labDoc.hints ?? []);
    setInitialConfig(labDoc.initialConfig);
  }, [labDoc]);

  const selectedState = snapshot?.devices.find((d) => d.id === selectedId)?.state;
  const suggestions = selectedState === undefined ? [] : suggestPaths(selectedState);

  function makeId(): string {
    const taken = new Set(rows.map((r) => r.id));
    let id: string;
    do {
      id = `obj-${nextNum.current++}`;
    } while (taken.has(id));
    return id;
  }

  function addRow(check: LabCheck) {
    const n = rows.length + 1;
    setRows([
      ...rows,
      {
        id: makeId(),
        // The default title lands in EXPORTED lab JSON (data), so it is a
        // fixed English literal — never `t()` — and must not localize.
        title: formTitle || `Objective ${n}`,
        text: formText,
        check,
      },
    ]);
  }

  /** Capture the selected device's current value at the form's path. */
  function captureAndAdd() {
    if (!selectedId || selectedState === undefined || !formPath) return;
    addRow(capturePredicate(selectedState, formPath, selectedId));
    setFormTitle("");
    setFormText("");
    setFormPath("");
    setFormValue("");
  }

  /** Build the manual check from the form fields, or null when incomplete. */
  function manualCheck(): LabCheck | null {
    if (formKind === "connectivity") {
      return formFrom && formTo ? { type: "connectivity", from: formFrom, to: formTo } : null;
    }
    if (!selectedId || !formPath) return null;
    if (formOp === "exists") {
      return { type: "config-match", device: selectedId, path: formPath, op: "exists" };
    }
    if (!formValue) return null;
    return {
      type: "config-match",
      device: selectedId,
      path: formPath,
      op: formOp,
      value: parseCheckValue(formOp, formValue),
    };
  }

  function addManual() {
    const check = manualCheck();
    if (!check) return;
    addRow(check);
    setFormTitle("");
    setFormText("");
    setFormPath("");
    setFormValue("");
    setFormFrom("");
    setFormTo("");
  }

  /** The export document: the draft over the current sandbox topology. */
  function buildDoc(): LabDoc {
    const state = defaultStore.getState();
    return buildAuthorDoc(
      labDoc,
      { title, description, rows, hints, initialConfig },
      Object.values(state.devices),
      state.snapshot,
    );
  }

  return (
    <div style={styles.box}>
      <div>
        <label style={styles.label} htmlFor="lab-title">
          {t("lab.author.title")}
        </label>
        <input
          id="lab-title"
          style={styles.input}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      <div>
        <label style={styles.label} htmlFor="lab-description">
          {t("lab.author.description")}
        </label>
        <textarea
          id="lab-description"
          style={styles.textarea}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <div style={styles.section}>
        <p style={styles.label}>{t("lab.author.objectives")}</p>
        {rows.length === 0 && (
          <p style={styles.hint}>{t("lab.author.noObjectives")}</p>
        )}
        {rows.map((r, i) => (
          <div key={r.id} style={styles.row}>
            <div style={styles.rowHead}>
              <span style={styles.rowTitle}>
                {i + 1}. {r.title}
              </span>
              <button
                type="button"
                style={styles.removeButton}
                onClick={() => setRows(rows.filter((row) => row.id !== r.id))}
              >
                {t("lab.author.remove")}
              </button>
            </div>
            <p style={styles.text}>{r.text}</p>
            <p style={styles.check}>{checkSummary(r.check)}</p>
          </div>
        ))}
      </div>

      <div style={{ ...styles.section, ...styles.formGrid }}>
        <p style={styles.label}>{t("lab.author.newObjective")}</p>
        <div>
          <label style={styles.label} htmlFor="obj-title">
            {t("lab.author.title")}
          </label>
          <input
            id="obj-title"
            style={styles.input}
            value={formTitle}
            onChange={(e) => setFormTitle(e.target.value)}
          />
        </div>
        <div>
          <label style={styles.label} htmlFor="obj-text">
            {t("lab.author.instructionText")}
          </label>
          <textarea
            id="obj-text"
            style={styles.textarea}
            value={formText}
            onChange={(e) => setFormText(e.target.value)}
          />
        </div>
        <div>
          <label style={styles.label} htmlFor="obj-kind">
            {t("lab.author.check")}
          </label>
          <select
            id="obj-kind"
            style={styles.input}
            value={formKind}
            onChange={(e) =>
              setFormKind(e.target.value === "connectivity" ? "connectivity" : "predicate")
            }
          >
            <option value="predicate">{t("lab.author.checkPredicate")}</option>
            <option value="connectivity">{t("lab.author.checkConnectivity")}</option>
          </select>
        </div>

        {formKind === "predicate" ? (
          <>
            <p style={styles.hint}>
              {t("lab.author.deviceLabel")} {selectedId ?? t("lab.author.noDevice")}
            </p>
            <div>
              <label style={styles.label} htmlFor="obj-path">
                {t("lab.author.path")}
              </label>
              <div style={styles.inline}>
                <input
                  id="obj-path"
                  style={styles.input}
                  value={formPath}
                  onChange={(e) => setFormPath(e.target.value)}
                />
                <select
                  style={{ ...styles.input, maxWidth: "130px" }}
                  value=""
                  aria-label={t("lab.author.suggestedPaths")}
                  onChange={(e) => setFormPath(e.target.value)}
                >
                  <option value="">
                    {suggestions.length > 0
                      ? t("lab.author.suggestedPaths")
                      : t("lab.author.noSuggestions")}
                  </option>
                  {suggestions.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div style={styles.inline}>
              <div style={{ flex: 1 }}>
                <label style={styles.label} htmlFor="obj-op">
                  {t("lab.author.op")}
                </label>
                <select
                  id="obj-op"
                  style={styles.input}
                  value={formOp}
                  onChange={(e) => setFormOp(e.target.value as Op)}
                >
                  {OPS.map((op) => (
                    <option key={op} value={op}>
                      {op}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ flex: 2 }}>
                <label style={styles.label} htmlFor="obj-value">
                  {t("lab.author.value")}
                </label>
                <input
                  id="obj-value"
                  style={styles.input}
                  value={formValue}
                  disabled={formOp === "exists"}
                  onChange={(e) => setFormValue(e.target.value)}
                />
              </div>
            </div>
            <div style={styles.actions}>
              <button
                type="button"
                style={styles.button}
                disabled={!selectedId || !formPath}
                onClick={captureAndAdd}
              >
                {t("lab.author.captureAdd")}
              </button>
              <button
                type="button"
                style={styles.button}
                disabled={manualCheck() === null}
                onClick={addManual}
              >
                {t("lab.author.addObjective")}
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={styles.inline}>
              <div style={{ flex: 1 }}>
                <label style={styles.label} htmlFor="obj-from">
                  {t("lab.author.from")}
                </label>
                <input
                  id="obj-from"
                  style={styles.input}
                  value={formFrom}
                  onChange={(e) => setFormFrom(e.target.value)}
                />
              </div>
              <div style={{ flex: 1 }}>
                <label style={styles.label} htmlFor="obj-to">
                  {t("lab.author.to")}
                </label>
                <input
                  id="obj-to"
                  style={styles.input}
                  value={formTo}
                  onChange={(e) => setFormTo(e.target.value)}
                />
              </div>
            </div>
            <div style={styles.actions}>
              <button
                type="button"
                style={styles.button}
                disabled={manualCheck() === null}
                onClick={addManual}
              >
                {t("lab.author.addObjective")}
              </button>
            </div>
          </>
        )}
      </div>

      <div style={styles.section}>
        <LabFileButtons getDoc={buildDoc} onImported={(doc) => defaultStore.getState().loadLab(doc)} />
        <p style={styles.hint}>{t("lab.author.exportHint")}</p>
      </div>
    </div>
  );
}
