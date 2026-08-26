import { afterEach, describe, expect, it, vi } from "vitest";
import {
  callNvidiaStep,
  callOpenRouterStep,
  NVIDIA_FALLBACK_MODELS,
  parseAssistantStep,
  resolveNvidiaChain,
  resolveOpenRouterChain,
  type OpenRouterToolSpec,
} from "./aiProviders";
import { loadQualityStore } from "./modelRouter";
import { serverStorage } from "./durableStorage";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OPENROUTER_MODEL;
});

const TOOLS: OpenRouterToolSpec[] = [
  { name: "ask_followup", description: "ask", parameters: { type: "object", properties: {} } },
  { name: "conclude_reflection", description: "conclude", parameters: { type: "object", properties: {} } },
];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("parseAssistantStep", () => {
  it("maps ask_followup tool calls to a question", () => {
    const step = parseAssistantStep({
      role: "assistant",
      content: null,
      tool_calls: [{ function: { name: "ask_followup", arguments: '{"question":"What did they actually say?"}' } }],
    });
    expect(step?.question).toBe("What did they actually say?");
  });

  it("maps conclude_reflection arguments to the summary payload", () => {
    const summary = { trace: { event: "x" }, coreEmotion: "hurt" };
    const step = parseAssistantStep({
      role: "assistant",
      content: null,
      tool_calls: [{ function: { name: "conclude_reflection", arguments: JSON.stringify(summary) } }],
    });
    expect(step?.summary).toEqual(summary);
  });

  it("falls back to strict JSON embedded in prose (fenced or raw)", () => {
    expect(parseAssistantStep({ role: "assistant", content: '```json\n{"question":"Hmm?"}\n```' })?.question).toBe("Hmm?");
    expect(parseAssistantStep({ role: "assistant", content: 'Sure — {"trace":{"event":"e"},"coreEmotion":"calm"}' })?.summary).toBeDefined();
  });

  it("returns null for prose without structure", () => {
    expect(parseAssistantStep({ role: "assistant", content: "Just chatting, no JSON here." })).toBeNull();
  });
});

describe("resolveOpenRouterChain", () => {
  it("prefers an explicit pin, then env, then the fallback chain", () => {
    expect(resolveOpenRouterChain("test/model:free")).toEqual(["test/model:free"]);
    delete process.env.OPENROUTER_MODEL;
    const chain = resolveOpenRouterChain();
    expect(chain.length).toBeGreaterThan(10); // full approved free pool
    expect(new Set(chain).size).toBe(chain.length);
  });

  it("rotates the starting model so per-model free caps spread out", () => {
    delete process.env.OPENROUTER_MODEL;
    const a = resolveOpenRouterChain();
    const b = resolveOpenRouterChain();
    expect(b[0]).toBe(a[1 % a.length]);
    expect([...b].sort()).toEqual([...a].sort());
    // a pinned model never rotates
    expect(resolveOpenRouterChain("pin/model")).toEqual(["pin/model"]);
  });
});

describe("resolveNvidiaChain", () => {
  it("uses the NVIDIA catalogue with its own pin/env", () => {
    delete process.env.NVIDIA_MODEL;
    const chain = resolveNvidiaChain();
    expect(chain.length).toBe(NVIDIA_FALLBACK_MODELS.length);
    expect(resolveNvidiaChain("nvidia/pinned")).toEqual(["nvidia/pinned"]);
  });
});

describe("callNvidiaStep", () => {
  it("hits NVIDIA's endpoint with the nvapi bearer token", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        urls.push(String(url));
        return new Response(JSON.stringify({
          choices: [{ message: { role: "assistant", content: null, tool_calls: [{ function: { name: "ask_followup", arguments: '{"question":"N?"}' } }] } }],
        }), { status: 200 });
      }),
    );
    const result = await callNvidiaStep({ apiKey: "nvapi-test", systemPrompt: "s", messages: [], tools: TOOLS, modelChain: ["nvidia/nemotron-3-ultra"] });
    expect(urls[0]).toContain("integrate.api.nvidia.com");
    expect(result.question).toBe("N?");
    const init = (fetch as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit;
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer nvapi-test");
  });
});

