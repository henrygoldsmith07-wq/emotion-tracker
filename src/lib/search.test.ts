import { describe, it, expect } from "vitest";
import type { Entry } from "./types";
import { allTopics, automaticSearch, entryRelationships, searchEntries, semanticSearch } from "./search";

function entry(overrides: Partial<Entry> = {}, summaryOverrides: Record<string, unknown> = {}): Entry {
  const base = {
    trace: {
      event: "Manager gave feedback",
      observations: ["Manager said needs more detail"],
      assumptions: ["They think I'm incompetent"],
      namedEmotion: "shame",
      alternativeInterpretations: ["Manager wanted faster handovers"],
      intendedOutcome: "Feel trusted",
      intendedAction: "Ask for example",
      predictedOutcome: "They'll give an example.",
      followUpAt: null,
      followUpNote: null,
    },
    coreEmotion: "shame",
    underlyingTriggers: ["Critical feedback"],
    possibleBiases: [] as unknown[],
    otherPerspective: "Routine",
    balancedAssessment: "Blunt",
    cautionFlags: [] as string[],
    suggestedNextSteps: [] as string[],
    hedgedDisclaimer: null as string | null,
    ...summaryOverrides,
  };
  return {
    id: `e-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    title: "Manager feedback",
    messages: [{ role: "user", content: "manager feedback" }],
    status: "complete",
    summary: base as unknown as Entry["summary"],
    ...overrides,
  };
}

describe("searchEntries", () => {
  it("returns all on empty query", () => {
    const list = [entry(), entry()];
    expect(searchEntries(list, "").length).toBe(2);
    expect(searchEntries(list, "   ").length).toBe(2);
  });
  it("matches title and trigger tokens", () => {
    const a = entry({ title: "Cat incident" });
    const b = entry({ title: "Work feedback" });
    expect(searchEntries([a, b], "cat").map((e) => e.id)).toContain(a.id);
    expect(searchEntries([a, b], "cat").map((e) => e.id)).not.toContain(b.id);
  });
});

describe("semanticSearch", () => {
  it("ranks entries with overlapping terms higher", () => {
    const a = entry({ title: "Manager handover feedback shame" });
    const b = entry({ title: "Sunny picnic joy" });
    const hits = semanticSearch([b, a], "manager feedback shame");
    expect(hits[0]?.entry.id).toBe(a.id);
  });
  it("boosts exact-phrase matches above token overlap", () => {
    const phrase = entry({ title: "Manager said needs more detail in handover" });
    const partial = entry({ title: "handover detail needs" });
    const hits = semanticSearch([partial, phrase], "needs more detail in handover");
    expect(hits[0]?.entry.id).toBe(phrase.id);
  });
  it("returns [] on empty query", () => {
    expect(semanticSearch([entry()], "")).toEqual([]);
  });
  it("caps large corpora and still returns hits", () => {
    const many = Array.from({ length: 600 }, (_, i) => entry({ id: `e-${i}`, title: i === 42 ? "Manager feedback duplicate" : `Noise ${i}` }));
    const hits = semanticSearch(many, "manager feedback");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThanOrEqual(20);
  });
  it("matches stem variants (ignoring ↔ ignore) — same tokeniser as the pattern engine", () => {
    const a = entry({ title: "They keep ignoring my messages", summary: { ...entry().summary!, coreEmotion: "hurt" } });
    const b = entry({ title: "Sunny picnic joy", summary: { ...entry().summary!, coreEmotion: "joy" } });
    const hits = semanticSearch([b, a], "ignore my messages");
    expect(hits[0]?.entry.id).toBe(a.id);
  });
  it("weighs title/emotion matches above buried message matches", () => {
    const buried = entry({ id: "buried", title: "Random walk", messages: [{ role: "user", content: "manager feedback about handover detail" }] });
    const titled = entry({ id: "titled", title: "Manager feedback about handover" });
    const hits = semanticSearch([buried, titled], "manager feedback");
    expect(hits[0]?.entry.id).toBe("titled");
  });
  it("reports which weighted fields matched", () => {
    const a = entry({ id: "field-a", title: "Manager feedback shame", summary: { ...entry().summary!, coreEmotion: "shame" } });
    const hits = semanticSearch([a], "manager");
    expect(hits[0]?.matched).toContain("title");
  });
});

describe("automaticSearch", () => {
  it("uses one ranked mode and falls back to exact matches", () => {
    const a = entry({ title: "Manager feedback" });
    const b = entry({ title: "Sunny picnic" });
    expect(automaticSearch([b, a], "manager")[0]?.id).toBe(a.id);
    expect(automaticSearch([a], "feedback")).toHaveLength(1);
    expect(automaticSearch([a], "")).toEqual([a]);
  });

  // "What have I predicted about exams?" was unanswerable: the locked
  // prediction — the commitment this whole product is built around — was not
  // in the search document at all, so the only way to find one was by outcome.
  it("finds a reflection by what it predicted, not only by what happened", () => {
    const predicted = entry({
      title: "Standup",
      prediction: {
        statement: "The exam results will arrive on Thursday",
        targetOutcome: "results on Thursday",
        contextTag: "exams",
        notes: null,
        outcome: null,
      } as never,
    });
    const unrelated = entry({ title: "Lunch", prediction: null });
    expect(automaticSearch([unrelated, predicted], "exam")[0]?.id).toBe(predicted.id);
  });

  it("finds a reflection by the area its prediction was tagged with", () => {
    const tagged = entry({
      prediction: {
        statement: "She will reply this week",
        targetOutcome: "reply",
        contextTag: "work",
        notes: null,
        outcome: null,
      } as never,
    });
    expect(automaticSearch([tagged], "work")).toHaveLength(1);
  });

  // The falsifier is the sharpest thing the product asks a user to write —
  // the observable that would prove the reading wrong. It was the only part
  // of the trace never indexed, so "where did I write down what would prove
  // me wrong about exams?" matched nothing.
  it("finds a reflection by the falsifier it recorded", () => {
    const checked = entry({
      title: "Standup reading",
    }, {
      trace: {
        ...entry().summary!.trace,
        assumptions: ["They think I'm incompetent"],
        assumptionChecks: [{ assumption: "They think I'm incompetent", falsifier: "He assigns me the conference talk" }],
      },
    });
    const plain = entry({ title: "Groceries" });
    expect(automaticSearch([plain, checked], "conference talk")[0]?.id).toBe(checked.id);
  });
});

describe("allTopics + relationships", () => {
  it("allTopics counts tags", () => {
    const list = [entry({}, { coreEmotion: "shame" }), entry({}, { coreEmotion: "shame" })];
    const t = allTopics(list);
    expect(t.find((x) => x.tag === "shame")?.count).toBe(2);
  });
  it("entryRelationships links shared trigger", () => {
    const a = entry({}, { underlyingTriggers: ["Critical feedback"] });
    const b = entry({}, { underlyingTriggers: ["Critical feedback"] });
    expect(entryRelationships([a, b]).length).toBeGreaterThan(0);
  });
});
