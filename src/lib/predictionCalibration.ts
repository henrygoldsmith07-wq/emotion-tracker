// predictionCalibration.ts — consumer wording over lib/predictionScoring.ts.
//
// This module answers ONE of Reflect's two calibration questions:
//   "How well calibrated have my own explicit predictions become?"
// ("How reliable have Reflect's interpretations been?" lives in
// selfCalibration.ts / confidenceCalibration.ts. The two are never averaged.)
//
// Reporting contract (deliberate):
// - BRIER is the headline quality metric. averageConfidenceBias — mean(p − y)
//   — is reported separately as over/underconfidence only. A zero bias says
//   nothing about quality: 90%→miss and 10%→hit repeated equally averages to
//   zero while being terrible, so "well calibrated" is never claimed from bias
//   alone. There is deliberately NO "well calibrated" verdict; at best we say
//   no strong miscalibration signal yet.
// - n < STAGE_THRESHOLDS.INSUFFICIENT_BELOW → "not enough history", no rates.
// - early stage → counts forward, percentages stay out of the headline.
// - descriptive stage → Brier first, then rates with Wilson intervals.
// - Nothing here is clinical evidence or a judgment of the user.

import type { Entry } from "./types";
import { issueBreakdown, uninformativeShare, type PredictionIssueKind } from "./falsifiability";
import {
  STAGE_THRESHOLDS,
  averageConfidenceBias,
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
  /** Headline metric — mean (p − y)², lower is better, chance = 0.25. */
  brier: number | null;
  /** mean(p − y): average over/underconfidence, NOT overall calibration. */
  averageConfidenceBias: number | null;
  happenedRate: number | null;
  happenedCi: [number, number] | null;
  bands: ProbBandStats[];
  discriminationValue: number | null;
  trajectory: BrierTrajectory;
  stage: CalibrationStage;
  verdict: "overconfident" | "underconfident" | "inconsistent" | "no_signal" | "insufficient";
  headline: string;
  notes: string[];
  negativeExpectation: { n: number; landedRate: number | null; note: string | null };
  /**
   * WHY commitments could not be scored, not just how many. A bare count tells
   * the user nothing actionable; "4 of your 9 were self-determined" tells them
   * what to change next time. Counts only — never a judgment of the person.
   */
  uninformative: {
    count: number;
    share: number | null;
    byIssue: Record<PredictionIssueKind, number>;
    note: string | null;
  };
}

const BIAS_THRESHOLD = 0.15;
/** Above chance (0.25): stated probabilities track outcomes worse than always
 *  saying 50% would. Never compatible with any positive calibration claim. */
const BRIER_WORSE_THAN_CHANCE = 0.25;

