import { useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { useStore } from "zustand";
import { t } from "../../i18n";
import { defaultStore } from "../state/topologyStore";

const TAIL = 200;

const styles: Record<string, CSSProperties> = {
  box: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
  },
  toolbar: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "8px",
    borderBottom: "1px solid var(--border)",
    flexShrink: 0,
  },
  buttonRow: {
    display: "flex",
    gap: "6px",
  },
  input: {
    background: "var(--panel)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "4px 8px",
    fontSize: "12px",
    minWidth: 0,
  },
  metaRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  },
  sendBtn: {
    background: "var(--accent)",
    color: "var(--bg)",
    border: "none",
    borderRadius: "var(--radius-sm)",
    padding: "4px 10px",
    fontSize: "12px",
    fontWeight: 600,
    cursor: "pointer",
  },
  clearBtn: {
    background: "var(--panel)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "4px 10px",
    fontSize: "12px",
    cursor: "pointer",
  },
  count: {
    color: "var(--text-mute)",
    fontSize: "11px",
  },
  pending: {
    background: "var(--warn-bg)",
    color: "var(--warn)",
    border: "1px solid var(--warn)",
    borderRadius: "var(--radius-sm)",
    padding: "1px 6px",
    fontSize: "11px",
    cursor: "pointer",
  },
  body: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  entry: {
    display: "block",
    width: "calc(100% - 16px)",
    textAlign: "left",
    padding: "4px 8px",
    margin: "2px 8px",
    background: "var(--panel)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    fontSize: "11px",
    fontFamily: "Consolas, \"Courier New\", monospace",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    cursor: "pointer",
  },
  entrySelected: {
    borderColor: "var(--accent)",
    boxShadow: "0 0 0 1px var(--accent)",
  },
  entryIndex: {
    display: "block",
    color: "var(--text-mute)",
    fontSize: "10px",
    marginBottom: "2px",
  },
  entryBody: {
    display: "block",
  },
  hint: {
    margin: "8px",
    padding: "6px 8px",
    background: "var(--warn-bg)",
    border: "1px solid var(--warn)",
    borderRadius: "var(--radius-sm)",
    fontSize: "11px",
    color: "var(--warn)",
    flexShrink: 0,
  },
  empty: {
    color: "var(--text-mute)",
    fontSize: "12px",
    marginTop: "24px",
    textAlign: "center",
  },
};

/** One trace entry as the L2 header line (+ the L3 detail line when present). */
function formatEntry(entry: {
  from: { deviceId: string; port: string };
  to: { deviceId: string; port: string };
  detail?: string;
  vlan: number | null;
  hop: number;
}): string {
  const fromPort = `${entry.from.deviceId}:${entry.from.port}`;
  const toPort = `${entry.to.deviceId}:${entry.to.port}`;
  const vlan = entry.vlan !== null ? `  [vlan ${entry.vlan}]` : "";
  const l2 = `L2  ${fromPort} -> ${toPort}${vlan}  (hop ${entry.hop})`;
  return entry.detail ? `${l2}\nL3  ${entry.detail}` : l2;
}

/**
 * The Packet inspector (P5): the engine's frame-trace ring, one row per
 * link delivery, oldest first. "Send next packet" runs exactly one
 * scheduled engine event (`stepPacket`) so a learner watches a single
 * delivery happen at a time; clicking a row highlights its cable in the
 * 3D scene and the minimap via `selectedTrace`.
 */
export function PacketInspector() {
  const trace = useStore(defaultStore, (s) => s.trace);
  const tracePending = useStore(defaultStore, (s) => s.tracePending);
  const selectedTrace = useStore(defaultStore, (s) => s.selectedTrace);
  const stepPacket = useStore(defaultStore, (s) => s.stepPacket);
  const refreshTrace = useStore(defaultStore, (s) => s.refreshTrace);
  const clearTrace = useStore(defaultStore, (s) => s.clearTrace);
  const selectTrace = useStore(defaultStore, (s) => s.selectTrace);
  const sendPing = useStore(defaultStore, (s) => s.sendPing);
  const snapshot = useStore(defaultStore, (s) => s.snapshot);
  const [pingSrc, setPingSrc] = useState("");
  const [pingDst, setPingDst] = useState("");

  const entries = useMemo(() => trace.slice(-TAIL), [trace]);

  /** Hosts that can originate a ping: anything with a `ping()` in the engine. */
  const pingSources = useMemo(() => {
    const devices = snapshot?.devices ?? [];
    return devices.filter((d) =>
      d.kind === "pc" || d.kind === "laptop" || d.kind === "server" || d.kind === "router",
    );
  }, [snapshot]);

  return (
    <div style={styles.box}>
      <div style={styles.toolbar}>
        <div style={styles.buttonRow}>
          <select
            style={styles.input}
            value={pingSrc}
            onChange={(e) => setPingSrc(e.target.value)}
            aria-label={t("packets.pingSource")}
          >
            {pingSources.length === 0 && <option value="">{t("packets.pingNoHosts")}</option>}
            {pingSources.map((d) => (
              <option key={d.id} value={d.id}>
                {d.id}
              </option>
            ))}
          </select>
          <input
            style={{ ...styles.input, width: "90px" }}
            value={pingDst}
            onChange={(e) => setPingDst(e.target.value)}
            placeholder="10.0.0.2"
            aria-label={t("packets.pingTarget")}
          />
          <button
            type="button"
            style={styles.clearBtn}
            disabled={!pingSrc || !/^\d+\.\d+\.\d+\.\d+$/.test(pingDst)}
            onClick={() => void sendPing(pingSrc, pingDst)}
          >
            {t("packets.ping")}
          </button>
        </div>
        <div style={styles.buttonRow}>
          <button
            type="button"
            style={styles.sendBtn}
            onClick={() => void stepPacket()}
          >
            {t("packets.send")}
          </button>
          <button
            type="button"
            style={styles.clearBtn}
            onClick={() => void clearTrace()}
          >
            {t("packets.clear")}
          </button>
        </div>
        <div style={styles.metaRow}>
          <span style={styles.count}>
            {t("packets.frame")} {entries.length}
          </span>
          {tracePending > 0 && (
            <button
              type="button"
              style={styles.pending}
              onClick={() => void refreshTrace()}
            >
              {tracePending} {t("packets.pending")}
            </button>
          )}
        </div>
      </div>
      <div style={styles.body}>
        {entries.length === 0 ? (
          <p style={styles.empty}>{t("packets.empty")}</p>
        ) : (
          <ol style={styles.list} aria-label={t("packets.title")}>
            {entries.map((entry, i) => {
              const index = trace.length - entries.length + i;
              const isSelected = selectedTrace === index;
              return (
                <li key={`${index}-${entry.time}`}>
                  <button
                    type="button"
                    style={{
                      ...styles.entry,
                      ...(isSelected ? styles.entrySelected : {}),
                    }}
                    aria-pressed={isSelected}
                    onClick={() => selectTrace(isSelected ? null : index)}
                  >
                    <span style={styles.entryIndex}>#{index + 1}</span>
                    <span style={styles.entryBody}>{formatEntry(entry)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      <p style={styles.hint}>{t("packets.stepHint")}</p>
    </div>
  );
}