import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  detectInstallability,
  isIosDevice,
  isStandalone,
  IOS_INSTALL_STEPS,
} from "./installPrompt";

// The offline shell is the one piece of Reflect that runs outside the app's
// own code, on the app's own origin, with access to a cache that outlives a
// session. It is also the one piece that could quietly start keeping copies
// of things the user wrote.
//
// So these tests do not check the worker's source text — they RUN it, in a
// sandbox with a fake Cache Storage and a fake network, and assert what it
// actually intercepts and what it actually stores.

const repoRoot = path.resolve(__dirname, "..", "..");
const swSource = readFileSync(path.join(repoRoot, "public", "sw.js"), "utf8");

const ORIGIN = "https://reflect.test";

interface FakeRequest {
  method: string;
  url: string;
  mode?: string;
}

interface LoadedWorker {
  dispatch: (type: string, event: unknown) => void;
  /** Every URL the worker asked the network for. */
  networkCalls: string[];
  /** Every (cacheName, url) the worker wrote. */
  stored: string[];
  /** The caches the worker holds, so a test can seed or inspect them. */
  caches: FakeCacheStorage;
}

class FakeCache {
  readonly store = new Map<string, Response>();
  constructor(readonly name: string, private readonly onPut: (name: string, url: string) => void) {}
  private key(request: unknown): string {
    if (typeof request === "string") return request;
    return (request as FakeRequest).url;
  }
  async put(request: unknown, response: Response): Promise<void> {
    this.store.set(this.key(request), response);
    this.onPut(this.name, this.key(request));
  }
  async match(request: unknown): Promise<Response | undefined> {
    return this.store.get(this.key(request));
  }
  async addAll(): Promise<void> {}
}

class FakeCacheStorage {
  private readonly caches = new Map<string, FakeCache>();
  readonly written: string[] = [];
  async open(name: string): Promise<FakeCache> {
    let cache = this.caches.get(name);
    if (!cache) {
      cache = new FakeCache(name, (cacheName, url) => this.written.push(`${cacheName} ${url}`));
      this.caches.set(name, cache);
    }
    return cache;
  }
  async match(request: unknown, options?: { cacheName?: string }): Promise<Response | undefined> {
    if (options?.cacheName) return (await this.open(options.cacheName)).match(request);
    for (const cache of this.caches.values()) {
      const hit = await cache.match(request);
      if (hit) return hit;
    }
    return undefined;
  }
  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }
  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }
}

interface LoadedOptions {
  /** Resolves the network. Throw to simulate being offline. */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  scope?: string;
}

function loadWorker(options: LoadedOptions = {}): LoadedWorker {
  const listeners = new Map<string, (event: unknown) => void>();
  const networkCalls: string[] = [];
  const caches = new FakeCacheStorage();

  const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    networkCalls.push(url);
    if (options.fetch) return options.fetch(url, init);
    return new Response("network", { status: 200 });
  };

  const scope = options.scope ?? `${ORIGIN}/`;
  const self = {
    registration: { scope },
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener(type: string, handler: (event: unknown) => void) {
      listeners.set(type, handler);
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };

  const context = vm.createContext({
    self,
    caches,
    fetch: fakeFetch,
    Response,
    Request,
    Headers,
    URL,
    URLSearchParams,
    Promise,
    console,
    setTimeout,
    clearTimeout,
    TextEncoder,
    TextDecoder,
  });
  vm.runInContext(swSource, context, { filename: "sw.js" });

  return {
    dispatch: (type, event) => listeners.get(type)?.(event),
    networkCalls,
    stored: caches.written,
    caches,
  };
}

/**
 * A fetch event, plus a way to await whatever the worker responded with.
 * `responded` records whether the worker claimed the request at all — that
 * distinction is the whole point of several of these tests.
 */
function makeFetchEvent(request: FakeRequest) {
  let value: Response | Promise<Response> | undefined;
  const event = {
    request,
    responded: false,
    respondWith(response: Response | Promise<Response>) {
      event.responded = true;
      value = response;
    },
  };
  const result = async (): Promise<Response> => {
    if (value === undefined) throw new Error("the worker did not respond to the request");
    return await value;
  };
  return { event, result };
}

