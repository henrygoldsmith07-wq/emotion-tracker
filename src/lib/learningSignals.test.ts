import { describe, it, expect } from "vitest";
import type { Entry, PredictionOutcome, PredictionRecord } from "./types";
import {
  MIN_INSTANCES_FOR_CLAIM,
  confidenceVsReality,
  actionOutcomes,
  unsupportedAssumptions,
  predictionsAwaitingOutcome,
  learningSnapshot,
} from "./learningSignals";

let seq = 0;

function makeRecord(overrides: Partial<PredictionRecord> = {}): PredictionRecord {
  return {
    schemaVersion: 2,
    id: `pred${++seq}`,
    entryId: "e1",
    createdAt: "2020-08-20T10:00:00.000Z",
    statement: "They will confirm by Friday",
    targetOutcome: "A confirmation arrives",
    windowEndsAt: "2020-09-01",
    confidence: 0.7,
    resolutionRule: null,
    direction: null,
    contextTag: null,
    outcome: null,
    resolvedAt: null,
    notes: null,
    withdrawnAt: null,
    scoringVersion: null,
    studyArm: null,
    ...overrides,
  };
}

function makeEntry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: `e${++seq}`,
    createdAt: "2020-08-20T09:00:00.000Z",
    title: "Deadline worry",
    messages: [{ role: "user", content: "situation" }],
    status: "complete",
    summary: {
      trace: {
        event: "E",
        observations: ["o"],
        assumptions: ["They are ignoring me"],
        namedEmotion: "anxiety",
        alternativeInterpretations: ["alt"],
        intendedOutcome: "clarity",
        intendedAction: "ask directly",
        predictedOutcome: "They confirm",
        followUpAt: null,
        followUpNote: null,
      },
      coreEmotion: "anxiety",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "p",
      balancedAssessment: "b",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    longitudinalReview: null,
    ...overrides,
  };
}

/** A locked forecast resolved to `outcome`. */
function resolved(confidence: number, outcome: PredictionOutcome): Entry {
  return makeEntry({
    prediction: makeRecord({
      confidence,
      outcome,
      resolvedAt: "2020-09-02T12:00:00.000Z",
    }),
  });
}

describe("unsupportedAssumptions", () => {
  it("surfaces the user's own words for assumptions that did not hold", () => {
    const entries = [
      makeEntry({
        longitudinalReview: {
          actualActionTaken: null,
          actualOutcome: "They never replied",
          assumptionVerdict: "unsupported",
          calibrationNote: null,
          reviewedAt: "2020-09-10T00:00:00.000Z",
          predictionRating: null,
          nextTimePrediction: null,
        },
      }),
    ];
    const found = unsupportedAssumptions(entries);
    expect(found).toHaveLength(1);
    expect(found[0].assumption).toBe("They are ignoring me");
  });

  it("includes 'partial' — mostly-not-supported still counts, but is kept honest", () => {
    const entry = makeEntry({
      longitudinalReview: {
        actualActionTaken: null,
        actualOutcome: "Ambiguous",
        assumptionVerdict: "partial",
        calibrationNote: null,
        reviewedAt: "2020-09-10T00:00:00.000Z",
        predictionRating: null,
        nextTimePrediction: null,
      },
    });
    expect(unsupportedAssumptions([entry])).toHaveLength(1);
  });

  it("ignores supported, unclear and unreviewed entries", () => {
    const mk = (verdict: "supported" | "unclear" | null) =>
      makeEntry({
        longitudinalReview: verdict
          ? {
              actualActionTaken: null,
              actualOutcome: "x",
              assumptionVerdict: verdict,
              calibrationNote: null,
              reviewedAt: "2020-09-10T00:00:00.000Z",
              predictionRating: null,
              nextTimePrediction: null,
            }
          : null,
      });
    expect(unsupportedAssumptions([mk("supported"), mk("unclear"), mk(null)])).toHaveLength(0);
  });
});

