// weeklyReview.ts — the Verified Weekly Review.
//
// A weekly summary that is fundamentally NOT a generic AI journal recap: every
// section is derived from completed Reality Checks, resolved predictions,
// assumption verdicts, repeated contexts, recorded actions and corrections.
// When the week has no evidence, sections say so or stay out entirely.
//
// Six compact sections:
//   What reality taught you · One assumption worth watching · Predictions
//   What worked · Open questions · Next experiment
//
// Pure computation over stored entries — no provider calls, no generation,
// nothing invented.

import type { Entry, LongitudinalReview } from "./types";
import { isGroupDismissed, type Correction } from "./corrections";
import { detectRecurringAssumptions } from "./longitudinal";
import { actionOutcomes, learningSnapshot } from "./learningSignals";
import { MIN_EVIDENCE_FOR_ANY_CLAIM, MIN_EVIDENCE_FOR_STRONG_CLAIM } from "./learningInsights";

/** A user-rejected group never resurfaces — including here, in the weekly
 *  review's lesson and watch-assumption claims. */
function dismissedGroup(group: { representative: string }, corrections: readonly Correction[]): boolean {
  return isGroupDismissed(group.representative, corrections);
}

export interface WeekWindow {
  start: Date;
  end: Date;
}

export function currentWeekWindow(now = new Date()): WeekWindow {
  const end = new Date(now);
  const start = new Date(now);
  start.setDate(start.getDate() - 6);
  start.setHours(0, 0, 0, 0);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

function inWindow(iso: string | null | undefined, window: WeekWindow): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) && t >= window.start.getTime() && t <= window.end.getTime();
}

export interface WeeklyPredictions {
  made: number;
  resolved: number;
  correct: number;
  partial: number;
  incorrect: number;
  open: number;
}

export interface WeeklyReview {
  window: WeekWindow;
  /** Reality Checks completed this week. */
  checkIns: number;
  /** The clearest evidence-backed lesson of the week, or null. */
  topLesson: { text: string; evidence: string; entryIds: string[] } | null;
  /** One recurring assumption worth watching, only with enough evidence. */
  watchAssumption: { text: string; evidence: string; entryIds: string[] } | null;
  predictions: WeeklyPredictions;
  /** A behaviour associated with better outcomes — labelled correlation. */
  whatWorked: { text: string; evidence: string; caveat: string; entryIds: string[] } | null;
  /** Questions without enough evidence yet. */
  openQuestions: string[];
  /** One small experiment to try next week. */
  nextExperiment: string | null;
  /** Corrections the user made this week. */
  corrections: number;
  /** True when the week had no Reality Checks at all. */
  emptyWeek: boolean;
}

function verdictOf(entry: Entry): LongitudinalReview["assumptionVerdict"] {
  return entry.longitudinalReview?.assumptionVerdict ?? null;
}

