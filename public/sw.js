// sw.js — the offline shell for Reflect.
//
// WHY THIS EXISTS
// Reflect's whole promise is that your journal lives on your device. That
// promise is only believable if the app itself is reachable when the network
// is not: a journal you cannot open on a train, on a plane, or on a dead
// connection is not a journal you own — it is a browser tab that happens to
// have your history in it.
//
// This worker caches the APPLICATION: the document, and the hashed JS/CSS
// that renders it. It never touches your reflections. Those live in
// IndexedDB, which this worker does not open.
//
// WHAT IT DELIBERATELY DOES NOT CACHE
//   - anything under /api/. Guided AI carries the user's own text to a
//     provider; a cache of that would be a privacy leak, not a feature.
//   - non-GET requests.
//   - cross-origin requests.
//   - any response the server marked no-store.
//
// STRATEGY
//   - navigation (the document) → NETWORK-FIRST, falling back to the cached
//     shell only when the network fails. The app must never run yesterday's
//     code while today's is available: a stale bundle reading a newer
//     database is the one way this could lose data.
//   - hashed build assets (/_next/static/...) → CACHE-FIRST. Their URLs
//     contain a content hash, so a cached copy is always the right copy for
//     that URL and never needs revalidating.
//   - the handful of small public files (icons, logo, manifest) →
//     STALE-WHILE-REVALIDATE.
//   - everything else → straight to the network, untouched.
//
// SCOPE
// The scope is derived from the worker's own registration, so the app works
// the same whether it is served from the domain root or from a path prefix
// (see APP_BASE_PATH in next.config.ts).

const CACHE_VERSION = "reflect-shell-v1";
const SHELL_CACHE = `${CACHE_VERSION}:shell`;
const ASSET_CACHE = `${CACHE_VERSION}:assets`;

// The directory this worker controls — the app root, including any prefix.
const SCOPE = self.registration.scope;
const APP_SHELL = new URL("./", SCOPE).href;

