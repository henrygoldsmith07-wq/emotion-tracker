// predictionCalibration.ts — consumer wording over lib/predictionScoring.ts.
//
// This module answers ONE of Reflect's two calibration questions:
//   "How well calibrated have my own explicit predictions become?"
// ("How reliable have Reflect's interpretations been?" lives in
// selfCalibration.ts / confidenceCalibration.ts. The two are never averaged.)
//
// Wording rules enforced here:
// - n < STAGE_THRESHOLDS.INSUFFICIENT_BELOW → "not enough history", no rates.
// - early stage → counts forward, percentages stay out of the headline.
// - descriptive stage → rates WITH Wilson intervals, hedged framing.
// - Nothing here is clinical evidence or a judgment of the user.

import type { Entry } from "./types";
import {
  STAGE_THRESHOLDS,
  bandCalibration,
  brierScore,
  brierTrajectory,
  binaryPairs,
  calibrationStage,
  collectPredictions,
  discrimination,
  happenedRate,
  resolutionFunnel,
  type BrierTrajectory,
  type CalibrationStage,
  type ProbBandStats,
  type ResolutionFunnel,
} from "./predictionScoring";

export interface PredictionCalibrationReport {
  /** Predictions that could actually be scored (stated probability + binary outcome). */
  scored: number;
  partialCount: number;
  funnel: ResolutionFunnel;
  brier: number | null;
  happenedRate: number | null;
  happenedCi: [number, number] | null;
  bands: ProbBandStats[];
  discriminationValue: number | null;
  trajectory: BrierTrajectory;
  stage: CalibrationStage;
  verdict: "overconfident" | "underconfident" | "well_calibrated" | "insufficient";
  headline: string;
  notes: string[];
  negativeExpectation: { n: number; landedRate: number | null; note: string | null };
}

const GAP_THRESHOLD = 0.15;

