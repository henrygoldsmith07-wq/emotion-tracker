import { describe, expect, it } from "vitest";
import type { Entry, LongitudinalReview, ReflectionSummary } from "./types";
import {
  CLOSED_LOOP_ELIGIBLE_DAYS,
  CLOSED_LOOP_RATE_DEFINITION,
  computeProductMetrics,
  hasClosedLoop,
  isCheckEligible,
} from "./productMetrics";

function summary(overrides: Partial<ReflectionSummary["trace"]> = {}): ReflectionSummary {
  return {
    trace: {
      event: "Something happened",
      observations: [],
      assumptions: ["They are annoyed"],
      namedEmotion: "",
      alternativeInterpretations: [],
      intendedOutcome: "",
      intendedAction: "Ask",
      predictedOutcome: "",
      followUpAt: null,
      followUpNote: null,
      ...overrides,
    },
    coreEmotion: "",
    underlyingTriggers: [],
    possibleBiases: [],
    otherPerspective: "",
    balancedAssessment: "",
    cautionFlags: [],
    suggestedNextSteps: [],
    hedgedDisclaimer: null,
  };
}

function entry(overrides: Partial<Entry> & { id: string }): Entry {
  return {
    createdAt: new Date(Date.now() - 30 * 86400000).toISOString(),
    title: `Entry ${overrides.id}`,
    messages: [{ role: "user", content: "text" }],
    status: "complete",
    summary: summary(),
    mode: "quick",
    ...overrides,
  };
}

function review(verdict: LongitudinalReview["assumptionVerdict"]): LongitudinalReview {
  return {
    actualActionTaken: "Asked",
    actualOutcome: "They replied normally",
    assumptionVerdict: verdict,
    calibrationNote: null,
    reviewedAt: new Date().toISOString(),
    predictionRating: null,
    nextTimePrediction: null,
  };
}

describe("closed-loop eligibility", () => {
  it("does not count a fresh reflection as a missed loop", () => {
    const fresh = entry({
      id: "fresh",
      createdAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      summary: summary(),
    });
    expect(isCheckEligible(fresh)).toBe(false);
  });

  it("counts a reflection whose check-in date has passed", () => {
    const due = entry({
      id: "due",
      createdAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      summary: summary({ followUpAt: new Date(Date.now() - 86400000).toISOString().slice(0, 10) }),
    });
    expect(isCheckEligible(due)).toBe(true);
  });

  it("counts a reflection without a date once the standard window passes", () => {
    const old = entry({ id: "old", createdAt: new Date(Date.now() - (CLOSED_LOOP_ELIGIBLE_DAYS + 1) * 86400000).toISOString() });
    expect(isCheckEligible(old)).toBe(true);
    const young = entry({ id: "young", createdAt: new Date(Date.now() - (CLOSED_LOOP_ELIGIBLE_DAYS - 2) * 86400000).toISOString() });
    expect(isCheckEligible(young)).toBe(false);
  });

  it("recognises a closed loop as a recorded verdict", () => {
    expect(hasClosedLoop(entry({ id: "a", longitudinalReview: review("unsupported") }))).toBe(true);
    expect(hasClosedLoop(entry({ id: "b", longitudinalReview: null }))).toBe(false);
  });
});

describe("computeProductMetrics", () => {
  it("computes the closed-loop rate over eligible reflections only", () => {
    const entries = [
      entry({ id: "done", longitudinalReview: review("unsupported") }),
      entry({ id: "missed" }),
      entry({ id: "fresh", createdAt: new Date().toISOString() }),
    ];
    const metrics = computeProductMetrics(entries);
    expect(metrics.eligibleReflections).toBe(2);
    expect(metrics.closedLoops).toBe(1);
    expect(metrics.closedLoopRate).toBeCloseTo(0.5);
  });

  it("reports rates honestly as null rather than zero when nothing exists", () => {
    const metrics = computeProductMetrics([]);
    expect(metrics.closedLoopRate).toBeNull();
    expect(metrics.quickCompletionRate).toBeNull();
    expect(metrics.predictionResolutionRate).toBeNull();
    expect(metrics.quickMedianSeconds).toBeNull();
  });

  it("counts quick and full completion separately", () => {
    const entries = [
      entry({ id: "q", mode: "quick" }),
      entry({ id: "q2", mode: "quick", status: "in_progress", summary: null }),
      entry({ id: "f", mode: "full" }),
    ];
    const metrics = computeProductMetrics(entries);
    expect(metrics.quickStarted).toBe(2);
    expect(metrics.quickCompleted).toBe(1);
    expect(metrics.quickCompletionRate).toBeCloseTo(0.5);
    expect(metrics.fullCompletionRate).toBeCloseTo(1);
  });

  it("never optimises for engagement — no streaks or session counts exist", () => {
    const metrics = computeProductMetrics([]);
    // The metric surface deliberately has no streak/session/engagement fields.
    expect(Object.keys(metrics).some((k) => /streak|session|engagement|timeInApp/i.test(k))).toBe(false);
  });

  it("documents the headline metric in plain language", () => {
    expect(CLOSED_LOOP_RATE_DEFINITION).toContain("Closed-loop rate");
    expect(CLOSED_LOOP_RATE_DEFINITION).toContain("eligible");
  });
});
