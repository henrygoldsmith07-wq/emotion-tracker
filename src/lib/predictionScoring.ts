// predictionScoring.ts — scores REAL precommitted predictions against their
// outcomes. This is personal FORECAST calibration ("I think they will reply by
// Friday; 70%") and is deliberately kept separate from interpretation
// calibration (lib/selfCalibration.ts, lib/confidenceCalibration.ts), which
// scores how well Reflect's READINGS held up later. The two are never averaged.
//
// Design decisions (deliberate, documented):
//
// - Probability bands: <50%, 50–69%, 70–89%, 90–100%. Wide enough that each
//   band accumulates usable n at realistic personal-forecast volumes, while
//   separating "coin-flip" from "fairly sure" from "near-certain".
// - Sample-size stages: n<5 → "not enough history"; 5–14 → "early pattern"
//   (counts shown forward, percentages de-emphasised); n≥15 → descriptive
//   calibration WITH uncertainty. Chosen so a single lucky/unlucky case can
//   never produce a confident-sounding percentage (3 cases can read "67%").
// - Uncertainty: Wilson score intervals (95%) on every reported rate — 2/3
//   and 20/30 must never look equally informative.
// - Coverage: accuracy computed ONLY over resolved predictions, so the report
//   always shows how many predictions were made, due, resolved, unresolved
//   and expired. A cherry-picked resolved subset cannot present itself as
//   "your accuracy" without its denominator.
// - Brier score is the primary aggregate for binary outcomes; accuracy and
//   discrimination are secondary. "partial" outcomes are excluded from the
//   binary math and reported separately rather than forced to 0 or 1.

import type { Entry, PredictionOutcome, PredictionRecord } from "./types";
import { assessPrediction } from "./falsifiability";
import { parseLocalDate } from "./localDate";

/**
 * Frozen mechanics contract for scoring personal forecasts. Bumped ONLY when
 * the metric definitions below change — records store the version they were
 * locked under (PredictionRecord.scoringVersion) so a future change can never
 * silently re-score commitments that were evaluated under different rules.
 *
 * v1: Brier = mean (p − y)² over binary-resolved predictions; probability
 * bands <50 / 50–69 / 70–89 / 90+; Wilson intervals z=1.96; sample-size
 * stages 5 / 15; "partial" outcomes excluded from binary math; withdrawn
 * commitments excluded from scoring and reported in the funnel.
 *
 * v2: adds the UNINFORMATIVE exclusion (lib/falsifiability.ts). A commitment
 * that cannot discriminate between outcomes — unfalsifiable wording
 * ("it'll be fine") or so self-determined that landing it only proves
 * follow-through ("I will send the email") — carries no information about
 * whether the user's reading of the situation was good. Including those would
 * let Brier be improved by predicting less. They are EXCLUDED from scoring
 * and COUNTED in the funnel under `uninformative`, exactly like withdrawn
 * commitments: the denominator can never quietly shrink to flatter the user.
 */
export const SCORING_VERSION = 2 as const;

/** Deliberate stage thresholds — see module docblock. Do not tweak casually;
 *  consumer wording depends on these exact cut-points. */
export const STAGE_THRESHOLDS = {
  /** Below this many scored predictions: "not enough history", full stop. */
  INSUFFICIENT_BELOW: 5,
  /** Below this: "early pattern" — show counts first, percentage secondary. */
  EARLY_BELOW: 15,
} as const;

export type CalibrationStage = "insufficient" | "early" | "descriptive";

export function calibrationStage(scored: number): CalibrationStage {
  if (scored < STAGE_THRESHOLDS.INSUFFICIENT_BELOW) return "insufficient";
  if (scored < STAGE_THRESHOLDS.EARLY_BELOW) return "early";
  return "descriptive";
}

// ── normalisation ────────────────────────────────────────────────────────

/**
 * Normalise any stored prediction shape into a v2 PredictionRecord IN MEMORY.
 * v1 entries (statement/confidence/horizonAt/direction/contextTag/recordedAt)
 * gain derived id/targetOutcome/window fields without rewriting stored data —
 * old journals stay byte-identical on disk and score alongside new records.
 */
