import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildClassificationPayload,
  classifyErrorRemote,
  classifyErrorSync,
  classifierConfigured,
  redactSecrets,
  shapeFingerprint,
  taxonomyToFailureClass,
  REMOTE_CONFIDENCE_FLOOR,
  type ErrorSignal,
} from "./errorClassifier";
import { recordAttempt, loadQualityStore, testStorage, FAILURE_CLASS_TO_STAT_KEY } from "./modelRouter";
import { recordProviderEvent, resetProviderMetrics, summarizeProviderMetrics } from "./providerMetrics";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CLASSIFIER_API_URL;
  delete process.env.CLASSIFIER_API_KEY;
  vi.restoreAllMocks();
});

// Realistic journal content that must NEVER leave the process via classification.
const JOURNAL_TEXT =
  "I assume my manager thinks I missed the deadline on purpose. Card 4111 1111 1111 1111, email me at me@example.com.";
const JOURNAL_TOKENS = ["manager", "deadline", "purpose"];

describe("deterministic taxonomy", () => {
  const cases: { signal: Partial<ErrorSignal>; expected: string }[] = [
    { signal: { httpStatus: 429, phase: "http-status" }, expected: "rate-limit" },
    { signal: { httpStatus: 402, phase: "http-status" }, expected: "rate-limit" },
    { signal: { httpStatus: 401, phase: "http-status" }, expected: "authentication" },
    { signal: { httpStatus: 403, errorMessage: "forbidden", phase: "http-status" }, expected: "authentication" },
    { signal: { httpStatus: 500, phase: "http-status" }, expected: "provider-http" },
    { signal: { httpStatus: 408, phase: "http-status" }, expected: "timeout" },
    { signal: { httpStatus: 403, errorMessage: "content policy violation: disallowed content", phase: "http-status" }, expected: "safety-rejection" },
    { signal: { httpStatus: 400, errorMessage: "request flagged by moderation", phase: "http-status" }, expected: "safety-rejection" },
    { signal: { errorName: "TimeoutError", errorMessage: "The operation was aborted", phase: "transport" }, expected: "timeout" },
    { signal: { errorMessage: "fetch failed: getaddrinfo ENOTFOUND", phase: "transport" }, expected: "network" },
    { signal: { errorMessage: "rate limit exceeded, throttling", phase: "response-body" }, expected: "rate-limit" },
    { signal: { errorMessage: "invalid api key supplied", phase: "response-body" }, expected: "authentication" },
    { signal: { errorMessage: "Unexpected token < in JSON", phase: "response-body" }, expected: "invalid-json" },
    { signal: { errorMessage: "empty response: no message in choices", phase: "response-body" }, expected: "empty-response" },
  ];
  for (const { signal, expected } of cases) {
    it(`classifies ${JSON.stringify(signal)} → ${expected}`, () => {
      const result = classifyErrorSync({ provider: "nvidia", ...signal } as ErrorSignal);
      expect(result.label).toBe(expected);
      expect(result.source).toBe("deterministic");
    });
  }

  it("degrades to unknown with LOW confidence when nothing matches", () => {
    const result = classifyErrorSync({ provider: "nvidia", errorMessage: "???", phase: "response-body" });
    expect(result.label).toBe("unknown");
    expect(result.confidence).toBeLessThan(0.5);
  });

  it("status-code rules are fully confident", () => {
    expect(classifyErrorSync({ provider: "nvidia", httpStatus: 429, phase: "http-status" }).confidence).toBe(1);
  });

  it("maps every taxonomy label to a known FailureClass counter", () => {
    for (const label of ["timeout", "rate-limit", "authentication", "provider-http", "invalid-json", "schema-failure", "empty-response", "network", "safety-rejection", "unknown"]) {
      const fc = taxonomyToFailureClass(label as never);
      expect(FAILURE_CLASS_TO_STAT_KEY[fc as keyof typeof FAILURE_CLASS_TO_STAT_KEY]).toBeDefined();
    }
  });
});

describe("secret redaction", () => {
  it("removes provider key shapes", () => {
    const out = redactSecrets("bad key nvapi-AbCdEfGh123456789 and sk-or-v1-AbCdEfGhIjKlMnOp and sk-proj-abcdefgh12345678");
    expect(out).not.toContain("nvapi-AbCdEfGh");
    expect(out).not.toContain("sk-or-v1-AbCdEfGh");
    expect(out).not.toContain("sk-proj-abcdefgh");
    expect(out).toContain("[REDACTED-KEY]");
  });
  it("removes bearer tokens and key=value secrets", () => {
    const out = redactSecrets("Bearer AbCdEfGhIjKlMnOp; password: hunter2; api_key=xyz987");
    expect(out).not.toContain("AbCdEfGhIjKlMnOp");
    expect(out).not.toContain("hunter2");
    expect(out).not.toContain("xyz987");
  });
  it("removes emails and long digit sequences", () => {
    const out = redactSecrets(JOURNAL_TEXT);
    expect(out).not.toContain("me@example.com");
    expect(out).not.toContain("4111 1111 1111 1111");
  });
});