export function buildPredictionCalibrationReport(entries: Entry[]): PredictionCalibrationReport {
  const all = collectPredictions(entries);
  const funnel = resolutionFunnel(entries);
  const pairs = binaryPairs(entries);
  const brier = brierScore(pairs);
  const bias = averageConfidenceBias(pairs);
  const h = happenedRate(pairs);
  const bands = bandCalibration(pairs);
  const disc = discrimination(pairs);
  const stage = calibrationStage(pairs.length);

  const partials = all.filter((sp) => sp.outcome === "partial").length;

  let verdict: PredictionCalibrationReport["verdict"] = "insufficient";
  if (pairs.length >= STAGE_THRESHOLDS.INSUFFICIENT_BELOW && bias != null) {
    if (bias >= BIAS_THRESHOLD) verdict = "overconfident";
    else if (bias <= -BIAS_THRESHOLD) verdict = "underconfident";
    else if (brier != null && brier > BRIER_WORSE_THAN_CHANCE) verdict = "inconsistent";
    else verdict = "no_signal"; // includes genuinely decent Brier — still no positive claim
  }

  const landed = pairs.filter((x) => x.y === 1).length;
  const missed = pairs.length - landed;
  const brierText = brier != null ? brier.toFixed(2) : "—";
  let headline: string;
  switch (stage) {
    case "insufficient":
      headline =
        funnel.made === 0
          ? "Lock in a probability when you predict — after the window closes, compare it with what happened."
          : "There is not enough history yet — resolve a few more predictions before reading anything into this.";
      break;
    case "early":
      headline = `Early pattern: Brier ${brierText} across ${pairs.length} scored predictions — ${landed} landed, ${missed} didn't.`;
      break;
    default:
      headline = `Brier ${brierText} across ${pairs.length} scored predictions (chance = 0.25).`;
  }

  // Verdict colour, kept strictly secondary to the Brier headline.
  let verdictLine: string | null = null;
  if (verdict === "overconfident") verdictLine = "On average your probabilities ran ahead of outcomes.";
  else if (verdict === "underconfident") verdictLine = "On average your probabilities ran behind outcomes.";
  else if (verdict === "inconsistent") verdictLine = "Outcomes have been wildly out of step with stated probabilities — near-zero average bias would be misleading here, and none of this counts as calibrated.";
  else if (verdict === "no_signal" && stage === "descriptive") verdictLine = "No strong miscalibration signal yet — this is an absence of evidence, not evidence of good calibration.";

  const notes: string[] = [];
  if (pairs.length > 0) {
    notes.push(`Scored ${pairs.length} prediction${pairs.length === 1 ? "" : "s"} · Brier ${brierText}. Average confidence bias ${(bias! * 100).toFixed(0)}% (${bias! > 0 ? "overconfident" : bias! < 0 ? "underconfident" : "balanced"} on average) — measures drift, not overall quality.`);
    notes.push("Descriptive only, not clinical evidence.");
  }
  if (funnel.made > pairs.length || funnel.unresolved > 0 || funnel.withdrawn > 0) {
    notes.push(
      `${funnel.made} made · ${funnel.open} open · ${funnel.resolved} resolved${funnel.partial ? ` · ${funnel.partial} partially` : ""}${funnel.unresolved ? ` · ${funnel.unresolved} matured unresolved` : ""}${funnel.couldNotTest ? ` · ${funnel.couldNotTest} couldn't be tested` : ""}${funnel.withdrawn ? ` · ${funnel.withdrawn} withdrawn before maturity (counted, never scored)` : ""}. Rates count only resolved ones.`,
    );
  }
  if (disc.value != null) {
    notes.push("Higher probabilities have so far separated hits from misses (discrimination).");
  }

  // Expectation-drift insight: pessimistic forecasts that didn't come true.
  const doom = all.filter((sp) => sp.record.direction === "worsen" && sp.outcome != null && sp.record.confidence != null);
  let negNote: string | null = null;
  let negLandedRate: number | null = null;
  if (doom.length >= 3) {
    const acc01 = (o: typeof doom[number]["outcome"]) => (o === "happened" ? 1 : o === "partial" ? 0.5 : 0);
    negLandedRate = doom.reduce((s, sp) => s + acc01(sp.outcome), 0) / doom.length;
    if (negLandedRate <= 0.4) {
      // State the sample size. "You often expect worse outcomes than occur" is
      // a frequency claim about the person; without the n it reads as a settled
      // trait drawn from three cases. The sibling insight in learningInsights
      // names its counts for the same reason, and predictionFeedback says
      // "(N so far)". The gate below is already the strong-claim floor, so the
      // count is the whole fix — no extra caveat is needed, and adding one
      // would be unreachable.
      const landedCount = Math.round(negLandedRate * doom.length);
      negNote =
        `In ${doom.length} checked pessimistic prediction${doom.length === 1 ? "" : "s"}, the worst thing landed ${landedCount} time${landedCount === 1 ? "" : "s"} — you expected worse than what occurred.`;
    }
  }

  const timestamps = all.map((sp) => ({ id: sp.entryId, createdAt: sp.record.createdAt }));
  const trajectory = brierTrajectory(pairs, timestamps);

  // Why some commitments carry no information. Computed over the LIVE records
  // the funnel counts, so the number here can never disagree with
  // funnel.uninformative — the two would otherwise drift apart and let the
  // scored denominator quietly improve.
  const uninformativeStats = uninformativeShare(all.map((sp) => ({ statement: sp.record.statement })));
  const byIssue = issueBreakdown(all.map((sp) => ({ statement: sp.record.statement })));
  // Name the dominant weakness, in the user's terms, with what to change.
  const ISSUE_LABEL: Record<PredictionIssueKind, string> = {
    vague: "too general to be true or false",
    self_determined: "about something you control, so landing them only measured follow-through",
    unbounded_time: "given no date, so no window ever closed",
  };
  const dominant = (Object.entries(byIssue) as [PredictionIssueKind, number][])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])[0];
  const uninformativeNote =
    uninformativeStats.uninformative === 0 || !dominant
      ? null
      : `Most of them were ${ISSUE_LABEL[dominant[0]]}. They stay in the count above, but they cannot be scored — saying nothing is not the same as being right.`;

  return {
    scored: pairs.length,
    partialCount: partials,
    funnel,
    brier,
    averageConfidenceBias: bias,
    happenedRate: h.rate,
    happenedCi: h.ci,
    bands,
    discriminationValue: disc.value,
    trajectory,
    stage,
    verdict,
    headline: verdictLine ? `${headline} ${verdictLine}` : headline,
    notes,
    negativeExpectation: { n: doom.length, landedRate: negLandedRate, note: negNote },
    uninformative: {
      count: uninformativeStats.uninformative,
      share: uninformativeStats.share,
      byIssue,
      note: uninformativeNote,
    },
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
