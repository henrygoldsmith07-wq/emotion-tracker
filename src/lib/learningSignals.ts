// learningSignals.ts — the four things Patterns should actually answer.
//
// "Patterns" used to open with a streak counter and a 14-day bar chart. Both
// measure how often someone opened the app, which is not evidence about their
// thinking, and both create a reason to use Reflect on a day with nothing worth
// reflecting on. A tool that rewards logging is eventually used for logging.
//
// This module computes the signals that DO carry information, all of them
// derived from the predict → test → learn loop rather than from usage:
//
//   1. assumptions later shown to be unsupported
//   2. predictions still awaiting an outcome
//   3. confidence versus reality (the calibration gap)
//   4. actions associated with better outcomes
//
// Every number here is paired with an n and an explicit "not enough data"
// state. A pattern with two instances is not a pattern, and saying so is more
// useful than a confident bar chart.

import type { Entry } from "./types";
import { isInformative } from "./predictionScoring";
import { localDaysBetween, parseLocalDate } from "./localDate";

/** Below this many independent instances, nothing is claimed. */
export const MIN_INSTANCES_FOR_CLAIM = 3;

export interface UnsupportedAssumption {
  entryId: string;
  createdAt: string;
  /** The user's own words for the assumption that did not hold. */
  assumption: string;
}

export interface AwaitingOutcome {
  entryId: string;
  statement: string;
  windowEndsAt: string | null;
  /** Days past the window with no outcome recorded. 0 when not yet due. */
  daysOverdue: number;
  /** Has the window actually closed? Distinguishes "overdue" from "due <date>". */
  matured: boolean;
  /** The commitment could not have discriminated between outcomes either way. */
  uninformative: boolean;
}

function hasReview(entry: Entry): boolean {
  const r = entry.longitudinalReview;
  return Boolean(r && (r.actualOutcome || r.assumptionVerdict || r.predictionRating));
}

/** Assumptions the user later marked unsupported (or only partly supported).
 *  These are the highest-value thing in the whole app: the moment the story
 *  you told yourself is contradicted by what actually happened. */
