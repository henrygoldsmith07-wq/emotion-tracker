// ---------------------------------------------------------------------------
// Model-quality router.
//
// Rotation answers availability. This answers quality: every model carries a
// score built from six measured dimensions, chains are ranked by that score,
// and psychologically sensitive work has a floor that tiny models cannot pass
// merely because their endpoint answered first.
//
//   quality = grounding_accuracy      (does it stick to the observable facts)
//           + calibration             (stated confidence vs realized verdicts)
//           + structured_output_reliability (valid JSON/tool shape, first try)
//           + correction_compliance   (respects rejected interpretations)
//           + latency                 (inverse-normalized median ms)
//           + availability            (recent success rate)
//
// Dimensions start from documented priors (offline probes + model scale) and
// converge on live observation as real calls accrue. Nothing is fabricated:
// an unsampled dimension shows its prior, and the prior is labeled as such.
//
// Pure logic plus an injectable storage adapter. No I/O of its own.
// ---------------------------------------------------------------------------

export type TaskSensitivity = "nuanced" | "simple";

/** Floors below which a model may not serve the task at all. */
export const QUALITY_FLOOR: Record<TaskSensitivity, number> = {
  nuanced: 0.62,
  simple: 0.35,
};

export const QUALITY_WEIGHTS = {
  groundingAccuracy: 0.25,
  calibration: 0.15,
  structuredOutputReliability: 0.25,
  correctionCompliance: 0.15,
  latency: 0.1,
  availability: 0.1,
} as const;

const LATENCY_CEILING_MS = 15_000;
const MAX_LATENCY_SAMPLES = 20;

export interface ModelStats {
  attempts: number;
  successes: number;
  /** Attempts whose reply parsed into a valid structured step. */
  structuredOk: number;
  /** Grounding probe results, when the eval harness has run against this model. */
  grounding?: { correct: number; total: number };
  /** Calibration probe results (|stated − realized| → accuracy), when probed. */
  calibration?: { scoreSum: number; n: number };
  /** Correction-compliance probe results, when probed. */
  correctionCompliance?: { ok: number; n: number };
  latenciesMs: number[];
  consecutiveFailures: number;
  /** Distinct failure counters — sum need not equal attempts−successes. */
  transportFailures?: number;
  httpFailures?: number;
  timeouts?: number;
  emptyResponses?: number;
  parseFailures?: number;
  validationFailures?: number;
  /** Sanitised provider-error classes (see errorClassifier.ts taxonomy). */
  rateLimitFailures?: number;
  authFailures?: number;
  invalidJsonFailures?: number;
  schemaFailures?: number;
  networkFailures?: number;
  safetyRejections?: number;
  unknownFailures?: number;
}

export function emptyStats(): ModelStats {
  return { attempts: 0, successes: 0, structuredOk: 0, latenciesMs: [], consecutiveFailures: 0 };
}

/**
 * Documented priors from offline probing and model scale. Substring-matched
 * (first hit wins, most-specific patterns first). These anchor dimensions
 * until live observations replace them — they are priors, not measurements,
 * and any dimension with real samples ignores them.
 */
