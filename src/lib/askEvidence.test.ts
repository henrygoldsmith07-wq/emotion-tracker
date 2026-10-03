import { describe, expect, it } from "vitest";
import type { Entry, LongitudinalReview, PredictionRecord } from "./types";
import { askEvidence } from "./askEvidence";

function entry(overrides: {
  id: string;
  assumption: string;
  verdict?: LongitudinalReview["assumptionVerdict"] | null;
  outcome?: string | null;
  action?: string;
  context?: { situation?: string | null; interaction?: string | null; people?: string | null; state?: string | null };
  prediction?: Partial<PredictionRecord> | null;
  createdAt?: string;
}): Entry {
  return {
    id: overrides.id,
    createdAt: overrides.createdAt ?? "2026-09-10T10:00:00.000Z",
    title: `Entry ${overrides.id}`,
    messages: [{ role: "user", content: "text" }],
    status: "complete",
    context: overrides.context ?? undefined,
    summary: {
      trace: {
        event: "A situation",
        observations: [],
        assumptions: [overrides.assumption],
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
    longitudinalReview: overrides.verdict
      ? {
          actualActionTaken: overrides.action ?? "Asked directly",
          actualOutcome: overrides.outcome ?? "Reality said otherwise",
          assumptionVerdict: overrides.verdict,
          calibrationNote: "A lesson",
          reviewedAt: "2026-09-12T10:00:00.000Z",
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
          statement: overrides.prediction.statement ?? "They will be annoyed with me",
          targetOutcome: "They will be annoyed with me",
          windowEndsAt: "2026-09-08",
          confidence: 0.8,
          resolutionRule: null,
          direction: null,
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

describe("askEvidence — grounded answers", () => {
  it("answers an assumption question with counts and examples", () => {
    const entries = [
      entry({ id: "a", assumption: "They are annoyed with me", verdict: "unsupported", outcome: "They messaged normally" }),
      entry({ id: "b", assumption: "They are annoyed with me", verdict: "unsupported", outcome: "They invited me out" }),
    ];
    const answer = askEvidence(entries, "When have I assumed people were annoyed with me?");
    expect(answer.insufficient).toBe(false);
    expect(answer.answer).toContain("annoyed");
    expect(answer.counts.checked).toBe(2);
    expect(answer.counts.contradicted).toBe(2);
    expect(answer.examples.length).toBeGreaterThan(0);
  });

  it("says so when nothing has been checked yet", () => {
    const entries = [entry({ id: "a", assumption: "They are annoyed with me" })];
    const answer = askEvidence(entries, "When have I assumed people were annoyed with me?");
    expect(answer.insufficient).toBe(true);
    expect(answer.answer).toMatch(/not enough evidence|still unknown/i);
  });

  it("names the most misread reading from contradicted cases", () => {
    const entries = [
      entry({ id: "a", assumption: "They think I'm incompetent", verdict: "unsupported" }),
      entry({ id: "b", assumption: "They think I'm incompetent", verdict: "unsupported" }),
      entry({ id: "c", assumption: "They think I'm incompetent", verdict: "supported" }),
    ];
    const answer = askEvidence(entries, "What situations do I misread most?");
    expect(answer.answer).toContain("incompetent");
    expect(answer.counts.contradicted).toBe(2);
  });

  it("reports what followed a recorded action, labelled as association", () => {
    const entries = [
      entry({ id: "a", assumption: "x y z", action: "delay replying", verdict: "unsupported" }),
      entry({ id: "b", assumption: "x y z", action: "delay replying", verdict: "supported" }),
    ];
    const answer = askEvidence(entries, "What happens when I delay replying?");
    expect(answer.answer).toContain("delay replying");
    expect(answer.answer).toContain("Association");
  });

  it("names the prediction that was most wrong", () => {
    const entries = [
      entry({
        id: "a",
        assumption: "x y z",
        verdict: "supported",
        prediction: { statement: "They will be annoyed with me", outcome: "not_happened", resolvedAt: "2026-09-08T10:00:00.000Z", confidence: 0.9 },
      }),
    ];
    const answer = askEvidence(entries, "Which predictions have I been most wrong about?");
    expect(answer.answer).toContain("annoyed");
    expect(answer.counts.contradicted).toBe(1);
  });

  it("answers from context tags when enough are tagged", () => {
    const entries = [
      entry({ id: "a", assumption: "a b c", verdict: "unsupported", context: { situation: "school" } }),
      entry({ id: "b", assumption: "d e f", verdict: "unsupported", context: { situation: "school" } }),
      entry({ id: "c", assumption: "g h i", verdict: "supported", context: { situation: "school" } }),
    ];
    const answer = askEvidence(entries, "What have I learned about school stress?");
    expect(answer.answer).toContain("school");
    expect(answer.counts.checked).toBe(3);
    expect(answer.examples.length).toBe(3);
  });

  it("refuses to invent a pattern from nothing", () => {
    const answer = askEvidence([], "What is my deepest fear?");
    expect(answer.insufficient).toBe(true);
    expect(answer.examples).toHaveLength(0);
    expect(answer.answer).toMatch(/not enough evidence/i);
  });

  it("always states its uncertainty", () => {
    const entries = [entry({ id: "a", assumption: "They are annoyed", verdict: "unsupported" })];
    const answer = askEvidence(entries, "When have I assumed people were annoyed?");
    expect(answer.uncertainty.length).toBeGreaterThan(0);
    expect(answer.uncertainty.toLowerCase()).toContain("checked");
  });
});
