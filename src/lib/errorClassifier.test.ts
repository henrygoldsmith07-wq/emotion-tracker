import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyErrorSync,
  redactSecrets,
  taxonomyToFailureClass,
  TAXONOMY,
  type ErrorTaxonomy,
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

describe("deterministic taxonomy", () => {
  const cases: { signal: Partial<ErrorSignal>; expected: ErrorTaxonomy }[] = [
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

  it("every taxonomy label maps to a known FailureClass counter", () => {
    for (const label of TAXONOMY) {
      const fc = taxonomyToFailureClass(label);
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

describe("local-only: no remote classifier path exists", () => {
  it("does not export or invoke classifier.dev helpers", async () => {
    const mod = await import("./errorClassifier");
    // Nothing remote: no config check, no payload builder, no remote call fn.
    expect(mod).not.toHaveProperty("classifierConfigured");
    expect(mod).not.toHaveProperty("buildClassificationPayload");
    expect(mod).not.toHaveProperty("classifyErrorRemote");
    expect(mod).not.toHaveProperty("REMOTE_CONFIDENCE_FLOOR");
    expect(mod).not.toHaveProperty("shapeFingerprint");
    expect(mod).not.toHaveProperty("ClassificationPayload");
  });

  it("never contacts classifier.dev, even if a hostile env var is set", async () => {
    process.env.CLASSIFIER_API_URL = "https://api.classifier.dev/v1/classify";
    process.env.CLASSIFIER_API_KEY = "operator-classifier-key";
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    // Classification is synchronous and local by design.
    const result = classifyErrorSync({ provider: "nvidia", httpStatus: 429, phase: "http-status" });
    expect(result.label).toBe("rate-limit");
    expect(result.source).toBe("deterministic");
    expect(fetchSpy).not.toHaveBeenCalled();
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

describe("end-to-end: aiProviders failure path is local-only", () => {
  it("classifies a 429 without contacting classifier.dev, and records rate_limit", async () => {
    delete process.env.CLASSIFIER_API_URL;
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

    // Only the provider endpoint was called — classifier.dev was never contacted.
    expect(urls).toEqual(["https://openrouter.ai/api/v1/chat/completions"]);
    expect(urls).not.toContain(expect.stringContaining("classifier.dev"));
    const stats = loadQualityStore().providers.openrouter!["z-ai/glm-5.2:free"]!;
    expect(stats.attempts).toBe(1);
    expect(stats.rateLimitFailures).toBe(1);
    expect(stats.httpFailures ?? 0).toBe(0);
    const stat = summarizeProviderMetrics().models.find((m) => m.model === "z-ai/glm-5.2:free")!;
    expect(stat.rateLimited).toBe(1);
  });
});
