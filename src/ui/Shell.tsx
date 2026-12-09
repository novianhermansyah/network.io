/**
 * The app shell: a persistent header (logo, top-level nav, placeholder
 * slots for the language picker and user menu) plus a `<main>` region
 * that switches on the active `view` from `viewState`.
 *
 * `labs` and `sandbox` share the existing topology workspace (canvas +
 * panel tab stack). It stays mounted once shown — hidden via `display`
 * when another view is active — so the xterm session and the lab
 * author's draft survive navigation, mirroring how the panel tabs keep
 * every panel mounted (see Workspace below).
 */
import { useState } from "react";
import type { CSSProperties } from "react";
import { useStore } from "zustand";
import type { DeviceKind } from "../core/types";
import { availableLangs, nativeNames, t, useLang, type TKey } from "../i18n";
import { authAvailable, signOut } from "../services/auth";
import { defaultStore } from "./state/topologyStore";
import { Dashboard } from "./Dashboard";
import { LoginScreen, PasswordRecovery, setRememberedEntry } from "./LoginScreen";
import { viewStore, type View } from "./viewState";
import { Scene } from "./scene/Scene";
import { Minimap } from "./scene/Minimap";
import { CliConsole } from "./panels/CliConsole";
import { DevicePanel } from "./panels/DevicePanel";
import { LabAuthorPanel } from "./panels/LabAuthorPanel";
import { LabPanel } from "./panels/LabPanel";
import { PathsView } from "./PathsView";
import { LessonView, resolveLessonPath } from "./LessonView";
import { LogPanel } from "./panels/LogPanel";
import { PacketInspector } from "./panels/PacketInspector";

const NAV_ITEMS = [
  { labelKey: "nav.paths", view: "paths" },
  { labelKey: "nav.labs", view: "labs" },
  { labelKey: "nav.sandbox", view: "sandbox" },
] as const satisfies ReadonlyArray<{ labelKey: TKey; view: View }>;

const PANEL_TABS = [
  { id: "Device", labelKey: "panel.device" },
  { id: "Console", labelKey: "panel.console" },
  { id: "Packets", labelKey: "panel.packets" },
  { id: "Log", labelKey: "panel.log" },
  { id: "Lab", labelKey: "panel.lab" },
] as const satisfies ReadonlyArray<{ id: string; labelKey: TKey }>;
type PanelTab = (typeof PANEL_TABS)[number]["id"];

const LAB_MODES = [
  { id: "Run", labelKey: "lab.run" },
  { id: "Author", labelKey: "lab.author" },
] as const satisfies ReadonlyArray<{ id: string; labelKey: TKey }>;
type LabMode = (typeof LAB_MODES)[number]["id"];

