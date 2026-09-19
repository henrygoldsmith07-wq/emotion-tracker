// aiProviders.ts — OpenAI-compatible chat providers for guided reflection.
// Two backends share one code path, selected by API-key shape:
//   nvapi-*  — NVIDIA (integrate.api.nvidia.com) — the operator's account
//   sk-or-*  — OpenRouter (openrouter.ai) free-tier pool
//
// Design notes:
// - Zero-dependency: plain fetch.
// - Free/hosted models vary in tool-calling reliability, so every request
//   first attempts native tool calling; if the model answers in prose, we
//   fall back to strict-JSON parsing of the message content. Both paths yield
//   the normalized step shapes gemini.ts expects.
// - Model slugs drift: a per-provider MODEL env pins one; otherwise an
//   ordered chain is tried with round-robin rotation.
// - Model selection is quality-ranked, not first-answer-wins: every candidate
//   carries a six-dimension score (see modelRouter.ts) and psychologically
//   sensitive work has a floor that tiny models cannot pass. Every attempt —
//   success or failure — feeds the quality store so ranking converges on live
//   observation. When no candidate clears the floor, the caller falls back to
//   manual reflection mode rather than serving a weak interpretation.

import { selectChain, recordAttempt, type FailureClass } from "./modelRouter";
import { durableConfigured, durableRecordAttempt } from "./durableStorage";
import { classifyErrorSync, classifyErrorRemote, taxonomyToFailureClass, redactSecrets, classifierConfigured, type ErrorSignal } from "./errorClassifier";
import { recordProviderEvent, type MetricStatus } from "./providerMetrics";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";

export interface ProviderConfig {
  name: string;
  baseUrl: string;
  /** Static headers sent with every request (beyond auth/content-type). */
  extraHeaders?: Record<string, string>;
}

export const OPENROUTER_PROVIDER: ProviderConfig = {
  name: "openrouter",
  baseUrl: OPENROUTER_BASE_URL,
  extraHeaders: { "HTTP-Referer": "https://reflect.local", "X-Title": "Reflect" },
};

export const NVIDIA_PROVIDER: ProviderConfig = {
  name: "nvidia",
  baseUrl: NVIDIA_BASE_URL,
};

/**
 * OpenRouter: every chat-capable free model from the approved list, ordered
 * reasoning-first. Per-model free tiers have their own caps; rotating through
 * the whole pool makes the effective supply unlimited.
 *
 * Excluded (wrong modality): embedding models, TTS (Flux), rerankers,
 * and the Nemotron 3.5 Content Safety classifier.
 */
export const OPENROUTER_FALLBACK_MODELS = [
  "z-ai/glm-5.2:free",
  "nvidia/nemotron-3-ultra:free",
  "google/gemma-4-31b:free",
  "google/gemma-4-26b-a4b:free",
  "nvidia/nemotron-3-super:free",
  "nvidia/nemotron-3.5-lightning:free",
  "nvidia/nemotron-nano-9b-v2:free",
  "nvidia/nemotron-nano-12b-2-vl:free",
  "nvidia/nemotron-3-nano-30b-a3b:free",
  "nvidia/nemotron-3-nano-omni:free",
  "liquid/lfm2.5-2.6b:free",
  // Best-guess slugs for newer listings; unknown ones 404 and fall through.
  "rednote-hilab/dots3-note-preview:free",
  "inkling/inkling-small:free",
  "inkling/inkling:free",
  "s2b/s2.1-pro-free:free",
  "laguna/laguna-s-2.1:free",
  "laguna/laguna-xs-2.1:free",
  "north/north-mini-code:free",
];

/** NVIDIA build.nvidia.com catalogue — chat-capable models from the approved
 *  list. Slugs are best-effort; unknown ones fall through instantly. */
export const NVIDIA_FALLBACK_MODELS = [
  "nvidia/nemotron-3-ultra",
  "nvidia/nemotron-3-super",
  "nvidia/nemotron-3.5-lightning",
  "nvidia/nemotron-3-nano-30b-a3b",
  "nvidia/nemotron-nano-9b-v2",
  "nvidia/nemotron-nano-12b-2-vl",
  "google/gemma-4-31b",
  "google/gemma-4-26b-a4b",
];

/** Round-robin cursor so successive calls start at different chain positions —
 *  spreads load across per-model caps instead of hammering index 0. */
let rotationOffset = 0;

function rotatedChain(models: string[]): string[] {
  if (models.length <= 1) return models;
  const offset = rotationOffset % models.length;
  rotationOffset = (rotationOffset + 1) % models.length;
  return [...models.slice(offset), ...models.slice(0, offset)];
}

function resolveChain(models: string[], pinnedEnvVar: string, pinned?: string): string[] {
  const pin = pinned || process.env[pinnedEnvVar] || "";
  if (pin.trim()) return [pin.trim()];
  return rotatedChain([...models]);
}

export function resolveOpenRouterChain(pinned?: string): string[] {
  return resolveChain(OPENROUTER_FALLBACK_MODELS, "OPENROUTER_MODEL", pinned);
}

