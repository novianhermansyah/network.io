/**
 * Optional PWA wiring: register the offline service worker in production
 * only, and never let a registration failure break the app.
 *
 * The worker lives at `public/sw.js`, so Vite copies it to the build root
 * unchanged and it is served at `/sw.js`. A `data:`/hashed module URL
 * cannot be registered as a service worker (the browser rejects it), which
 * is why the worker is a static file rather than an `?url` import.
 *
 * Why production-only: the dev server serves modules unhashed and
 * transforms them on the fly, so a cached shell would go stale on every
 * edit and mask HMR.
 */
export const SERVICE_WORKER_URL = "./sw.js";

/**
 * Register the service worker; resolves to whether one is now registered.
 *
 * `isProd` is injectable so tests can exercise both branches without
 * faking Vite's build-time `import.meta.env.PROD` (a baked boolean that
 * `vi.stubEnv` cannot faithfully flip).
 */
export async function registerServiceWorker(
  isProd: boolean = import.meta.env.PROD,
): Promise<boolean> {
  if (!isProd) return false;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return false;
  }
  try {
    const registration = await navigator.serviceWorker.register(SERVICE_WORKER_URL, {
      scope: "./",
    });
    // If a new worker is already waiting, let it take over this page.
    registration.waiting?.postMessage({ type: "SKIP_WAITING" });
    return true;
  } catch (err) {
    // Offline support is a bonus: a failed registration must never block
    // the simulator, which works online exactly as before.
    console.warn("Network.io: service worker registration failed", err);
    return false;
  }
}