/**
 * Optional PWA wiring: register the offline service worker in production
 * only, and never let a registration failure break the app.
 *
 * Why production-only: the dev server serves assets unhashed and transforms
 * modules on the fly, so a cached shell would go stale on every edit and
 * mask HMR. Offline support is a deployed-build concern.
 *
 * Why a `?url` import: Vite emits `sw-source.js` as a hashed asset, so each
 * deploy gets a NEW worker URL — the browser sees a byte-different script,
 * installs it, and the versioned cache replaces the old one. Nothing here
 * touches Supabase or any API request.
 */
import swUrl from "./sw-source.js?url";

/** Register the service worker; resolves to whether one is now active. */
export async function registerServiceWorker(): Promise<boolean> {
  if (!import.meta.env.PROD) return false;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return false;
  }
  try {
    const registration = await navigator.serviceWorker.register(swUrl, {
      scope: "./",
    });
    // Force a waiting worker to take over on the current page load cycle.
    if (registration.waiting) registration.waiting.postMessage({ type: "SKIP_WAITING" });
    return true;
  } catch (err) {
    // Offline support is a bonus: a failed registration must never block
    // the simulator, which works online exactly as before.
    console.warn("Network.io: service worker registration failed", err);
    return false;
  }
}