export function resolveNvidiaChain(pinned?: string): string[] {
  return resolveChain(NVIDIA_FALLBACK_MODELS, "NVIDIA_MODEL", pinned);
}

export interface OpenRouterToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatStepParams {
  apiKey: string;
  systemPrompt: string;
  messages: { role: string; content: string }[];
  tools: OpenRouterToolSpec[];
  /** Explicit chain overrides the provider's rotated default pool and bypasses
   *  the quality gate — the caller takes responsibility for ordering. */
  modelChain?: string[];
  skipGate?: boolean;
}

interface ChatChoiceMessage {
  role: string;
  content: string | null;
  tool_calls?: { id?: string; type?: string; function?: { name?: string; arguments?: string } }[];
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Normalize one assistant turn into a reflection step, tolerating prose-only replies. */
export function parseAssistantStep(message: ChatChoiceMessage): { question?: string; summary?: unknown } | null {
  const call = message.tool_calls?.find((t) => t.function?.name);
  if (call?.function?.name) {
    let args: unknown;
    try {
      args = JSON.parse(call.function.arguments || "{}");
    } catch {
      args = null;
    }
    if (!args) throw new Error(`Provider returned unparseable tool arguments for ${call.function.name}`);
    if (call.function.name === "ask_followup") return { question: String((args as Record<string, unknown>).question ?? "") };
    return { summary: args };
  }

  const content = message.content ?? "";
  if (content.trim()) {
    const parsed = extractJson(content);
    if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.question === "string") return { question: obj.question };
      if ("trace" in obj || "coreEmotion" in obj) return { summary: obj };
    }
  }
  return null;
}

const REQUEST_TIMEOUT_MS = 30_000;