export function buildWeeklyReview(
  entries: readonly Entry[],
  correctionsCount = 0,
  now = new Date(),
  corrections: readonly import("./corrections").Correction[] = [],
): WeeklyReview {
  const window = currentWeekWindow(now);

  // Reviews completed this week (the review timestamp is when reality was
  // recorded — that is what the week is about, not when the entry was written).
  const checkedThisWeek = entries.filter((e) => inWindow(e.longitudinalReview?.reviewedAt, window));
  const predictionsMade = entries.filter(
    (e) => e.prediction && !e.prediction.withdrawnAt && inWindow(e.prediction.createdAt, window),
  );

  const preds: WeeklyPredictions = {
    made: predictionsMade.length,
    resolved: 0,
    correct: 0,
    partial: 0,
    incorrect: 0,
    open: 0,
  };
  for (const e of entries) {
    const record = e.prediction;
    if (!record || record.withdrawnAt) continue;
    if (record.outcome == null) {
      // Open predictions are a global concern, not just this week's.
      continue;
    }
    if (!inWindow(record.resolvedAt, window) && !inWindow(record.createdAt, window)) continue;
    if (inWindow(record.resolvedAt, window)) {
      preds.resolved += 1;
      if (record.outcome === "happened") preds.correct += 1;
      else if (record.outcome === "partial") preds.partial += 1;
      else preds.incorrect += 1;
    }
  }
  const snapshot = learningSnapshot(entries, now);
  preds.open = snapshot.awaitingOutcome.length;

  // ── What reality taught you ─────────────────────────────────────────
  // Clearest lesson = the most-repeated assumption whose checks contradicted
  // it this week. Only claim it with real checked cases.
  const contradictedWeek = checkedThisWeek.filter((e) => {
    const v = verdictOf(e);
    return v === "unsupported" || v === "partial";
  });
  let topLesson: WeeklyReview["topLesson"] = null;
  if (contradictedWeek.length > 0) {
    const groups = detectRecurringAssumptions(contradictedWeek, 0.4)
      .filter((g) => !dismissedGroup(g, corrections));
    const worst = groups.sort((a, b) => b.count - a.count)[0];
    if (worst && worst.count >= 1) {
      const ids = [...new Set(worst.members.map((m) => m.entryId))];
      topLesson = {
        text: `“${worst.representative.trim()}” did not hold.`,
        evidence: `${contradictedWeek.length} of this week's ${checkedThisWeek.length} check-in${checkedThisWeek.length === 1 ? "" : "s"} contradicted your read of the situation.`,
        entryIds: ids,
      };
    }
  }

  // ── One assumption worth watching (only if enough evidence) ─────────
  let watchAssumption: WeeklyReview["watchAssumption"] = null;
  {
    const groups = detectRecurringAssumptions(entries, 0.4)
      .filter((g) => !dismissedGroup(g, corrections));
    const candidate = groups
      .filter((g) => g.count >= MIN_EVIDENCE_FOR_STRONG_CLAIM)
      .sort((a, b) => b.count - a.count)[0];
    if (candidate) {
      const ids = [...new Set(candidate.members.map((m) => m.entryId))];
      watchAssumption = {
        text: `“${candidate.representative.trim()}”`,
        evidence: `Appeared ${candidate.count} times; ${ids.filter((id) => {
          const v = verdictOf(entries.find((e) => e.id === id)!);
          return v === "unsupported" || v === "partial";
        }).length} of those came back contradicted.`,
        entryIds: ids,
      };
    }
  }

  // ── What worked (correlation, labelled as such) ─────────────────────
  let whatWorked: WeeklyReview["whatWorked"] = null;
  {
    const actions = actionOutcomes(entries);
    const best = actions.associatedWithBetter.filter((a) => a.count >= MIN_EVIDENCE_FOR_ANY_CLAIM)[0];
    if (best) {
      const ids = entries
        .filter((e) => {
          const verb = (e.longitudinalReview?.actualActionTaken || e.summary?.trace.intendedAction || "").trim();
          return verb === best.action && e.longitudinalReview?.assumptionVerdict === "supported";
        })
        .map((e) => e.id);
      whatWorked = {
        text: `“${best.action}” was followed by a supported assumption ${best.count} times.`,
        evidence: `${best.count} check-in${best.count === 1 ? "" : "s"} where you took this action.`,
        caveat: "Correlation, not causation — other things differed too.",
        entryIds: ids,
      };
    }
  }

  // ── Open questions ──────────────────────────────────────────────────
  const openQuestions: string[] = [];
  if (preds.open > 0) {
    openQuestions.push(`${preds.open} prediction${preds.open === 1 ? " is" : "s are"} still waiting for an outcome.`);
  }
  const unjudged = entries.filter((e) => e.summary && e.status === "complete" && !verdictOf(e)).length;
  if (unjudged > 0) {
    openQuestions.push(`${unjudged} reflection${unjudged === 1 ? " has" : "s have"} no check-in yet, so nothing can be learned from ${unjudged === 1 ? "it" : "them"}.`);
  }

  // ── Next experiment ─────────────────────────────────────────────────
  let nextExperiment: string | null = null;
  if (contradictedWeek.length > 0) {
    nextExperiment =
      "Next time the same assumption shows up, write one concrete fact that supports it before you act on it.";
  } else if (preds.made > 0 && preds.incorrect > preds.correct) {
    nextExperiment =
      "Try one prediction this week at a lower confidence than feels right — then check it against reality.";
  } else if (checkedThisWeek.length > 0) {
    nextExperiment =
      "Pick the situation that repeats most this week and predict what will happen before it starts.";
  }

  return {
    window,
    checkIns: checkedThisWeek.length,
    topLesson,
    watchAssumption,
    predictions: preds,
    whatWorked,
    openQuestions: openQuestions.slice(0, 3),
    nextExperiment,
    corrections: correctionsCount,
    emptyWeek: checkedThisWeek.length === 0 && predictionsMade.length === 0,
  };
}
