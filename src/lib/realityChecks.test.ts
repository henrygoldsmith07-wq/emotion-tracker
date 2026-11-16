import { describe, it, expect } from "vitest";
import { realityCheckQueue, realityCheckSummary, entriesNeedingRealityCheck, openRealityChecks, REALITY_CHECK_PRIORITY } from "./realityChecks";
import type { Entry, PredictionRecord } from "./types";

const NOW = new Date("2026-03-20T12:00:00.000Z");

function entry(id: string, over: Partial<Entry> = {}): Entry {
  return {
    id,
    createdAt: "2026-03-01T09:00:00.000Z",
    title: id,
    messages: [{ role: "user", content: "x" }],
    status: "complete",
    summary: null,
    ...over,
  };
}

function withTrace(id: string, trace: Partial<NonNullable<Entry["summary"]>["trace"]>, over: Partial<Entry> = {}): Entry {
  const base = {
    event: "Standup feedback",
    observations: ["Manager said needs more detail"],
    assumptions: ["They think I'm incompetent"],
    namedEmotion: "shame",
    alternativeInterpretations: ["Wanted faster handovers"],
    intendedOutcome: "Feel trusted",
    intendedAction: "Ask for an example",
    predictedOutcome: "They will give an example",
    followUpAt: null,
    followUpNote: null,
    ...trace,
  };
  return entry(id, {
    summary: {
      trace: base,
      coreEmotion: "shame",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    ...over,
  });
}

function prediction(over: Partial<PredictionRecord> = {}): PredictionRecord {
  return {
    schemaVersion: 2,
    id: "p1",
    entryId: "e1",
    createdAt: "2026-03-01T09:00:00.000Z",
    statement: "She will move the deadline",
    targetOutcome: "She moves the deadline to Friday",
    windowEndsAt: "2026-03-10",
    confidence: 0.7,
    resolutionRule: null,
    direction: null,
    contextTag: null,
    outcome: null,
    resolvedAt: null,
    notes: null,
    ...over,
  };
}

describe("realityCheckQueue", () => {
  it("surfaces a matured prediction with no outcome and asks its actual question", () => {
    const e = entry("p", { prediction: prediction() });
    const q = realityCheckQueue([e], NOW);
    expect(q).toHaveLength(1);
    expect(q[0].kind).toBe("prediction_window");
    expect(q[0].blocksCalibration).toBe(true);
    expect(q[0].question).toMatch(/70%/); // stated probability echoed
    expect(q[0].question).toMatch(/deadline/i);
    expect(q[0].targetOutcome).toBe("She moves the deadline to Friday");
  });

  it("does NOT surface a prediction whose window has not closed yet", () => {
    const e = entry("p", { prediction: prediction({ windowEndsAt: "2026-03-25" }) });
    expect(realityCheckQueue([e], NOW)).toHaveLength(0);
  });

  it("does not surface a prediction that already has an outcome", () => {
    const e = entry("p", {
      prediction: prediction({ outcome: "happened", resolvedAt: "2026-03-11T09:00:00.000Z" }),
    });
    expect(realityCheckQueue([e], NOW)).toHaveLength(0);
  });

  it("surfaces a never-checked falsifier and asks it directly", () => {
    const e = withTrace("f", {
      followUpAt: "2026-03-05",
      assumptionChecks: [
        { assumption: "They think I'm incompetent", falsifier: "She asks for my input before the next review" },
      ],
    });
    const q = realityCheckQueue([e], NOW);
    expect(q.length).toBeGreaterThan(0);
    const falsifier = q.find((c) => c.kind === "falsifier");
    expect(falsifier).toBeDefined();
    expect(falsifier!.question).toMatch(/She asks for my input before the next review/);
    expect(falsifier!.falsifier).toBe("She asks for my input before the next review");
  });

  it("ranks matured predictions above falsifiers and falsifiers above follow-ups", () => {
    // One entry with a matured unresolved prediction + a due falsifier.
    const e = withTrace("m", {
      followUpAt: "2026-03-05",
      assumptionChecks: [{ assumption: "They think I'm incompetent", falsifier: "She reopens my ticket" }],
    }, { prediction: prediction() });
    const q = realityCheckQueue([e], NOW);
    expect(REALITY_CHECK_PRIORITY.prediction_window).toBeGreaterThan(REALITY_CHECK_PRIORITY.falsifier);
    expect(REALITY_CHECK_PRIORITY.falsifier).toBeGreaterThan(REALITY_CHECK_PRIORITY.follow_up);
    // First item must be the prediction window.
    expect(q[0].kind).toBe("prediction_window");
  });

  it("surfaces a plain dated follow-up as the fallback", () => {
    const e = withTrace("u", { followUpAt: "2026-03-05" });
    const q = realityCheckQueue([e], NOW);
    const followUp = q.find((c) => c.kind === "follow_up");
    expect(followUp).toBeDefined();
    expect(followUp!.question).toMatch(/incompetent/); // grounded in the actual assumption
  });

  it("excludes entries that already have a review verdict", () => {
    const e = withTrace("done", { followUpAt: "2026-03-05" }, {
      longitudinalReview: {
        actualActionTaken: "asked", actualOutcome: "explained", assumptionVerdict: "supported",
        calibrationNote: null, reviewedAt: "2026-03-06T09:00:00.000Z",
      },
    });
    expect(realityCheckQueue([e], NOW)).toHaveLength(0);
  });

  it("ignores withdrawn predictions", () => {
    const e = entry("w", { prediction: prediction({ withdrawnAt: "2026-03-05T09:00:00.000Z" }) });
    expect(realityCheckQueue([e], NOW)).toHaveLength(0);
  });

  it("respects the topK cap and orders most-overdue first within a kind", () => {
    const entries = [
      entry("a", { prediction: prediction({ id: "pa", windowEndsAt: "2026-03-02" }) }),
      entry("b", { prediction: prediction({ id: "pb", windowEndsAt: "2026-03-18" }) }),
    ];
    const q = realityCheckQueue(entries, NOW, 5);
    expect(q[0].entryId).toBe("a"); // more overdue first
    expect(realityCheckQueue(entries, NOW, 1)).toHaveLength(1);
  });
});

describe("per-falsifier verdicts", () => {
  function twoFalsifiers(review: Partial<NonNullable<Entry["longitudinalReview"]>>) {
    return withTrace("f", {
      followUpAt: "2026-03-05",
      assumptionChecks: [
        { assumption: "A", falsifier: "She reopens my ticket" },
        { assumption: "B", falsifier: "She replies before standup" },
      ],
    }, { longitudinalReview: { actualActionTaken: "asked", actualOutcome: "waited", assumptionVerdict: "supported", calibrationNote: null, reviewedAt: "2026-03-06T09:00:00.000Z", ...review } });
  }

  it("keeps an unchecked falsifier open after the entry was reviewed", () => {
    // One reflection-level verdict used to retire every falsifier on the entry,
    // including the one nobody observed. Only "0" was answered here.
    const q = realityCheckQueue([twoFalsifiers({ checkVerdicts: { "0": "supported" } })], NOW);
    expect(q.map((c) => c.id)).toEqual(["falsifier:f:1"]);
  });

  it("drops a falsifier once it has its own verdict", () => {
    const q = realityCheckQueue([twoFalsifiers({ checkVerdicts: { "0": "supported", "1": "unsupported" } })], NOW);
    expect(q).toHaveLength(0);
  });

  it("still silences every falsifier for a legacy review with no per-check verdicts", () => {
    // Nothing says which question was answered, so the old behaviour stands
    // rather than re-asking a reflection the user has already closed.
    expect(realityCheckQueue([twoFalsifiers({})], NOW)).toHaveLength(0);
  });
});

describe("undated falsifiers", () => {
  const checks = [{ assumption: "A", falsifier: "She reopens my ticket" }];

  it("uses the reflection's age as days open, not a fake 'due today'", () => {
    const e = withTrace("old", { followUpAt: null, assumptionChecks: checks }, {
      createdAt: "2026-03-01T09:00:00.000Z",
    });
    const q = realityCheckQueue([e], NOW);
    expect(q).toHaveLength(1);
    // 19 local days between 1 March and 20 March.
    expect(q[0].daysOpen).toBe(19);
    expect(q[0].dueAt).toBeNull();
  });

  it("ranks an older undated falsifier above a newer one", () => {
    const older = withTrace("older", { followUpAt: null, assumptionChecks: checks }, {
      createdAt: "2026-03-01T09:00:00.000Z",
    });
    const newer = withTrace("newer", { followUpAt: null, assumptionChecks: checks }, {
      createdAt: "2026-03-11T09:00:00.000Z",
    });
    expect(realityCheckQueue([newer, older], NOW).map((c) => c.entryId)).toEqual(["older", "newer"]);
  });
});

describe("openRealityChecks", () => {
  it("returns one row per entry, not one per question", () => {
    // Two unchecked falsifiers on the same reflection. The Check tab opens one
    // review screen for it, so counting questions would inflate the badge and
    // put a count above a card list that does not match.
    // Two unchecked falsifiers on the same reflection, and no follow-up date, so
    // the only open questions are the falsifier pair. The Check tab opens one
    // review screen for it, so counting questions would inflate the badge and
    // put a count above a card list that does not match.
    const e = withTrace("multi", {
      followUpAt: null,
      assumptionChecks: [
        { assumption: "A", falsifier: "She reopens my ticket" },
        { assumption: "B", falsifier: "She replies before standup" },
      ],
    });
    const rows = openRealityChecks([e], NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].entry.id).toBe("multi");
    expect(rows[0].check.kind).toBe("falsifier");
    expect(rows[0].alsoOpen).toBe(1);
  });

  it("carries the highest-priority question for the entry", () => {
    const e = withTrace("both", {
      followUpAt: "2026-03-05",
      assumptionChecks: [{ assumption: "A", falsifier: "She reopens my ticket" }],
    }, { prediction: prediction() });
    const rows = openRealityChecks([e], NOW);
    expect(rows[0].check.kind).toBe("prediction_window");
  });

  it("orders rows by the queue's priority ranking", () => {
    const mature = entry("p", { prediction: prediction() });
    const plain = withTrace("u", { followUpAt: "2026-03-05" });
    const rows = openRealityChecks([plain, mature], NOW);
    expect(rows.map((r) => r.entry.id)).toEqual(["p", "u"]);
  });

  it("is empty when nothing is open", () => {
    expect(openRealityChecks([], NOW)).toEqual([]);
  });

  it("agrees with the question-level queue on which entries are open", () => {
    // The badge, the tab gate and the Pulse snapshot all read this, so it must
    // never cover a different set of entries than realityCheckQueue reports.
    const e1 = entry("a", { prediction: prediction() });
    const e2 = withTrace("b", { followUpAt: "2026-03-05" });
    const fromRows = openRealityChecks([e1, e2], NOW).map((r) => r.entry.id);
    const fromQueue = [...new Set(realityCheckQueue([e1, e2], NOW, 0).map((c) => c.entryId))];
    expect(fromRows).toEqual(fromQueue);
  });
});

describe("realityCheckSummary", () => {
  it("counts by kind in one honest sentence", () => {
    const e1 = entry("a", { prediction: prediction() });
    const e2 = withTrace("b", { followUpAt: "2026-03-05", assumptionChecks: [{ assumption: "x", falsifier: "She reopens my ticket" }] });
    const s = realityCheckSummary(realityCheckQueue([e1, e2], NOW, 0));
    expect(s).toMatch(/prediction/i);
    expect(s).toMatch(/falsifier/i);
    expect(s).toMatch(/follow-up/i);
  });

  it("returns null when nothing is open", () => {
    expect(realityCheckSummary([])).toBeNull();
  });
});

describe("entriesNeedingRealityCheck", () => {
  it("collects the distinct entry ids with any open check", () => {
    const e1 = entry("a", { prediction: prediction() });
    const e2 = withTrace("b", { followUpAt: "2026-03-05" });
    const ids = entriesNeedingRealityCheck([e1, e2], NOW);
    expect(ids.has("a")).toBe(true);
    expect(ids.has("b")).toBe(true);
  });
});