export function buildPredictionCalibrationReport(entries: Entry[]): PredictionCalibrationReport {
  const all = collectPredictions(entries);
  const funnel = resolutionFunnel(entries);
  const pairs = binaryPairs(entries);
  const brier = brierScore(pairs);
  const h = happenedRate(pairs);
  const bands = bandCalibration(pairs);
  const disc = discrimination(pairs);
  const stage = calibrationStage(pairs.length);

  const partials = all.filter((sp) => sp.outcome === "partial").length;
  const overallGap =
    pairs.length === 0 ? null : pairs.reduce((s, x) => s + (x.p - x.y), 0) / pairs.length;

  let verdict: PredictionCalibrationReport["verdict"] = "insufficient";
  if (pairs.length >= STAGE_THRESHOLDS.INSUFFICIENT_BELOW && overallGap != null && overallGap >= GAP_THRESHOLD) verdict = "overconfident";
  else if (pairs.length >= STAGE_THRESHOLDS.INSUFFICIENT_BELOW && overallGap != null && overallGap <= -GAP_THRESHOLD) verdict = "underconfident";
  else if (pairs.length >= STAGE_THRESHOLDS.EARLY_BELOW && overallGap != null && Math.abs(overallGap) < GAP_THRESHOLD) verdict = "well_calibrated";

  const landed = pairs.filter((x) => x.y === 1).length;
  const missed = pairs.filter((x) => x.y === 0).length;
  let headline: string;
  switch (stage) {
    case "insufficient":
      headline =
        pairs.length === 0 && funnel.made === 0
          ? "Lock in a probability when you predict — after the window closes, compare it with what happened."
          : "There is not enough history yet — resolve a few more predictions before reading anything into this.";
      break;
    case "early": {
      const suffix = verdict === "overconfident" ? " — despite fairly high confidence." : verdict === "underconfident" ? " — more than your confidence predicted." : ".";
      headline = `Early pattern so far: ${landed} of ${pairs.length} scored predictions happened, ${missed} didn't${suffix}`;
      break;
    }
    default: {
      const pctText = h.rate != null ? `${Math.round(h.rate * 100)}%` : "—";
      if (verdict === "overconfident") {
        headline = `Descriptive pattern: your confidence has been running ahead of outcomes — predictions landed about ${pctText} of the time on average.`;
      } else if (verdict === "underconfident") {
        headline = `Descriptive pattern: your predictions land more often than your confidence suggests (${pctText}).`;
      } else {
        headline = `So far your confidence lines up with outcomes across ${pairs.length} scored predictions (${pctText} landed).`;
      }
    }
  }

  const notes: string[] = [];
  if (pairs.length > 0) {
    notes.push(`Scored ${pairs.length} prediction${pairs.length === 1 ? "" : "s"} · Brier ${brier != null ? brier.toFixed(2) : "—"} (lower is better, chance = 0.25). Descriptive only, not clinical evidence.`);
  }
  if (funnel.made > pairs.length || funnel.expiredUnresolved > 0) {
    notes.push(
      `${funnel.made} made · ${funnel.open} still open · ${funnel.expiredUnresolved} past due and unresolved${funnel.partial ? ` · ${funnel.partial} partially landed` : ""}${funnel.couldNotTest ? ` · ${funnel.couldNotTest} couldn't be tested` : ""}. Rates count only resolved ones.`,
    );
  }
  if (disc.value != null) {
    notes.push("Higher probabilities have so far separated hits from misses.");
  }

  // Expectation-drift insight: pessimistic forecasts that didn't come true.
  const doom = all.filter((sp) => sp.record.direction === "worsen" && sp.outcome != null && sp.record.confidence != null);
  let negNote: string | null = null;
  let negLandedRate: number | null = null;
  if (doom.length >= 3) {
    const acc01 = (o: typeof doom[number]["outcome"]) => (o === "happened" ? 1 : o === "partial" ? 0.5 : 0);
    negLandedRate = doom.reduce((s, sp) => s + acc01(sp.outcome), 0) / doom.length;
    if (negLandedRate <= 0.4) {
      negNote = `You often expect worse outcomes than occur — most of these pessimistic predictions haven't landed that way.`;
    }
  }

  const timestamps = all.map((sp) => ({ id: sp.entryId, createdAt: sp.record.createdAt }));
  const trajectory = brierTrajectory(pairs, timestamps);

  return {
    scored: pairs.length,
    partialCount: partials,
    funnel,
    brier,
    happenedRate: h.rate,
    happenedCi: h.ci,
    bands,
    discriminationValue: disc.value,
    trajectory,
    stage,
    verdict,
    headline,
    notes,
    negativeExpectation: { n: doom.length, landedRate: negLandedRate, note: negNote },
  };
}

/**
 * Post-resolution product feedback (non-judgmental). Given the just-scored
 * probability, returns the per-line sentence plus an aggregate band line once
 * that probability band has enough history — e.g. "Your 70–89% predictions
 * have happened 61% of the time." Aggregate stays null below the stage floor.
 */
export function predictionFeedback(entries: Entry[], statedProbability: number): { personal: string; aggregate: string | null } {
  const pctStated = Math.round(statedProbability * 100);
  const personal = `You gave this ${pctStated}%.`;
  const bands = bandCalibration(binaryPairs(entries));
  const wanted =
    statedProbability < 0.5 ? "<50%" : statedProbability < 0.7 ? "50–69%" : statedProbability < 0.9 ? "70–89%" : "90%+";
  const bandStats = bands.find((b) => b.label === wanted);
  if (!bandStats || bandStats.n < STAGE_THRESHOLDS.INSUFFICIENT_BELOW || bandStats.happenedRate == null) {
    return { personal, aggregate: null };
  }
  const aggregate = `Your ${bandStats.label} predictions have happened ${Math.round(bandStats.happenedRate * 100)}% of the time (${bandStats.n} so far).`;
  return { personal, aggregate };
}
