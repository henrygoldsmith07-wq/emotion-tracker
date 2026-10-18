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
    expect(note).toContain("contradicted the read 3 times and it held 0");
  });

  it("reports a mostly-held history when the reads held", () => {
    const entries = [
      entry({ id: "a", assumption: SHAPE, verdict: "supported" }),
      entry({ id: "b", assumption: SHAPE, verdict: "supported" }),
      entry({ id: "c", assumption: SHAPE, verdict: "supported" }),
    ];
    const note = buildHistoricalNote(entries, "current", SHAPE);
    expect(note).not.toBeNull();
    expect(note).toContain("the read held 3 times and reality contradicted it 0");
  });

  it("never claims a majority on an exact tie", () => {
    // The bug this guards: the branch was `contradicted > n/2 ? ... : "held up
    // most of the time"`, so 2 contradicted and 2 held produced "this read has
    // held up most of the time" — asserting a majority that does not exist. A
    // tie is the one case where there is demonstrably none, and the case a user
    // is most likely to read in their own favour.
    const entries = [
      entry({ id: "a", assumption: SHAPE, verdict: "unsupported" }),
      entry({ id: "b", assumption: SHAPE, verdict: "partial" }),
      entry({ id: "c", assumption: SHAPE, verdict: "supported" }),
      entry({ id: "d", assumption: SHAPE, verdict: "supported" }),
    ];
    const note = buildHistoricalNote(entries, "current", SHAPE);
    expect(note).not.toBeNull();
    expect(note).not.toMatch(/most of the time/i);
    expect(note).not.toMatch(/has held up/i);
    expect(note).toContain("held as often as reality contradicted it — 2 each way");
    expect(note).toMatch(/No pattern either way yet/i);
  });

  it("states both counts in every branch, so the sentence can be checked", () => {
    const cases: [LongitudinalReview["assumptionVerdict"][], string][] = [
      [["unsupported", "unsupported", "unsupported"], "3 times and it held 0"],
      [["supported", "supported", "supported"], "held 3 times and reality contradicted it 0"],
      [["unsupported", "supported", "supported"], "held 2 times and reality contradicted it 1"],
    ];
    for (const [verdicts, expected] of cases) {
      const rows = verdicts.map((v, i) => entry({ id: `e${i}`, assumption: SHAPE, verdict: v }));
      expect(buildHistoricalNote(rows, "current", SHAPE)).toContain(expected);
    }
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
