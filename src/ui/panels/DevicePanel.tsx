import { useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { useStore } from "zustand";
import { t } from "../../i18n";
import { defaultStore } from "../state/topologyStore";

const styles: Record<string, CSSProperties> = {
  row: {
    display: "flex",
    justifyContent: "space-between",
    gap: "8px",
    padding: "2px 0",
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: "12px",
  },
  key: {
    color: "var(--text-mute)",
    flexShrink: 0,
  },
  value: {
    textAlign: "right",
    overflowWrap: "anywhere",
  },
  ports: {
    listStyle: "none",
    margin: "4px 0 0",
    padding: 0,
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: "12px",
  },
  pingRow: {
    display: "flex",
    gap: "6px",
    marginTop: "10px",
  },
  input: {
    flex: 1,
    minWidth: 0,
    background: "var(--bg)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "4px 8px",
    fontSize: "12px",
    fontFamily: 'Consolas, "Courier New", monospace',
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
  result: {
    margin: "8px 0 0",
    padding: "6px 8px",
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: "12px",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  placeholder: {
    color: "var(--text-mute)",
    fontSize: "12px",
    margin: 0,
  },
};

/**
 * The selected device's inspector: identity, kind, and the live port list
 * (up/down + peer) from the engine snapshot, plus a ping shortcut that
 * runs `ping <ip>` on the device through the store's `sendCli` and shows
 * the CLI's reply (`!!!!!` reached / `.....` timed out).
 */
export function DevicePanel() {
  const selectedId = useStore(defaultStore, (s) => s.selectedId);
  const snapshot = useStore(defaultStore, (s) => s.snapshot);
  const [target, setTarget] = useState("");
  const [pingResult, setPingResult] = useState<{
    deviceId: string;
    text: string;
  } | null>(null);

  if (!selectedId) {
    return <p style={styles.placeholder}>{t("device.none")}</p>;
  }

  const device = snapshot?.devices.find((d) => d.id === selectedId) ?? null;
  const kind = device?.kind ?? defaultStore.getState().devices[selectedId]?.kind;
  const shownResult =
    pingResult && pingResult.deviceId === selectedId ? pingResult.text : null;

  async function runPing(e: FormEvent) {
    e.preventDefault();
    const ip = target.trim();
    if (!selectedId || !ip) return;
    // The awaited result is THIS command's own output — never a shared
    // slice read, which can mis-attribute a concurrently settling command.
    const result = await defaultStore
      .getState()
      .sendCli(selectedId, `ping ${ip}`);
    setPingResult({
      deviceId: selectedId,
      text: result ? result.cliOutput : t("device.pingFailed"),
    });
  }

  function removeSelected() {
    if (selectedId) defaultStore.getState().removeDevice(selectedId);
  }

  return (
    <div>
      <div style={styles.row}>
        <span style={styles.key}>{t("device.id")}</span>
        <span style={styles.value}>{selectedId}</span>
      </div>
      <div style={styles.row}>
        <span style={styles.key}>{t("device.kind")}</span>
        <span style={styles.value}>{kind ?? "unknown"}</span>
      </div>
      <div style={styles.row}>
        <span style={styles.key}>{t("device.ports")}</span>
        <span style={styles.value} />
      </div>
      {device ? (
        <ul style={styles.ports}>
          {device.ports.map((p) => (
            <li key={p.id}>
              {p.id} &middot; {p.up ? "up" : "down"} &middot;{" "}
              {p.peer
                ? `peer: ${p.peer.deviceId} ${p.peer.port}`
                : "peer: none"}
            </li>
          ))}
        </ul>
      ) : (
        <p style={styles.placeholder}>{t("device.portsPending")}</p>
      )}

      <form style={styles.pingRow} onSubmit={runPing}>
        <input
          style={styles.input}
          type="text"
          value={target}
          placeholder={t("device.pingPlaceholder")}
          aria-label={t("device.pingPlaceholder")}
          onChange={(e) => setTarget(e.target.value)}
        />
        <button type="submit" style={styles.button}>
          {t("device.ping")}
        </button>
      </form>
      {shownResult !== null && <pre style={styles.result}>{shownResult}</pre>}

      <div style={{ ...styles.pingRow, marginTop: "12px" }}>
        <button type="button" style={styles.button} onClick={removeSelected}>
          {t("device.remove")}
        </button>
      </div>
    </div>
  );
}
