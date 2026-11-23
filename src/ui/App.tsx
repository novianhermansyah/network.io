/**
 * App layout shell: a toolbar, a main canvas region (Task 11's 3D scene drops
 * in here), and side panels (Task 12's device/console panels drop in here).
 * This task only lays out the regions — the store/worker client live in
 * `./state`, and the regions are filled by later tasks.
 */
import type { CSSProperties } from "react";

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
  return (
    <div style={styles.root}>
      <header style={styles.toolbar}>
        <h1 style={styles.title}>Network.io</h1>
        {/* Toolbar actions (add device, connect, etc.) land here in later tasks. */}
      </header>

      <div style={styles.body}>
        {/* Task 11 renders the 3D topology scene into this region. */}
        <main style={styles.canvas} aria-label="Topology canvas">
          <p style={{ ...styles.placeholder, position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
            Canvas
          </p>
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