export function normalizePredictionRecord(raw: unknown, entryId: string, fallbackDate: string): PredictionRecord | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const statement = typeof p.statement === "string" && p.statement.trim() ? p.statement : null;
  if (!statement) return null;
  const createdAt =
    typeof p.createdAt === "string" && !Number.isNaN(new Date(p.createdAt).getTime())
      ? (p.createdAt as string)
      : typeof p.recordedAt === "string" && !Number.isNaN(new Date(p.recordedAt).getTime())
        ? (p.recordedAt as string)
        : fallbackDate;
  const createdMs = new Date(createdAt).getTime();
  const rawWindow =
    typeof p.windowEndsAt === "string" && p.windowEndsAt
      ? p.windowEndsAt
      : typeof p.horizonAt === "string" && p.horizonAt
        ? p.horizonAt
        : null;
  const rawWindowMs = rawWindow ? (parseLocalDate(rawWindow)?.getTime() ?? NaN) : NaN;
  // A forecast window cannot close before the forecast was made.
  const windowEndsAt =
    rawWindow && Number.isFinite(rawWindowMs) && rawWindowMs >= createdMs
      ? rawWindow
      : null;

  const rawOutcome =
    p.outcome === "happened" || p.outcome === "partial" || p.outcome === "not_happened"
      ? p.outcome
      : null;
  const rawResolvedAt =
    typeof p.resolvedAt === "string" && !Number.isNaN(new Date(p.resolvedAt).getTime())
      ? p.resolvedAt
      : null;
  const resolvedMs = rawResolvedAt ? new Date(rawResolvedAt).getTime() : NaN;
  const windowMs = windowEndsAt ? (parseLocalDate(windowEndsAt)?.getTime() ?? NaN) : NaN;
  const resolutionValid =
    rawOutcome !== null &&
    rawResolvedAt !== null &&
    Number.isFinite(windowMs) &&
    Number.isFinite(resolvedMs) &&
    resolvedMs >= windowMs &&
    resolvedMs >= createdMs;
  const outcome = resolutionValid ? rawOutcome : null;
  const resolvedAt = outcome ? rawResolvedAt : null;

  const rawWithdrawnAt =
    typeof p.withdrawnAt === "string" && !Number.isNaN(new Date(p.withdrawnAt).getTime())
      ? p.withdrawnAt
      : null;
  const withdrawnMs = rawWithdrawnAt ? new Date(rawWithdrawnAt).getTime() : NaN;
  const withdrawalValid =
    rawWithdrawnAt !== null &&
    Number.isFinite(withdrawnMs) &&
    withdrawnMs >= createdMs &&
    (!Number.isFinite(windowMs) || withdrawnMs < windowMs);
  const withdrawnAt = outcome ? null : withdrawalValid ? rawWithdrawnAt : null;

  return {
    schemaVersion: 2,
    id: typeof p.id === "string" && p.id ? p.id : `${entryId}-pred`,
    entryId: entryId,
    createdAt,
    statement,
    targetOutcome:
      typeof p.targetOutcome === "string" && p.targetOutcome.trim()
        ? p.targetOutcome
        : statement,
    windowEndsAt,
    confidence:
      typeof p.confidence === "number" && Number.isFinite(p.confidence)
        ? Math.min(Math.max(p.confidence, 0), 1)
        : null,
    resolutionRule: typeof p.resolutionRule === "string" ? p.resolutionRule : null,
    direction:
      p.direction === "improve" || p.direction === "worsen" || p.direction === "no_change"
        ? p.direction
        : null,
    contextTag: typeof p.contextTag === "string" ? p.contextTag : null,
    outcome,
    resolvedAt,
    notes: typeof p.notes === "string" ? p.notes : null,
    withdrawnAt,
    scoringVersion: typeof p.scoringVersion === "number" && Number.isFinite(p.scoringVersion) ? p.scoringVersion : null,
    studyArm: typeof p.studyArm === "string" && (p.studyArm === "A_feedback" || p.studyArm === "B_no_feedback") ? p.studyArm : null,
  };
}

function parseDay(s: string | null | undefined): number {
  // A window the user set is a LOCAL calendar day, so it is read as one.
  const parsed = parseLocalDate(s);
  return parsed ? parsed.getTime() : NaN;
}

/** Legacy ratings map onto outcomes so pre-v2 reviews still count. */
export function ratingToOutcome(rating: string | null | undefined): PredictionOutcome | null {
  if (rating === "accurate") return "happened";
  if (rating === "partial") return "partial";
  if (rating === "inaccurate") return "not_happened";
  return null; // not_testable stays unresolved — honestly
}

export interface ScoredPrediction {
  entryId: string;
  /** The LIVE commitment on the entry — never a withdrawn revision. */
  record: PredictionRecord;
  /** Effective outcome: record outcome, else legacy rating mapping. */
  outcome: PredictionOutcome | null;
}

