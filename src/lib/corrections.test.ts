import { describe, it, expect } from "vitest";
import type { Entry } from "./types";
import {
  assumptionGroupKey, patternKey, withoutDismissed, annotatePatterns, annotateAssumptionGroups,
  dismissedKeys, suppressesInsight, correctionsReferencing, summarizeCorrections,
} from "./corrections";
import { detectRecurringAssumptions, detectRecurringPatterns, summaryInsights } from "./longitudinal";

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: `e-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    title: "T",
    messages: [{ role: "user", content: "hi" }],
    status: "complete",
    summary: {
      trace: {
        event: "E", observations: [], assumptions: ["they think I'm incompetent"],
        namedEmotion: "shame", alternativeInterpretations: [],
        intendedOutcome: "o", intendedAction: "a", predictedOutcome: "p",
        followUpAt: null, followUpNote: null,
      },
      coreEmotion: "shame", underlyingTriggers: ["critical feedback"], possibleBiases: [],
      otherPerspective: "p", balancedAssessment: "b", cautionFlags: [], suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    ...overrides,
  };
}

describe("corrections — stable keys", () => {
  it("patternKey is stable across label case/space variants", () => {
    expect(patternKey({ kind: "emotion", label: "Shame" })).toBe(patternKey({ kind: "emotion", label: "  shame " }));
  });
  it("assumptionGroupKey is stable", () => {
    expect(assumptionGroupKey("They think I'm incompetent")).toBe(assumptionGroupKey("they think I'm incompetent"));
  });
});

describe("corrections — rejected patterns never resurface", () => {
  it("withoutDismissed filters annotated patterns", () => {
    const two = [entry({ id: "a" }), entry({ id: "b" })];
    const patterns = annotatePatterns(detectRecurringPatterns(two));
    expect(patterns.length).toBeGreaterThan(0);
    // dismiss every inferred pattern — none may resurface
    const dismissed = patterns.map((p) => ({ key: p.key, kind: "pattern" as const, rejectedAt: "2026-01-01" }));
    expect(withoutDismissed(patterns, dismissed)).toEqual([]);
  });

  it("summaryInsights excludes dismissed patterns and assumption groups", () => {
    const two = [
      entry({ id: "a", summary: { ...entry().summary!, coreEmotion: "shame", trace: { ...entry().summary!.trace, assumptions: ["they think I am incompetent at work"] } } }),
      entry({ id: "b", summary: { ...entry().summary!, coreEmotion: "shame", trace: { ...entry().summary!.trace, assumptions: ["they think I am incompetent at my job"] } } }),
    ];
    const before = summaryInsights(two);
    expect(before.some((i) => i.title === "shame")).toBe(true);
    const dismissed = [
      { key: patternKey({ kind: "emotion", label: "shame" }), kind: "pattern" as const, rejectedAt: "2026-01-02" },
      { key: assumptionGroupKey("they think I am incompetent at work"), kind: "assumption" as const, rejectedAt: "2026-01-02" },
    ];
    const after = summaryInsights(two, dismissed);
    expect(after.some((i) => i.title === "shame")).toBe(false);
    expect(after.some((i) => i.detail.includes("Recurring assumption"))).toBe(false);
  });

  it("detectRecurringAssumptions groups are annotatable and filterable", () => {
    const two = [
      entry({ id: "a", summary: { ...entry().summary!, trace: { ...entry().summary!.trace, assumptions: ["they think I am incompetent at work"] } } }),
      entry({ id: "b", summary: { ...entry().summary!, trace: { ...entry().summary!.trace, assumptions: ["they think I am incompetent"] } } }),
    ];
    const groups = annotateAssumptionGroups(detectRecurringAssumptions(two));
    expect(groups.length).toBe(1);
    expect(withoutDismissed(groups, [{ key: groups[0].key, kind: "assumption", rejectedAt: "2026-01-01" }])).toEqual([]);
  });
});

// The invariants below are the ones that make a correction trustworthy. Each
// one was a live defect: a correction stored, counted, and then ignored.

describe("corrections — acceptance must not suppress", () => {
  it("an accepted reading withdraws nothing", () => {
    const patterns = annotatePatterns(detectRecurringPatterns([entry({ id: "a" }), entry({ id: "b" })]));
    expect(patterns.length).toBeGreaterThan(0);
    const accepted = [{ key: patterns[0].key, kind: "accepted" as const, rejectedAt: "2026-01-01" }];
    expect(withoutDismissed(patterns, accepted)).toHaveLength(patterns.length);
  });

  it("dismissedKeys counts withdrawals only", () => {
    const keys = dismissedKeys([
      { key: "a", kind: "accepted", rejectedAt: "2026-01-01" },
      { key: "b", kind: "pattern", rejectedAt: "2026-01-01" },
    ]);
    expect([...keys]).toEqual(["b"]);
  });
});

describe("corrections — suppression of synthesised insights", () => {
  it("suppresses an insight rebuilt under a builder-prefixed key", () => {
    // Rejecting an assumption group on the Patterns panel must also silence
    // the Learn tab's phrasing of the same reading.
    const base = assumptionGroupKey("they think I am incompetent");
    const corrections = [{ key: base, kind: "assumption" as const, rejectedAt: "2026-01-01" }];
    expect(suppressesInsight({ key: `insight:assumption:${base}` }, corrections)).toBe(true);
    expect(suppressesInsight({ key: base }, corrections)).toBe(true);
  });

  it("leaves unrelated insights alone", () => {
    const corrections = [{ key: "assumption:they think I am incompetent", kind: "assumption" as const, rejectedAt: "2026-01-01" }];
    expect(suppressesInsight({ key: "insight:shift:assumption:something else entirely" }, corrections)).toBe(false);
  });

  it("falls back to the recorded claim when the key was rebuilt differently", () => {
    const corrections = [{
      key: "insight:context:work:assumption:x",
      kind: "pattern" as const,
      rejectedAt: "2026-01-01",
      rejectedInterpretation: "Criticism in meetings predicts conflict.",
    }];
    expect(suppressesInsight({ key: "insight:something-else", headline: "criticism in meetings predicts conflict." }, corrections)).toBe(true);
  });
});

describe("corrections — deletion cascade", () => {
  it("finds corrections that reference a deleted entry", () => {
    const corrections = [
      { key: "contradiction:e1:e2", kind: "contradiction" as const, rejectedAt: "2026-01-01" },
      { key: "assumption:they are late", kind: "assumption" as const, rejectedAt: "2026-01-01" },
    ];
    expect([...correctionsReferencing(corrections, "e2")]).toEqual(["contradiction:e1:e2"]);
    expect([...correctionsReferencing(corrections, "e1")]).toEqual(["contradiction:e1:e2"]);
    expect([...correctionsReferencing(corrections, "e3")]).toEqual([]);
  });

  it("does not match an id that is only a substring of another", () => {
    const corrections = [{ key: "contradiction:e10:e11", kind: "contradiction" as const, rejectedAt: "2026-01-01" }];
    expect([...correctionsReferencing(corrections, "e1")]).toEqual([]);
    expect([...correctionsReferencing(corrections, "e10")]).toEqual(["contradiction:e10:e11"]);
  });

  it("keeps corrections that belong to surviving reflections", () => {
    const corrections = [
      { key: "assumption:kept", kind: "assumption" as const, rejectedAt: "2026-01-01" },
      { key: "contradiction:e7:e8", kind: "contradiction" as const, rejectedAt: "2026-01-01" },
    ];
    const removed = correctionsReferencing(corrections, "e7");
    const kept = corrections.filter((c) => !removed.has(c.key));
    expect(kept.map((c) => c.key)).toEqual(["assumption:kept"]);
  });
});

describe("corrections — what the user is shown", () => {
  it("does not present an automatic reason as if the user wrote it", () => {
    const summaries = summarizeCorrections([
      { key: "auto", kind: "pattern", rejectedAt: "2026-01-01", reason: "User asked to stop showing this learning insight.", rejectedInterpretation: "Shame keeps recurring." },
      { key: "written", kind: "pattern", rejectedAt: "2026-01-02", reason: "It was one bad week, not a pattern.", rejectedInterpretation: "Work always goes badly." },
    ]);
    const byKey = new Map(summaries.map((s) => [s.key, s]));
    expect(byKey.get("written")?.why).toBe("It was one bad week, not a pattern.");
    expect(byKey.get("auto")?.why).toBeNull();
  });

  it("separates what was withdrawn from what was kept, newest first", () => {
    const summaries = summarizeCorrections(
      [
        { key: "a", kind: "pattern" as const, rejectedAt: "2026-01-01" },
        { key: "b", kind: "accepted" as const, rejectedAt: "2026-01-02" },
      ],
      { includeAccepted: true },
    );
    expect(summaries.map((s) => s.accepted)).toEqual([true, false]);
    expect(summarizeCorrections([
      { key: "b", kind: "accepted" as const, rejectedAt: "2026-01-02" },
    ])).toEqual([]);
  });

  it("surfaces the user's own corrected reading", () => {
    const [summary] = summarizeCorrections([
      { key: "a", kind: "pattern" as const, rejectedAt: "2026-01-01", replacementUnderstanding: "It was the deadline, not the person." },
    ]);
    expect(summary.correctedTo).toBe("It was the deadline, not the person.");
  });

  it("never renders a blank claim", () => {
    const [summary] = summarizeCorrections([{ key: "insight:pattern:x", kind: "pattern", rejectedAt: "2026-01-01" }]);
    expect(summary.claim).toBe("insight:pattern:x");
  });
});