const styles: Record<string, CSSProperties> = {
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100vh",
    background: "var(--bg)",
    color: "var(--text)",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "9px 12px",
    background: "var(--panel)",
    borderBottom: "1px solid var(--border)",
    flexShrink: 0,
  },
  headerLeft: {
    display: "flex",
    alignItems: "center",
    gap: "18px",
  },
  logo: {
    background: "transparent",
    border: "none",
    padding: 0,
    cursor: "pointer",
    color: "var(--text)",
    fontWeight: 800,
    fontSize: "14px",
  },
  nav: {
    display: "flex",
    gap: "14px",
    alignItems: "center",
  },
  navItem: {
    background: "transparent",
    border: "none",
    padding: "4px 2px",
    cursor: "pointer",
    fontSize: "12px",
    color: "var(--text-mute)",
  },
  navItemActive: {
    background: "transparent",
    border: "none",
    padding: "4px 2px",
    cursor: "pointer",
    fontSize: "12px",
    color: "var(--text-dim)",
    fontWeight: 600,
  },
  headerRight: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
  },
  langPicker: {
    background: "var(--panel)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "4px 8px",
    fontSize: "12px",
    cursor: "pointer",
  },
  userMenu: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  },
  userName: {
    fontSize: "12px",
    fontWeight: 600,
    color: "var(--text)",
  },
  userEmail: {
    fontSize: "11px",
    color: "var(--text-mute)",
  },
  main: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
  },
  placeholder: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
  },
  placeholderTitle: {
    margin: 0,
    fontSize: "18px",
    fontWeight: 700,
    color: "var(--text)",
  },
  placeholderNote: {
    margin: 0,
    fontSize: "13px",
    color: "var(--text-mute)",
  },
  workspace: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "8px 16px",
    background: "var(--bg)",
    borderBottom: "1px solid var(--border)",
    flexShrink: 0,
  },
  button: {
    background: "var(--panel)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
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
    background: "var(--bg)",
  },
  panels: {
    width: "360px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "12px",
    background: "var(--bg)",
    borderLeft: "1px solid var(--border)",
    overflow: "hidden",
  },
  tabBar: {
    display: "flex",
    gap: "4px",
    flexShrink: 0,
  },
  tab: {
    flex: 1,
    background: "transparent",
    color: "var(--text-mute)",
    border: "1px solid transparent",
    borderRadius: "var(--radius-sm)",
    padding: "4px 8px",
    fontSize: "12px",
    cursor: "pointer",
  },
  tabActive: {
    flex: 1,
    background: "var(--panel)",
    color: "var(--text)",
    border: "1px solid var(--accent)",
    borderRadius: "var(--radius-sm)",
    padding: "4px 8px",
    fontSize: "12px",
    cursor: "pointer",
    fontWeight: 600,
  },
  panel: {
    background: "var(--panel)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    padding: "12px",
    fontSize: "13px",
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    flex: "1 1 auto",
  },
  panelScroll: {
    overflowY: "auto",
  },
  panelTitle: {
    margin: "0 0 8px",
    fontSize: "12px",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    color: "var(--text-mute)",
    flexShrink: 0,
  },
  consoleHost: {
    flex: 1,
    minHeight: 0,
    position: "relative",
    background: "var(--bg)",
    borderRadius: "var(--radius-sm)",
    overflow: "hidden",
  },
};

/** Simple centered placeholder for views filled in by later tasks. */
function Placeholder({ title, note }: { title: string; note: string }) {
  return (
    <div style={styles.placeholder}>
      <h1 style={styles.placeholderTitle}>{title}</h1>
      <p style={styles.placeholderNote}>{note}</p>
    </div>
  );
}

/**
 * The header language picker: a select listing the available dictionaries
 * (`Object.keys(dictionaries)` — `en` now, `id` once the Learning Paths
 * project registers it). Choosing a code calls `setLang`, which flips the
 * active language and persists the choice to `localStorage['netlang']`.
 */
function LanguagePicker() {
  const lang = useStore(useLang, (s) => s.lang);
  const setLang = useStore(useLang, (s) => s.setLang);
  return (
    <select
      value={lang}
      onChange={(e) => setLang(e.target.value)}
      aria-label={t("shell.language")}
      style={styles.langPicker}
    >
      {availableLangs().map((code) => (
        <option key={code} value={code}>
          {nativeNames[code] ?? code}
        </option>
      ))}
    </select>
  );
}

/**
 * The user menu's sign-out action. The remote sign-out is fire-and-forget:
 * local sign-out still applies if the remote call fails (e.g. offline), so
 * the local teardown runs in `finally`. Exported at module level so the
 * regression suite can drive it (as a component closure it would be
 * untestable).
 */
export function handleSignOut(): void {
  signOut()
    .catch(() => {})
    .finally(() => {
      // Spec: sign out → welcome screen again (clear the remembered entry).
      setRememberedEntry(false);
      viewStore.getState().setUser(null);
      // A sign-out mid-recovery must not strand the set-password overlay.
      viewStore.getState().setRecoveryMode(false);
      viewStore.getState().setView("welcome");
    });
}

