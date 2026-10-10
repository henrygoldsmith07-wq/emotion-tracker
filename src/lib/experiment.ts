// experiment.ts — prospective calibration-feedback experiment (P3).
//
// Question: does Reflect's calibration feedback make LATER forecasts more
// accurate? Not "did average confidence equal outcome frequency" — the primary
// endpoint is the future Brier score of predictions made after enrollment.
//
// Arms:
//   A_feedback    prediction logging + calibration feedback (default product)
//   B_no_feedback prediction logging, personal calibration feedback suppressed
//                 during the study window (logging itself never stops)
//
// Ethics/mechanics:
// - Assignment happens ONLY for participants who opted into the local outcome
//   study; everyone else keeps the normal feedback experience.
// - 50/50 at the moment of the first locked prediction; persisted locally;
//   deterministic thereafter. The arm is stamped onto each prediction record
//   so analysis travels with the data and survives export.
// - Everything stays on-device; study events carry counts only.

import type { Entry } from "./types";
import {
  averageConfidenceBias,
  brierScore,
  binaryPairs,
  collectPredictions,
  discrimination,
  resolutionFunnel,
} from "./predictionScoring";

export type StudyArm = "A_feedback" | "B_no_feedback";

export const STUDY_ARM_KEY = "reflectCalibrationStudyArm";

export function getStudyArm(): StudyArm | null {
  if (typeof window === "undefined") return null;
  try {
    const v = window.localStorage.getItem(STUDY_ARM_KEY);
    return v === "A_feedback" || v === "B_no_feedback" ? v : null;
  } catch {
    return null;
  }
}

/**
 * Assign once, at first lock, for opt-in participants only. Returns null when
 * already assigned or when the user never opted into the outcome study.
 */
export function assignStudyArmIfEnrolled(isOptIn: boolean): StudyArm | null {
  const existing = getStudyArm();
  if (existing) return existing;
  if (!isOptIn || typeof window === "undefined") return null;
  const arm: StudyArm = Math.random() < 0.5 ? "A_feedback" : "B_no_feedback";
  try {
    window.localStorage.setItem(STUDY_ARM_KEY, arm);
  } catch {
    return null; // blocked storage: no assignment rather than unstable arms
  }
  return arm;
}

/**
 * Personal calibration feedback is hidden ONLY for enrolled arm-B
 * participants. Unassigned users keep the default experience.
 */
export function calibrationFeedbackEnabled(): boolean {
  return getStudyArm() !== "B_no_feedback";
}

export interface ArmStats {
  arm: StudyArm;
  scored: number;
  /** Primary endpoint: Brier over post-enrollment binary-resolved forecasts. */
  brier: number | null;
  coverage: number | null;
  happenedRate: number | null;
  discriminationValue: number | null;
  confidenceBias: number | null;
}

export interface ForecastExperimentReport {
  enrolled: boolean;
  arms: ArmStats[];
  /** Enough data to compare? Both arms need the minimum sample. */
  readable: boolean;
  note: string;
}

const MIN_PER_ARM = 5;

/**
 * Compare arms on predictions actually made under each condition. Pure:
 * reads only entry records, so it works identically on exported journals.
 */
export function forecastExperimentReport(entries: Entry[]): ForecastExperimentReport {
  const all = collectPredictions(entries).filter((sp) => sp.record.studyArm != null);
  // Enrollment for ANALYSIS is evidenced by the stamped prediction records,
  // not this browser's localStorage. That makes exported journals portable
  // and gives the same report on another device.
  const enrolled = all.length > 0;

  const arms: ArmStats[] = (["A_feedback", "B_no_feedback"] as const).map((arm) => {
    const ids = new Set(all.filter((sp) => sp.record.studyArm === arm).map((sp) => sp.entryId));
    const scoped = entries.filter((e) => ids.has(e.id));
    const pairs = binaryPairs(scoped);
    return {
      arm,
      scored: pairs.length,
      brier: brierScore(pairs),
      coverage: resolutionFunnel(scoped).coverage,
      happenedRate: pairs.length ? pairs.reduce((s, x) => s + x.y, 0) / pairs.length : null,
      // Was an inline IIFE recomputing mean(hits) − mean(misses) behind its own
      // ≥5/≥5 gate — the same formula and the same gate as discrimination() in
      // predictionScoring, which already owns it. Two copies of a statistic is
      // how the experiment arm and the calibration report drift apart.
      discriminationValue: discrimination(pairs).value,
      confidenceBias: averageConfidenceBias(pairs),
    };
  });

  const a = arms.find((x) => x.arm === "A_feedback")!;
  const b = arms.find((x) => x.arm === "B_no_feedback")!;
  const readable = enrolled && a.scored >= MIN_PER_ARM && b.scored >= MIN_PER_ARM && a.brier != null && b.brier != null;

  let note: string;
  if (!enrolled) {
    note = "Not enrolled — this comparison only exists for opted-in participants.";
  } else if (!readable) {
    note = `The experiment needs ${MIN_PER_ARM}+ scored predictions per arm before anything can be compared (${a.scored} vs ${b.scored} so far).`;
  } else if ((b.brier as number) < (a.brier as number)) {
    note = `Early sign: no-feedback forecasts currently score lower Brier (${b.brier!.toFixed(2)} vs ${a.brier!.toFixed(2)}) — an observation, not a conclusion.`;
  } else {
    note = `Early sign: feedback-arm forecasts currently score lower Brier (${a.brier!.toFixed(2)} vs ${b.brier!.toFixed(2)}) — an observation, not a conclusion.`;
  }

  return { enrolled, arms, readable, note };
}
