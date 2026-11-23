/**
 * App layout shell: a toolbar, a main canvas region holding the 3D
 * topology scene (Task 11), and side panels (Task 12's device/console
 * panels drop in here). The store/worker client live in `./state`.
 */
import type { CSSProperties } from "react";
import type { DeviceKind } from "../core/types";
import { defaultStore } from "./state/topologyStore";
import { Scene } from "./scene/Scene";

const styles: Record<string, CSSProperties> = {
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100vh",
    fontFamily: "system-ui, sans-serif",
    color: "#e6e6e6",
    background: "#14171c",
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "8px 16px",
    background: "#1c2129",
    borderBottom: "1px solid #2a313c",
  },
  title: {
    fontSize: "16px",
    fontWeight: 600,
    margin: 0,
  },
  button: {
    background: "#262c36",
    color: "#e6e6e6",
    border: "1px solid #333b47",
    borderRadius: "4px",
    padding: "4px 10px",
    fontSize: "12px",
    cursor: "pointer",
  },
  body: {
    display: "flex",
    flex: 1,
    minHeight: 0,
  },
  canvas: {
    flex: 1,
    position: "relative",
    background: "#0f1216",
  },
  panels: {
    width: "320px",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    padding: "12px",
    background: "#171b21",
    borderLeft: "1px solid #2a313c",
    overflowY: "auto",
  },
  panel: {
    background: "#1c2129",
    border: "1px solid #2a313c",
    borderRadius: "6px",
    padding: "12px",
    fontSize: "13px",
  },
  panelTitle: {
    margin: "0 0 8px",
    fontSize: "12px",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    color: "#8b95a5",
  },
  placeholder: {
    color: "#5c6675",
    fontSize: "12px",
    margin: 0,
  },
};

export default function App() {
  const addDevice = (kind: DeviceKind) => defaultStore.getState().addDevice(kind);

  return (
    <div style={styles.root}>
      <header style={styles.toolbar}>
        <h1 style={styles.title}>Network.io</h1>
        <button type="button" style={styles.button} onClick={() => addDevice("pc")}>
          Add PC
        </button>
        <button type="button" style={styles.button} onClick={() => addDevice("switch")}>
          Add Switch
        </button>
        <button type="button" style={styles.button} onClick={() => addDevice("router")}>
          Add Router
        </button>
      </header>

      <div style={styles.body}>
        <main style={styles.canvas} aria-label="Topology canvas">
          <Scene />
        </main>

        {/* Task 12 renders the device inspector and CLI console into these panels. */}
        <aside style={styles.panels} aria-label="Panels">
          <section style={styles.panel}>
            <h2 style={styles.panelTitle}>Devices</h2>
            <p style={styles.placeholder}>Device panel</p>
          </section>
          <section style={styles.panel}>
            <h2 style={styles.panelTitle}>Console</h2>
            <p style={styles.placeholder}>CLI console</p>
          </section>
        </aside>
      </div>
    </div>
  );
}
