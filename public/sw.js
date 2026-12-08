/**
 * Network.io service worker. Lives in `public/` so Vite copies it to the
 * build root UNCHANGED at a fixed URL (`/sw.js`) — a `data:` URL or a
 * hashed module cannot be registered as a service worker, and a fixed URL
 * is also what makes `updatefound` predictable.
 *
 * Cache strategy:
 * - navigations: network-first, falling back to the cached shell offline;
 * - same-origin versioned assets (`/assets/*`, icons, manifest):
 *   cache-first (hash-named files never change);
 * - everything else, including every cross-origin (Supabase) request:
 *   untouched — never cached, never blocked.
 *
 * Bump `CACHE` when the strategy itself changes; old caches are deleted on
 * activate.
 */
const CACHE = "network-io-v1";
const SHELL = "./";
const PRECACHE = [SHELL, "./manifest.webmanifest", "./icon.svg", "./icon-maskable.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Navigations: network-first with the cached shell as offline fallback.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(SHELL, copy));
          return res;
        })
        .catch(() => caches.match(SHELL)),
    );
    return;
  }

  // Versioned static assets: cache-first forever.
  const path = url.pathname;
  const isStatic =
    path.startsWith("/assets/") ||
    path === "/manifest.webmanifest" ||
    path === "/icon.svg" ||
    path === "/icon-maskable.svg";
  if (isStatic) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ??
          fetch(req).then((res) => {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
            return res;
          }),
      ),
    );
  }
  // Anything else on this origin is left to the network.
});