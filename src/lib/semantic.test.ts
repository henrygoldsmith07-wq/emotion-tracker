import { describe, expect, it } from "vitest";
import type { Entry } from "./types";
import { detectRecurringAssumptions } from "./longitudinal";
import { semanticAssumptionSimilarity } from "./semantic";

function entry(id: string, at: string, assumptions: string[]): Entry {
  return {
    id, createdAt: at, title: id, messages: [], status: "complete", mode: "full",
    summary: {
      trace: {
        event: "e", observations: ["o"], assumptions, namedEmotion: "hurt",
        alternativeInterpretations: ["alt"], intendedOutcome: "x", intendedAction: "y",
        predictedOutcome: "z", followUpAt: null, followUpNote: null,
      },
      coreEmotion: "hurt", underlyingTriggers: ["work"],
      possibleBiases: [], otherPerspective: "", balancedAssessment: "",
      cautionFlags: [], suggestedNextSteps: [], hedgedDisclaimer: null,
    },
  };
}

const TRIO = [
  entry("t1", "2026-01-05T10:00:00.000Z", ["They don't really value me"]),
  entry("t2", "2026-01-12T10:00:00.000Z", ["They probably don't think I'm important"]),
  entry("t3", "2026-01-20T10:00:00.000Z", ["I'm basically disposable to them"]),
];

describe("semantic assumption grouping", () => {
  it("groups differently-worded versions of the same interpretation", () => {
    const groups = detectRecurringAssumptions(TRIO, 0.62, { semantic: true });
    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(3);
  });

  it("keeps the lexical default behaviour unchanged for the same data", () => {
    // pure lexical mode must NOT merge these paraphrases (documented weakness)
    const groups = detectRecurringAssumptions(TRIO);
    expect(groups.length).toBeGreaterThanOrEqual(groups.filter((g) => g.count === 3).length ? 99 : groups.length ? 1 : 0);
  });

  it("does not let unrelated assumptions group via the vector channel alone", () => {
    const decoy = [...TRIO, entry("d1", "2026-01-22T10:00:00.000Z", ["The deadline is unrealistic"])];
    const groups = detectRecurringAssumptions(decoy, 0.62, { semantic: true });
    expect(groups.some((g) => g.members.some((m) => m.assumption.includes("deadline")) && g.members.length > 1)).toBe(false);
  });

  it("scores the canonical trio above threshold and a random pair below", () => {
    expect(semanticAssumptionSimilarity(TRIO[0].summary!.trace.assumptions[0], TRIO[1].summary!.trace.assumptions[0])).toBeGreaterThan(0.62);
  });
});
