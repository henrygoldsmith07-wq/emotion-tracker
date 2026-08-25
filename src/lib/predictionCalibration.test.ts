import { describe, it, expect } from "vitest";
import type { Entry, PredictionOutcome, PredictionRecord } from "./types";
import { useEntries } from "./useEntries";
import { buildPredictionCalibrationReport, predictionFeedback } from "./predictionCalibration";
import { validatePrediction, vaguePredictionReason } from "./validation";
import { parseImport, sanitizeEntry } from "./importExport";
import { reflectSnapshot } from "./pulse";

// ── fixtures ─────────────────────────────────────────────────────────────

let seq = 0;
function makeRecord(overrides: Partial<PredictionRecord> = {}): PredictionRecord {
  return {
    schemaVersion: 2,
    id: `pred${++seq}`,
    entryId: "e1",
    createdAt: "2026-08-20T10:00:00.000Z",
    statement: "If I ask directly on Monday, they will confirm the deadline by Friday",
    targetOutcome: "A message confirming the deadline arrives by Friday evening",
    windowEndsAt: "2026-09-01",
    confidence: 0.8,
    resolutionRule: "A late reply still counts",
    direction: null,
    contextTag: "work",
    outcome: null,
    resolvedAt: null,
    notes: null,
    ...overrides,
  };
}

function makeEntry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: `e${++seq}`,
    createdAt: "2026-08-20T09:00:00.000Z",
    title: "Deadline worry",
    messages: [{ role: "user", content: "situation" }],
    status: "complete",
    summary: {
      trace: {
        event: "E",
        observations: ["o"],
        assumptions: ["a"],
        namedEmotion: "anxiety",
        alternativeInterpretations: ["alt"],
        intendedOutcome: "clarity",
        intendedAction: "ask",
        predictedOutcome: "If I ask directly, they will clarify the deadline",
        followUpAt: "2026-09-01",
        followUpNote: null,
      },
      coreEmotion: "anxiety",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "p",
      balancedAssessment: "b",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    longitudinalReview: null,
    ...overrides,
  };
}

/** Entry with a frozen forecast resolved to `outcome`. */
function scored(confidence: number, outcome: PredictionOutcome | null, i: number, overrides: Partial<PredictionRecord> = {}): Entry {
  return makeEntry({
    id: `p${i}`,
    createdAt: `2026-08-${String(1 + i).padStart(2, "0")}T09:00:00.000Z`,
    prediction: makeRecord({
      id: `rec-p${i}`,
      entryId: `p${i}`,
      confidence,
      createdAt: `2026-08-${String(1 + i).padStart(2, "0")}T10:00:00.000Z`,
      outcome,
      resolvedAt: outcome ? "2026-09-02T12:00:00.000Z" : null,
      ...overrides,
    }),
  });
}

// ── frozen record lifecycle ──────────────────────────────────────────────

describe("prediction record lifecycle", () => {
  it("freezes id + createdAt at first save; revisions keep them", () => {
    const entry = makeEntry({ prediction: null });
    let current: Entry[] = [entry];
    const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
    const { savePrediction } = useEntries(current, setEntries as never);
    savePrediction(entry.id, { confidence: 0.7, targetOutcome: "a reply by Friday" });
    const frozen = current[0].prediction!;
    expect(frozen.schemaVersion).toBe(2);
    expect(frozen.entryId).toBe(entry.id);
    expect(frozen.id).toBeTruthy();
    expect(frozen.targetOutcome).toBe("a reply by Friday");
    savePrediction(entry.id, { confidence: 0.4 });
    expect(current[0].prediction!.id).toBe(frozen.id);
    expect(current[0].prediction!.createdAt).toBe(frozen.createdAt);
    // original version preserved verbatim in history
    expect(current[0].predictionHistory).toHaveLength(1);
    expect(current[0].predictionHistory![0].confidence).toBe(0.7);
  });

  it("refuses any edit after resolution — no retroactive confidence changes", () => {
    const frozen = makeRecord({ outcome: "not_happened", resolvedAt: "2026-09-02T12:00:00.000Z" });
    const entry = makeEntry({ prediction: frozen });
    let current: Entry[] = [entry];
    const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
    const { savePrediction } = useEntries(current, setEntries as never);
    savePrediction(entry.id, { confidence: 0.99 });
    expect(current[0].prediction).toEqual(frozen);
    expect(current[0].predictionHistory ?? []).toHaveLength(0);
  });

  it("resolution is write-once — a second resolve cannot overwrite the outcome", () => {
    const frozen = makeRecord();
    const entry = makeEntry({ prediction: frozen });
    let current: Entry[] = [entry];
    const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
    const { resolvePrediction } = useEntries(current, setEntries as never);
    resolvePrediction(entry.id, { outcome: "happened" });
    const first = current[0].prediction!;
    expect(first.outcome).toBe("happened");
    expect(first.resolvedAt).toBeTruthy();
    resolvePrediction(entry.id, { outcome: "not_happened" });
    expect(current[0].prediction!.outcome).toBe("happened");
    expect(current[0].prediction!).toEqual(first);
  });

  it("unrelated follow-up edits leave the frozen record untouched", () => {
    const frozen = makeRecord();
    const entry = makeEntry({ prediction: frozen });
    let current: Entry[] = [entry];
    const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
    const { updateFollowUp } = useEntries(current, setEntries as never);
    updateFollowUp(entry.id, "2026-09-05", "note");
    expect(current[0].prediction).toEqual(frozen);
  });
});

