import { test, expect } from "@playwright/test";

// Reflect promises that your journal lives on your device. These tests cover
// the other half of that promise: that the app itself is reachable when the
// network is not, that a browser can offer to install it, and that the
// offline shell never keeps a copy of anything the user wrote.
//
// The service worker is only registered in production builds, which is what
// the Playwright web server runs.

test.describe("installable and offline", () => {
  test("serves a web app manifest describing a standalone app", async ({ page }) => {
    const response = await page.request.get("/manifest.webmanifest");
    expect(response.status()).toBe(200);
    // Chrome refuses to offer an install if the manifest is not served as
    // JSON, so this is part of being installable, not a detail.
    expect(response.headers()["content-type"]).toContain("application/manifest+json");
    const manifest = await response.json();
    expect(manifest.display).toBe("standalone");
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.icons.length).toBeGreaterThan(0);

    // The document has to link it, or the browser is never told to offer the
    // install in the first place.
    await page.goto("/");
    const href = await page.getAttribute("link[rel=manifest]", "href");
    expect(href).toContain("manifest.webmanifest");
  });

  test("serves the worker with a scope header that lets it control the app", async ({ page }) => {
    const response = await page.request.get("/sw.js");
    expect(response.status()).toBe(200);
    expect(response.headers()["service-worker-allowed"]).toBe("/");
  });

  test("every icon the manifest names is actually served", async ({ page }) => {
    const manifest = await (await page.request.get("/manifest.webmanifest")).json();
    for (const icon of manifest.icons) {
      const response = await page.request.get(icon.src);
      expect(response.status(), `${icon.src} should be served`).toBe(200);
    }
  });

  test("registers a service worker", async ({ page }) => {
    await page.goto("/");
    const scope = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return null;
      const registration = await navigator.serviceWorker.ready;
      return registration.scope;
    });
    expect(scope).toContain("/");
  });

  test("opens with no network and still reaches the journal", async ({ page, context }) => {
    await page.goto("/");
    // Wait for the worker to be active and to have cached the shell.
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    // Reload so this page load is controlled by the worker.
    await page.reload();
    await expect(page.getByRole("heading", { name: "What happened?" })).toBeVisible();

    // The network is now genuinely gone: the reload below cannot reach the
    // server, so the app can only open if the worker served it.
    await context.setOffline(true);
    await page.reload();
    // The app is usable with the network gone: the journal is on this device.
    await expect(page.getByRole("heading", { name: "What happened?" })).toBeVisible();
    await context.setOffline(false);
  });

  test("says so when the connection drops, so the journal is not feared lost", async ({ page, context }) => {
    await page.goto("/");
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);

    await context.setOffline(true);
    // The browser reports the drop and `navigator.onLine` goes false.
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await expect(page.getByTestId("offline-banner")).toContainText("Your journal is still here");
    await context.setOffline(false);
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);
  });

  test("the offline cache never holds guided-AI traffic", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload();

    const cachedUrls = await page.evaluate(async () => {
      const names = await caches.keys();
      const urls: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) urls.push(request.url);
      }
      return urls;
    });

    // The shell is cached. Nothing that carries the user's own words is.
    expect(cachedUrls.length).toBeGreaterThan(0);
    expect(cachedUrls.filter((url) => url.includes("/api/"))).toEqual([]);
  });

  test("the cache holds the app's scripts, not only its document", async ({ page }) => {
    // Without this, "the app opened offline" can pass for the wrong reason:
    // the browser's own HTTP cache can supply the scripts even when the
    // service worker has cached nothing but the HTML. The offline shell has
    // to hold the hashed assets itself.
    await page.goto("/");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload();

    const cachedUrls = await page.evaluate(async () => {
      const names = await caches.keys();
      const urls: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) urls.push(request.url);
      }
      return urls;
    });

    const scripts = cachedUrls.filter((url) => url.includes("/_next/static/"));
    expect(scripts.length).toBeGreaterThan(0);
    // And the document itself, so there is something to serve.
    expect(cachedUrls.some((url) => new URL(url).pathname === "/")).toBe(true);
  });
});
