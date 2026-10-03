import { describe, expect, it } from "vitest";
import type { Entry, LongitudinalReview, PredictionRecord } from "./types";
import { buildWeeklyReview } from "./weeklyReview";

function reviewedEntry(overrides: {
  id: string;
  verdict: LongitudinalReview["assumptionVerdict"];
  reviewedAt?: string;
  assumption?: string;
  action?: string;
  createdAt?: string;
  prediction?: Partial<PredictionRecord> | null;
}): Entry {
  return {
    id: overrides.id,
    createdAt: overrides.createdAt ?? new Date(Date.now() - 2 * 86400000).toISOString(),
    title: `Entry ${overrides.id}`,
    messages: [{ role: "user", content: "what happened" }],
    status: "complete",
    summary: {
      trace: {
        event: "A situation",
        observations: [],
        assumptions: [overrides.assumption ?? "They think I'm incompetent"],
        namedEmotion: "",
        alternativeInterpretations: [],
        intendedOutcome: "",
        intendedAction: overrides.action ?? "Ask directly",
        predictedOutcome: "",
        followUpAt: null,
        followUpNote: null,
      },
      coreEmotion: "",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    longitudinalReview: {
      actualActionTaken: overrides.action ?? "Asked directly",
      actualOutcome: "Something happened",
      assumptionVerdict: overrides.verdict,
      calibrationNote: "A lesson",
      reviewedAt: overrides.reviewedAt ?? new Date().toISOString(),
      predictionRating: null,
      nextTimePrediction: null,
    },
    prediction: overrides.prediction
      ? ({
          schemaVersion: 2,
          id: `p-${overrides.id}`,
          entryId: overrides.id,
          createdAt: new Date().toISOString(),
          statement: "It will happen",
          targetOutcome: "It will happen",
          windowEndsAt: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
          confidence: 0.8,
          resolutionRule: null,
          direction: "worsen",
          contextTag: null,
          outcome: null,
          resolvedAt: null,
          notes: null,
          withdrawnAt: null,
          scoringVersion: 2,
          ...overrides.prediction,
        } satisfies PredictionRecord)
      : null,
  };
}

describe("buildWeeklyReview", () => {
  it("reports an honest empty week rather than inventing a lesson", () => {
    const review = buildWeeklyReview([], 0);
    expect(review.emptyWeek).toBe(true);
    expect(review.topLesson).toBeNull();
    expect(review.nextExperiment).toBeNull();
  });

  it("derives the top lesson from this week's contradicted check-ins", () => {
    const entries = [
      reviewedEntry({ id: "a", verdict: "unsupported" }),
      reviewedEntry({ id: "b", verdict: "unsupported" }),
    ];
    const review = buildWeeklyReview(entries, 0);
    expect(review.checkIns).toBe(2);
    expect(review.topLesson).not.toBeNull();
    expect(review.topLesson!.text).toContain("did not hold");
    expect(review.topLesson!.evidence).toContain("2 of this week's 2 check-ins");
  });

  it("counts predictions made, resolved and open", () => {
    const entries = [
      reviewedEntry({
        id: "a",
        verdict: "supported",
        prediction: { outcome: "happened", resolvedAt: new Date().toISOString() },
      }),
      reviewedEntry({
        id: "b",
        verdict: "supported",
        prediction: { outcome: "not_happened", resolvedAt: new Date().toISOString() },
      }),
      reviewedEntry({
        id: "c",
        verdict: "supported",
        prediction: { outcome: null, resolvedAt: null, windowEndsAt: new Date(Date.now() + 86400000).toISOString().slice(0, 10) },
      }),
    ];
    const review = buildWeeklyReview(entries, 0);
    expect(review.predictions.resolved).toBe(2);
    expect(review.predictions.correct).toBe(1);
    expect(review.predictions.incorrect).toBe(1);
    expect(review.predictions.open).toBe(1);
  });

  it("labels What worked as correlation", () => {
    const entries = [
      reviewedEntry({ id: "a", verdict: "supported", action: "Paused before responding" }),
      reviewedEntry({ id: "b", verdict: "supported", action: "Paused before responding" }),
    ];
    const review = buildWeeklyReview(entries, 0);
    expect(review.whatWorked).not.toBeNull();
    expect(review.whatWorked!.text).toContain("Paused before responding");
    expect(review.whatWorked!.caveat).toContain("Correlation");
  });

  it("only watches an assumption with enough accumulated evidence", () => {
    const weak = buildWeeklyReview(
      [
        reviewedEntry({ id: "a", verdict: "unsupported" }),
        reviewedEntry({ id: "b", verdict: "unsupported" }),
      ],
      0,
    );
    // Two appearances is below the strength threshold for "worth watching".
    expect(weak.watchAssumption).toBeNull();
  });

  it("suggests a next experiment when something was contradicted", () => {
    const review = buildWeeklyReview([reviewedEntry({ id: "a", verdict: "unsupported" })], 0);
    expect(review.nextExperiment).toContain("assumption");
  });
});
