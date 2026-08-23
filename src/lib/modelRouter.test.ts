import { afterEach, describe, expect, it, vi } from "vitest";
import {
  compositeScore,
  dimensionsFor,
  emptyStats,
  MODEL_PRIORS,
  QUALITY_FLOOR,
  rankModels,
  recordAttempt,
  selectChain,
  testStorage,
} from "./modelRouter";
import { callOpenRouterStep, OPENROUTER_FALLBACK_MODELS, resolveOpenRouterChain } from "./aiProviders";

describe("dimension scoring", () => {
  it("uses documented priors for an unsampled model", () => {
    const dims = dimensionsFor("z-ai/glm-5.2:free", emptyStats());
    expect(dims.groundingAccuracy).toBe(0.9);
    expect(dims.structuredOutputReliability).toBe(0.85);
    // Availability/latency have no prior observation yet.
    expect(dims.availability).toBe(0.5);
  });

  it("prefers live observation over priors once samples exist", () => {
    const stats = { ...emptyStats(), attempts: 4, successes: 1, structuredOk: 1, consecutiveFailures: 0 };
    const dims = dimensionsFor("z-ai/glm-5.2:free", stats);
    // Observed availability (1/4) replaces the 0.5 prior; no failure decay yet.
    expect(dims.availability).toBeCloseTo(0.25, 3);
  });

  it("weights all six dimensions into a bounded composite", () => {
    const dims = {
      groundingAccuracy: 0.9,
      calibration: 0.8,
      structuredOutputReliability: 0.85,
      correctionCompliance: 0.8,
      latency: 0.7,
      availability: 0.95,
    };
    const expected =
      0.9 * 0.25 + 0.8 * 0.15 + 0.85 * 0.25 + 0.8 * 0.15 + 0.7 * 0.1 + 0.95 * 0.1;
    expect(compositeScore(dims)).toBeCloseTo(expected, 3);
  });

  it("derives latency dimension from median samples", () => {
    const stats = { ...emptyStats(), latenciesMs: [1000, 2000, 9000] };
    // Median 2000ms → 1 − 2000/15000 ≈ 0.867
    expect(dimensionsFor("anything", stats).latency).toBeCloseTo(0.867, 2);
  });
});

describe("quality floor", () => {
  const statsFor = (model: string) => {
    if (model.includes("nano-9b")) return { ...emptyStats(), attempts: 10, successes: 10 };
    return emptyStats();
  };

  it("blocks a healthy tiny model from nuanced work even when it ranks first", () => {
    const chain = ["nvidia/nemotron-nano-9b-v2:free", "z-ai/glm-5.2:free"];
    const ranked = rankModels(chain, statsFor, "nuanced");
    expect(ranked.map((r) => r.model)).toEqual(["z-ai/glm-5.2:free"]);
  });

  it("allows the same tiny model for simple tasks", () => {
    const chain = ["nvidia/nemotron-nano-9b-v2:free"];
    expect(rankModels(chain, statsFor, "simple")).toHaveLength(1);
    expect(QUALITY_FLOOR.simple).toBeLessThan(QUALITY_FLOOR.nuanced);
  });

  it("selectChain reports what it blocked and why", () => {
    const { chain, blocked } = selectChain(
      "openrouter",
      ["nvidia/nemotron-nano-9b-v2:free", "z-ai/glm-5.2:free"],
      "nuanced",
      testStorage,
    );
    expect(chain).toEqual(["z-ai/glm-5.2:free"]);
    expect(blocked[0]?.model).toContain("nano-9b");
    expect(blocked[0]?.score).toBeLessThan(QUALITY_FLOOR.nuanced);
  });
});

describe("live telemetry folding", () => {
  it("folds attempts into the store and reflects them in later dimensions", () => {
    recordAttempt("nvidia", "test-model", { ok: true, structuredOk: true, latencyMs: 1200 }, testStorage);
    recordAttempt("nvidia", "test-model", { ok: false, latencyMs: 3000 }, testStorage);

    const raw = JSON.parse(testStorage.getItem("reflectModelQuality.v1")!);
    const stats = raw.providers.nvidia["test-model"];
    expect(stats.attempts).toBe(2);
    expect(stats.successes).toBe(1);
    expect(stats.consecutiveFailures).toBe(1);
    expect(stats.latenciesMs).toEqual([1200, 3000]);

    // Availability observed at 1/2, discounted for one straight failure
    // (decay factor 2^(-1/3)): 0.5 · 0.7937 ≈ 0.397.
    const dims = dimensionsFor("test-model", stats);
    expect(dims.availability).toBeCloseTo(0.397, 3);
    expect(dimensionsFor("test-model", emptyStats()).availability).toBe(0.5); // untouched prior path
  });
});

describe("integration — callOpenRouterStep honours the quality router", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    testStorage.setItem("reflectModelQuality.v1", JSON.stringify({ version: 1, providers: {} }));
  });

  it("never falls through to a tiny model when the strong model errors", async () => {
    const calls: string[] = [];
    const fakeFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push(body.model);
      return new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: 503 });
    });
    vi.stubGlobal("fetch", fakeFetch);

    // Chain deliberately puts the tiny-but-reliable model first.
    const params = {
      apiKey: "sk-or-test",
      systemPrompt: "system",
      messages: [{ role: "user", content: "hello" }],
      tools: [],
      modelChain: [
        "nvidia/nemotron-nano-9b-v2:free",
        "z-ai/glm-5.2:free",
        ...OPENROUTER_FALLBACK_MODELS.slice(0, 2),
      ],
    };

    await expect(callOpenRouterStep(params)).rejects.toThrow(/exhausted|quality/i);
    // The tiny model must never have been called for nuanced work…
    expect(calls.filter((m) => m.includes("nano-9b"))).toHaveLength(0);
    // …and only floor-passing models were attempted.
    expect(calls.every((m) => !m.includes("nano-9b"))).toBe(true);
  });

  it("serves from a passing model and records structured success", async () => {
    const fakeFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "t1",
                    type: "function",
                    function: { name: "ask_followup", arguments: JSON.stringify({ question: "What happened next?" }) },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fakeFetch);

    const step = await callOpenRouterStep({
      apiKey: "sk-or-test",
      systemPrompt: "system",
      messages: [{ role: "user", content: "hello" }],
      tools: [],
      modelChain: ["z-ai/glm-5.2:free"],
    });
    expect(step.question).toBe("What happened next?");
    expect(step.model).toBe("z-ai/glm-5.2:free");

    const store = JSON.parse(testStorage.getItem("reflectModelQuality.v1")!);
    const stats = store.providers.openrouter["z-ai/glm-5.2:free"];
    expect(stats.attempts).toBe(1);
    expect(stats.successes).toBe(1);
    expect(stats.structuredOk).toBe(1);
  });

  it("keeps the canonical chain resolvable for callers that bypass routing", () => {
    expect(resolveOpenRouterChain().length).toBeGreaterThan(0);
    expect(OPENROUTER_FALLBACK_MODELS.length).toBeGreaterThan(4);
  });
});
