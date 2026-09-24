import { describe, it, expect } from "vitest";
import type { Entry } from "./types";
import { MAX_CONTINUOUS_REFLECTION_MS, reflectionDurationMs } from "./useEntries";

// Exercise the pure helpers via a small harness (avoids React hook plumbing)
function deriveTitle(s: string): string {
  const firstLine = s.trim().split("\n")[0];
  return firstLine.length > 60 ? `${firstLine.slice(0, 60)}...` : firstLine || "Untitled reflection";
}

describe("entry title", () => {
  it("truncates long titles", () => {
    expect(deriveTitle("a".repeat(100)).endsWith("...")).toBe(true);
  });

  it("falls back for empty input", () => {
    expect(deriveTitle("   ")).toBe("Untitled reflection");
  });
});

describe("follow-up mutation shape", () => {
  it("updates followUpAt and followUpNote without losing trace fields", () => {
    const entry: Entry = {
      id: "1",
      createdAt: new Date().toISOString(),
      title: "T",
      messages: [{ role: "user", content: "hi" }],
      status: "complete",
      summary: {
        trace: {
          event: "E",
          observations: ["o"],
          assumptions: ["a"],
          namedEmotion: "shame",
          alternativeInterpretations: ["alt"],
          intendedOutcome: "outcome",
          intendedAction: "action",
          predictedOutcome: "If I ask, they'll clarify.",
          followUpAt: null,
          followUpNote: null,
        },
        coreEmotion: "shame",
        underlyingTriggers: [],
        possibleBiases: [],
        otherPerspective: "p",
        balancedAssessment: "b",
        cautionFlags: [],
        suggestedNextSteps: [],
        hedgedDisclaimer: null,
      },
    };
    // Simulate updateFollowUp
    const updated: Entry = {
      ...entry,
      summary: entry.summary
        ? { ...entry.summary, trace: { ...entry.summary.trace, followUpAt: "2026-01-02", followUpNote: "worked" } }
        : null,
    };
    expect(updated.summary!.trace.followUpAt).toBe("2026-01-02");
    expect(updated.summary!.trace.followUpNote).toBe("worked");
    expect(updated.summary!.coreEmotion).toBe("shame");
  });
});


describe("reflection duration measurement", () => {
  it("records plausible continuous wall-clock sessions", () => {
    const start = "2026-01-01T12:00:00.000Z";
    expect(reflectionDurationMs(start, Date.parse(start) + 12 * 60_000)).toBe(12 * 60_000);
  });

  it("omits abandoned/resumed sessions instead of counting idle hours", () => {
    const start = "2026-01-01T12:00:00.000Z";
    expect(reflectionDurationMs(start, Date.parse(start) + MAX_CONTINUOUS_REFLECTION_MS + 1)).toBeUndefined();
  });

  it("omits invalid or future start timestamps", () => {
    expect(reflectionDurationMs("not-a-date", Date.now())).toBeUndefined();
    expect(reflectionDurationMs("2026-01-02T00:00:00.000Z", Date.parse("2026-01-01T00:00:00.000Z"))).toBeUndefined();
  });
});
