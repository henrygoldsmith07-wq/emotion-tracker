import { describe, expect, it } from "vitest";
import type { Entry, LongitudinalReview } from "./types";
import { sanitizeEntryRow, sanitizeReview } from "./entrySchema";
import { computeProductMetrics } from "./productMetrics";
import { learnedInsights } from "./learningInsights";

// Product-measurement and insight-transparency behaviours added in the
// retention pass: Reality Check session timing survives storage round-trips,
// shows up in metrics, and insight cards can show what was grouped.

function traceOf(assumption: string) {
  return {
    event: "A situation",
    observations: [],
    assumptions: [assumption],
    namedEmotion: "",
    alternativeInterpretations: [],
    intendedOutcome: "",
    intendedAction: "Ask directly",
    predictedOutcome: "",
    followUpAt: null,
    followUpNote: null,
  };
}

function entry(overrides: {
  id: string;
  assumption?: string;
  verdict?: LongitudinalReview["assumptionVerdict"] | null;
  checkDurationMs?: number | null;
  createdAt?: string;
  reviewedAt?: string;
}): Entry {
  return {
    id: overrides.id,
    createdAt: overrides.createdAt ?? new Date(Date.now() - 30 * 86400000).toISOString(),
    title: `Entry ${overrides.id}`,
    messages: [{ role: "user", content: "text" }],
    status: "complete",
    summary: {
      trace: traceOf(overrides.assumption ?? "They are annoyed with me"),
      coreEmotion: "",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    longitudinalReview: overrides.verdict
      ? {
          actualActionTaken: "Asked",
          actualOutcome: "They replied normally",
          assumptionVerdict: overrides.verdict,
          calibrationNote: "A lesson",
          reviewedAt: overrides.reviewedAt ?? new Date().toISOString(),
          predictionRating: null,
          nextTimePrediction: null,
          durationMs: overrides.checkDurationMs ?? null,
        }
      : null,
  };
}

describe("Reality Check session timing", () => {
  it("preserves a realistic session duration through the schema", () => {
    const review = sanitizeReview(
      {
        actualOutcome: "They replied normally",
        assumptionVerdict: "unsupported",
        reviewedAt: new Date().toISOString(),
        durationMs: 45_000,
      },
      new Date(Date.now() - 86400000).toISOString(),
    );
    expect(review?.durationMs).toBe(45_000);
  });

  it("drops implausible durations instead of trusting them", () => {
    const review = sanitizeReview(
      {
        actualOutcome: "x",
        assumptionVerdict: "supported",
        reviewedAt: new Date().toISOString(),
        durationMs: 100 * 60 * 60 * 1000,
      },
      new Date().toISOString(),
    );
    expect(review?.durationMs).toBeNull();
  });

  it("reports the median Reality Check time in product metrics", () => {
    const entries = [
      entry({ id: "a", verdict: "unsupported", checkDurationMs: 30_000 }),
      entry({ id: "b", verdict: "supported", checkDurationMs: 50_000 }),
    ];
    const metrics = computeProductMetrics(entries);
    expect(metrics.realityCheckMedianSeconds).toBeCloseTo(40);
  });

  it("reports no Reality Check time when nothing is recorded", () => {
    expect(computeProductMetrics([]).realityCheckMedianSeconds).toBeNull();
  });
});

describe("insight grouping transparency", () => {
  it("exposes the user's own wording behind a grouped claim", () => {
    const entries = [
      entry({ id: "a", verdict: "unsupported" }),
      entry({ id: "b", verdict: "unsupported", assumption: "They are annoyed with me today" }),
    ];
    const { all } = learnedInsights(entries);
    const contradiction = all.find((i) => i.category === "assumption-contradicted");
    expect(contradiction).toBeDefined();
    expect(contradiction!.groupTexts.length).toBeGreaterThanOrEqual(2);
    for (const text of contradiction!.groupTexts) {
      expect(text.trim().length).toBeGreaterThan(0);
    }
  });

  it("leaves groupTexts empty on insights that make no grouping claim", () => {
    const entries = [
      entry({
        id: "a",
        verdict: "supported",
        checkDurationMs: 1000,
      }),
    ];
    const { all } = learnedInsights(entries);
    for (const insight of all) {
      if (insight.category !== "assumption-contradicted" && insight.category !== "recurring-context" && insight.category !== "evidence-shift") {
        expect(insight.groupTexts).toEqual([]);
      }
    }
  });
});