async function postChat(config: ProviderConfig, apiKey: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(config.extraHeaders ?? {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

// ── sanitised failure handling ─────────────────────────────────────────
// Every failure is classified from METADATA ONLY (status code, error class,
// redacted provider message) via errorClassifier.ts. The classification feeds
// the quality store and observability — never the reflection itself, and the
// error strings surfaced to the caller are secret-redacted.
//
// classifier.dev refinement is fire-and-forget telemetry: it is opt-in,
// metadata-only, and must never delay or gate a reflection. When
// CLASSIFIER_API_URL is unset (the default) NOTHING is sent anywhere.

function taxonomyToMetricStatus(label: string): MetricStatus {
  // Taxonomy labels are themselves valid MetricStatus values (kebab-case);
  // legacy aliases stay for old events.
  return label as MetricStatus;
}

/** Fire-and-forget remote refinement. Never throws, never blocks, and only
 *  sends the allowlisted metadata payload (see errorClassifier.ts). */
function refineRemotely(signal: ErrorSignal): void {
  if (!classifierConfigured()) return;
  void classifyErrorRemote(signal).catch(() => {});
}

function noteFailure(
  providerName: string,
  model: string,
  signal: ErrorSignal,
  latencyMs: number | undefined,
): void {
  const classification = classifyErrorSync(signal);
  const fc = taxonomyToFailureClass(classification.label) as FailureClass;
  recordAttempt(providerName, model, { ok: false, structuredOk: false, failureClass: fc, latencyMs });
  if (durableConfigured()) void durableRecordAttempt(providerName, model, { ok: false, structuredOk: false, failureClass: fc, latencyMs }).catch(() => {});
  recordProviderEvent({ provider: providerName, model, status: taxonomyToMetricStatus(classification.label), latencyMs: latencyMs ?? 0, retries: 0 });
  refineRemotely(signal);
}


/** Core: run one reflection step across a quality-ranked model chain. */
async function callChatStep(params: ChatStepParams & { config: ProviderConfig }): Promise<{ question?: string; summary?: unknown; model: string; provider: "nvidia" | "openrouter"; attempts: number; latencyMs: number }> {
  const errors: string[] = [];
  const rawChain = params.modelChain ?? [];

  // Quality gate + ranking applies to the DEFAULT pool only. An explicitly
  // passed chain is the caller's deliberate order (tests, pins, fallbacks).
  let chain = rawChain;
  let blocked: { model: string; score: number }[] = [];
  if (!params.skipGate) {
    const selected = selectChain(params.config.name, rawChain, "nuanced");
    chain = selected.chain;
    blocked = selected.blocked;
    for (const { model, score } of blocked) {
      errors.push(`${model}: below nuanced quality floor (score ${score}) — skipped`);
    }
    if (chain.length === 0) {
      const err = new Error(
        `No model met the nuanced quality floor on ${params.config.name}. Falling back to manual reflection mode. Blocked: ${blocked
          .map((b) => `${b.model} (${b.score})`)
          .join(", ")}`,
      );
      err.name = "ModelQualityError";
      throw err;
    }
  }

  for (const model of chain) {
    const startedAt = Date.now();
    try {
      const response = await postChat(params.config, params.apiKey, {
        model,
        max_tokens: 1800,
        temperature: 0.7,
        messages: [{ role: "system", content: params.systemPrompt }, ...params.messages],
        tools: params.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })),
        tool_choice: "auto",
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        // Provider error text is untrusted: redact secrets before it appears
        // anywhere (error strings, telemetry signal), and classify from
        // metadata only.
        const safeBody = redactSecrets(body).slice(0, 140);
        noteFailure(params.config.name, model, {
          provider: params.config.name,
          model,
          httpStatus: response.status,
          errorMessage: body.slice(0, 500),
          phase: "http-status",
        }, Date.now() - startedAt);
        errors.push(`${model}: HTTP ${response.status}${safeBody ? ` — ${safeBody}` : ""}`);
        continue;
      }

      let data: { choices?: { message?: ChatChoiceMessage }[] };
      try {
        data = (await response.json()) as { choices?: { message?: ChatChoiceMessage }[] };
      } catch {
        noteFailure(params.config.name, model, {
          provider: params.config.name,
          model,
          httpStatus: response.status,
          errorMessage: "Unexpected end of JSON input while parsing provider reply",
          phase: "response-body",
        }, Date.now() - startedAt);
        errors.push(`${model}: invalid JSON in reply`);
        continue;
      }
      const message = data.choices?.[0]?.message;
      if (!message) {
        noteFailure(params.config.name, model, {
          provider: params.config.name,
          model,
          httpStatus: response.status,
          errorMessage: "empty response: no message in choices",
          phase: "response-body",
        }, Date.now() - startedAt);
        errors.push(`${model}: empty response`);
        continue;
      }
      let step: ReturnType<typeof parseAssistantStep>;
      try {
        step = parseAssistantStep(message);
      } catch {
        // Unparseable tool-call arguments — the reply was shaped like JSON but
        // could not be parsed.
        noteFailure(params.config.name, model, {
          provider: params.config.name,
          model,
          httpStatus: response.status,
          errorMessage: "invalid JSON: unparseable tool arguments in reply",
          phase: "response-body",
        }, Date.now() - startedAt);
        errors.push(`${model}: unparseable tool arguments in reply`);
        continue;
      }
      if (!step) {
        // Parseable reply that does not match the expected step schema.
        noteFailure(params.config.name, model, {
          provider: params.config.name,
          model,
          httpStatus: response.status,
          errorMessage: "schema failure: no structured step shape in reply",
          phase: "response-body",
        }, Date.now() - startedAt);
        errors.push(`${model}: no structured output in reply`);
        continue;
      }
      recordAttempt(params.config.name, model, { ok: true, structuredOk: true, latencyMs: Date.now() - startedAt });
      if (durableConfigured()) void durableRecordAttempt(params.config.name, model, { ok: true, structuredOk: true, latencyMs: Date.now() - startedAt }).catch(() => {});
      recordProviderEvent({ provider: params.config.name, model, status: "ok", latencyMs: Date.now() - startedAt, retries: 0 });
      return { ...step, model, provider: params.config.name as "nvidia" | "openrouter", attempts: errors.length + 1, latencyMs: Date.now() - startedAt };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const errName = error instanceof Error ? error.name : undefined;
      const isTimeout = errName === "TimeoutError" || errName === "AbortError" || /abort|timed? ?out/i.test(msg);
      const isNetwork = /\bfetch failed|enotfound|econnrefused|econnreset|econnaborted|network\b/i.test(msg);
      const fc: FailureClass = isTimeout ? "timeout" : isNetwork ? "network" : "unknown";
      recordAttempt(params.config.name, model, { ok: false, structuredOk: false, latencyMs: Date.now() - startedAt, failureClass: fc });
      if (durableConfigured()) void durableRecordAttempt(params.config.name, model, { ok: false, structuredOk: false, failureClass: fc }).catch(() => {});
      recordProviderEvent({
        provider: params.config.name,
        model,
        status: isTimeout ? "timeout" : isNetwork ? "network" : "unknown",
        latencyMs: Date.now() - startedAt,
        retries: 0,
      });
      refineRemotely({
        provider: params.config.name,
        model,
        errorName: errName,
        errorMessage: msg,
        phase: "transport",
      });
      errors.push(`${params.config.name}/${model}: ${redactSecrets(msg)}`);
    }
  }

  throw new Error(`AI models exhausted on ${params.config.name} — tried: ${errors.join(" | ")}`);
}

export async function callOpenRouterStep(params: ChatStepParams) {
  const explicit = params.modelChain;
  return callChatStep({
    ...params,
    config: OPENROUTER_PROVIDER,
    modelChain: explicit ?? resolveOpenRouterChain(),
    skipGate: !!explicit,
  });
}

export async function callNvidiaStep(params: ChatStepParams) {
  const explicit = params.modelChain;
  return callChatStep({
    ...params,
    config: NVIDIA_PROVIDER,
    modelChain: explicit ?? resolveNvidiaChain(),
    skipGate: !!explicit,
  });
}
