/**
 * App root: the app shell (header + view routing — see `Shell`) and the
 * simulation's ONLY clock driver. A 250ms interval advances virtual time
 * at 1x while the tab is visible, and pauses while it is hidden. The
 * driver lives here, above the view switch, so the sim keeps ticking no
 * matter which view the user is on.
 */
import { useEffect } from "react";
import { defaultStore } from "./state/topologyStore";
import { Shell } from "./Shell";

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
  return <Shell />;
}