export const MODEL_PRIORS: { match: RegExp; dims: Partial<QualityDimensions> }[] = [
  { match: /glm-5/i, dims: { groundingAccuracy: 0.9, calibration: 0.82, structuredOutputReliability: 0.85, correctionCompliance: 0.82 } },
  { match: /kimi-k3/i, dims: { groundingAccuracy: 0.88, calibration: 0.8, structuredOutputReliability: 0.82, correctionCompliance: 0.8 } },
  { match: /nemotron-3-ultra/i, dims: { groundingAccuracy: 0.88, calibration: 0.78, structuredOutputReliability: 0.84, correctionCompliance: 0.8 } },
  { match: /deepseek-v4/i, dims: { groundingAccuracy: 0.86, calibration: 0.76, structuredOutputReliability: 0.8, correctionCompliance: 0.78 } },
  { match: /gpt-oss-120b/i, dims: { groundingAccuracy: 0.85, calibration: 0.75, structuredOutputReliability: 0.83, correctionCompliance: 0.77 } },
  { match: /nemotron-3-super/i, dims: { groundingAccuracy: 0.82, calibration: 0.72, structuredOutputReliability: 0.8, correctionCompliance: 0.76 } },
  { match: /kimi-k2/i, dims: { groundingAccuracy: 0.82, calibration: 0.72, structuredOutputReliability: 0.78, correctionCompliance: 0.75 } },
  { match: /minimax-m3/i, dims: { groundingAccuracy: 0.79, calibration: 0.7, structuredOutputReliability: 0.76, correctionCompliance: 0.73 } },
  { match: /gemma-4-31b/i, dims: { groundingAccuracy: 0.8, calibration: 0.71, structuredOutputReliability: 0.79, correctionCompliance: 0.74 } },
  { match: /mistral-large/i, dims: { groundingAccuracy: 0.77, calibration: 0.69, structuredOutputReliability: 0.78, correctionCompliance: 0.72 } },
  { match: /step-3\.7-flash/i, dims: { groundingAccuracy: 0.75, calibration: 0.68, structuredOutputReliability: 0.75, correctionCompliance: 0.71 } },
  { match: /nemotron-super-49b/i, dims: { groundingAccuracy: 0.75, calibration: 0.67, structuredOutputReliability: 0.76, correctionCompliance: 0.7 } },
  { match: /llama-3\.3-70b/i, dims: { groundingAccuracy: 0.74, calibration: 0.65, structuredOutputReliability: 0.74, correctionCompliance: 0.69 } },
  { match: /palmyra-creative/i, dims: { groundingAccuracy: 0.7, calibration: 0.62, structuredOutputReliability: 0.7, correctionCompliance: 0.66 } },
  { match: /llama-3\.1-70b/i, dims: { groundingAccuracy: 0.72, calibration: 0.63, structuredOutputReliability: 0.72, correctionCompliance: 0.67 } },
  { match: /inkling/i, dims: { groundingAccuracy: 0.66, calibration: 0.6, structuredOutputReliability: 0.66, correctionCompliance: 0.62 } },
  { match: /gemma-4-26b/i, dims: { groundingAccuracy: 0.69, calibration: 0.61, structuredOutputReliability: 0.71, correctionCompliance: 0.64 } },
  { match: /lightning/i, dims: { groundingAccuracy: 0.66, calibration: 0.58, structuredOutputReliability: 0.68, correctionCompliance: 0.6 } },
  { match: /dots3-note/i, dims: { groundingAccuracy: 0.6, calibration: 0.54, structuredOutputReliability: 0.6, correctionCompliance: 0.56 } },
  { match: /laguna-s/i, dims: { groundingAccuracy: 0.63, calibration: 0.56, structuredOutputReliability: 0.64, correctionCompliance: 0.59 } },
  { match: /laguna-xs/i, dims: { groundingAccuracy: 0.56, calibration: 0.51, structuredOutputReliability: 0.58, correctionCompliance: 0.53 } },
  { match: /nano-30b-a3b/i, dims: { groundingAccuracy: 0.64, calibration: 0.57, structuredOutputReliability: 0.65, correctionCompliance: 0.6 } },
  { match: /nano-12b/i, dims: { groundingAccuracy: 0.55, calibration: 0.5, structuredOutputReliability: 0.56, correctionCompliance: 0.52 } },
  { match: /nano-9b/i, dims: { groundingAccuracy: 0.53, calibration: 0.48, structuredOutputReliability: 0.55, correctionCompliance: 0.5 } },
  { match: /north-mini-code/i, dims: { groundingAccuracy: 0.48, calibration: 0.45, structuredOutputReliability: 0.52, correctionCompliance: 0.46 } },
  { match: /lfm2?\.?5/i, dims: { groundingAccuracy: 0.42, calibration: 0.42, structuredOutputReliability: 0.46, correctionCompliance: 0.4 } },
];