describe("predictionsAwaitingOutcome", () => {
  // Noon on 10 September, LOCAL. A UTC instant would name a different local
  // day in different timezones — 12:00Z is exactly midnight in Auckland — and
  // "how many days ago did the window close" is a question about local days.
  const now = new Date(2020, 8, 10, 12, 0, 0);

  it("counts days overdue from the day the window closed", () => {
    const entry = makeEntry({ prediction: makeRecord({ windowEndsAt: "2020-09-05" }) });
    const [out] = predictionsAwaitingOutcome([entry], now);
    expect(out.daysOverdue).toBe(5);
    expect(out.statement).toBe("They will confirm by Friday");
  });

  it("treats a still-open window as zero days overdue", () => {
    const entry = makeEntry({ prediction: makeRecord({ windowEndsAt: "2099-01-01" }) });
    expect(predictionsAwaitingOutcome([entry], now)[0].daysOverdue).toBe(0);
  });

  it("never lists resolved, withdrawn or explicitly-rated forecasts", () => {
    const entries = [
      makeEntry({ prediction: makeRecord({ outcome: "happened", resolvedAt: "2020-09-02T00:00:00.000Z" }) }),
      makeEntry({ prediction: makeRecord({ withdrawnAt: "2020-08-25T00:00:00.000Z" }) }),
      makeEntry({
        prediction: makeRecord(),
        longitudinalReview: {
          actualActionTaken: null,
          actualOutcome: null,
          assumptionVerdict: null,
          calibrationNote: null,
          reviewedAt: "2020-09-02T00:00:00.000Z",
          predictionRating: "inaccurate",
          nextTimePrediction: null,
        },
      }),
      // rated "couldn't test" is NOT an answer — it stays in the queue.
      makeEntry({
        prediction: makeRecord(),
        longitudinalReview: {
          actualActionTaken: null,
          actualOutcome: null,
          assumptionVerdict: null,
          calibrationNote: null,
          reviewedAt: "2020-09-02T00:00:00.000Z",
          predictionRating: "not_testable",
          nextTimePrediction: null,
        },
      }),
    ];
    const out = predictionsAwaitingOutcome(entries, now);
    expect(out).toHaveLength(1);
  });
});

describe("confidenceVsReality", () => {
  it("says nothing when there is no resolved data, rather than defaulting to 50%", () => {
    const r = confidenceVsReality([]);
    expect(r.scored).toBe(0);
    expect(r.said).toBeNull();
    expect(r.reality).toBeNull();
    expect(r.gap).toBeNull();
    expect(r.reading).toMatch(/No predictions/);
  });

  it("reports a positive gap as an average difference, not a skill claim", () => {
    const entries = [
      resolved(0.9, "not_happened"),
      resolved(0.9, "not_happened"),
      resolved(0.8, "happened"),
    ];
    const r = confidenceVsReality(entries);
    expect(r.scored).toBe(3);
    expect(r.said).toBeCloseTo(0.8667, 3);
    expect(r.reality).toBeCloseTo(1 / 3, 3);
    expect(r.gap).toBeGreaterThan(0);
    // "averaged ... percentage points" — the mean of N predictions does not
    // describe a direction, and bare "points" overstated a 0–1 difference.
    expect(r.reading).toMatch(/averaged 53 percentage points above/);
    expect(r.reading).not.toMatch(/running ahead/);
  });

  it("reports a negative gap as an average difference", () => {
    const r = confidenceVsReality([resolved(0.1, "happened"), resolved(0.2, "happened")]);
    expect(r.gap).toBeLessThan(0);
    expect(r.reading).toMatch(/outcomes you recorded have averaged \d+ percentage points above/);
    expect(r.reading).not.toMatch(/under-calling/);
  });

  it("counts 'partial' as half an outcome", () => {
    const r = confidenceVsReality([resolved(0.5, "partial")]);
    expect(r.reality).toBeCloseTo(0.5, 5);
    expect(r.gap).toBeCloseTo(0, 5);
    expect(r.reading).toMatch(/close/);
  });

  it("refuses to conclude from fewer than the minimum instances", () => {
    const r = confidenceVsReality([resolved(0.95, "not_happened")]);
    expect(r.scored).toBe(1);
    expect(r.gap).toBeCloseTo(0.95, 5); // the number is still there…
    expect(r.reading).toMatch(/too few to conclude/); // …but the prose refuses to claim
  });

  it("drops forecasts that were never given a probability", () => {
    const noProb = makeEntry({
      prediction: makeRecord({ confidence: null, outcome: "not_happened", resolvedAt: "2020-09-02T00:00:00.000Z" }),
    });
    expect(confidenceVsReality([noProb]).scored).toBe(0);
  });

  it("never counts a withdrawn commitment", () => {
    const withdrawn = makeEntry({
      prediction: makeRecord({ confidence: 0.99, outcome: "not_happened", withdrawnAt: "2020-08-25T00:00:00.000Z" }),
    });
    expect(confidenceVsReality([withdrawn]).scored).toBe(0);
  });

  it("exposes its own claim threshold", () => {
    expect(MIN_INSTANCES_FOR_CLAIM).toBeGreaterThan(1);
  });
});