/** All entries carrying a normalisable LIVE prediction record. */
export function collectPredictions(entries: Entry[]): ScoredPrediction[] {
  const out: ScoredPrediction[] = [];
  for (const e of entries) {
    const record = normalizePredictionRecord(e.prediction, e.id, e.createdAt);
    if (!record || record.withdrawnAt) continue;
    const legacy = ratingToOutcome(e.longitudinalReview?.predictionRating ?? null);
    out.push({ entryId: e.id, record, outcome: record.outcome ?? legacy });
  }
  return out.sort((a, b) => (parseDay(a.record.createdAt) || 0) - (parseDay(b.record.createdAt) || 0));
}

/**
 * Withdrawn commitments — earlier forecasts that were superseded by a new
 * record BEFORE their window closed. Never scored, never deleted: they are
 * counted in the funnel so changing your mind cannot quietly shrink the
 * denominator (selective-revision bias).
 */
export function collectWithdrawn(entries: Entry[]): { entryId: string; record: PredictionRecord }[] {
  const out: { entryId: string; record: PredictionRecord }[] = [];
  for (const e of entries) {
    for (const raw of e.predictionHistory ?? []) {
      const record = normalizePredictionRecord(raw, e.id, e.createdAt);
      if (!record) continue;
      // A withdrawn record must have been withdrawn BEFORE maturity; anything
      // else would be an illegal post-window edit smuggled through history.
      const end = parseDay(record.windowEndsAt);
      const wd = parseDay(record.withdrawnAt ?? null);
      if (!record.withdrawnAt) continue;
      if (!Number.isNaN(end) && !Number.isNaN(wd) && wd >= end) continue;
      out.push({ entryId: e.id, record });
    }
  }
  return out;
}

// ── resolution funnel ────────────────────────────────────────────────────

export interface ResolutionFunnel {
  /** Every commitment ever locked, including withdrawn ones. */
  made: number;
  withStatedProbability: number;
  /** Window ended (or outcome recorded) — the honest denominator behind any rate. */
  matured: number;
  resolved: number;
  /** Matured but no outcome recorded. Self-selection risk lives here. */
  unresolved: number;
  couldNotTest: number;
  partial: number;
  /** Still inside their window. */
  open: number;
  /** Superseded before maturity — visible, counted, never scored. */
  withdrawn: number;
  /** Locked commitments that carry no information about a reading (v2). */
  uninformative: number;
  /** Resolved ÷ matured. Low coverage = rates lean on what got resolved. */
  coverage: number | null;
}

/**
 * The pessimistic-forecast core, over raw entries.
 *
 * `adaptivePrompt` and `learningInsights` each open-coded this filter — same
 * four predicates, duplicated — so they will drift apart the moment one is
 * edited. They now share this.
 *
 * What is deliberately NOT shared:
 *
 * - The floors on top. The prediction-step nudge fires at 2 checked cases; the
 *   Learn insight needs 2 for the group and 2 that specifically did not
 *   happen; the calibration report needs 3, because it is making a scored
 *   claim rather than offering a prompt. Those differences are decisions, not
 *   drift.
 * - `predictionCalibration.ts` does not use this. It works on normalised
 *   `ScoredPair`s, which have already dropped predictions that cannot be
 *   scored (unfalsifiable, self-determined). Counting those into a scored
 *   claim would be wrong; counting them into a plain "what you predicted"
 *   observation is not.
 */
export function pessimisticForecasts(entries: readonly Entry[]): Entry[] {
  return entries.filter(
    (e) =>
      e.prediction != null &&
      !e.prediction.withdrawnAt &&
      e.prediction.direction === "worsen" &&
      e.prediction.outcome != null,
  );
}