export function unsupportedAssumptions(entries: readonly Entry[]): UnsupportedAssumption[] {
  const out: UnsupportedAssumption[] = [];
  for (const entry of entries) {
    const verdict = entry.longitudinalReview?.assumptionVerdict;
    if (verdict !== "unsupported" && verdict !== "partial") continue;
    const assumptions = entry.summary?.trace.assumptions ?? [];
    for (const assumption of assumptions) {
      if (!assumption.trim()) continue;
      out.push({ entryId: entry.id, createdAt: entry.createdAt, assumption });
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Locked forecasts whose window has closed with no outcome recorded.
 *  Each one is an open question about the user's own reasoning, so it is
 *  surfaced rather than left to rot silently in the denominator. */
export function predictionsAwaitingOutcome(entries: readonly Entry[], now = new Date()): AwaitingOutcome[] {
  const out: AwaitingOutcome[] = [];
  for (const entry of entries) {
    const record = entry.prediction;
    if (!record || record.withdrawnAt) continue;
    if (record.outcome) continue;
    const review = entry.longitudinalReview;
    if (review?.predictionRating && review.predictionRating !== "not_testable") continue;
    const window = record.windowEndsAt ? parseLocalDate(record.windowEndsAt) : null;
    const validWindow = window !== null;
    // Whole local days, rounded rather than floored: across a daylight-saving
    // boundary two local midnights can be 23 or 25 hours apart, and flooring
    // would count a 7-day-old window as 6 days old.
    const daysOverdue = validWindow ? (localDaysBetween(window, now) ?? 0) : 0;
    out.push({
      entryId: entry.id,
      statement: record.statement,
      windowEndsAt: record.windowEndsAt,
      daysOverdue: Math.max(0, daysOverdue),
      matured: Boolean(validWindow) && daysOverdue >= 0,
      uninformative: !isInformative(record),
    });
  }
  // Most-overdue first, then still-to-come, then by entry id for stability.
  return out.sort(
    (a, b) =>
      Number(b.matured) - Number(a.matured) ||
      b.daysOverdue - a.daysOverdue ||
      a.entryId.localeCompare(b.entryId),
  );
}

export interface ConfidenceReality {
  /** Predictions that were both given a probability and later resolved. */
  scored: number;
  /** Mean stated probability, 0..1. */
  said: number | null;
  /** Mean observed outcome, 0..1 (partial counts as 0.5). */
  reality: number | null;
  /** said − reality. Positive means you talked yourself into it. */
  gap: number | null;
  /** Human wording. Never a diagnosis, never advice. */
  reading: string;
}

function outcomeValue(outcome: string): number {
  if (outcome === "happened") return 1;
  if (outcome === "partial") return 0.5;
  return 0;
}

/** What the user predicted versus what happened. This is the only honest
 *  answer to "am I good at predicting?" and it is deliberately reported as a
 *  signed gap rather than a score. */
export function confidenceVsReality(entries: readonly Entry[]): ConfidenceReality {
  const said: number[] = [];
  const reality: number[] = [];
  for (const entry of entries) {
    const record = entry.prediction;
    if (!record || record.withdrawnAt) continue;
    if (record.outcome === null || typeof record.confidence !== "number") continue;
    // Same exclusion as Brier (lib/predictionScoring.ts v2): a commitment that
    // could not discriminate either way would flatter this gap just as it
    // would flatter the Brier score.
    if (!isInformative(record)) continue;
    said.push(record.confidence);
    reality.push(outcomeValue(record.outcome));
  }
  const scored = said.length;
  if (scored === 0) {
    return {
      scored: 0,
      said: null,
      reality: null,
      gap: null,
      reading: "No predictions have been both locked and resolved yet. The gap appears once a few come back.",
    };
  }
  const saidMean = said.reduce((a, b) => a + b, 0) / scored;
  const realityMean = reality.reduce((a, b) => a + b, 0) / scored;
  const gap = saidMean - realityMean;
  const caveat = scored < MIN_INSTANCES_FOR_CLAIM
    ? ` Only ${scored} prediction${scored === 1 ? "" : "s"} so far — too few to conclude anything from.`
    : "";
  return {
    scored,
    said: saidMean,
    reality: realityMean,
    gap,
    reading:
      gap > 0.1
        // Stated as an average difference between two rates, never as a trend or
        // a skill gap: the mean of N locked predictions says nothing about a
        // direction, and "40 points" on a 0–1 scale overstates what it is.
        ? `The probabilities you set have averaged ${Math.round(gap * 100)} percentage points above the outcomes you recorded.${caveat}`
        : gap < -0.1
          ? `The outcomes you recorded have averaged ${Math.round(-gap * 100)} percentage points above the probabilities you set.${caveat}`
          : `Your stated probabilities and recorded outcomes have been close.${caveat}`,
  };
}

/** Actions the user actually took, paired with whether the assumption held.
 *  Reported as counts, never as a recommendation: "these two are associated
 *  with better outcomes so far" is a claim; "you should do X" is not
 *  something this data can support. */
export function actionOutcomes(entries: readonly Entry[]): {
  associatedWithBetter: { action: string; count: number }[];
  associatedWithWorse: { action: string; count: number }[];
  unreviewed: number;
} {
  const better = new Map<string, number>();
  const worse = new Map<string, number>();
  let unreviewed = 0;
  for (const entry of entries) {
    const review = entry.longitudinalReview;
    const action = review?.actualActionTaken?.trim();
    const intended = entry.summary?.trace.intendedAction?.trim();
    const verb = (action || intended || "").trim();
    if (!verb) continue;
    const verdict = review?.assumptionVerdict;
    if (!verdict) {
      unreviewed++;
      continue;
    }
    const target = verdict === "supported" ? better : verdict === "unsupported" ? worse : null;
    if (!target) continue;
    target.set(verb, (target.get(verb) ?? 0) + 1);
  }
  const rank = (m: Map<string, number>) =>
    [...m.entries()].map(([action, count]) => ({ action, count })).sort((a, b) => b.count - a.count || a.action.localeCompare(b.action));
  return { associatedWithBetter: rank(better), associatedWithWorse: rank(worse), unreviewed };
}

export interface LearningSnapshot {
  completed: number;
  reviewed: number;
  /** Reflections written but never followed up. */
  awaitingReview: number;
  unsupported: UnsupportedAssumption[];
  awaitingOutcome: AwaitingOutcome[];
  confidence: ConfidenceReality;
  actions: ReturnType<typeof actionOutcomes>;
}

export function learningSnapshot(entries: readonly Entry[], now = new Date()): LearningSnapshot {
  const completed = entries.filter((e) => e.status === "complete" && e.summary);
  const reviewedCount = completed.filter(hasReview).length;
  return {
    completed: completed.length,
    reviewed: reviewedCount,
    awaitingReview: completed.length - reviewedCount,
    unsupported: unsupportedAssumptions(entries),
    awaitingOutcome: predictionsAwaitingOutcome(entries, now),
    confidence: confidenceVsReality(entries),
    actions: actionOutcomes(entries),
  };
}
