import { describe, it, expect } from "vitest";
import {
  assumptionOutcomePatterns,
  topContradictedPattern,
  outcomeCounterExamples,
  outcomePatternSummary,
  OUTCOME_FLOOR,
} from "./patternOutcomes";
import type { Entry } from "./types";

function entry(id: string, assumption: string, verdict: "supported" | "partial" | "unsupported" | null, over: Partial<Entry> = {}): Entry {
  return {
    id,
    createdAt: `2026-01-${String(Number(id.replace(/\D/g, "")) || 1).padStart(2, "0")}T09:00:00.000Z`,
    title: id,
    messages: [{ role: "user", content: "x" }],
    status: "complete",
    summary: {
      trace: {
        event: "Event",
        observations: ["Obs"],
        assumptions: [assumption],
        namedEmotion: "shame",
        alternativeInterpretations: ["Alt"],
        intendedOutcome: "o",
        intendedAction: "a",
        predictedOutcome: "p",
        followUpAt: null,
        followUpNote: null,
      },
      coreEmotion: "shame",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    longitudinalReview: verdict
      ? { actualActionTaken: "a", actualOutcome: "o", assumptionVerdict: verdict, calibrationNote: null, reviewedAt: "2026-02-01T00:00:00.000Z" }
      : null,
    ...over,
  };
}

describe("assumptionOutcomePatterns", () => {
  it("reports a recurring reading that repeatedly failed to hold", () => {
    const A = "They do not respect my time";
    const entries = Array.from({ length: OUTCOME_FLOOR }, (_, i) =>
      entry(`e${i + 1}`, A, "unsupported"),
    );
    const out = assumptionOutcomePatterns(entries);
    expect(out.length).toBeGreaterThan(0);
    const top = out[0];
    expect(top.unsupported).toBe(OUTCOME_FLOOR);
    expect(top.unsupportedRate).toBe(1);
    expect(top.reportable).toBe(true);
    expect(top.note).toMatch(/did not hold/i);
  });

  it("reports a recurring reading that held", () => {
    const A = "They do not respect my time";
    const entries = Array.from({ length: OUTCOME_FLOOR }, (_, i) => entry(`e${i + 1}`, A, "supported"));
    const top = assumptionOutcomePatterns(entries)[0];
    expect(top.unsupportedRate).toBe(0);
    expect(top.note).toMatch(/held up/i);
  });

  it("withholds any percentage below the floor", () => {
    const A = "They do not respect my time";
    const entries = Array.from({ length: 3 }, (_, i) => entry(`e${i + 1}`, A, "unsupported"));
    const top = assumptionOutcomePatterns(entries)[0];
    expect(top.reportable).toBe(false);
    expect(top.note).toMatch(/not enough/i);
    // The rate may exist internally, but the note must not claim anything.
    expect(top.note).not.toMatch(/\d+%/);
  });

  it("never counts an unreviewed reflection in the denominator", () => {
    const A = "They do not respect my time";
    const entries = [
      ...Array.from({ length: OUTCOME_FLOOR }, (_, i) => entry(`e${i + 1}`, A, "unsupported")),
      entry("u1", A, null),
      entry("u2", A, null),
      entry("u3", A, null),
    ];
    const top = assumptionOutcomePatterns(entries)[0];
    expect(top.n).toBe(OUTCOME_FLOOR); // not 8
  });

  it("keeps 'partial' out of the supported/unsupported ratio", () => {
    const A = "They do not respect my time";
    const entries = [
      ...Array.from({ length: 4 }, (_, i) => entry(`e${i + 1}`, A, "supported")),
      ...Array.from({ length: 4 }, (_, i) => entry(`p${i + 1}`, A, "partial")),
    ];
    const top = assumptionOutcomePatterns(entries)[0];
    expect(top.partial).toBe(4);
    expect(top.supported).toBe(4);
    expect(top.unsupported).toBe(0);
    expect(top.unsupportedRate).toBe(0); // partial excluded from the ratio
  });

  it("returns nothing when there are no reviews", () => {
    expect(assumptionOutcomePatterns([entry("x", "A", null)])).toEqual([]);
  });
});

describe("topContradictedPattern", () => {
  it("returns the most-contradicted reportable reading, or null", () => {
    const A = "They do not respect my time";
    const good = assumptionOutcomePatterns([entry("g1", "They value my time", "supported")]);
    expect(good).toBeDefined();

    const bad = Array.from({ length: OUTCOME_FLOOR }, (_, i) => entry(`b${i + 1}`, A, "unsupported"));
    const top = topContradictedPattern(bad);
    expect(top).not.toBeNull();
    expect(top!.unsupportedRate).toBe(1);
  });

  it("returns null when nothing is contradicted enough to report", () => {
    const A = "They do not respect my time";
    // Two supported reviews form a group but sit below the floor.
    expect(topContradictedPattern([entry("a", A, "supported"), entry("b", A, "supported")])).toBeNull();
  });
});

describe("outcomeCounterExamples", () => {
  it("marks entries whose reading was later unsupported", () => {
    const ids = outcomeCounterExamples([entry("a", "x", "unsupported"), entry("b", "x", "supported")]);
    expect(ids.has("a")).toBe(true);
    expect(ids.has("b")).toBe(false);
  });
});

describe("outcomePatternSummary", () => {
  it("says nothing is reportable below the floor", () => {
    // Two entries so the recurring-assumption detector forms a group at all,
    // but both below the reporting floor.
    const A = "They do not respect my time";
    const s = outcomePatternSummary(assumptionOutcomePatterns([entry("a", A, "supported"), entry("b", A, "supported")]));
    expect(s).toMatch(/not enough/i);
  });

  it("names the top contradicted reading once reportable", () => {
    const A = "They do not respect my time";
    const bad = Array.from({ length: OUTCOME_FLOOR }, (_, i) => entry(`b${i + 1}`, A, "unsupported"));
    const s = outcomePatternSummary(assumptionOutcomePatterns(bad));
    expect(s).toMatch(/did not hold/i);
  });
});