// ── stage-gated consumer report ──────────────────────────────────────────

describe("buildPredictionCalibrationReport stages", () => {
  it("below 5 scored predictions: not enough history, no rates in headline", () => {
    const entries = [scored(0.8, "happened", 1), scored(0.3, "not_happened", 2)];
    const r = buildPredictionCalibrationReport(entries);
    expect(r.stage).toBe("insufficient");
    expect(r.headline.toLowerCase()).toContain("not enough history");
    expect(r.notes.join(" ")).toContain("Scored 2");
  });

  it("5–14: early pattern leads with counts, not a prominent percentage", () => {
    const entries = [
      scored(0.85, "happened", 1),
      scored(0.8, "not_happened", 2),
      scored(0.75, "happened", 3),
      scored(0.7, "not_happened", 4),
      scored(0.9, "happened", 5),
    ];
    const r = buildPredictionCalibrationReport(entries);
    expect(r.stage).toBe("early");
    expect(r.headline).toMatch(/\d+ of \d+ scored predictions/);
    expect(r.happenedRate).toBeCloseTo(0.6, 5);
    // CI exists internally but early wording must not lean on it
    expect(r.headline).not.toContain("%");
  });

  it("15+: descriptive calibration with uncertainty range available", () => {
    const entries = Array.from({ length: 16 }, (_, i) =>
      scored(i % 4 === 0 ? 0.95 : 0.75, i % 3 === 0 ? "not_happened" : "happened", i),
    );
    const r = buildPredictionCalibrationReport(entries);
    expect(r.stage).toBe("descriptive");
    expect(r.brier).toBeGreaterThan(0);
    expect(r.happenedCi).not.toBeNull();
    // 20/30-style evidence must carry a narrower interval than 2/3 would
    expect(r.happenedCi![1] - r.happenedCi![0]).toBeLessThan(0.45);
  });

  it("overconfidence verdict appears once there is enough history", () => {
    const hot = Array.from({ length: 5 }, (_, i) => scored(0.95, "not_happened", i));
    const early = buildPredictionCalibrationReport(hot);
    expect(early.verdict).toBe("overconfident");
    expect(early.stage).toBe("early");
    expect(early.headline).toContain("didn't");
    // at the descriptive stage the same pattern earns the plainer sentence
    const descriptive = buildPredictionCalibrationReport(Array.from({ length: 15 }, (_, i) => scored(0.95, "not_happened", i)));
    expect(descriptive.verdict).toBe("overconfident");
    expect(descriptive.headline.toLowerCase()).toContain("running ahead of outcomes");
  });

  it("shows the resolution funnel — rates cannot hide an unresolved denominator", () => {
    const entries = [
      scored(0.8, "happened", 1),
      scored(0.8, null, 2, { windowEndsAt: "2020-01-01" }), // expired, unresolved
      scored(null as unknown as number, null, 3), // made, no probability stated
    ];
    entries[2].prediction!.confidence = null;
    const r = buildPredictionCalibrationReport(entries);
    expect(r.funnel.made).toBe(3);
    expect(r.funnel.expiredUnresolved).toBe(1);
    expect(r.funnel.open).toBe(1);
    expect(r.funnel.coverage).toBeCloseTo(0.5, 5);
    expect(JSON.stringify(r.notes)).toContain("past due");
  });

  it("'couldn't test' is tracked separately and excluded from scoring", () => {
    const e = scored(0.8, null, 1, { windowEndsAt: "2020-01-01" });
    e.longitudinalReview = { actualActionTaken: null, actualOutcome: null, assumptionVerdict: null, calibrationNote: null, reviewedAt: null, predictionRating: "not_testable", nextTimePrediction: null };
    const r = buildPredictionCalibrationReport([e]);
    expect(r.scored).toBe(0);
    expect(r.funnel.couldNotTest).toBe(1);
    expect(r.funnel.expiredUnresolved).toBe(0);
  });

  it("partial outcomes count but stay out of binary math", () => {
    const entries = [scored(0.8, "partial", 1), scored(0.6, "happened", 2)];
    const r = buildPredictionCalibrationReport(entries);
    expect(r.partialCount).toBe(1);
    expect(r.scored).toBe(1);
  });

  it("negative-expectation drift needs n>=3 pessimistic resolutions", () => {
    const two = [scored(0.85, "not_happened", 1, { direction: "worsen" }), scored(0.85, "not_happened", 2, { direction: "worsen" })];
    expect(buildPredictionCalibrationReport(two).negativeExpectation.note).toBeNull();
    const three = [...two, scored(0.85, "partial", 3, { direction: "worsen" })];
    expect(buildPredictionCalibrationReport(three).negativeExpectation.note).toContain("expect worse outcomes than occur");
  });

  it("trajectory stays silent below 6 scored predictions", () => {
    const entries = Array.from({ length: 5 }, (_, i) => scored(0.9, "not_happened", i));
    expect(buildPredictionCalibrationReport(entries).trajectory.n).toBeLessThan(6);
  });
});