export function resolutionFunnel(entries: Entry[], now = new Date()): ResolutionFunnel {
  const all = collectPredictions(entries);
  const withdrawnRecords = collectWithdrawn(entries);
  const t = now.getTime();
  let matured = 0;
  let open = 0;
  let resolved = 0;
  let partial = 0;
  let unresolved = 0;
  let couldNotTest = 0;
  let uninformative = 0;
  for (const sp of all) {
    if (!isInformative(sp.record)) {
      // Counted so the denominator can't shrink, but never scored.
      uninformative++;
      const endU = parseDay(sp.record.windowEndsAt);
      const pastU = !Number.isNaN(endU) && endU <= t;
      if (sp.outcome || pastU) matured++;
      else open++;
      continue;
    }
    const end = parseDay(sp.record.windowEndsAt);
    const pastWindow = !Number.isNaN(end) && end <= t;
    if (sp.outcome) {
      resolved++;
      if (sp.outcome === "partial") partial++;
      matured++; // an outcome exists either way — it counts toward coverage
    } else {
      const rating = entries.find((x) => x.id === sp.entryId)?.longitudinalReview?.predictionRating ?? null;
      if (rating === "not_testable") {
        // Explicitly marked untestable — tracked, never silently dropped. It
        // is still MATURED (the window closed or a review happened), so it
        // stays in the denominator behind coverage. Counting it into
        // `unresolved` would misreport it as a missed commitment that could
        // still be resolved, so it is carried in the `couldNotTest` bucket and
        // excluded from resolved — but it is never dropped from `matured`,
        // because "I couldn't test this" must not improve your coverage rate.
        couldNotTest++;
        matured++;
        continue;
      }
      if (pastWindow) {
        unresolved++;
        matured++;
      } else {
        open++;
      }
    }
  }
  return {
    made: all.length + withdrawnRecords.length,
    withStatedProbability: all.filter((sp) => sp.record.confidence != null).length,
    matured,
    resolved,
    unresolved,
    couldNotTest,
    partial,
    open,
    withdrawn: withdrawnRecords.length,
    uninformative,
    coverage: matured > 0 ? resolved / matured : null,
  };
}

// ── binary scoring ───────────────────────────────────────────────────────

export interface BinaryPair {
  id: string;
  p: number; // stated probability 0..1
  y: 0 | 1; // 1 = happened
}

/** Binary pairs for Brier/band math. "partial" outcomes, withdrawn
 *  commitments, and UNINFORMATIVE commitments (v2) are deliberately excluded
 *  — no informal partial credit, and no credit for unfalsifiable or
 *  self-determined predictions. */
export function binaryPairs(entries: Entry[]): BinaryPair[] {
  const out: BinaryPair[] = [];
  for (const sp of collectPredictions(entries)) {
    if (sp.record.confidence == null) continue;
    if (!isInformative(sp.record)) continue;
    if (sp.outcome === "happened") out.push({ id: sp.entryId, p: sp.record.confidence, y: 1 });
    else if (sp.outcome === "not_happened") out.push({ id: sp.entryId, p: sp.record.confidence, y: 0 });
  }
  return out;
}

/**
 * Whether a locked commitment carries information about whether the user's
 * reading was good. Delegated to lib/falsifiability.ts so the UI warning and
 * the scoring gate can never disagree about what counts.
 */
export function isInformative(record: Pick<PredictionRecord, "statement">): boolean {
  return !assessPrediction(record.statement).uninformative;
}

/** Mean (p − outcome)² — the headline quality metric. Returns null with no pairs. */
export function brierScore(pairs: BinaryPair[]): number | null {
  if (pairs.length === 0) return null;
  return pairs.reduce((s, x) => s + (x.p - x.y) ** 2, 0) / pairs.length;
}

/**
 * mean(p − outcome): average OVER/UNDERCONFIDENCE only. A value near zero
 * says the probabilities were balanced on average — it does NOT say they
 * were good. 90%→miss and 10%→hit repeated equally also averages to zero
 * while being terrible; Brier catches what this hides.
 */
export function averageConfidenceBias(pairs: BinaryPair[]): number | null {
  if (pairs.length === 0) return null;
  return pairs.reduce((s, x) => s + (x.p - x.y), 0) / pairs.length;
}

/** Secondary: share of binary-resolved predictions where it happened. */
export function happenedRate(pairs: BinaryPair[]): { rate: number | null; ci: [number, number] | null; n: number } {
  const n = pairs.length;
  if (n === 0) return { rate: null, ci: null, n };
  const k = pairs.reduce((s, x) => s + x.y, 0);
  return { rate: k / n, ci: wilsonInterval(k, n), n };
}

/** Wilson score interval (95%). 2/3 and 20/30 get very different widths. */
export function wilsonInterval(successes: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 1];
  const phat = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = phat + (z * z) / (2 * n);
  const spread = z * Math.sqrt((phat * (1 - phat) + (z * z) / (4 * n)) / n);
  return [Math.max(0, (centre - spread) / denom), Math.min(1, (centre + spread) / denom)];
}

