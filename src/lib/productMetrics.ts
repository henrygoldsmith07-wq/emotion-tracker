// productMetrics.ts — privacy-respecting, entirely local product measurement.
//
// Reflect's real-world validation question is "does the loop close?", not "how
// long do people scroll". Every metric here is computed on-device from the
// entries the user already owns: nothing is uploaded, nothing is counted for
// its own sake, and the headline metric is the closed-loop rate.
//
//   closed-loop rate = completed Reality Checks / eligible completed reflections
//
// "Eligible" means completed and old enough for its check-in to have come due
// (its follow-up date has passed, or it never set one and is at least
// CLOSED_LOOP_ELIGIBLE_DAYS old). A reflection written yesterday with a
// check-in next week is not a failure yet, and counting it as one would make
// the number dishonest.
//
// Deliberately absent: streaks, time-on-app, sessions, notification clicks,
// or anything measuring engagement rather than learning.

import type { Entry } from "./types";
import { parseLocalDate } from "./localDate";

/** A completed reflection counts toward the denominator only once it is old
 *  enough that its check-in should have happened. */
export const CLOSED_LOOP_ELIGIBLE_DAYS = 7;

export interface ProductMetrics {
  /** Core metric — see module doc for the exact definition. */
  closedLoopRate: number | null;
  /** Completed Reality Checks (entries with a recorded verdict). */
  closedLoops: number;
  /** Completed reflections whose check-in window has passed. */
  eligibleReflections: number;
  /** Quick reflections started and completed. */
  quickStarted: number;
  quickCompleted: number;
  quickCompletionRate: number | null;
  fullStarted: number;
  fullCompleted: number;
  fullCompletionRate: number | null;
  /** Median wall-clock seconds for a completed Quick reflection, when the
   *  session was continuous (durationMs recorded). */
  quickMedianSeconds: number | null;
  /** Median wall-clock seconds for a completed Reality Check session. */
  realityCheckMedianSeconds: number | null;
  /** Locked predictions later resolved. */
  predictionsLocked: number;
  predictionsResolved: number;
  predictionResolutionRate: number | null;
  /** Reflections whose evidence supports at least one Learn insight. */
  reflectionsInLearnInsights: number;
  /** Rejected/dismissed generated patterns vs patterns ever shown. */
  patternCorrections: number;
  /** Median days between successive completed reflections, when 2+. */
  repeatUseMedianDays: number | null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

/** Is a completed reflection old enough that its Reality Check should exist? */
export function isCheckEligible(entry: Entry, now = new Date()): boolean {
  if (entry.status !== "complete" || !entry.summary) return false;
  const followUp = entry.summary.trace.followUpAt;
  const createdMs = new Date(entry.createdAt).getTime();
  if (!Number.isFinite(createdMs)) return false;

  if (followUp) {
    // The check-in date is a LOCAL calendar day, so eligibility starts at the
    // beginning of that day in the user's own calendar. Reading it as UTC
    // midnight counted reflections as eligible hours before their check-in was
    // even due — which inflates the denominator of the closed-loop rate.
    const due = parseLocalDate(followUp);
    return due !== null && due.getTime() <= now.getTime();
  }
  // No check-in date: give it the standard window before counting it.
  return now.getTime() - createdMs >= CLOSED_LOOP_ELIGIBLE_DAYS * 86_400_000;
}

export function hasClosedLoop(entry: Entry): boolean {
  return Boolean(entry.status === "complete" && entry.summary && entry.longitudinalReview?.assumptionVerdict);
}

export function computeProductMetrics(
  entries: readonly Entry[],
  patternCorrections = 0,
  insightsEntryIds: readonly string[] = [],
  now = new Date(),
): ProductMetrics {
  const completed = entries.filter((e) => e.status === "complete" && e.summary);
  const eligible = completed.filter((e) => isCheckEligible(e, now));
  const closedLoops = completed.filter(hasClosedLoop);

  const quick = completed.filter((e) => (e.mode ?? "full") === "quick");
  const full = completed.filter((e) => (e.mode ?? "full") === "full");
  const quickStarted = entries.filter((e) => (e.mode ?? "full") === "quick").length;
  const fullStarted = entries.filter((e) => (e.mode ?? "full") === "full").length;

  const quickDurations = quick
    .map((e) => e.durationMs)
    .filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms))
    .map((ms) => ms / 1000);

  const checkDurations = closedLoops
    .map((e) => e.longitudinalReview?.durationMs)
    .filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms))
    .map((ms) => ms / 1000);

  const locked = entries.filter((e) => e.prediction && !e.prediction.withdrawnAt);
  const resolved = locked.filter((e) => e.prediction!.outcome != null);

  const completedTimes = completed
    .map((e) => new Date(e.createdAt).getTime())
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let i = 1; i < completedTimes.length; i++) {
    gaps.push((completedTimes[i] - completedTimes[i - 1]) / 86_400_000);
  }

  return {
    closedLoopRate: rate(closedLoops.length, eligible.length),
    closedLoops: closedLoops.length,
    eligibleReflections: eligible.length,
    quickStarted,
    quickCompleted: quick.length,
    quickCompletionRate: rate(quick.length, quickStarted),
    fullStarted,
    fullCompleted: full.length,
    fullCompletionRate: rate(full.length, fullStarted),
    quickMedianSeconds: median(quickDurations),
    realityCheckMedianSeconds: median(checkDurations),
    predictionsLocked: locked.length,
    predictionsResolved: resolved.length,
    predictionResolutionRate: rate(resolved.length, locked.length),
    reflectionsInLearnInsights: new Set(insightsEntryIds).size,
    patternCorrections,
    repeatUseMedianDays: median(gaps),
  };
}

/** Plain-language definition of the headline metric, for docs and Settings. */
export const CLOSED_LOOP_RATE_DEFINITION =
  "Closed-loop rate = completed Reality Checks ÷ eligible completed reflections. " +
  "A reflection is eligible once its check-in date has passed (or, without a date, once it is a week old). " +
  "It measures how often the loop closes — not how much people write.";