/**
 * The header user menu (slot `data-slot="user-menu"`). Signed in → name,
 * email and "Sign out"; signed out with login configured → "Sign in" entry
 * point (back to the welcome screen). Guest-only mode (no config) shows
 * nothing — auth affordances stay hidden (Review Focus 3).
 */
function UserMenu() {
  const user = useStore(viewStore, (s) => s.user);
  const setView = useStore(viewStore, (s) => s.setView);

  return (
    <div
      data-slot="user-menu"
      role="group"
      aria-label={t("auth.userMenu")}
      style={styles.userMenu}
    >
      {user !== null ? (
        <>
          <span style={styles.userName}>{user.name}</span>
          <span style={styles.userEmail}>{user.email}</span>
          <button type="button" style={styles.button} onClick={handleSignOut}>
            {t("auth.signOut")}
          </button>
        </>
      ) : authAvailable ? (
        <button type="button" style={styles.button} onClick={() => setView("welcome")}>
          {t("auth.signIn")}
        </button>
      ) : null}
    </div>
  );
}

/**
 * The topology workspace (formerly the whole App): the Add-device
 * toolbar, the 3D canvas, and the side-panel tab stack. Rendered under
 * both `labs` and `sandbox` until later tasks give those views their
 * own content.
 */
function Workspace() {
  const addDevice = (kind: DeviceKind) => defaultStore.getState().addDevice(kind);
  const [panelTab, setPanelTab] = useState<PanelTab>("Console");
  const [labMode, setLabMode] = useState<LabMode>("Run");

  return (
    <>
      <div style={styles.toolbar}>
        <button type="button" style={styles.button} onClick={() => addDevice("pc")}>
          {t("toolbar.addPc")}
        </button>
        <button type="button" style={styles.button} onClick={() => addDevice("switch")}>
          {t("toolbar.addSwitch")}
        </button>
        <button type="button" style={styles.button} onClick={() => addDevice("router")}>
          {t("toolbar.addRouter")}
        </button>
        <button type="button" style={styles.button} onClick={() => addDevice("firewall")}>
          {t("toolbar.addFirewall")}
        </button>
        <button type="button" style={styles.button} onClick={() => addDevice("ap")}>
          {t("toolbar.addAp")}
        </button>
        <button type="button" style={styles.button} onClick={() => addDevice("server")}>
          {t("toolbar.addServer")}
        </button>
        <button type="button" style={styles.button} onClick={() => addDevice("cloud")}>
          {t("toolbar.addCloud")}
        </button>
        <button type="button" style={styles.button} onClick={() => addDevice("laptop")}>
          {t("toolbar.addLaptop")}
        </button>
      </div>

      <div style={styles.body}>
        <div style={styles.canvas} aria-label={t("shell.topologyCanvas")}>
          <Scene />
          <Minimap />
        </div>

        <aside style={styles.panels} aria-label={t("shell.panels")}>
          <nav style={styles.tabBar} aria-label={t("shell.panelTabs")}>
            {PANEL_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                style={panelTab === tab.id ? styles.tabActive : styles.tab}
                onClick={() => setPanelTab(tab.id)}
              >
                {t(tab.labelKey)}
              </button>
            ))}
          </nav>
          {/* Every panel stays mounted; inactive tabs are merely hidden so
              the xterm session and the author's draft survive tab flips. */}
          <section
            style={{
              ...styles.panel,
              ...styles.panelScroll,
              display: panelTab === "Device" ? "flex" : "none",
            }}
            aria-label={t("shell.deviceInspector")}
          >
            <h2 style={styles.panelTitle}>{t("panel.device")}</h2>
            <DevicePanel />
          </section>
          <section
            style={{
              ...styles.panel,
              display: panelTab === "Packets" ? "flex" : "none",
            }}
            aria-label={t("shell.packetInspector")}
          >
            <h2 style={styles.panelTitle}>{t("panel.packets")}</h2>
            <PacketInspector />
          </section>
          <section
            style={{
              ...styles.panel,
              display: panelTab === "Console" ? "flex" : "none",
            }}
            aria-label={t("shell.cliConsole")}
          >
            <h2 style={styles.panelTitle}>{t("panel.console")}</h2>
            <div style={styles.consoleHost}>
              <CliConsole />
            </div>
          </section>
          <section
            style={{
              ...styles.panel,
              display: panelTab === "Log" ? "flex" : "none",
            }}
            aria-label={t("shell.engineLog")}
          >
            <h2 style={styles.panelTitle}>{t("panel.log")}</h2>
            <LogPanel />
          </section>
          <section
            style={{
              ...styles.panel,
              display: panelTab === "Lab" ? "flex" : "none",
            }}
            aria-label={t("shell.lab")}
          >
            <h2 style={styles.panelTitle}>{t("panel.lab")}</h2>
            <div style={styles.tabBar}>
              {LAB_MODES.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  style={labMode === mode.id ? styles.tabActive : styles.tab}
                  onClick={() => setLabMode(mode.id)}
                >
                  {t(mode.labelKey)}
                </button>
              ))}
            </div>
            <div
              style={{
                display: labMode === "Run" ? "flex" : "none",
                flexDirection: "column",
                flex: 1,
                minHeight: 0,
              }}
            >
              <LabPanel />
            </div>
            <div
              style={{
                display: labMode === "Author" ? "flex" : "none",
                flexDirection: "column",
                flex: 1,
                minHeight: 0,
              }}
            >
              <LabAuthorPanel />
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}