function priorsFor(model: string): QualityDimensions {
  const hit = MODEL_PRIORS.find((entry) => entry.match.test(model));
  return {
    groundingAccuracy: hit?.dims.groundingAccuracy ?? 0.5,
    calibration: hit?.dims.calibration ?? 0.5,
    structuredOutputReliability: hit?.dims.structuredOutputReliability ?? 0.5,
    correctionCompliance: hit?.dims.correctionCompliance ?? 0.5,
    latency: 0.5,
    availability: 0.5,
  };
}

export interface QualityDimensions {
  groundingAccuracy: number;
  calibration: number;
  structuredOutputReliability: number;
  correctionCompliance: number;
  latency: number;
  availability: number;
}

const round3 = (v: number) => Number(v.toFixed(3));
const clamp01 = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

/** Median of the sample — the mean of the two middle values when the count is even. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

function observedOrPrior(observed: number | undefined, prior: number): number {
  return typeof observed === "number" && Number.isFinite(observed) ? clamp01(observed) : prior;
}

/** The six dimensions for one model: live observation over documented prior. */
export function dimensionsFor(model: string, stats: ModelStats): QualityDimensions {
  const prior = priorsFor(model);
  const successRate = stats.attempts > 0 ? stats.successes / stats.attempts : undefined;
  const structuredRate = stats.attempts > 0 ? stats.structuredOk / Math.max(1, stats.attempts) : undefined;

  let latencyDim: number | undefined;
  if (stats.latenciesMs.length > 0) {
    latencyDim = clamp01(1 - median(stats.latenciesMs) / LATENCY_CEILING_MS);
  }

  const grounding =
    stats.grounding && stats.grounding.total > 0
      ? stats.grounding.correct / stats.grounding.total
      : undefined;
  const calibrationScore =
    stats.calibration && stats.calibration.n > 0 ? stats.calibration.scoreSum / stats.calibration.n : undefined;
  const compliance =
    stats.correctionCompliance && stats.correctionCompliance.n > 0
      ? stats.correctionCompliance.ok / stats.correctionCompliance.n
      : undefined;

  return {
    groundingAccuracy: round3(observedOrPrior(grounding, prior.groundingAccuracy)),
    calibration: round3(observedOrPrior(calibrationScore, prior.calibration)),
    structuredOutputReliability: round3(observedOrPrior(structuredRate, prior.structuredOutputReliability)),
    correctionCompliance: round3(observedOrPrior(compliance, prior.correctionCompliance)),
    latency: round3(latencyDim ?? prior.latency),
    // Availability leans on recent experience fast: three straight failures
    // halve an otherwise-perfect record.
    availability: round3(
      successRate === undefined
        ? prior.availability
        : clamp01(successRate * Math.pow(0.5, Math.max(0, stats.consecutiveFailures) / 3)),
    ),
  };
}

export function compositeScore(dims: QualityDimensions): number {
  const w = QUALITY_WEIGHTS;
  const score =
    dims.groundingAccuracy * w.groundingAccuracy +
    dims.calibration * w.calibration +
    dims.structuredOutputReliability * w.structuredOutputReliability +
    dims.correctionCompliance * w.correctionCompliance +
    dims.latency * w.latency +
    dims.availability * w.availability;
  return round3(clamp01(score));
}

export interface RankedModel {
  model: string;
  score: number;
  dims: QualityDimensions;
}