// ── post-resolution feedback ─────────────────────────────────────────────

describe("predictionFeedback", () => {
  it("always states the given probability without judgment", () => {
    const fb = predictionFeedback([], 0.8);
    expect(fb.personal).toBe("You gave this 80%.");
    expect(fb.aggregate).toBeNull();
  });

  it("aggregates by probability band only past the sample floor", () => {
    const band = Array.from({ length: 6 }, (_, i) =>
      scored(0.75, i % 2 === 0 ? "happened" : "not_happened", i),
    );
    const fb = predictionFeedback(band, 0.8);
    expect(fb.aggregate).toContain("70–89%");
    expect(fb.aggregate).toContain("(6 so far)");
    const thin = predictionFeedback(band.slice(0, 2), 0.8);
    expect(thin.aggregate).toBeNull();
  });
});

// ── validation & vagueness ───────────────────────────────────────────────

describe("validatePrediction", () => {
  it("accepts a well-formed frozen record", () => {
    expect(validatePrediction(makeRecord())).toEqual([]);
    expect(validatePrediction(makeRecord({ outcome: "happened", resolvedAt: "2026-09-02T12:00:00.000Z" }))).toEqual([]);
  });

  it("rejects malformed structure and orphaned outcomes", () => {
    expect(validatePrediction(null)).toEqual([]);
    const errors = validatePrediction(makeRecord({ schemaVersion: 1 as unknown as 2, confidence: 1.5, direction: "sideways" as never, outcome: "sort-of" as never }));
    expect(errors.some((e) => e.includes("schemaVersion"))).toBe(true);
    expect(errors.some((e) => e.includes("confidence"))).toBe(true);
    expect(errors.some((e) => e.includes("direction"))).toBe(true);
    expect(errors.some((e) => e.includes("outcome"))).toBe(true);
    const orphan = validatePrediction(makeRecord({ outcome: "happened", resolvedAt: null }));
    expect(orphan.some((e) => e.includes("resolvedAt"))).toBe(true);
  });
});

