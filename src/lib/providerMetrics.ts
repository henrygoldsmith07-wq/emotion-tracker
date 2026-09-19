// providerMetrics.ts — metadata-only observability for AI providers.
// Records: provider, model, status class, latency, retries. NEVER content —
// journal text cannot enter this module by construction (string fields are
// limited to provider/model/status enums).
//
// Status values follow the sanitised provider/error taxonomy from
// errorClassifier.ts (classification happens BEFORE an event is recorded, so
// no raw error text — not even a redacted one — ever reaches this module).

import type { ErrorTaxonomy } from "./errorClassifier";

export type MetricStatus = "ok" | ErrorTaxonomy | "contract" | "rate_limit" | "http_error";

export interface ProviderEvent {
  provider: string;
  model: string;
  status: MetricStatus;
  latencyMs: number;
  retries: number;
  at: number;
}

const CAP = 1000;
const events: ProviderEvent[] = [];

export function recordProviderEvent(e: Omit<ProviderEvent, "at">): void {
  events.push({ ...e, at: Date.now() });
  if (events.length > CAP) events.splice(0, events.length - CAP);
}

export interface ModelStat {
  provider: string;
  model: string;
  attempts: number;
  successRate: number;
  p50LatencyMs: number;
  contractFailures: number;
  rateLimited: number;
  timeouts: number;
  authFailures: number;
  providerHttpFailures: number;
  invalidJsonFailures: number;
  schemaFailures: number;
  emptyResponses: number;
  networkFailures: number;
  safetyRejections: number;
  unknownFailures: number;
}

function p50(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)]!;
}

interface Accum {
  provider: string; model: string; lat: number[]; n: number;
  ok: number; contract: number; rl: number; to: number; auth: number;
  http: number; invalidJson: number; schema: number; empty: number;
  network: number; safety: number; unknown: number;
}

function blankAccum(e: ProviderEvent): Accum {
  return { provider: e.provider, model: e.model, lat: [], n: 0, ok: 0, contract: 0, rl: 0, to: 0, auth: 0, http: 0, invalidJson: 0, schema: 0, empty: 0, network: 0, safety: 0, unknown: 0 };
}

function bump(m: Accum, status: MetricStatus): void {
  switch (status) {
    case "ok": m.ok++; break;
    case "contract": case "schema-failure": m.contract++; break;
    case "rate_limit": case "rate-limit": m.rl++; break;
    case "http_error": case "provider-http": m.http++; break;
    case "timeout": m.to++; break;
    case "authentication": m.auth++; break;
    case "invalid-json": m.invalidJson++; break;
    case "empty-response": m.empty++; break;
    case "network": m.network++; break;
    case "safety-rejection": m.safety++; break;
    case "unknown": m.unknown++; break;
  }
}

/** Aggregate stats suitable for an evidence-based routing table. */
export function summarizeProviderMetrics(): { models: ModelStat[] } {
  const map = new Map<string, Accum>();
  for (const e of events) {
    const k = `${e.provider}/${e.model}`;
    const m = map.get(k) ?? blankAccum(e);
    m.n++;
    m.lat.push(e.latencyMs);
    bump(m, e.status);
    map.set(k, m);
  }
  const models: ModelStat[] = [...map.values()].map((m) => ({
    provider: m.provider,
    model: m.model,
    attempts: m.n,
    successRate: m.n ? m.ok / m.n : 0,
    p50LatencyMs: Math.round(p50(m.lat)),
    contractFailures: m.contract,
    rateLimited: m.rl,
    timeouts: m.to,
    authFailures: m.auth,
    providerHttpFailures: m.http,
    invalidJsonFailures: m.invalidJson,
    schemaFailures: m.schema,
    emptyResponses: m.empty,
    networkFailures: m.network,
    safetyRejections: m.safety,
    unknownFailures: m.unknown,
  }));
  models.sort((a, b) => b.successRate - a.successRate || a.p50LatencyMs - b.p50LatencyMs);
  return { models };
}

/** Evidence-based ordering: known models ranked by success then speed;
 *  unknown models keep their original position at the front (cold start). */
export function evidenceOrderedChain(defaultChain: string[], providerName: string): string[] {
  const { models } = summarizeProviderMetrics();
  const mine = models.filter((m) => m.provider === providerName && m.attempts >= 5);
  if (!mine.length) return defaultChain;
  const rank = new Map(mine.map((m) => [m.model, m]));
  return [...defaultChain].sort((a, b) => {
    const ra = rank.get(a);
    const rb = rank.get(b);
    if (!ra && !rb) return 0;
    if (!ra) return -1;
    if (!rb) return 1;
    return rb.successRate - ra.successRate || ra.p50LatencyMs - rb.p50LatencyMs;
  });
}

export function resetProviderMetrics(): void {
  events.length = 0;
}
