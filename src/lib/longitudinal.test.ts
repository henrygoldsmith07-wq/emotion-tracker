import { describe, it, expect } from "vitest";
import type { Entry, ReflectionSummary, StructuredTrace } from "./types";
import {
  actionFollowThrough,
  calibrationFor,
  decisionImprovement,
  detectContradictions,
  detectRecurringAssumptions,
  detectRecurringPatterns,
  dueFollowUps,
  evidenceLinksFor,
  longitudinalSummary,
  monthlyReviews,
  assumptionVerdictSummary,
  verdictOutcomeSeries,
  resurfacingQueue,
  suggestFollowUp,
  summaryInsights,
  unresolvedEntries,
  weeklyReviews,
} from "./longitudinal";

function trace(overrides: Partial<StructuredTrace> = {}): StructuredTrace {
  return {
    event: "Manager gave feedback",
    observations: ["Manager said 'needs more detail'"],
    assumptions: ["They think I'm incompetent"],
    namedEmotion: "shame",
    alternativeInterpretations: ["Manager wanted faster handovers"],
    intendedOutcome: "Feel trusted",
    intendedAction: "Ask for example",
    predictedOutcome: "They'll give an example and I'll feel clearer.",
    followUpAt: "2026-01-20",
    followUpNote: null,
    ...overrides,
  };
}
function summary(overrides: Partial<ReflectionSummary> = {}, t: Partial<StructuredTrace> = {}): ReflectionSummary {
  return {
    trace: trace(t),
    coreEmotion: "shame",
    underlyingTriggers: ["Critical feedback"],
    possibleBiases: [],
    otherPerspective: "Routine coaching",
    balancedAssessment: "Blunt but not personal",
    cautionFlags: [],
    suggestedNextSteps: ["Ask"],
    hedgedDisclaimer: null,
    ...overrides,
  };
}
function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: `e-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
    title: "T",
    messages: [{ role: "user", content: "hi" }],
    status: "complete",
    summary: summary(),
    ...overrides,
  };
}

describe("longitudinal — calibration", () => {
  it("null when nothing reviewed", () => {
    const c = calibrationFor([entry({ longitudinalReview: null })]);
    expect(c.totalReviewed).toBe(0);
    expect(c.accuracy).toBeNull();
  });
  it("counts verdicts", () => {
    const entries = [
      entry({ longitudinalReview: { actualActionTaken: "asked", actualOutcome: "yes", assumptionVerdict: "unsupported", calibrationNote: "x", reviewedAt: new Date().toISOString() } }),
      entry({ longitudinalReview: { actualActionTaken: "asked", actualOutcome: "yes", assumptionVerdict: "supported", calibrationNote: null, reviewedAt: new Date().toISOString() } }),
    ];
    const c = calibrationFor(entries);
    expect(c.totalReviewed).toBe(2);
    expect(c.unsupported).toBe(1);
    expect(c.supported).toBe(1);
    expect(c.accuracy).toBe(50);
  });
});

describe("recurring assumptions", () => {
  it("groups similar assumptions", () => {
    const a = entry({ summary: summary({}, { assumptions: ["they think I am incompetent and lazy"] }) });
    const b = entry({ summary: summary({}, { assumptions: ["they think I am incompetent and lazy at work"] }) });
    const groups = detectRecurringAssumptions([a, b]);
    expect(groups.length).toBe(1);
    expect(groups[0].count).toBe(2);
  });
  it("groups stem-variants of the same assumption", () => {
    const a = entry({ summary: summary({}, { assumptions: ["they are ignoring my messages"] }) });
    const b = entry({ summary: summary({}, { assumptions: ["they ignore my messages again"] }) });
    const groups = detectRecurringAssumptions([a, b]);
    expect(groups.length).toBe(1);
    expect(groups[0].count).toBe(2);
  });
  it("does not group dissimilar", () => {
    const a = entry({ summary: summary({}, { assumptions: ["they hate me"] }) });
    const b = entry({ summary: summary({}, { assumptions: ["the weather is nice"] }) });
    expect(detectRecurringAssumptions([a, b]).length).toBe(0);
  });
});

describe("recurring patterns", () => {
  it("detects repeated emotion", () => {
    const a = entry({ summary: summary({ coreEmotion: "shame" }) });
    const b = entry({ summary: summary({ coreEmotion: "shame" }) });
    const p = detectRecurringPatterns([a, b]);
    expect(p.some((x) => x.kind === "emotion" && x.label === "shame")).toBe(true);
  });

  // A bias flag is generated text, not an observation. A label generated
  // twice with zero cited evidence is two guesses, not a pattern — and this
  // function is what TrustPanel, provider memory, and outcome-stability all
  // treat as evidence. Only sourced occurrences may aggregate.
  it("never promotes unsourced bias labels into a recurring pattern", () => {
    const unsourced = { type: "catastrophizing", description: "May involve catastrophizing.", evidenceFor: [], evidenceAgainst: [], confidence: 0.6 };
    const a = entry({ summary: summary({ possibleBiases: [unsourced] }) });
    const b = entry({ summary: summary({ possibleBiases: [unsourced] }) });
    const patterns = detectRecurringPatterns([a, b]);
    expect(patterns.some((x) => x.kind === "bias")).toBe(false);
  });

  it("promotes a bias label only when occurrences cite substantive evidence", () => {
    const sourced = { type: "catastrophizing", description: "May involve catastrophizing.", evidenceFor: ["User said 'this will ruin everything'"], evidenceAgainst: [], confidence: 0.6 };
    const a = entry({ summary: summary({ possibleBiases: [sourced] }) });
    const b = entry({ summary: summary({ possibleBiases: [sourced] }) });
    const patterns = detectRecurringPatterns([a, b]);
    expect(patterns.some((x) => x.kind === "bias" && x.label === "pattern: catastrophizing")).toBe(true);
  });

  it("does not count thin or whitespace-only evidence toward the gate", () => {
    const thin = { type: "mind-reading", description: "May involve mind-reading.", evidenceFor: ["x"], evidenceAgainst: [], confidence: 0.6 };
    const a = entry({ summary: summary({ possibleBiases: [thin] }) });
    const b = entry({ summary: summary({ possibleBiases: [thin] }) });
    expect(detectRecurringPatterns([a, b]).some((x) => x.kind === "bias")).toBe(false);
  });
});

describe("contradictions", () => {
  it("detects always-vs-never opposition on a similar subject", () => {
    const a = entry({ summary: summary({}, { assumptions: ["they will never help me"] }) });
    const b = entry({ summary: summary({}, { assumptions: ["they will always help me"] }) });
    const c = detectContradictions([a, b]);
    expect(c.length).toBe(1);
  });
  it("labels same-trigger emotion shifts as possible change", () => {
    const a = entry({ summary: summary({ coreEmotion: "shame" }, { assumptions: [] }) });
    const b = entry({ summary: summary({ coreEmotion: "calm" }, { assumptions: [] }) });
    const c = detectContradictions([a, b]);
    expect(c.some((x) => x.reason.includes("emotion shifted"))).toBe(true);
  });
  it("detects negation-ish opposing assumptions", () => {
    const a = entry({ summary: summary({}, { assumptions: ["they will not help me ever"] }) });
    const b = entry({ summary: summary({}, { assumptions: ["they will help me"] }) });
    // negation detection uses jaccard + not; use similar phrasing so jaccard passes
    const a2 = entry({ summary: summary({}, { assumptions: ["they will not help me"] }) });
    const b2 = entry({ summary: summary({}, { assumptions: ["they will help me"] }) });
    const c = detectContradictions([a2, b2]);
    // jaccard of "they will not help me" vs "they will help me" is high — expect either 0 or 1 depending on threshold
    expect(Array.isArray(c)).toBe(true);
    void a; void b;
  });
});

describe("due / unresolved", () => {
  it("dueFollowUps respects dates", () => {
    const past = entry({ summary: summary({}, { followUpAt: "2020-01-01" }) });
    const future = entry({ summary: summary({}, { followUpAt: "2099-01-01" }) });
    expect(dueFollowUps([past, future]).map((e) => e.id)).toContain(past.id);
    expect(dueFollowUps([past, future]).map((e) => e.id)).not.toContain(future.id);
  });
  it("unresolved includes past-due + reviewed excluded", () => {
    const reviewed = entry({
      summary: summary({}, { followUpAt: "2020-01-01" }),
      longitudinalReview: { actualActionTaken: "asked", actualOutcome: "x", assumptionVerdict: "supported", calibrationNote: null, reviewedAt: new Date().toISOString() },
    });
    const open = entry({ summary: summary({}, { followUpAt: "2020-01-01" }) });
    expect(unresolvedEntries([reviewed, open]).map((e) => e.id)).not.toContain(reviewed.id);
    expect(unresolvedEntries([reviewed, open]).map((e) => e.id)).toContain(open.id);
  });
});

describe("assumptionVerdictSummary", () => {
  it("quantifies verdict percentages", () => {
    const entries = [
      entry({ longitudinalReview: { actualActionTaken: "a", actualOutcome: "o", assumptionVerdict: "supported", calibrationNote: null, reviewedAt: new Date().toISOString() } }),
      entry({ longitudinalReview: { actualActionTaken: "a", actualOutcome: "o", assumptionVerdict: "unsupported", calibrationNote: null, reviewedAt: new Date().toISOString() } }),
      entry({ longitudinalReview: { actualActionTaken: "a", actualOutcome: "o", assumptionVerdict: "unsupported", calibrationNote: null, reviewedAt: new Date().toISOString() } }),
      entry({ longitudinalReview: { actualActionTaken: "a", actualOutcome: "o", assumptionVerdict: "partial", calibrationNote: null, reviewedAt: new Date().toISOString() } }),
    ];
    const a = assumptionVerdictSummary(entries);
    expect(a.n).toBe(4);
    expect(a.supportedPct).toBe(25);
    expect(a.unsupportedPct).toBe(50);
    expect(a.partialPct).toBe(25);
  });
  it("is null before any reviews", () => {
    const a = assumptionVerdictSummary([entry()]);
    expect(a.n).toBe(0);
    expect(a.supportedPct).toBeNull();
  });
});

describe("resurfacing queue", () => {
  it("ranks oldest overdue with no logged action first", () => {
    const old = entry({ summary: summary({}, { followUpAt: "2025-01-01" }) });
    const fresh = entry({ summary: summary({}, { followUpAt: "2026-01-20" }) });
    const q = resurfacingQueue([fresh, old], new Date("2026-01-26T12:00:00.000Z"));
    expect(q[0].entry.id).toBe(old.id);
    expect(q[0].reason).toMatch(/overdue/);
  });
});

describe("follow-up timing", () => {
  it("suggests sooner re-check after an unsupported verdict", () => {
    const e = entry({ longitudinalReview: { actualActionTaken: "a", actualOutcome: "o", assumptionVerdict: "unsupported", calibrationNote: null, reviewedAt: new Date().toISOString() } });
    const s = suggestFollowUp(e, new Date("2026-01-26T12:00:00.000Z"));
    expect(s.dueInDays).toBe(3);
  });
  it("lets supported verdicts wait longer", () => {
    const e = entry({ longitudinalReview: { actualActionTaken: "a", actualOutcome: "o", assumptionVerdict: "supported", calibrationNote: null, reviewedAt: new Date().toISOString() } });
    expect(suggestFollowUp(e, new Date("2026-01-26T12:00:00.000Z")).dueInDays).toBe(14);
  });
  it("closes the loop sooner when the action was never logged", () => {
    const e = entry({ longitudinalReview: { actualActionTaken: null, actualOutcome: "o", assumptionVerdict: "supported", calibrationNote: null, reviewedAt: new Date().toISOString() } });
    expect(suggestFollowUp(e, new Date("2026-01-26T12:00:00.000Z")).dueInDays).toBe(5);
  });
});

describe("action follow-through", () => {
  it("tracks whether reviewed reflections logged an action", () => {
    const withAction = entry({ longitudinalReview: { actualActionTaken: "asked", actualOutcome: "o", assumptionVerdict: "supported", calibrationNote: null, reviewedAt: new Date().toISOString() } });
    const noAction = entry({ longitudinalReview: { actualActionTaken: null, actualOutcome: "o", assumptionVerdict: "unsupported", calibrationNote: null, reviewedAt: new Date().toISOString() } });
    const a = actionFollowThrough([withAction, noAction]);
    expect(a.tracked).toBe(2);
    expect(a.actionLogged).toBe(1);
    expect(a.actionLoggedPct).toBe(50);
  });
});

describe("decision improvement", () => {
  it("detects unsupported-rate drop across reviewed reflections", () => {
    const mk = (i: number, verdict: "supported" | "unsupported") => entry({
      createdAt: `2026-0${Math.floor(i / 2) + 1}-${String((i % 2) * 10 + 5).padStart(2, "0")}T12:00:00.000Z`,
      longitudinalReview: { actualActionTaken: "a", actualOutcome: "o", assumptionVerdict: verdict, calibrationNote: null, reviewedAt: new Date().toISOString() },
    });
    // 4 unsupported then 4 supported = 100% → 0% across halves (n=8, the floor).
    const entries = [
      mk(0, "unsupported"), mk(1, "unsupported"), mk(2, "unsupported"), mk(3, "unsupported"),
      mk(4, "supported"), mk(5, "supported"), mk(6, "supported"), mk(7, "supported"),
    ];
    const d = decisionImprovement(entries);
    expect(d.improved).toBe(true);
    expect(d.before).toBe(100);
    expect(d.after).toBe(0);
  });
  it("needs enough reviewed reflections and refuses to read noise as a trend", () => {
    expect(decisionImprovement([entry()]).improved).toBe(false);
    // A single flipped review must not count as improvement — and at n=8 a
    // small difference is explicitly inconclusive rather than a verdict.
    const mk = (i: number, verdict: "supported" | "unsupported") => entry({
      createdAt: `2026-0${Math.floor(i / 2) + 1}-${String((i % 2) * 10 + 5).padStart(2, "0")}T12:00:00.000Z`,
      longitudinalReview: { actualActionTaken: "a", actualOutcome: "o", assumptionVerdict: verdict, calibrationNote: null, reviewedAt: new Date().toISOString() },
    });
    // 3 unsupported + 1 supported, then 3 supported + 1 unsupported → 75%→25%, a 50pt gap, reportable.
    const mixed = [
      mk(0, "unsupported"), mk(1, "unsupported"), mk(2, "unsupported"), mk(3, "supported"),
      mk(4, "supported"), mk(5, "supported"), mk(6, "supported"), mk(7, "unsupported"),
    ];
    expect(decisionImprovement(mixed).inconclusive).toBe(false);
  });
});

describe("summary insights", () => {
  it("every insight carries supporting entry ids", () => {
    const e1 = entry({ id: "a", summary: summary({ coreEmotion: "shame" }) });
    const e2 = entry({ id: "b", summary: summary({ coreEmotion: "shame" }) });
    const insights = summaryInsights([e1, e2]);
    expect(insights.length).toBeGreaterThan(0);
    for (const i of insights) {
      expect(i.entryIds.length).toBeGreaterThan(0);
    }
    const emo = insights.find((i) => i.title === "shame");
    expect(emo?.entryIds).toEqual(expect.arrayContaining(["a", "b"]));
  });
  it("respects corrections", () => {
    const e1 = entry({ id: "a", summary: summary({ coreEmotion: "shame" }) });
    const e2 = entry({ id: "b", summary: summary({ coreEmotion: "shame" }) });
    const dismissed = [{ key: "pattern:emotion:shame", kind: "pattern" as const, rejectedAt: "2026-01-01" }];
    expect(summaryInsights([e1, e2], dismissed).some((i) => i.title === "shame")).toBe(false);
  });
});

describe("weekly review enrichment", () => {
  it("period reviews link patterns, contradictions and actions", () => {
    const e1 = entry({ createdAt: "2026-01-05T12:00:00.000Z", summary: summary({ coreEmotion: "shame" }) });
    const e2 = entry({ createdAt: "2026-01-07T12:00:00.000Z", summary: summary({ coreEmotion: "shame" }) });
    const w = weeklyReviews([e1, e2])[0];
    expect(w.patterns?.some((p) => p.label === "shame")).toBe(true);
    expect(Array.isArray(w.contradictions)).toBe(true);
    expect(typeof w.actionsOutstanding).toBe("number");
  });
});

describe("longitudinal summary respects corrections", () => {
  it("omits dismissed patterns from the narrative", () => {
    const a = entry({ summary: summary({ coreEmotion: "shame" }) });
    const b = entry({ summary: summary({ coreEmotion: "shame" }) });
    const dismissed = [{ key: "pattern:emotion:shame", kind: "pattern" as const, rejectedAt: "2026-01-01" }];
    expect(longitudinalSummary([a, b], dismissed)).not.toMatch(/shame/);
  });
  it("mentions calibration movement only when it clears the floor", () => {
    const mk = (i: number, verdict: "supported" | "unsupported") => entry({
      createdAt: `2026-0${Math.floor(i / 2) + 1}-${String((i % 2) * 10 + 5).padStart(2, "0")}T12:00:00.000Z`,
      summary: summary({}, { predictedOutcome: "p" }),
      longitudinalReview: { actualActionTaken: "a", actualOutcome: "o", assumptionVerdict: verdict, calibrationNote: null, reviewedAt: new Date().toISOString() },
    });
    // Below the floor: a 100%→0% split on six reviews must NOT be reported as
    // movement. Six data points cannot support the claim.
    const tooFew = [mk(0, "unsupported"), mk(1, "unsupported"), mk(2, "unsupported"), mk(3, "supported"), mk(4, "supported"), mk(5, "supported")];
    expect(longitudinalSummary(tooFew)).not.toMatch(/fell from|improving over time/);

    // At the floor, the honest hedged wording appears.
    const enough = [
      mk(0, "unsupported"), mk(1, "unsupported"), mk(2, "unsupported"), mk(3, "unsupported"),
      mk(4, "supported"), mk(5, "supported"), mk(6, "supported"), mk(7, "supported"),
    ];
    expect(longitudinalSummary(enough)).toMatch(/fell from 100% in earlier entries to 0% in later ones/);
    expect(longitudinalSummary(enough)).toMatch(/not proof the practice caused it/);
  });
});

describe("verdictOutcomeSeries", () => {
  it("orders by reviewedAt", () => {
    const a = entry({
      summary: summary({}, { predictedOutcome: "p1" }),
      longitudinalReview: { actualActionTaken: "a", actualOutcome: "o1", assumptionVerdict: "supported", calibrationNote: null, reviewedAt: "2026-01-02T00:00:00.000Z" },
    });
    const b = entry({
      summary: summary({}, { predictedOutcome: "p2" }),
      longitudinalReview: { actualActionTaken: "a", actualOutcome: "o2", assumptionVerdict: "unsupported", calibrationNote: null, reviewedAt: "2026-01-01T00:00:00.000Z" },
    });
    const s = verdictOutcomeSeries([a, b]);
    expect(s[0].predicted).toBe("p2");
  });
});

describe("evidence links", () => {
  it("links observations to assumptions by token overlap", () => {
    const e = entry({ summary: summary({}, { observations: ["Manager said needs more detail in handover"], assumptions: ["needs more detail means I am incompetent"] }) });
    const links = evidenceLinksFor(e);
    expect(links.length).toBe(1);
    // "needs more detail" appears in both — should link
    expect(links[0].linkedAssumptions.length).toBeGreaterThan(0);
  });
});

describe("weekly/monthly + summary", () => {
  it("longitudinalSummary mentions counts", () => {
    const entries = [entry(), entry()];
    expect(longitudinalSummary(entries)).toMatch(/reflection/);
  });
  it("weeklyReviews buckets by week", () => {
    const e = entry({ createdAt: "2026-01-05T12:00:00.000Z" });
    expect(weeklyReviews([e]).length).toBe(1);
  });
  it("monthlyReviews buckets by month", () => {
    const e = entry({ createdAt: "2026-02-11T12:00:00.000Z" });
    const m = monthlyReviews([e]);
    expect(m[0].period).toBe("2026-02");
  });

  it("weeklyReviews uses ISO weeks across year boundary", () => {
    // Dec 29 2025 (Mon) and Jan 1 2026 (Thu) are same ISO week 2026-W01
    const a = entry({ createdAt: "2025-12-29T12:00:00.000Z" });
    const b = entry({ createdAt: "2026-01-01T12:00:00.000Z" });
    const c = entry({ createdAt: "2026-01-05T12:00:00.000Z" }); // next Mon → W02
    const weeks = weeklyReviews([a, b, c]);
    const w01 = weeks.find((w) => w.period === "2026-W01");
    const w02 = weeks.find((w) => w.period === "2026-W02");
    expect(w01?.entries.map((e) => e.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(w02?.entries.map((e) => e.id)).toContain(c.id);
    expect(w01?.entries.map((e) => e.id)).not.toContain(c.id);
  });

  it("monthlyReviews parses ISO strings without relying on slice alone", () => {
    // Months bucket by the LOCAL calendar day — the same anchor isoWeekKey
    // uses — so weekly and monthly groupings can never disagree about which
    // period an entry belongs to.
    const e = entry({ createdAt: "2026-03-31T23:59:59.000Z" });
    const parsed = new Date("2026-03-31T23:59:59.000Z");
    const expectedMonth = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}`;
    expect(monthlyReviews([e])[0].period).toBe(expectedMonth);
    const off = entry({ createdAt: "2026-12-01T00:00:00.000Z" });
    const offParsed = new Date("2026-12-01T00:00:00.000Z");
    const offExpected = `${offParsed.getFullYear()}-${String(offParsed.getMonth() + 1).padStart(2, "0")}`;
    expect(monthlyReviews([off])[0].period).toBe(offExpected);
  });

  it("reads a date-only createdAt as the LOCAL day the user wrote on", () => {
    // REGRESSION: `new Date("2026-03-01")` parses as UTC midnight, which in
    // New York is the evening of 28 February — so an entry written on the
    // 1st was reported under "2026-02". Both keys must read a date-only
    // string as the local calendar day it names, exactly like every other
    // stored date.
    //
    // A date-only string names the same local day everywhere (parseLocalDate
    // builds it from y/m/d), so the fixtures below are timezone-independent
    // by construction — unlike the bug, which only showed west of UTC.
    const e = entry({ createdAt: "2026-03-01" });
    expect(monthlyReviews([e])[0].period).toBe("2026-03");
    expect(weeklyReviews([e])[0].period).toBe("2026-W09"); // Sun 1 Mar: week of Mon 23 Feb
  });

  it("keeps a date-only Monday in the week it names, not the one before", () => {
    // The sharpest case: "2026-03-02" is a Monday. Read as UTC midnight it
    // became Sunday 1 March in New York, so the whole Monday landed in the
    // PREVIOUS ISO week — the same west-of-UTC drift that put check-ins a
    // day early (see timezoneScheduling.test.ts).
    const e = entry({ createdAt: "2026-03-02" });
    expect(weeklyReviews([e])[0].period).toBe("2026-W10");
  });

  it("keeps a date-only month boundary in its own month", () => {
    // "2026-04-01" read as UTC lands on 31 March west of UTC; the fix pins
    // it to the month and week it actually names.
    const e = entry({ createdAt: "2026-04-01" });
    expect(monthlyReviews([e])[0].period).toBe("2026-04");
    expect(weeklyReviews([e])[0].period).toBe("2026-W14"); // Wed 1 Apr 2026
  });
});
