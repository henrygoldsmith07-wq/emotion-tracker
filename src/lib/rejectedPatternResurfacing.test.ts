import { describe, expect, it } from "vitest";
import type { Entry, LongitudinalReview } from "./types";
import type { Correction } from "./corrections";
import { assumptionGroupKey, isGroupDismissed } from "./corrections";
import { askEvidence } from "./askEvidence";
import { buildWeeklyReview } from "./weeklyReview";

// Rejected-interpretation propagation across the newer claim surfaces
// (Weekly Review, Ask your evidence). A pattern the user dismissed must never
// quietly return as a claim — not under the same wording, not in a weekly
// lesson, not in a Q&A answer. The user's raw evidence stays reachable; what
// stops is Reflect re-asserting an interpretation they rejected.
// (complements correctionsPropagation.test.ts, which covers the AI paths)

function entry(overrides: {
  id: string;
  assumption: string;
  verdict?: LongitudinalReview["assumptionVerdict"] | null;
  createdAt?: string;
  reviewedAt?: string;
}): Entry {
  return {
    id: overrides.id,
    createdAt: overrides.createdAt ?? new Date(Date.now() - 10 * 86400000).toISOString(),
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
        intendedAction: "Ask directly",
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
          actualActionTaken: "Asked directly",
          actualOutcome: "They replied normally",
          assumptionVerdict: overrides.verdict,
          calibrationNote: "A lesson",
          reviewedAt: overrides.reviewedAt ?? new Date().toISOString(),
          predictionRating: null,
          nextTimePrediction: null,
        }
      : null,
  };
}

function dismiss(assumption: string): Correction {
  return {
    key: assumptionGroupKey(assumption),
    kind: "assumption",
    rejectedAt: new Date().toISOString(),
    reason: "User asked to stop showing this pattern.",
    rejectedInterpretation: assumption,
  };
}

const REJECTED = "They are annoyed with me";

describe("isGroupDismissed", () => {
  it("recognises both dismissal kinds", () => {
    const corrections = [
      dismiss(REJECTED),
      { key: `${assumptionGroupKey("x y z")}:not-similar`, kind: "assumption" as const, rejectedAt: new Date().toISOString() },
    ];
    expect(isGroupDismissed(REJECTED, corrections)).toBe(true);
    expect(isGroupDismissed("x y z", corrections)).toBe(true);
    expect(isGroupDismissed("something else", corrections)).toBe(false);
  });
});

describe("rejected interpretations never resurface in weekly claims", () => {
  it("keeps a dismissed assumption out of the weekly lesson and watch list", () => {
    const entries = [
      entry({ id: "a", assumption: REJECTED, verdict: "unsupported", reviewedAt: new Date().toISOString() }),
      entry({ id: "b", assumption: REJECTED, verdict: "unsupported", reviewedAt: new Date().toISOString() }),
    ];
    const before = buildWeeklyReview(entries, 0, new Date(), []);
    expect(before.topLesson).not.toBeNull();
    expect(before.topLesson!.text).toContain("annoyed");

    const after = buildWeeklyReview(entries, 1, new Date(), [dismiss(REJECTED)]);
    if (after.topLesson) {
      expect(after.topLesson.text).not.toContain("annoyed");
    }
    if (after.watchAssumption) {
      expect(after.watchAssumption.text).not.toContain("annoyed");
    }
  });
});

describe("rejected interpretations never resurface in Ask-your-evidence", () => {
  it("answers without re-asserting a dismissed assumption", () => {
    const entries = [
      entry({ id: "a", assumption: REJECTED, verdict: "unsupported" }),
      entry({ id: "b", assumption: REJECTED, verdict: "unsupported" }),
    ];
    const before = askEvidence(entries, "When have I assumed people were annoyed with me?");
    expect(before.answer).toContain("annoyed");

    const after = askEvidence(entries, "When have I assumed people were annoyed with me?", [dismiss(REJECTED)]);
    expect(after.answer).not.toContain("They are annoyed with me");
  });

  it("keeps a dismissed reading out of the misread ranking", () => {
    const entries = [
      entry({ id: "a", assumption: REJECTED, verdict: "unsupported" }),
      entry({ id: "b", assumption: REJECTED, verdict: "unsupported" }),
      entry({ id: "c", assumption: REJECTED, verdict: "unsupported" }),
    ];
    const after = askEvidence(entries, "What situations do I misread most?", [dismiss(REJECTED)]);
    expect(after.answer).not.toContain("They are annoyed with me");
  });
});