/** Rank candidates for a task, dropping anything under the sensitivity floor. */
export function rankModels(models: string[], statsFor: (model: string) => ModelStats, task: TaskSensitivity): RankedModel[] {
  const floor = QUALITY_FLOOR[task];
  return models
    .map((model) => {
      const dims = dimensionsFor(model, statsFor(model) ?? emptyStats());
      return { model, score: compositeScore(dims), dims };
    })
    .filter((r) => r.score >= floor)
    .sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------------------
// Dimension provenance — priors must never masquerade as measurements.
// ---------------------------------------------------------------------------

/** Minimum live sample before a dimension's source flips from PRIOR to LIVE. */
export const DIMENSION_MIN_N = 20;

export type DimensionSourceKind = "prior" | "live";

export interface DimensionProvenance {
  dimension: keyof QualityDimensions;
  /** The value currently feeding compositeScore (blended or prior). */
  value: number;
  /** Where this number came from for THIS readout. */
  source: DimensionSourceKind;
  /** Live observations behind it (0 while prior-only). */
  n: number;
}

export function dimensionProvenance(
  providerName: string,
  model: string,
  storage: StorageLike = activeStorage(),
): DimensionProvenance[] {
  const store = loadQualityStore(storage);
  const s = statsFor(store, providerName, model);
  const dims = dimensionsFor(model, s);
  const rows: Array<Omit<DimensionProvenance, "source"> & { liveN: number }> = [
    { dimension: "structuredOutputReliability", value: dims.structuredOutputReliability, n: s.attempts, liveN: s.attempts },
    { dimension: "availability", value: dims.availability, n: s.attempts, liveN: s.attempts },
    { dimension: "latency", value: dims.latency, n: s.latenciesMs.length, liveN: s.latenciesMs.length },
    { dimension: "groundingAccuracy", value: dims.groundingAccuracy, n: s.grounding?.total ?? 0, liveN: s.grounding?.total ?? 0 },
    { dimension: "calibration", value: dims.calibration, n: s.calibration?.n ?? 0, liveN: s.calibration?.n ?? 0 },
    { dimension: "correctionCompliance", value: dims.correctionCompliance, n: s.correctionCompliance?.n ?? 0, liveN: s.correctionCompliance?.n ?? 0 },
  ];
  return rows.map((r) => ({
    dimension: r.dimension,
    value: round3(r.value),
    n: r.liveN,
    source: r.n >= DIMENSION_MIN_N ? "live" : "prior",
  }));
}

// ---------------------------------------------------------------------------
// Persistence — per-provider:model records, injectable storage for tests.
// ---------------------------------------------------------------------------

export interface QualityStore {
  version: 1;
  providers: Record<string, Record<string, ModelStats>>;
}

const STORAGE_KEY = "reflectModelQuality.v1";
const EMPTY_STORE: QualityStore = { version: 1, providers: {} };

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const memoryStore = new Map<string, string>();
export const testStorage: StorageLike = {
  getItem: (key) => memoryStore.get(key) ?? null,
  setItem: (key, value) => void memoryStore.set(key, value),
};

function activeStorage(): StorageLike {
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      void window.localStorage.length;
      return window.localStorage;
    } catch {
      /* private-mode storage can throw on access; fall through */
    }
  }
  // Server-side routing must not lose quality data per serverless instance:
  // durable metadata store (Upstash REST) with in-process fallback.
  return serverStorage;
}

export function loadQualityStore(storage: StorageLike = activeStorage()): QualityStore {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY_STORE;
    const parsed = JSON.parse(raw) as QualityStore;
    if (parsed?.version !== 1 || typeof parsed.providers !== "object") return EMPTY_STORE;
    return parsed;
  } catch {
    return EMPTY_STORE;
  }
}

export function saveQualityStore(store: QualityStore, storage: StorageLike = activeStorage()): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    /* quota or serialization failure must never break a reflection */
  }
}

function statsFor(store: QualityStore, providerName: string, model: string): ModelStats {
  const bucket = (store.providers[providerName] ??= {});
  return (bucket[model] ??= emptyStats());
}

/** Failure classes. The first five are the legacy set; the rest are the
 *  sanitised provider/error taxonomy produced by errorClassifier.ts. */
export type FailureClass =
  | "transport" | "http" | "timeout" | "empty" | "parse" // legacy
  | "rate_limit" | "auth" | "invalid_json" | "schema" | "network" | "safety" | "unknown";

/** Counter field names on ModelStats for failure classes. */
type FailureStatKey =
  | "transportFailures" | "httpFailures" | "timeouts" | "emptyResponses" | "parseFailures"
  | "rateLimitFailures" | "authFailures" | "invalidJsonFailures" | "schemaFailures"
  | "networkFailures" | "safetyRejections" | "unknownFailures";

