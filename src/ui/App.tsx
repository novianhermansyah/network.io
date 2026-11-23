/**
 * App layout shell: a toolbar, a main canvas region holding the 3D
 * topology scene (Task 11), and the side-panel stack (Task 12): device
 * inspector, xterm CLI console, and engine log tail. The store/worker
 * client live in `./state`.
 *
 * The app is also the ONLY clock driver for the simulation: a 250ms
 * interval advances virtual time at 1x while the tab is visible, and
 * pauses while it is hidden.
 */
import { useEffect } from "react";
import type { CSSProperties } from "react";
import type { DeviceKind } from "../core/types";
import { defaultStore } from "./state/topologyStore";
import { Scene } from "./scene/Scene";
import { CliConsole } from "./panels/CliConsole";
import { DevicePanel } from "./panels/DevicePanel";
import { LogPanel } from "./panels/LogPanel";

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
    width: "360px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "12px",
    background: "#171b21",
    borderLeft: "1px solid #2a313c",
    overflow: "hidden",
  },
  panel: {
    background: "#1c2129",
    border: "1px solid #2a313c",
    borderRadius: "6px",
    padding: "12px",
    fontSize: "13px",
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
  },
  devicePanel: {
    flex: "0 1 auto",
    maxHeight: "32%",
    overflowY: "auto",
  },
  consolePanel: {
    flex: "1 1 auto",
    minHeight: "200px",
  },
  logPanel: {
    flex: "0 0 170px",
    overflow: "hidden",
  },
  panelTitle: {
    margin: "0 0 8px",
    fontSize: "12px",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    color: "#8b95a5",
    flexShrink: 0,
  },
  consoleHost: {
    flex: 1,
    minHeight: 0,
    position: "relative",
    background: "#14171c",
    borderRadius: "4px",
    overflow: "hidden",
  },
};

/**
 * The simulation's clock driver: fire `advance` every 250ms (virtual time
 * tracks real time at 1x) while the tab is focused. `document.hidden`
 * pauses the loop; becoming visible resumes it. One tick is allowed in
 * flight at a time so a slow response cannot queue up a backlog.
 */
function useAutoAdvance(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    let inFlight = false;

    const tick = () => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      defaultStore
        .getState()
        .tick(250)
        .finally(() => {
          inFlight = false;
        });
    };
    const start = () => {
      if (timer === null) timer = setInterval(tick, 250);
    };
    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
}

export default function App() {
  useAutoAdvance();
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

        <aside style={styles.panels} aria-label="Panels">
          <section
            style={{ ...styles.panel, ...styles.devicePanel }}
            aria-label="Device inspector"
          >
            <h2 style={styles.panelTitle}>Device</h2>
            <DevicePanel />
          </section>
          <section
            style={{ ...styles.panel, ...styles.consolePanel }}
            aria-label="CLI console"
          >
            <h2 style={styles.panelTitle}>Console</h2>
            <div style={styles.consoleHost}>
              <CliConsole />
            </div>
          </section>
          <section
            style={{ ...styles.panel, ...styles.logPanel }}
            aria-label="Engine log"
          >
            <h2 style={styles.panelTitle}>Log</h2>
            <LogPanel />
          </section>
        </aside>
      </div>
    </div>
  );
}