// Build assets are content-hashed, so they are safe to serve from cache
// forever and never need to be checked against the server.
const BUILD_ASSET = /\/_next\/static\/[^\s"'()]+$/;

// The only other same-origin files this app fetches. Kept as an explicit
// allow-list so that "cacheable" can never quietly become "anything".
const PUBLIC_FILES = new Set([
  "/logo.svg",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/maskable-512.png",
  "/apple-touch-icon.png",
]);

/** Resolve a path against the worker's scope, so a path prefix works. */
function scoped(pathname) {
  // Next.js already writes the deployment prefix into asset URLs when
  // APP_BASE_PATH is set ("/base/_next/static/..."). Resolving that against
  // SCOPE would double the prefix to "/base/base/_next/...", so the prefetch
  // would write assets under a URL no request ever uses and the app would
  // open offline as a blank page. An already-prefixed absolute path resolves
  // against the origin; a root-relative path is still scope-relative.
  if (SCOPE_PATH && (pathname === SCOPE_PATH || pathname.startsWith(`${SCOPE_PATH}/`))) {
    return new URL(pathname, self.location.origin).href;
  }
  return new URL(pathname.replace(/^\//, ""), SCOPE).href;
}

function isBuildAsset(url) {
  return BUILD_ASSET.test(url.pathname);
}

// The scope's own path, used to make a request path relative to the app root.
const SCOPE_PATH = new URL(SCOPE).pathname.replace(/\/$/, "");

// Shown when the app is opened offline before it has ever been opened online
// with this worker installed.
const OFFLINE_NOTICE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Reflect — one connection needed</title>
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         background:#131316; color:#f4f4f5; font:16px/1.6 system-ui,-apple-system,Segoe UI,sans-serif; }
  main { max-width:30rem; padding:2rem; }
  h1 { font-size:1.25rem; margin:0 0 .75rem; }
  p { margin:0 0 .75rem; color:#a1a1aa; }
  strong { color:#f4f4f5; font-weight:600; }
</style></head>
<body><main>
  <h1>Reflect needs one visit while you are online</h1>
  <p>Your journal is stored on this device and has not been lost. Reflect simply has not
     saved a copy of the app itself yet.</p>
  <p>Open Reflect once with a connection, and from then on it will open here — offline,
     on a plane, or anywhere else.</p>
  <p><strong>Your reflections are untouched.</strong></p>
</main></body></html>`;

function isPublicFile(url) {
  // Compare against the scope-relative path so a prefix does not defeat it.
  const relative = url.pathname.startsWith(SCOPE_PATH) ? url.pathname.slice(SCOPE_PATH.length) : url.pathname;
  return PUBLIC_FILES.has(relative);
}

/**
 * Whether a response may be written to a cache at all.
 *
 * A server that marks a response `no-store` has said, explicitly, that it
 * must not be persisted. Honouring that is not optional: the whole point of
 * the allow-list above is that "cacheable" can never quietly widen, and this
 * is the server's own half of that promise.
 */
function isCacheable(response) {
  if (!response || !response.ok) return false;
  const cacheControl = response.headers.get("Cache-Control") || "";
  if (/(^|,)\s*no-store\s*(,|$)/i.test(cacheControl)) return false;
  return true;
}

/** Every /_next/static URL referenced by a document. */
function buildAssetUrls(html) {
  const urls = new Set();
  const pattern = /\/_next\/static\/[^\s"'()\\]+/g;
  let match;
  while ((match = pattern.exec(html)) !== null) urls.add(match[0]);
  return [...urls];
}

/**
 * Cache every /_next/static URL referenced by a document, so the app can boot
 * offline even if the user goes offline immediately after a first load.
 *
 * These go in the ASSET cache, which is where `handleBuildAsset` looks for
 * them. Writing them anywhere else is the difference between "the app opens
 * offline" and "the app opens offline as a blank page" — the document would
 * arrive, but none of its scripts would.
 */
async function cacheBuildAssets(response) {
  let html;
  try {
    html = await response.clone().text();
  } catch {
    return;
  }
  const cache = await caches.open(ASSET_CACHE);
  await Promise.all(
    buildAssetUrls(html).map(async (pathname) => {
      try {
        const url = scoped(pathname);
        // The URL contains a content hash, so a cached copy is always the
        // right copy for it. Re-fetching every chunk on every page load would
        // cost a full re-download of the app for nothing.
        if (await cache.match(url)) return;
        const asset = await fetch(url, { cache: "reload" });
        if (isCacheable(asset)) await cache.put(url, asset);
      } catch {
        // A missing asset is not a reason to fail the install.
      }
    }),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      try {
        const response = await fetch(APP_SHELL, { cache: "reload" });
        if (isCacheable(response)) {
          await cache.put(APP_SHELL, response.clone());
          await cacheBuildAssets(response);
        }
      } catch {
        // Installing while offline is fine; the shell is cached on the first
        // successful load instead.
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Drop caches from older versions of this worker so a deploy cannot
      // leave an old document behind.
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith("reflect-shell-") && name !== SHELL_CACHE && name !== ASSET_CACHE)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

/** The document: fresh if the network can provide it, the cached shell if not. */
async function handleNavigation(request) {
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      const cache = await caches.open(SHELL_CACHE);
      cache.put(APP_SHELL, response.clone()).catch(() => {});
      // Keep the offline asset set in step with the document being served.
      cacheBuildAssets(response).catch(() => {});
    }
    return response;
  } catch {
    const cached = await caches.match(APP_SHELL, { cacheName: SHELL_CACHE });
    if (cached) return cached;
    // Nothing has been cached yet — the app has not been opened while online
    // since this worker was installed. Say so plainly rather than showing a
    // browser error or, worse, a page that looks like the app but has no
    // journal behind it.
    return new Response(OFFLINE_NOTICE, {
      status: 503,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        // The notice is a constant string with no script and no external
        // resource. Lock it down so it cannot become an injection point.
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
}

/** Content-hashed build assets: the cached copy is always correct. */
async function handleBuildAsset(request) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheable(response)) {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

/** Small public files: serve the cached copy, refresh it in the background. */
async function handlePublicFile(request) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (isCacheable(response)) cache.put(request, response.clone()).catch(() => {});
      return response;
    })
    .catch(() => null);
  return cached ?? (await network) ?? Response.error();
}

self.addEventListener("fetch", (event) => {
  const request = event.request;

  // Only GET, and only same-origin. Everything else — including every
  // /api/ call, which carries the user's own words — goes straight to the
  // network and is never stored here.
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }
  if (isBuildAsset(url)) {
    event.respondWith(handleBuildAsset(request));
    return;
  }
  if (isPublicFile(url)) {
    event.respondWith(handlePublicFile(request));
    return;
  }
  // Anything else — /api/reflect, /api/provider-metrics, and any future
  // route — is deliberately left alone.
});