describe("the offline shell never stores the user's words", () => {
  it("does not intercept the guided-AI endpoint at all", async () => {
    const worker = loadWorker();
    const { event } = makeFetchEvent({ method: "POST", url: `${ORIGIN}/api/reflect` });
    worker.dispatch("fetch", event);
    // Not intercepted means not cached: the request goes to the network
    // exactly as if no worker existed.
    expect(event.responded).toBe(false);
    expect(worker.stored).toEqual([]);
  });

  it("does not intercept a GET of an API route either", async () => {
    const worker = loadWorker();
    const { event } = makeFetchEvent({ method: "GET", url: `${ORIGIN}/api/provider-metrics` });
    worker.dispatch("fetch", event);
    expect(event.responded).toBe(false);
    expect(worker.stored).toEqual([]);
  });

  it("does not intercept cross-origin requests", async () => {
    const worker = loadWorker();
    const { event } = makeFetchEvent({ method: "GET", url: "https://huggingface.co/model.json" });
    worker.dispatch("fetch", event);
    expect(event.responded).toBe(false);
  });

  it("does not intercept a non-GET request for the app shell", async () => {
    const worker = loadWorker();
    const { event } = makeFetchEvent({ method: "POST", url: `${ORIGIN}/` });
    worker.dispatch("fetch", event);
    expect(event.responded).toBe(false);
  });
});

describe("the offline shell serves the app, not stale surprises", () => {
  it("prefers the network for the document, so a deploy is never missed", async () => {
    const worker = loadWorker({
      fetch: async () => new Response("fresh build", { status: 200 }),
    });
    const { event, result } = makeFetchEvent({ method: "GET", url: `${ORIGIN}/`, mode: "navigate" });
    worker.dispatch("fetch", event);
    expect(event.responded).toBe(true);
    const response = await result();
    expect(await response.text()).toBe("fresh build");
  });

  it("falls back to the cached shell when the network is gone", async () => {
    const worker = loadWorker({
      fetch: async (url) => {
        if (url === `${ORIGIN}/`) return new Response("fresh build", { status: 200 });
        throw new Error("offline");
      },
    });
    // First, online: the shell is cached.
    const online = makeFetchEvent({ method: "GET", url: `${ORIGIN}/`, mode: "navigate" });
    worker.dispatch("fetch", online.event);
    await online.result();

    // Then, offline: the cached shell is served.
    const offlineWorker = loadWorker({
      fetch: async () => { throw new Error("offline"); },
    });
    const shell = await offlineWorker.caches.open("reflect-shell-v1:shell");
    await shell.put(`${ORIGIN}/`, new Response("cached build", { status: 200 }));

    const offline = makeFetchEvent({ method: "GET", url: `${ORIGIN}/`, mode: "navigate" });
    offlineWorker.dispatch("fetch", offline.event);
    const response = await offline.result();
    expect(await response.text()).toBe("cached build");
  });

  it("says plainly when there is nothing cached yet, rather than failing blankly", async () => {
    const worker = loadWorker({ fetch: async () => { throw new Error("offline"); } });
    const { event, result } = makeFetchEvent({ method: "GET", url: `${ORIGIN}/`, mode: "navigate" });
    worker.dispatch("fetch", event);
    const response = await result();
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toContain("one visit while you are online");
    // It must not pretend the journal is gone.
    expect(body).toContain("Your reflections are untouched");
  });

  it("serves hashed build assets from cache without asking the network again", async () => {
    const worker = loadWorker({
      fetch: async (url) => new Response(`body of ${url}`, { status: 200 }),
    });
    const asset = `${ORIGIN}/_next/static/chunks/main-abc123.js`;

    const first = makeFetchEvent({ method: "GET", url: asset });
    worker.dispatch("fetch", first.event);
    const firstResponse = await first.result();
    expect(await firstResponse.text()).toContain("body of");

    const callsAfterFirst = worker.networkCalls.length;
    const second = makeFetchEvent({ method: "GET", url: asset });
    worker.dispatch("fetch", second.event);
    const secondResponse = await second.result();
    expect(await secondResponse.text()).toContain("body of");
    // The point of a content-hashed URL: the second read is free.
    expect(worker.networkCalls.length).toBe(callsAfterFirst);
  });

  it("scopes itself to the app root when the app is served under a prefix", async () => {
    const worker = loadWorker({ scope: `${ORIGIN}/base/` });
    const { event, result } = makeFetchEvent({ method: "GET", url: `${ORIGIN}/base/logo.svg` });
    worker.dispatch("fetch", event);
    expect(event.responded).toBe(true);
    await result();
    expect(worker.stored.some((entry) => entry.includes("/base/logo.svg"))).toBe(true);
  });

  it("caches prefixed build-asset URLs once, not with a doubled prefix", async () => {
    // Next.js emits "/base/_next/static/..." when APP_BASE_PATH is set.
    // Resolving that against the scope used to produce
    // "/base/base/_next/static/...", so the scripts were written under a URL
    // no request ever uses and the offline shell opened as a blank page.
    const PREFIXED_HTML = `<!doctype html><html><body><script src="/base/_next/static/chunks/main-abc123.js"></script></body></html>`;
    const worker = loadWorker({
      scope: `${ORIGIN}/base/`,
      fetch: async (url) => {
        if (url === `${ORIGIN}/base/`) return new Response(PREFIXED_HTML, { status: 200 });
        return new Response(`body of ${url}`, { status: 200 });
      },
    });
    const handled = { waited: null as Promise<unknown> | null };
    worker.dispatch("install", {
      waitUntil: (promise: Promise<unknown>) => { handled.waited = promise; },
    });
    if (handled.waited) await handled.waited;

    expect(worker.networkCalls).toContain(`${ORIGIN}/base/_next/static/chunks/main-abc123.js`);
    expect(worker.networkCalls).not.toContain(`${ORIGIN}/base/base/_next/static/chunks/main-abc123.js`);
    expect(worker.stored.join(" | ")).toContain(`${ORIGIN}/base/_next/static/chunks/main-abc123.js`);
  });

  it("does not store a response the server marked no-store", async () => {
    const worker = loadWorker({
      fetch: async () =>
        new Response("secret", {
          status: 200,
          headers: { "Cache-Control": "no-store" },
        }),
    });
    const { event, result } = makeFetchEvent({ method: "GET", url: `${ORIGIN}/logo.svg` });
    worker.dispatch("fetch", event);
    const response = await result();
    // The user still gets the response — it is simply never written down.
    expect(await response.text()).toBe("secret");
    expect(worker.stored).toEqual([]);
  });

  it("does not store a document the server marked no-store", async () => {
    const worker = loadWorker({
      fetch: async () =>
        new Response("<html></html>", {
          status: 200,
          headers: { "Cache-Control": "no-store" },
        }),
    });
    const { event, result } = makeFetchEvent({ method: "GET", url: `${ORIGIN}/`, mode: "navigate" });
    worker.dispatch("fetch", event);
    await result();
    expect(worker.stored).toEqual([]);
  });
});