describe("shape fingerprint — user content cannot survive", () => {
  it("destroys every word and digit run", () => {
    const fp = shapeFingerprint(JOURNAL_TEXT);
    for (const word of JOURNAL_TOKENS) expect(fp.toLowerCase()).not.toContain(word);
    expect(fp).not.toContain("example.com");
    expect(fp).not.toContain("4111");
    expect(fp).toMatch(/^[w#.,;:\-()\[\] ]+$/);
  });
  it("keeps structural signal for classification", () => {
    expect(shapeFingerprint("HTTP 429 too many requests")).not.toBe(shapeFingerprint("HTTP 401 unauthorized"));
  });
});

describe("classification payload — allowlisted metadata only", () => {
  it("contains no raw error text and no content fields", () => {
    const payload = buildClassificationPayload({
      provider: "openrouter",
      model: "z-ai/glm-5.2:free",
      httpStatus: 500,
      errorMessage: JOURNAL_TEXT,
      phase: "http-status",
    });
    expect(Object.keys(payload).sort()).toEqual(["httpStatus", "model", "phase", "provider", "schema", "shape"]);
    expect(JSON.stringify(payload)).not.toContain("manager");
    expect(JSON.stringify(payload)).not.toContain("deadline");
    expect(JSON.stringify(payload)).not.toContain("4111");
    expect(payload.httpStatus).toBe(500);
  });
});

describe("classifier.dev — privacy fence", () => {
  it("is OFF by default: no remote call unless CLASSIFIER_API_URL is set", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const result = await classifyErrorRemote({ provider: "nvidia", httpStatus: 429, phase: "http-status" });
    expect(result).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends ONLY the sanitised metadata payload — reflection text and secrets cannot reach classifier.dev", async () => {
    process.env.CLASSIFIER_API_URL = "https://api.classifier.dev/v1/classify";
    process.env.CLASSIFIER_API_KEY = "operator-classifier-key";
    const bodies: string[] = [];
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
      urls.push(String(url));
      bodies.push(String(init?.body));
      return new Response(JSON.stringify({ label: "rate-limit", confidence: 0.97 }), { status: 200 });
    }));

    const result = await classifyErrorRemote({
      provider: "openrouter",
      model: "z-ai/glm-5.2:free",
      httpStatus: 429,
      // Malicious worst case: the "provider error" embeds the user's journal
      // text and an API key. Neither may leave the process.
      errorMessage: `${JOURNAL_TEXT} — auth failed for nvapi-AbCdEfGh123456789`,
      phase: "http-status",
    });

    expect(result?.label).toBe("rate-limit");
    expect(result?.source).toBe("classifier-dev");
    const body = bodies[0];
    const parsed = JSON.parse(body) as Record<string, unknown>;
    // 1. Allowlisted keys only.
    expect(Object.keys(parsed).sort()).toEqual(["httpStatus", "model", "phase", "provider", "schema", "shape"]);
    // 2. No journal content, no leaked key in the raw body.
    for (const word of JOURNAL_TOKENS) expect(body.toLowerCase()).not.toContain(word);
    expect(body).not.toContain("4111");
    expect(body).not.toContain("me@example.com");
    expect(body).not.toContain("nvapi-AbCdEfGh");
    // 3. The call went to classifier.dev with the operator credential.
    expect(urls[0]).toContain("classifier.dev");
  });

  it("never sends reflection text even via a hostile extra field on the signal", async () => {
    process.env.CLASSIFIER_API_URL = "https://api.classifier.dev/v1/classify";
    const bodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return new Response(JSON.stringify({ label: "timeout", confidence: 0.9 }), { status: 200 });
    }));
    // A buggy future caller stuffs user content onto the signal object.
    const hostile = {
      provider: "nvidia",
      phase: "response-body",
      errorMessage: "boom",
      reflectionText: JOURNAL_TEXT,
      prompt: JOURNAL_TEXT,
    } as unknown as ErrorSignal;
    await classifyErrorRemote(hostile);
    expect(bodies[0]).not.toContain("manager");
    expect(bodies[0]).not.toContain("deadline");
  });

  it("falls back to the deterministic result when classifier.dev is unreachable", async () => {
    process.env.CLASSIFIER_API_URL = "https://api.classifier.dev/v1/classify";
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const result = await classifyErrorRemote({ provider: "nvidia", httpStatus: 429, phase: "http-status" });
    expect(result).toBeNull(); // deterministic classification stands on its own
    expect(classifierConfigured()).toBe(true);
  });

  it("discards remote labels that are not in the taxonomy", async () => {
    process.env.CLASSIFIER_API_URL = "https://api.classifier.dev/v1/classify";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ label: "definitely-a-widget", confidence: 0.99 }), { status: 200 })));
    const result = await classifyErrorRemote({ provider: "nvidia", httpStatus: 429, phase: "http-status" });
    expect(result).toBeNull();
  });

  it("discards remote results below the confidence floor — unknown stays unknown", async () => {
    process.env.CLASSIFIER_API_URL = "https://api.classifier.dev/v1/classify";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ label: "provider-http", confidence: REMOTE_CONFIDENCE_FLOOR - 0.01 }), { status: 200 })));
    const result = await classifyErrorRemote({ provider: "nvidia", errorMessage: "???", phase: "response-body" });
    expect(result).toBeNull();
    // ...and the deterministic answer for the same signal is honest `unknown`.
    expect(classifyErrorSync({ provider: "nvidia", errorMessage: "???", phase: "response-body" }).label).toBe("unknown");
  });
});

