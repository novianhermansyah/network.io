/**
 * App root: the app shell (header + view routing — see `Shell`) and the
 * simulation's ONLY clock driver. A 250ms interval advances virtual time
 * at 1x while the tab is visible, and pauses while it is hidden. The
 * driver lives here, above the view switch, so the sim keeps ticking no
 * matter which view the user is on.
 */
import { useEffect } from "react";
import { onAuthChange, onAuthStateChange, onPasswordRecovery } from "../services/auth";
import { initSyncWiring, recordCompletion } from "../services/progress";
import { resetCompletionWiring, setActiveKeyProvider, setRecorder } from "../paths/completion";
import { defaultStore } from "./state/topologyStore";
import {
  hydrateRememberedEntry,
  setRememberedEntry,
} from "./LoginScreen";
import { Shell } from "./Shell";
import { viewStore } from "./viewState";

// Spec ("welcome once, then dashboard"): a returning user with a remembered
// entry skips the welcome screen. Runs at module load — before first render —
// so there is no welcome-screen flash on reload.
hydrateRememberedEntry();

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

/**
 * Hydrate the signed-in user from the persisted supabase session on mount
 * (pinned Task 3 wiring: `onAuthChange` → `setUser`). A resolved user also
 * sets the remembered-entry flag (spec: "Continue as guest or sign-in sets a
 * remembered flag") and, if the shell is still on the welcome screen (e.g.
 * right after the Google OAuth redirect), moves it to the dashboard.
 */
function useAuthHydration(): void {
  useEffect(
    () =>
      onAuthChange((u) => {
        viewStore.getState().setUser(u);
        if (u !== null) {
          setRememberedEntry(true);
          const s = viewStore.getState();
          if (s.view === "welcome") s.setView("home");
        }
      }),
    [],
  );
}

/**
 * Arm the password-recovery panel when Supabase emits `PASSWORD_RECOVERY` —
 * the emailed recovery link signs the user into a recovery session. The panel
 * (`Shell` renders it while `recoveryMode` is active) then collects the new
 * password via `updatePassword`.
 */
function usePasswordRecovery(): void {
  useEffect(
    () => onPasswordRecovery(() => viewStore.getState().setRecoveryMode(true)),
    [],
  );
}

/**
 * Bootstrap the progress-sync wiring (Task 5): sign-in triggers, debounced
 * scheduler, and reset-meta upserts. Disposed on unmount.
 */
function useSyncWiring(): void {
  useEffect(() => initSyncWiring(), []);
}

/** Wire lab→lesson completion to the current signed-in/guest bucket. */
function useCompletionWiring(): void {
  useEffect(() => {
    setRecorder((key, scope, id, pathId) => recordCompletion(key, scope, id, pathId));
    let activeKey = "guest";
    const unsubscribe = onAuthStateChange((user) => {
      activeKey = user?.key ?? "guest";
    });
    setActiveKeyProvider(() => activeKey);
    return () => {
      unsubscribe();
      resetCompletionWiring();
    };
  }, []);
}

export default function App() {
  useAutoAdvance();
  useAuthHydration();
  usePasswordRecovery();
  useSyncWiring();
  useCompletionWiring();
  return <Shell />;
}