describe("the app actually boots with no network at all", () => {
  // The scenario that matters: the user opened Reflect once, then got on a
  // plane. The document and every script it needs must come out of the cache
  // with the network genuinely gone.
  //
  // This is deliberately stricter than an end-to-end browser check. A browser
  // still has its HTTP cache, so a page can appear to "work offline" while the
  // service worker has in fact cached nothing — the app boots from the HTTP
  // cache and the offline shell is silently broken. Here there is no HTTP
  // cache: the only thing that can answer is the worker's own Cache Storage.

  const SHELL_HTML = `<!doctype html><html><body><script src="/_next/static/chunks/main-abc123.js"></script></body></html>`;

  function loadOfflineCapableWorker() {
    const worker = loadWorker({
      fetch: async (url) => {
        if (url === `${ORIGIN}/`) return new Response(SHELL_HTML, { status: 200 });
        return new Response(`body of ${url}`, { status: 200 });
      },
    });
    return worker;
  }

  async function install(worker: LoadedWorker) {
    const handled = { waited: null as Promise<unknown> | null };
    worker.dispatch("install", {
      waitUntil: (promise: Promise<unknown>) => { handled.waited = promise; },
    });
    if (handled.waited) await handled.waited;
  }

  it("caches the document AND the scripts it references, at install time", async () => {
    const worker = loadOfflineCapableWorker();
    await install(worker);
    const cached = worker.stored.join(" | ");
    expect(cached).toContain(`${ORIGIN}/`);
    // The scripts are the difference between an app and a blank page.
    expect(cached).toContain("/_next/static/chunks/main-abc123.js");
  });

  it("serves the document and its script from cache when the network is gone", async () => {
    const worker = loadOfflineCapableWorker();
    await install(worker);

    // The network dies.
    const offline = loadWorker({ fetch: async () => { throw new Error("offline"); } });
    // Move the caches the install produced into the offline worker, so this
    // is the same worker's storage with the network cut.
    for (const entry of worker.stored) {
      const [cacheName, ...rest] = entry.split(" ");
      const url = rest.join(" ");
      const cache = await offline.caches.open(cacheName);
      await cache.put(url, new Response(`cached ${url}`, { status: 200 }));
    }

    const document = makeFetchEvent({ method: "GET", url: `${ORIGIN}/`, mode: "navigate" });
    offline.dispatch("fetch", document.event);
    const documentResponse = await document.result();
    expect(documentResponse.status).toBe(200);

    const script = makeFetchEvent({ method: "GET", url: `${ORIGIN}/_next/static/chunks/main-abc123.js` });
    offline.dispatch("fetch", script.event);
    const scriptResponse = await script.result();
    expect(scriptResponse.status).toBe(200);
    expect(await scriptResponse.text()).toContain("cached");
  });

  it("puts the scripts in the cache the fetch handler actually reads from", async () => {
    // The bug this pins: the install step wrote build assets into one cache
    // while the fetch handler looked in another. The document was cached, the
    // scripts were not, and the app opened offline as a blank page.
    const worker = loadOfflineCapableWorker();
    await install(worker);
    const assetWrites = worker.stored.filter((entry) => entry.includes("/_next/static/"));
    expect(assetWrites.length).toBeGreaterThan(0);
    for (const write of assetWrites) {
      const cacheName = write.split(" ")[0];
      // handleBuildAsset opens the asset cache; nothing else will ever be
      // read from there.
      expect(cacheName).toBe("reflect-shell-v1:assets");
    }
  });

  it("does not re-download a script it already has", async () => {
    // The URLs are content-hashed, so a cached asset is always the right
    // one. Re-fetching every chunk on every page load would cost a full
    // re-download of the app on every visit.
    const worker = loadOfflineCapableWorker();
    await install(worker);
    const callsAfterInstall = worker.networkCalls.length;

    const second = loadWorker({
      fetch: async (url) => {
        if (url === `${ORIGIN}/`) return new Response(SHELL_HTML, { status: 200 });
        return new Response(`body of ${url}`, { status: 200 });
      },
    });
    // Carry the install's caches into this worker.
    for (const entry of worker.stored) {
      const [cacheName, ...rest] = entry.split(" ");
      const cache = await second.caches.open(cacheName);
      await cache.put(rest.join(" "), new Response("cached", { status: 200 }));
    }

    const navigation = makeFetchEvent({ method: "GET", url: `${ORIGIN}/`, mode: "navigate" });
    second.dispatch("fetch", navigation.event);
    await navigation.result();
    // One network call for the document; the hashed script was not fetched
    // again.
    expect(second.networkCalls.length).toBe(1);
    expect(callsAfterInstall).toBeGreaterThan(0);
  });
});