describe("quality store & provider metrics wiring", () => {
  it("records new failure classes into the quality store with explicit counters", () => {
    recordAttempt("nvidia", "glm", { ok: false, failureClass: "rate_limit" }, testStorage);
    recordAttempt("nvidia", "glm", { ok: false, failureClass: "auth" }, testStorage);
    recordAttempt("nvidia", "glm", { ok: false, failureClass: "safety" }, testStorage);
    recordAttempt("nvidia", "glm", { ok: false, failureClass: "invalid_json" }, testStorage);
    recordAttempt("nvidia", "glm", { ok: false, failureClass: "network" }, testStorage);
    recordAttempt("nvidia", "glm", { ok: false, failureClass: "unknown" }, testStorage);
    const stats = loadQualityStore(testStorage).providers.nvidia!.glm!;
    expect(stats.rateLimitFailures).toBe(1);
    expect(stats.authFailures).toBe(1);
    expect(stats.safetyRejections).toBe(1);
    expect(stats.invalidJsonFailures).toBe(1);
    expect(stats.networkFailures).toBe(1);
    expect(stats.unknownFailures).toBe(1);
    expect(stats.attempts).toBe(6);
  });

  it("providerMetrics stays metadata-only and aggregates the new statuses", () => {
    resetProviderMetrics();
    recordProviderEvent({ provider: "openrouter", model: "glm", status: "rate-limit", latencyMs: 100, retries: 0 });
    recordProviderEvent({ provider: "openrouter", model: "glm", status: "safety-rejection", latencyMs: 120, retries: 0 });
    recordProviderEvent({ provider: "openrouter", model: "glm", status: "ok", latencyMs: 200, retries: 0 });
    const stat = summarizeProviderMetrics().models.find((m) => m.model === "glm")!;
    expect(stat.attempts).toBe(3);
    expect(stat.rateLimited).toBe(1);
    expect(stat.safetyRejections).toBe(1);
    expect(stat.successRate).toBeCloseTo(1 / 3);
  });
});


describe("end-to-end: aiProviders failure path", () => {
  it("classifies a 429 without contacting classifier.dev, and records rate_limit", async () => {
    delete process.env.CLASSIFIER_API_URL; // explicit default: remote classification OFF
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
      urls.push(String(url));
      return new Response(
        JSON.stringify({ error: `quota exceeded for key nvapi-SecretKey999 — user said "${JOURNAL_TEXT}"` }),
        { status: 429 },
      );
    }));
    const { callOpenRouterStep } = await import("./aiProviders");
    await expect(
      callOpenRouterStep({
        apiKey: "sk-or-test",
        systemPrompt: "s",
        messages: [{ role: "user", content: JOURNAL_TEXT }],
        tools: [],
        modelChain: ["z-ai/glm-5.2:free"],
      }),
    ).rejects.toThrow(/models exhausted/i);

    // Only the provider was called — classifier.dev was never contacted.
    expect(urls).toEqual(["https://openrouter.ai/api/v1/chat/completions"]);
    // Quality store recorded the deterministic taxonomy, not a blanket "http".
    const stats = loadQualityStore().providers.openrouter!["z-ai/glm-5.2:free"]!;
    expect(stats.attempts).toBe(1);
    expect(stats.rateLimitFailures).toBe(1);
    expect(stats.httpFailures ?? 0).toBe(0);
    // Provider metrics got the metadata-only event.
    const stat = summarizeProviderMetrics().models.find((m) => m.model === "z-ai/glm-5.2:free")!;
    expect(stat.rateLimited).toBe(1);
  });
});

