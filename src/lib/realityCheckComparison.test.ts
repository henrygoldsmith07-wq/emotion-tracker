import { describe, expect, it } from "vitest";
import type { Entry, LongitudinalReview } from "./types";
import { buildHistoricalNote, MIN_COMPARISON_CASES } from "./realityCheckComparison";

// The Reality Check result screen may only show a historical comparison when
// enough prior checked cases of the same shape exist. One or two similar
// cases are anecdotes, not a comparison — these tests pin that threshold and
// both conclusion directions.

function entry(overrides: {
  id: string;
  assumption: string;
  verdict: LongitudinalReview["assumptionVerdict"] | null;
}): Entry {
  return {
    id: overrides.id,
    createdAt: "2026-09-01T10:00:00.000Z",
    title: `Entry ${overrides.id}`,
    messages: [{ role: "user", content: "text" }],
    status: "complete",
    summary: {
      trace: {
        event: "A situation",
        observations: [],
        assumptions: [overrides.assumption],
        namedEmotion: "",
        alternativeInterpretations: [],
        intendedOutcome: "",
        intendedAction: "Ask",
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
    longitudinalReview: overrides.verdict
      ? {
          actualActionTaken: "Asked",
          actualOutcome: "Something happened",
          assumptionVerdict: overrides.verdict,
          calibrationNote: null,
          reviewedAt: "2026-09-02T10:00:00.000Z",
          predictionRating: null,
          nextTimePrediction: null,
        }
      : null,
  };
}

const SHAPE = "They are annoyed with me after the message";

describe("buildHistoricalNote — evidence-gated comparison", () => {
  it("says nothing below the comparison threshold", () => {
    const entries = [
      entry({ id: "a", assumption: SHAPE, verdict: "unsupported" }),
      entry({ id: "b", assumption: SHAPE, verdict: "unsupported" }),
    ];
    expect(MIN_COMPARISON_CASES).toBe(3);
    expect(buildHistoricalNote(entries, "current", SHAPE)).toBeNull();
  });

  it("ignores the current entry and unchecked reflections", () => {
    const entries = [
      entry({ id: "current", assumption: SHAPE, verdict: "unsupported" }),
      entry({ id: "b", assumption: SHAPE, verdict: null }),
      entry({ id: "c", assumption: SHAPE, verdict: null }),
    ];
    expect(buildHistoricalNote(entries, "current", SHAPE)).toBeNull();
  });

  it("reports a contradicted history once enough cases exist", () => {
    const entries = [
      entry({ id: "a", assumption: SHAPE, verdict: "unsupported" }),
      entry({ id: "b", assumption: SHAPE, verdict: "partial" }),
      entry({ id: "c", assumption: SHAPE, verdict: "unsupported" }),
    ];
    const note = buildHistoricalNote(entries, "current", SHAPE);
    expect(note).not.toBeNull();
    expect(note).toContain("3 earlier check-ins");
    expect(note).toContain("reality contradicted the read 3 times");
  });

  it("reports a mostly-held history when the reads held", () => {
    const entries = [
      entry({ id: "a", assumption: SHAPE, verdict: "supported" }),
      entry({ id: "b", assumption: SHAPE, verdict: "supported" }),
      entry({ id: "c", assumption: SHAPE, verdict: "supported" }),
    ];
    const note = buildHistoricalNote(entries, "current", SHAPE);
    expect(note).not.toBeNull();
    expect(note).toContain("held up most of the time");
  });

  it("does not match unrelated assumptions", () => {
    const entries = [
      entry({ id: "a", assumption: "The project deadline will slip badly", verdict: "unsupported" }),
      entry({ id: "b", assumption: "The build pipeline is broken again", verdict: "unsupported" }),
      entry({ id: "c", assumption: "Nobody read the release notes", verdict: "unsupported" }),
    ];
    expect(buildHistoricalNote(entries, "current", SHAPE)).toBeNull();
  });
});