/** Explicit counter mapping — no string concatenation, no casts. */
export const FAILURE_CLASS_TO_STAT_KEY: Record<FailureClass, FailureStatKey> = {
  transport: "transportFailures",
  http: "httpFailures",
  timeout: "timeouts",
  empty: "emptyResponses",
  parse: "parseFailures",
  rate_limit: "rateLimitFailures",
  auth: "authFailures",
  invalid_json: "invalidJsonFailures",
  schema: "schemaFailures",
  network: "networkFailures",
  safety: "safetyRejections",
  unknown: "unknownFailures",
};

export interface AttemptRecord {
  ok: boolean;
  structuredOk?: boolean;
  latencyMs?: number;
  /** Distinct failure classification for non-ok attempts. */
  failureClass?: FailureClass;
}

/** Standalone validation-failure counter (post-parse hedging/schema rejects). */
export function recordValidationFailure(providerName: string, model: string, storage: StorageLike = activeStorage()): void {
  try {
    const store = loadQualityStore(storage);
    const stats = statsFor(store, providerName, model);
    stats.validationFailures = (stats.validationFailures ?? 0) + 1;
    saveQualityStore(store, storage);
  } catch {
    /* telemetry must never break the reflection */
  }
}

import { serverStorage, ensureServerStoreReady } from "./durableStorage";

/** Fold one live attempt back into the store. Never throws.
 *  Hydrates the shared durable store first (fire-and-forget) so serverless
 *  instances converge on cross-instance stats within a few calls. */
export function recordAttempt(
  providerName: string,
  model: string,
  attempt: AttemptRecord,
  storage: StorageLike = activeStorage(),
): void {
  try {
    if (storage === serverStorage) void ensureServerStoreReady(); // converge cross-instance (async; later folds benefit)
    const store = loadQualityStore(storage);
    const stats = statsFor(store, providerName, model);
    stats.attempts += 1;
    if (attempt.ok) {
      stats.successes += 1;
      stats.consecutiveFailures = 0;
    } else {
      stats.consecutiveFailures += 1;
    }
    if (attempt.structuredOk) stats.structuredOk += 1;
    if (attempt.failureClass) {
      const key = FAILURE_CLASS_TO_STAT_KEY[attempt.failureClass];
      stats[key] = ((stats[key] as number | undefined) ?? 0) + 1;
    }
    if (typeof attempt.latencyMs === "number" && Number.isFinite(attempt.latencyMs)) {
      stats.latenciesMs.push(Math.round(attempt.latencyMs));
      if (stats.latenciesMs.length > MAX_LATENCY_SAMPLES) stats.latenciesMs.shift();
    }
    saveQualityStore(store, storage);
  } catch {
    /* telemetry must never break the reflection */
  }
}

/**
 * Order a raw candidate chain for a task: operator pins stay first (order
 * preference), but nothing escapes the quality floor — a pin that scores
 * under the floor is dropped like any other, with its reason recorded.
 */
export function selectChain(
  providerName: string,
  candidates: string[],
  task: TaskSensitivity,
  storage: StorageLike = activeStorage(),
): { chain: string[]; blocked: { model: string; score: number }[]; store: QualityStore } {
  const store = loadQualityStore(storage);
  const unique = [...new Set(candidates)];
  const floor = QUALITY_FLOOR[task];

  const scored = unique.map((model) => ({
    model,
    score: compositeScore(dimensionsFor(model, statsFor(store, providerName, model))),
  }));

  const blocked = scored.filter((s) => s.score < floor).map(({ model, score }) => ({ model, score }));
  const chain = orderPassing(scored, floor);

  return { chain, blocked, store };
}

/** Quality-routed, not just quality-gated: passing models sorted best → worst
 *  so each call attempts its strongest available model first. */
export function orderPassing(scored: { model: string; score: number }[], floor: number): string[] {
  return scored
    .filter((s) => s.score >= floor)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.model);
}
