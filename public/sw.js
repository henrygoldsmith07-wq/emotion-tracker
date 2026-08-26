// Reflect service worker — offline-first app shell.
//
// Strategy:
// - Navigation requests (HTML): network-first with a cached-shell fallback.
//   Fresh deploys win whenever online; offline users still get the app.
// - Immutable build assets (_next/static, hashed filenames): cache-first.
//   A changed hash is a different URL, so stale entries never serve.
// - Everything else same-origin GET (logo.svg, fonts): stale-while-revalidate.
// - /api/ and any non-GET or cross-origin request: never intercepted. The
//   journal's only network surface stays direct-to-network, uncached.
//
// Bump VERSION to invalidate every cached entry on deploy.

const VERSION = "reflect-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(["/"]))
      .then(() => self.skipWaiting())
      .catch(() => {
        /* install best-effort — an empty cache degrades gracefully */
      }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n !== VERSION).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

function isImmutableAsset(url) {
  return url.pathname.startsWith("/_next/static/") || url.pathname === "/logo.svg";
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(VERSION).then((cache) => cache.put("/", copy)).catch(() => {});
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then((hit) => hit ?? caches.match("/")).then(
            (shell) =>
              shell ??
              new Response("<h1>Offline</h1><p>Reflect could not reach the network and has no saved shell yet.</p>", {
                status: 503,
                headers: { "Content-Type": "text/html; charset=utf-8" },
              }),
          ),
        ),
    );
    return;
  }

  if (isImmutableAsset(url)) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ??
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
            }
            return response;
          }),
      ),
    );
    return;
  }

  // Stale-while-revalidate for other same-origin GETs.
  event.respondWith(
    caches.match(request).then((hit) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => hit);
      return hit ?? network;
    }),
  );
});