describe("vaguePredictionReason", () => {
  it("catches placeholders and outcome-proof optimism", () => {
    expect(vaguePredictionReason("No specific prediction was captured — compare your intended outcome vs what actually happened at follow-up.")).toContain("placeholder");
    expect(vaguePredictionReason("it'll be fine")).toContain("almost any outcome");
    expect(vaguePredictionReason("things will go badly")).toBeTruthy();
    expect(vaguePredictionReason("ok")).toContain("Too short");
  });

  it("passes concrete checkable predictions", () => {
    expect(vaguePredictionReason("If I email by Friday, she'll reply with the numbers by Monday")).toBeNull();
  });
});

// ── export round-trip & hostile payloads ─────────────────────────────────

describe("export/import preserves prediction records", () => {
  it("round-trips the frozen record through sanitizeEntry and full import", () => {
    const entry = scored(0.7, "partial", 1);
    entry.predictionHistory = [makeRecord({ id: "rec-hist", entryId: "p1", confidence: 0.9 })];
    const clean = sanitizeEntry(JSON.parse(JSON.stringify(entry)), 0)!;
    expect(clean.prediction?.schemaVersion).toBe(2);
    expect(clean.prediction?.confidence).toBe(0.7);
    expect(clean.prediction?.targetOutcome).toBeTruthy();
    expect(clean.predictionHistory?.[0]?.confidence).toBe(0.9);
    expect(clean.predictionHistory).toHaveLength(1);

    const outcome = parseImport(JSON.stringify([entry]));
    expect(outcome.ok).toBe(true);
    expect(outcome.entries[0].prediction?.outcome).toBe("partial");
    expect(outcome.entries[0].prediction?.resolvedAt).toBeTruthy();
  });

  it("upgrades legacy v1 shapes instead of dropping them", () => {
    const legacy = {
      schemaVersion: 1,
      statement: "they will reply by Friday",
      confidence: 0.7,
      horizonAt: "2026-09-04",
      recordedAt: "2026-08-31T10:00:00.000Z",
    };
    const clean = sanitizeEntry({ ...JSON.parse(JSON.stringify(makeEntry())), id: "legacy-1", prediction: legacy }, 0)!;
    expect(clean.prediction!.schemaVersion).toBe(2);
    expect(clean.prediction!.windowEndsAt).toBe("2026-09-04");
    expect(clean.prediction!.createdAt).toBe("2026-08-31T10:00:00.000Z");
    expect(clean.prediction!.targetOutcome).toBe("they will reply by Friday");
  });

  it("drops corrupt payloads and refuses fake resolutions without timestamps", () => {
    const raw = scored(0.7, "happened", 1);
    const hostile = JSON.parse(JSON.stringify(raw));
    hostile.prediction.statement = "";
    const clean = sanitizeEntry(hostile, 0)!;
    expect(clean.prediction ?? null).toBeNull();

    const fakeResolve = JSON.parse(JSON.stringify(scored(0.7, "happened", 2)));
    fakeResolve.prediction.resolvedAt = "garbage";
    const clean2 = sanitizeEntry(fakeResolve, 1)!;
    expect(clean2.prediction!.outcome).toBeNull();
    expect(clean2.prediction!.resolvedAt).toBeNull();

    // legacy entries import exactly as before
    const legacy = sanitizeEntry(JSON.parse(JSON.stringify(makeEntry())), 2)!;
    expect(legacy.prediction ?? null).toBeNull();
  });
});

// ── privacy contract for Pulse ───────────────────────────────────────────

describe("pulse snapshot stays counts-only", () => {
  it("never carries prediction statements or outcomes", () => {
    const secret = "my-manager-said-I-am-being-replaced-in-march";
    const entries = [
      scored(0.9, "not_happened", 1),
      makeEntry({
        id: "secretive",
        prediction: makeRecord({ id: "rec-secret", entryId: "secretive", statement: secret, targetOutcome: secret }),
        longitudinalReview: { actualActionTaken: null, actualOutcome: secret, assumptionVerdict: "unsupported", calibrationNote: secret, reviewedAt: "2026-09-01T12:00:00.000Z", predictionRating: "inaccurate", nextTimePrediction: null },
      }),
    ];
    const snapshot = reflectSnapshot(entries);
    const json = JSON.stringify(snapshot);
    expect(json).not.toContain(secret);
    expect(json).not.toContain("clarify the deadline");
    expect(json).not.toContain("reply by Friday");
  });
});
