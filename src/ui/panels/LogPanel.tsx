import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";
import { useStore } from "zustand";
import { t } from "../../i18n";
import { defaultStore } from "../state/topologyStore";

/** How many trailing entries the panel keeps visible. */
const TAIL = 200;

const styles: Record<string, CSSProperties> = {
  box: {
    height: "100%",
    overflowY: "auto",
    margin: 0,
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: "11px",
    lineHeight: "1.5",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  entry: {
    margin: 0,
    padding: "1px 0",
    borderBottom: "1px solid var(--border)",
    color: "var(--text-dim)",
  },
  placeholder: {
    color: "var(--text-mute)",
    fontSize: "12px",
    margin: 0,
    fontFamily: "system-ui, sans-serif",
  },
};

/**
 * The engine log tail: the last `TAIL` entries the simulation host has
 * reported (link events, refusals, failures), newest at the bottom, kept
 * scrolled to the newest entry.
 */
export function LogPanel() {
  const logs = useStore(defaultStore, (s) => s.logs);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs]);

  const entries = logs.slice(-TAIL);

  return (
    <div ref={boxRef} style={styles.box}>
      {entries.length === 0 ? (
        <p style={styles.placeholder}>{t("log.empty")}</p>
      ) : (
        entries.map((line, i) => (
          <p key={logs.length - entries.length + i} style={styles.entry}>
            {line}
          </p>
        ))
      )}
    </div>
  );
}