describe("callOpenRouterStep", () => {
  it("walks the chain past failing models and reports which model answered", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        calls.push(body.model);
        if (body.model === "mistralai/mistral-large-2-instruct") return jsonResponse(404, { error: "no such model" });
        return jsonResponse(200, {
          choices: [{ message: { role: "assistant", content: null, tool_calls: [{ function: { name: "ask_followup", arguments: '{"question":"Q"}' } }] } }],
        });
      }),
    );
    const result = await callOpenRouterStep({
      apiKey: "sk-or-test",
      systemPrompt: "s",
      messages: [{ role: "user", content: "hi" }],
      tools: TOOLS,
      modelChain: ["mistralai/mistral-large-2-instruct", "z-ai/glm-5.2:free"],
    });
    expect(calls).toEqual(["mistralai/mistral-large-2-instruct", "z-ai/glm-5.2:free"]);
    expect(result.model).toBe("z-ai/glm-5.2:free");
    expect(result.question).toBe("Q");
    const init = (fetch as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit;
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer sk-or-test");
  });

  it("uses strict-JSON prose when a model ignores tools entirely", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(200, { choices: [{ message: { role: "assistant", content: 'Here you go: {"question":"Why did that sting?"}' } }] }),
      ),
    );
    const result = await callOpenRouterStep({ apiKey: "k", systemPrompt: "s", messages: [], tools: TOOLS, modelChain: ["z-ai/glm-5.2:free"] });
    expect(result.question).toBe("Why did that sting?");
  });

  it("throws a model-exhausted error listing every attempt", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(500, { error: "boom" })));
    await expect(
      callOpenRouterStep({ apiKey: "k", systemPrompt: "s", messages: [], tools: TOOLS, modelChain: ["google/gemma-4-31b-it", "meta/llama-3.3-70b-instruct"] }),
    ).rejects.toThrow(/models exhausted[\s\S]*gemma-4-31b[\s\S]*llama-3\.3-70b/i);
  });
});

describe("failure classification", () => {
  function statsForModel(model: string) {
    const store = loadQualityStore(serverStorage);
    return store.providers.openrouter?.[model];
  }

  afterEach(() => {
    // Keep the shared server-side store isolated between classification cases.
    const store = loadQualityStore(serverStorage);
    if (store.providers.openrouter) {
      delete store.providers.openrouter["test/rate-limited"];
      delete store.providers.openrouter["test/http-failed"];
    }
    loadQualityStore; // no-op reference keeps import used when tree-shaken
  });

  it("records 429 responses under rateLimitFailures, not httpFailures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(429, { error: "quota" })));
    await expect(
      callOpenRouterStep({ apiKey: "k", systemPrompt: "s", messages: [], tools: TOOLS, modelChain: ["test/rate-limited"] }),
    ).rejects.toThrow(/models exhausted/);

    const stats = statsForModel("test/rate-limited");
    expect(stats?.rateLimitFailures ?? 0).toBe(1);
    expect(stats?.httpFailures ?? 0).toBe(0);
    expect(stats?.attempts).toBe(1);
  });

  it("records generic HTTP failures under httpFailures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(500, { error: "boom" })));
    await expect(
      callOpenRouterStep({ apiKey: "k", systemPrompt: "s", messages: [], tools: TOOLS, modelChain: ["test/http-failed"] }),
    ).rejects.toThrow(/models exhausted/);

    const stats = statsForModel("test/http-failed");
    expect(stats?.httpFailures ?? 0).toBe(1);
    expect(stats?.rateLimitFailures ?? 0).toBe(0);
    expect(stats?.attempts).toBe(1);
  });
});
