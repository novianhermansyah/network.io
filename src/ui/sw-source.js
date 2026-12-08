/**
 * The service worker source. Vite builds this file as an ASSET (imported
 * with `?url`), so it gets a content hash and lands in dist alongside the
 * app — no copy plugin, no extra dependency.
 *
 * Cache strategy:
 * - navigations: network-first (fresh shell), falling back to the cached
 *   shell when offline;
 * - same-origin GETs to versioned assets (`/assets/*`, icons, manifest):
 *   cache-first — a hash-named asset never changes, so the cache is safe
 *   forever;
 * - everything else (Supabase, any API, cross-origin): NEVER touched.
 *
 * Update flow: `CACHE` is versioned; on activate, stale caches are
 * deleted. `skipWaiting` lets a newly-deployed shell take over on the
 * next reload; `clients.claim` adopts open tabs.
 */
const CACHE = "network-io-v1";
const SHELL = "./";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        cache.addAll([SHELL, "./manifest.webmanifest", "./icon.svg", "./icon-maskable.svg"]),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Navigations: network-first, cached shell as the offline fallback.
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
  // Anything else on our origin: the network handles it. Supabase runs on
  // a different origin entirely, so it never reaches this handler.
});