export function Shell() {
  const view = useStore(viewStore, (s) => s.view);
  const setView = useStore(viewStore, (s) => s.setView);
  const recoveryMode = useStore(viewStore, (s) => s.recoveryMode);
  const lessonRoute = useStore(viewStore, (s) => s.lessonRoute);
  // Subscribe to the active language so every `t()` below re-evaluates on switch.
  const lang = useStore(useLang, (s) => s.lang);
  const workspaceVisible = view === "labs" || view === "sandbox";

  return (
    <div style={styles.root}>
      <header style={styles.header}>
        <div style={styles.headerLeft}>
          <button
            type="button"
            style={styles.logo}
            onClick={() => setView("home")}
            aria-label={t("nav.home")}
          >
            ⬡ Network.io
          </button>
          <nav style={styles.nav} aria-label={t("nav.main")}>
            {NAV_ITEMS.map((item) => (
              <button
                key={item.view}
                type="button"
                style={view === item.view ? styles.navItemActive : styles.navItem}
                aria-current={view === item.view ? "page" : undefined}
                onClick={() => setView(item.view)}
              >
                {t(item.labelKey)}
              </button>
            ))}
          </nav>
        </div>
        <div style={styles.headerRight}>
          {/* Language picker slot — filled in by Task 2. */}
          <div data-slot="language-picker">
            <LanguagePicker />
          </div>
          {/* User menu slot — sign-in state / sign-out. */}
          <UserMenu />
        </div>
      </header>

      <main style={styles.main}>
        {/* Password-recovery overlay: shown after the emailed recovery link
            signs the user into a recovery session (PASSWORD_RECOVERY). */}
        {recoveryMode && <PasswordRecovery />}
        {!recoveryMode && view === "welcome" && <LoginScreen />}
        {!recoveryMode && view === "home" && <Dashboard />}
        {!recoveryMode && view === "paths" && lessonRoute ? (
          (() => {
            const path = resolveLessonPath(lessonRoute, lang);
            return path ? <LessonView path={path} route={lessonRoute} /> : <PathsView />;
          })()
        ) : null}
        {!recoveryMode && view === "paths" && !lessonRoute && <PathsView />}
        {/* The workspace stays mounted once the user reaches it, so the
            xterm session and the author's draft survive navigation. */}
        <div
          style={{
            ...styles.workspace,
            display: workspaceVisible && !recoveryMode ? "flex" : "none",
          }}
          aria-hidden={workspaceVisible && !recoveryMode ? undefined : true}
        >
          <Workspace />
        </div>
      </main>
    </div>
  );
}
