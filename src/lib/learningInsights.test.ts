import { describe, expect, it } from "vitest";
import type { Entry, LongitudinalReview, PredictionRecord, StructuredTrace } from "./types";
import {
  learnedInsights,
  learningCounts,
  MAX_SYNTHESIZED_INSIGHTS,
  MIN_EVIDENCE_FOR_ANY_CLAIM,
  MIN_EVIDENCE_FOR_STRONG_CLAIM,
} from "./learningInsights";

function trace(partial: Partial<StructuredTrace> = {}): StructuredTrace {
  return {
    event: "Manager gave brief critical feedback in standup.",
    observations: ["Manager said 'needs more detail in handover'"],
    assumptions: ["They think I'm incompetent"],
    namedEmotion: "shame",
    alternativeInterpretations: ["Manager wanted quicker handovers"],
    intendedOutcome: "Feel competent",
    intendedAction: "Ask for one concrete example",
    predictedOutcome: "",
    followUpAt: null,
    followUpNote: null,
    ...partial,
  };
}

function reviewedEntry(overrides: {
  id: string;
  verdict: LongitudinalReview["assumptionVerdict"];
  assumption?: string;
  action?: string;
  createdAt?: string;
  prediction?: Partial<PredictionRecord>;
  coreEmotion?: string;
  context?: { situation?: string };
}): Entry {
  const statement = "They will give one example";
  return {
    id: overrides.id,
    createdAt: overrides.createdAt ?? "2026-09-01T10:00:00.000Z",
    title: `Entry ${overrides.id}`,
    messages: [{ role: "user", content: "what happened" }],
    status: "complete",
    context: overrides.context,
    summary: {
      trace: trace({
        assumptions: [overrides.assumption ?? "They think I'm incompetent"],
        intendedAction: overrides.action ?? "Ask for one concrete example",
        predictedOutcome: overrides.prediction ? statement : "",
      }),
      coreEmotion: overrides.coreEmotion ?? "shame",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    longitudinalReview: {
      actualActionTaken: overrides.action ?? "Asked for an example",
      actualOutcome: "They gave one",
      assumptionVerdict: overrides.verdict,
      calibrationNote: null,
      reviewedAt: "2026-09-08T10:00:00.000Z",
      predictionRating: null,
      nextTimePrediction: null,
    },
    prediction: overrides.prediction
      ? ({
          schemaVersion: 2,
          id: `p-${overrides.id}`,
          entryId: overrides.id,
          createdAt: "2026-09-01T10:00:00.000Z",
          statement,
          targetOutcome: statement,
          windowEndsAt: "2026-09-05",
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

describe("learnedInsights — evidence-backed learning signals", () => {
  // Every other insight in this file carries weaknessCaveat(n). This one did
  // not: it asserted a flat fact about what the user feels ("shame is the
  // feeling you name most often") at as few as two reflections, with
  // caveat: null. A claim's grammar must match its tier.
  it("never states a bare fact about the user's emotional state without a caveat", () => {
    const entries = [
      reviewedEntry({ id: "a", verdict: "unsupported", context: { situation: "the standup" } }),
      reviewedEntry({ id: "b", verdict: "unsupported", context: { situation: "the standup" } }),
    ];
    const insight = learnedInsights(entries).all.find((i) => i.category === "emotion-context");
    expect(insight).toBeDefined();
    expect(insight!.evidenceCount).toBe(2);
    // Below the strong-claim floor the claim is marked as early signal.
    expect(insight!.caveat).toBeTruthy();
    expect(insight!.weakEvidence).toBe(true);
  });

  it("reports the count rather than asserting a bare superlative", () => {
    const entries = [
      reviewedEntry({ id: "a", verdict: "unsupported", context: { situation: "the standup" } }),
      reviewedEntry({ id: "b", verdict: "unsupported", context: { situation: "the standup" } }),
    ];
    const insight = learnedInsights(entries).all.find((i) => i.category === "emotion-context");
    expect(insight!.headline).toContain("2 of");
    expect(insight!.headline).not.toMatch(/is the feeling you/);
    // The detail still names the boundary: a label the user chose.
    expect(insight!.detail).toMatch(/not a claim about what you felt/);
  });

  it("surfaces a contradicted assumption only when it recurs", () => {
    const entries = [
      reviewedEntry({ id: "a", verdict: "unsupported", assumption: "They think I'm incompetent" }),
      reviewedEntry({ id: "b", verdict: "unsupported", assumption: "They think I'm incompetent" }),
    ];
    const { insights } = learnedInsights(entries);
    const contradiction = insights.find((i) => i.category === "assumption-contradicted");
    expect(contradiction).toBeDefined();
    expect(contradiction!.headline).toContain("incompetent");
    expect(contradiction!.evidenceCount).toBe(2);
    expect(contradiction!.entryIds).toContain("a");
    expect(contradiction!.entryIds).toContain("b");
  });

  it("does not claim a pattern from a single check-in", () => {
    const entries = [reviewedEntry({ id: "a", verdict: "unsupported" })];
    const { all } = learnedInsights(entries);
    expect(all.filter((i) => i.category === "assumption-contradicted")).toHaveLength(0);
    expect(all.filter((i) => i.category === "action-outcome")).toHaveLength(0);
    expect(all.filter((i) => i.category === "prediction-bias")).toHaveLength(0);
  });

  it("marks weak evidence explicitly instead of upgrading it", () => {
    const entries = [
      reviewedEntry({ id: "a", verdict: "unsupported" }),
      reviewedEntry({ id: "b", verdict: "unsupported" }),
    ];
    const { insights } = learnedInsights(entries);
    const contradiction = insights.find((i) => i.category === "assumption-contradicted");
    expect(contradiction).toBeDefined();
    expect(contradiction!.weakEvidence).toBe(true);
    expect(contradiction!.caveat).toMatch(/early signal/i);
    expect(contradiction!.evidenceCount).toBeLessThan(MIN_EVIDENCE_FOR_STRONG_CLAIM);
  });

  it("reports optimistic prediction bias from resolved predictions", () => {
    const entries = [
      reviewedEntry({ id: "a", verdict: "supported", prediction: { outcome: "not_happened", resolvedAt: "2026-09-05T10:00:00.000Z" } }),
      reviewedEntry({ id: "b", verdict: "supported", prediction: { outcome: "not_happened", resolvedAt: "2026-09-05T10:00:00.000Z" } }),
    ];
    const { all } = learnedInsights(entries);
    const bias = all.find((i) => i.category === "prediction-bias");
    expect(bias).toBeDefined();
    expect(bias!.headline.toLowerCase()).toContain("less often");
    expect(bias!.evidenceCount).toBeGreaterThanOrEqual(MIN_EVIDENCE_FOR_ANY_CLAIM);
  });

  it("says nothing when there is nothing to say", () => {
    const entries = [reviewedEntry({ id: "a", verdict: "supported" })];
    const synthesis = learnedInsights(entries);
    expect(synthesis.insights).toHaveLength(0);
    expect(synthesis.honestEmpty).toBe(true);
  });

  it("caps the synthesis at a handful of observations", () => {
    const entries = Array.from({ length: 30 }, (_, i) =>
      reviewedEntry({
        id: `e${i}`,
        verdict: i % 2 === 0 ? "unsupported" : "supported",
        assumption: `Assumption number ${i} about things`,
        action: `Action variant ${i}`,
      }),
    );
    const synthesis = learnedInsights(entries);
    expect(synthesis.insights.length).toBeLessThanOrEqual(MAX_SYNTHESIZED_INSIGHTS);
    expect(synthesis.all.length).toBeGreaterThanOrEqual(synthesis.insights.length);
  });

  it("keeps dismissed insights dismissed", () => {
    const entries = [
      reviewedEntry({ id: "a", verdict: "unsupported" }),
      reviewedEntry({ id: "b", verdict: "unsupported" }),
    ];
    const first = learnedInsights(entries);
    const target = first.insights.find((i) => i.category === "assumption-contradicted");
    expect(target).toBeDefined();
    const corrections = [
      {
        key: target!.key,
        kind: "pattern" as const,
        rejectedAt: new Date().toISOString(),
      },
    ];
    const second = learnedInsights(entries, corrections);
    expect(second.all.some((i) => i.key === target!.key)).toBe(false);
  });

  it("includes an honest open-questions card when predictions wait", () => {
    const entries = [
      reviewedEntry({
        id: "a",
        verdict: "supported",
        prediction: {
          outcome: null,
          resolvedAt: null,
          windowEndsAt: "2026-01-01",
        },
      }),
      reviewedEntry({
        id: "b",
        verdict: "supported",
        prediction: {
          outcome: null,
          resolvedAt: null,
          windowEndsAt: "2026-01-01",
        },
      }),
    ];
    const { all } = learnedInsights(entries);
    const open = all.find((i) => i.category === "open-questions");
    expect(open).toBeDefined();
    expect(open!.headline.toLowerCase()).toContain("waiting");
  });
});

describe("learningCounts", () => {
  it("counts check-ins by verdict without interpretation", () => {
    const entries = [
      reviewedEntry({ id: "a", verdict: "unsupported" }),
      reviewedEntry({ id: "b", verdict: "supported" }),
      reviewedEntry({ id: "c", verdict: "partial" }),
    ];
    const counts = learningCounts(entries);
    expect(counts.checkIns).toBe(3);
    expect(counts.unsupported).toBe(1);
    expect(counts.supported).toBe(1);
    expect(counts.partial).toBe(1);
  });
});