describe("actionOutcomes", () => {
  const review = (verdict: "supported" | "unsupported", action: string) => ({
    actualActionTaken: action,
    actualOutcome: "o",
    assumptionVerdict: verdict,
    calibrationNote: null,
    reviewedAt: "2020-09-10T00:00:00.000Z",
    predictionRating: null,
    nextTimePrediction: null,
  });

  it("separates actions associated with better from worse outcomes", () => {
    const entries = [
      makeEntry({ longitudinalReview: review("supported", "walked away") }),
      makeEntry({ longitudinalReview: review("supported", "walked away") }),
      makeEntry({ longitudinalReview: review("unsupported", "sent the long message") }),
    ];
    const r = actionOutcomes(entries);
    expect(r.associatedWithBetter).toEqual([{ action: "walked away", count: 2 }]);
    expect(r.associatedWithWorse).toEqual([{ action: "sent the long message", count: 1 }]);
    expect(r.unreviewed).toBe(0);
  });

  it("counts actions with no verdict as unreviewed rather than guessing", () => {
    const r = actionOutcomes([makeEntry({ longitudinalReview: null })]);
    expect(r.unreviewed).toBe(1);
    expect(r.associatedWithBetter).toHaveLength(0);
    expect(r.associatedWithWorse).toHaveLength(0);
  });

  it("falls back to the intended action when nothing was recorded", () => {
    const r = actionOutcomes([makeEntry({ longitudinalReview: review("supported", "   ") })]);
    expect(r.associatedWithBetter).toEqual([{ action: "ask directly", count: 1 }]);
  });

  it("treats 'partial' as neither better nor worse", () => {
    const r = actionOutcomes([makeEntry({ longitudinalReview: review("partial" as never, "x") })]);
    expect(r.associatedWithBetter).toHaveLength(0);
    expect(r.associatedWithWorse).toHaveLength(0);
    expect(r.unreviewed).toBe(0);
  });
});

describe("learningSnapshot", () => {
  it("separates written from reviewed — the denominator that matters", () => {
    const snap = learningSnapshot([
      makeEntry({ status: "complete" }),
      makeEntry({
        status: "complete",
        longitudinalReview: {
          actualActionTaken: null,
          actualOutcome: "x",
          assumptionVerdict: "supported",
          calibrationNote: null,
          reviewedAt: "2020-09-10T00:00:00.000Z",
          predictionRating: null,
          nextTimePrediction: null,
        },
      }),
      // in-progress work is not a completed reflection
      makeEntry({ status: "in_progress" }),
    ]);
    expect(snap.completed).toBe(2);
    expect(snap.reviewed).toBe(1);
    expect(snap.awaitingReview).toBe(1);
  });

  it("exposes every signal at once", () => {
    const snap = learningSnapshot([makeEntry({ prediction: makeRecord({ windowEndsAt: "2020-09-05" }) })], new Date("2020-09-10T12:00:00.000Z"));
    expect(snap.awaitingOutcome).toHaveLength(1);
    expect(snap.confidence.scored).toBe(0);
    // The entry intends an action but has no verdict yet, so it is counted as
    // unreviewed — it must not be filed under either outcome bucket.
    expect(snap.actions.unreviewed).toBe(1);
    expect(snap.actions.associatedWithBetter).toHaveLength(0);
    expect(snap.actions.associatedWithWorse).toHaveLength(0);
  });
});