describe("the app manifest describes an installable app", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(repoRoot, "public", "manifest.webmanifest"), "utf8"),
  ) as {
    name: string;
    short_name: string;
    start_url: string;
    scope: string;
    display: string;
    theme_color: string;
    background_color: string;
    icons: { src: string; sizes: string; type: string; purpose?: string }[];
  };

  it("is a standalone app with the sizes browsers require", () => {
    expect(manifest.display).toBe("standalone");
    expect(manifest.name.length).toBeGreaterThan(0);
    expect(manifest.short_name.length).toBeGreaterThan(0);
    // The manifest's own background must match the app's chrome, or the
    // install flash shows a white screen before the dark UI appears.
    expect(manifest.background_color).toBe("#131316");
    expect(manifest.theme_color).toBe("#131316");
  });

  it("offers a 192 and a 512 icon, plus a maskable one for Android", () => {
    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
  });

  it("points at icons that actually exist", () => {
    for (const icon of manifest.icons) {
      const file = path.join(repoRoot, "public", icon.src.replace(/^\//, ""));
      expect(() => readFileSync(file)).not.toThrow();
    }
  });
});

describe("installability is detected honestly", () => {
  it("offers the one-click install when the browser offers one", () => {
    expect(detectInstallability({ standalone: false, ios: false, hasPrompt: true })).toBe("installable");
  });

  it("explains the manual steps on iOS, where no event fires", () => {
    expect(detectInstallability({ standalone: false, ios: true, hasPrompt: false })).toBe("ios-manual");
    expect(IOS_INSTALL_STEPS.length).toBeGreaterThan(0);
    expect(IOS_INSTALL_STEPS.join(" ")).toContain("Add to Home Screen");
  });

  it("offers nothing once the app is already installed", () => {
    expect(detectInstallability({ standalone: true, ios: false, hasPrompt: true })).toBe("installed");
  });

  it("offers nothing on a browser that cannot install", () => {
    expect(detectInstallability({ standalone: false, ios: false, hasPrompt: false })).toBe("unavailable");
  });

  it("recognises iOS, including an iPad that claims to be a Mac", () => {
    expect(isIosDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)")).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)")).toBe(true);
    // iPadOS 13+ reports a desktop user agent; touch points give it away.
    expect(isIosDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5)).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0)).toBe(false);
    expect(isIosDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(false);
  });

  it("recognises an installed app window", () => {
    expect(isStandalone({ matchMedia: () => ({ matches: true }) })).toBe(true);
    expect(isStandalone({ matchMedia: () => ({ matches: false }), navigator: { standalone: true } })).toBe(true);
    expect(isStandalone({ matchMedia: () => ({ matches: false }) })).toBe(false);
    expect(isStandalone(null)).toBe(false);
  });
});