// Probability bands — deliberate cut-points, see module docblock.
const PROB_BANDS: { key: string; label: string; min: number; maxUpTo: number }[] = [
  { key: "under50", label: "<50%", min: 0, maxUpTo: 0.5 },
  { key: "fiftyToSixtyNine", label: "50–69%", min: 0.5, maxUpTo: 0.7 },
  { key: "seventyToEightyNine", label: "70–89%", min: 0.7, maxUpTo: 0.9 },
  { key: "ninetyPlus", label: "90%+", min: 0.9, maxUpTo: 1.0000001 },
];

export interface ProbBandStats {
  key: string;
  label: string;
  n: number;
  avgStated: number | null;
  happenedRate: number | null;
  ci: [number, number] | null;
  /** avgStated − happenedRate; positive ⇒ that band ran hot (overconfident). */
  gap: number | null;
}

export function bandCalibration(pairs: BinaryPair[]): ProbBandStats[] {
  return PROB_BANDS.map((band) => {
    const items = pairs.filter((x) => x.p >= band.min && x.p < band.maxUpTo);
    const n = items.length;
    if (n === 0) return { key: band.key, label: band.label, n: 0, avgStated: null, happenedRate: null, ci: null, gap: null };
    const avgStated = items.reduce((s, x) => s + x.p, 0) / n;
    const h = happenedRate(items);
    return { key: band.key, label: band.label, n, avgStated, happenedRate: h.rate, ci: h.ci, gap: h.rate == null ? null : avgStated - h.rate };
  });
}

/**
 * Discrimination: do higher probabilities actually separate hits from misses?
 * Reported only with ≥5 on each side — below that it is noise dressed as a stat.
 */
export function discrimination(pairs: BinaryPair[]): { value: number | null; nHits: number; nMisses: number; note: string | null } {
  const hits = pairs.filter((x) => x.y === 1).map((x) => x.p);
  const misses = pairs.filter((x) => x.y === 0).map((x) => x.p);
  if (hits.length < 5 || misses.length < 5) {
    return { value: null, nHits: hits.length, nMisses: misses.length, note: null };
  }
  const meanHits = hits.reduce((s, v) => s + v, 0) / hits.length;
  const meanMisses = misses.reduce((s, v) => s + v, 0) / misses.length;
  return { value: meanHits - meanMisses, nHits: hits.length, nMisses: misses.length, note: null };
}

// ── does calibration IMPROVE? (the product hypothesis, instrumented) ────

export interface BrierTrajectory {
  n: number;
  earlyBrier: number | null;
  lateBrier: number | null;
  /** early − late; positive ⇒ errors shrank over time. */
  improvement: number | null;
  note: string;
}

/** Split resolved predictions chronologically by WHEN THEY WERE MADE and
 *  compare Brier across halves. Hedged wording: an observed shift is an early
 *  sign, never proof that the loop caused it. */
export function brierTrajectory(pairs: BinaryPair[], timestamps: { id: string; createdAt: string }[]): BrierTrajectory {
  const byTime = [...timestamps].sort((a, b) => (parseDay(a.createdAt) || 0) - (parseDay(b.createdAt) || 0));
  const ordered = byTime
    .map((t) => pairs.find((p) => p.id === t.id))
    .filter((p): p is BinaryPair => Boolean(p));
  if (ordered.length < 6) {
    return { n: ordered.length, earlyBrier: null, lateBrier: null, improvement: null, note: `Trajectory tracking starts at 6 scored predictions — ${ordered.length} so far.` };
  }
  const half = Math.floor(ordered.length / 2);
  const early = brierScore(ordered.slice(0, half));
  const late = brierScore(ordered.slice(half));
  const improvement = early != null && late != null ? early - late : null;
  const fmt = (v: number | null) => (v == null ? "—" : lite(v).toFixed(2));
  let note: string;
  if (improvement != null && improvement > 0.02) {
    note = `Average forecast error narrowed from ${fmt(early)} to ${fmt(late)} between earlier and later predictions — an early sign worth watching, not proof yet.`;
  } else if (improvement != null && improvement < -0.02) {
    note = `Average forecast error widened from ${fmt(early)} to ${fmt(late)} between earlier and later predictions — worth noticing, not a verdict.`;
  } else {
    note = `Forecast error is holding steady around ${fmt(late)}.`;
  }
  return { n: ordered.length, earlyBrier: early, lateBrier: late, improvement, note };
}

function lite(v: number): number {
  return Math.round(v * 100) / 100;
}
