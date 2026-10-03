import { describe, expect, it } from "vitest";
import type { Entry, LongitudinalReview, PredictionRecord, ReflectionContext } from "./types";
import { learningTimeline } from "./learningTimeline";
import { assumptionEvidenceNote, negativeExpectationNote } from "./adaptivePrompt";
import { contextSummary, contextValueLabel } from "./contextTags";

function entry(overrides: {
  id: string;
  assumption: string;
  verdict?: LongitudinalReview["assumptionVerdict"] | null;
  prediction?: Partial<PredictionRecord> | null;
  context?: ReflectionContext;
  lesson?: string | null;
  createdAt?: string;
  reviewedAt?: string;
}): Entry {
  return {
    id: overrides.id,
    createdAt: overrides.createdAt ?? "2026-09-01T10:00:00.000Z",
    title: `Entry ${overrides.id}`,
    messages: [{ role: "user", content: "text" }],
    status: "complete",
    context: overrides.context,
    summary: {
      trace: {
        event: "A situation",
        observations: [],
        assumptions: [overrides.assumption],
        namedEmotion: "",
        alternativeInterpretations: [],
        intendedOutcome: "",
        intendedAction: "Ask directly",
        predictedOutcome: overrides.prediction ? "They will avoid me" : "",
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
          actualActionTaken: "Asked directly",
          actualOutcome: "They messaged normally",
          assumptionVerdict: overrides.verdict,
          calibrationNote: overrides.lesson ?? "Silence is not a verdict",
          reviewedAt: overrides.reviewedAt ?? "2026-09-08T10:00:00.000Z",
          predictionRating: null,
          nextTimePrediction: null,
        }
      : null,
    prediction: overrides.prediction
      ? ({
          schemaVersion: 2,
          id: `p-${overrides.id}`,
          entryId: overrides.id,
          createdAt: "2026-09-01T10:00:00.000Z",
          statement: "They will avoid me",
          targetOutcome: "They will avoid me",
          windowEndsAt: "2026-09-08",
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

describe("learningTimeline", () => {
  it("tells each completed loop as assumption → prediction → reality → lesson", () => {
    const items = learningTimeline([
      entry({
        id: "a",
        assumption: "Thought they were annoyed",
        verdict: "unsupported",
        prediction: { statement: "They will avoid me", outcome: "not_happened" },
      }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].summary).toContain("Thought they were annoyed");
    expect(items[0].summary).toContain("predicted they will avoid me");
    expect(items[0].summary).toContain("assumption marked unsupported");
    expect(items[0].lesson).toBe("Silence is not a verdict");
  });

  it("includes only checked reflections — no usage, no streaks", () => {
    const items = learningTimeline([
      entry({ id: "a", assumption: "x", verdict: null }),
      entry({ id: "b", assumption: "y", verdict: "supported" }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].entryId).toBe("b");
  });

  it("orders by when reality was recorded", () => {
    const items = learningTimeline([
      entry({ id: "old", assumption: "old", verdict: "supported", reviewedAt: "2026-09-01T10:00:00.000Z" }),
      entry({ id: "new", assumption: "new", verdict: "supported", reviewedAt: "2026-09-20T10:00:00.000Z" }),
    ]);
    expect(items.map((i) => i.entryId)).toEqual(["new", "old"]);
  });

  it("carries context chips when tagged", () => {
    const items = learningTimeline([
      entry({ id: "a", assumption: "x", verdict: "supported", context: { situation: "school", interaction: "text" } }),
    ]);
    expect(items[0].context).toBe("school · text / message");
  });
});

describe("adaptivePrompt — reflections that learn from history", () => {
  it("surfaces a contradiction note for a repeated assumption reality has refuted", () => {
    const entries = [
      entry({ id: "a", assumption: "They are annoyed with me", verdict: "unsupported" }),
      entry({ id: "b", assumption: "They are annoyed with me", verdict: "unsupported" }),
    ];
    const note = assumptionEvidenceNote(entries, [], "They are annoyed with me");
    expect(note).not.toBeNull();
    expect(note!.text).toMatch(/reality contradicted it|What evidence is different/i);
    expect(note!.evidenceCount).toBe(2);
  });

  it("calls weak evidence weak rather than a pattern", () => {
    const entries = [
      entry({ id: "a", assumption: "They are annoyed with me", verdict: null }),
      entry({ id: "b", assumption: "They are annoyed with me", verdict: null }),
    ];
    const note = assumptionEvidenceNote(entries, [], "They are annoyed with me");
    expect(note).not.toBeNull();
    expect(note!.text).toMatch(/not enough to call it a pattern/i);
  });

  it("stays silent without evidence", () => {
    expect(assumptionEvidenceNote([], [], "Anything at all")).toBeNull();
  });

  it("never resurfaces a dismissed/corrected interpretation", () => {
    const entries = [
      entry({ id: "a", assumption: "They are annoyed with me", verdict: "unsupported" }),
      entry({ id: "b", assumption: "They are annoyed with me", verdict: "unsupported" }),
    ];
    const corrections = [
      {
        key: "pattern:x",
        kind: "pattern" as const,
        rejectedAt: new Date().toISOString(),
        rejectedInterpretation: "They are annoyed with me",
      },
    ];
    expect(assumptionEvidenceNote(entries, corrections, "They are annoyed with me")).toBeNull();
  });

  it("prompts for a probability when pessimistic forecasts keep missing", () => {
    const entries = [
      entry({ id: "a", assumption: "x", verdict: "supported", prediction: { outcome: "not_happened" } }),
      entry({ id: "b", assumption: "y", verdict: "supported", prediction: { outcome: "not_happened" } }),
    ];
    const note = negativeExpectationNote(entries);
    expect(note).not.toBeNull();
    expect(note!.text).toContain("probability");
  });

  it("does not nag when pessimistic forecasts were right", () => {
    const entries = [
      entry({ id: "a", assumption: "x", verdict: "supported", prediction: { outcome: "happened" } }),
      entry({ id: "b", assumption: "y", verdict: "supported", prediction: { outcome: "happened" } }),
    ];
    expect(negativeExpectationNote(entries)).toBeNull();
  });
});

describe("contextTags", () => {
  it("renders human labels and falls back to custom values", () => {
    expect(contextValueLabel("situation", "school")).toBe("school");
    expect(contextValueLabel("interaction", "text")).toBe("text / message");
    expect(contextValueLabel("people", "grandma")).toBe("grandma");
  });

  it("joins a one-line context summary", () => {
    expect(contextSummary({ situation: "school", interaction: "text", people: null, state: "rushed" })).toBe(
      "school · text / message · rushed",
    );
    expect(contextSummary(null)).toBeNull();
    expect(contextSummary({})).toBeNull();
  });
});
