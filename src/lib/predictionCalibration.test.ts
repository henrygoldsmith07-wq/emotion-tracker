import { describe, it, expect, vi } from "vitest";
import type { Entry, PredictionOutcome, PredictionRecord } from "./types";
import { useEntries } from "./useEntries";
import { buildPredictionCalibrationReport, predictionFeedback } from "./predictionCalibration";
import { validatePrediction, vaguePredictionReason } from "./validation";
import { parseImport, sanitizeEntry } from "./importExport";
import { reflectSnapshot } from "./pulse";
import { SCORING_VERSION } from "./predictionScoring";

// ── fixtures ─────────────────────────────────────────────────────────────

/** An ISO day `days` from now, in local time.
 *
 * Fixtures that must still be lockable have to sit in the FUTURE. A hardcoded
 * "2020-09-01" made this suite time-bombed: once the real clock passed that
 * day, savePrediction correctly refused to lock a window already in the past,
 * and the immutability test failed with a null dereference rather than saying
 * anything useful. Scoring fixtures below stay pinned in 2020 on purpose —
 * "the window closed long ago" is the state under test there. */
function futureDay(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

let seq = 0;
function makeRecord(overrides: Partial<PredictionRecord> = {}): PredictionRecord {
  return {
    schemaVersion: 2,
    id: `pred${++seq}`,
    entryId: "e1",
    createdAt: "2020-08-20T10:00:00.000Z",
    statement: "If I ask directly on Monday, they will confirm the deadline by Friday",
    targetOutcome: "A message confirming the deadline arrives by Friday evening",
    windowEndsAt: "2020-09-01",
    confidence: 0.8,
    resolutionRule: "A late reply still counts",
    direction: null,
    contextTag: "work",
    outcome: null,
    resolvedAt: null,
    notes: null,
    withdrawnAt: null,
    scoringVersion: SCORING_VERSION,
    studyArm: null,
    ...overrides,
  };
}

function makeEntry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: `e${++seq}`,
    createdAt: "2020-08-20T09:00:00.000Z",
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
        followUpAt: futureDay(7),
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

/** Entry with a locked forecast resolved to `outcome` (window long past). */
function scored(confidence: number | null, outcome: PredictionOutcome | null, i: number, overrides: Partial<PredictionRecord> = {}): Entry {
  return makeEntry({
    id: `p${i}`,
    createdAt: `2020-08-${String(1 + i).padStart(2, "0")}T09:00:00.000Z`,
    prediction: makeRecord({
      id: `rec-p${i}`,
      entryId: `p${i}`,
      confidence,
      createdAt: `2020-08-${String(1 + i).padStart(2, "0")}T10:00:00.000Z`,
      outcome,
      resolvedAt: outcome ? "2020-09-02T12:00:00.000Z" : null,
      ...overrides,
    }),
  });
}

// ── true precommitment: lock once, immutable forever ────────────────────

describe("prediction immutability", () => {
  it("locks once: id, createdAt, probability, target, rule and direction freeze together", () => {
    const entry = makeEntry({ prediction: null });
    let current: Entry[] = [entry];
    const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
    const { savePrediction } = useEntries(current, setEntries as never);
    savePrediction(entry.id, { statement: "they will reply by Friday", confidence: 0.7, targetOutcome: "a reply by Friday", direction: "improve", resolutionRule: "late counts", contextTag: "work", studyArm: "A_feedback" });
    const locked = current[0].prediction!;
    expect(locked.schemaVersion).toBe(2);
    expect(locked.id).toBeTruthy();
    expect(locked.entryId).toBe(entry.id);
    expect(locked.statement).toBe("they will reply by Friday");
    expect(locked.targetOutcome).toBe("a reply by Friday");
    expect(locked.confidence).toBe(0.7);
    expect(locked.direction).toBe("improve");
    expect(locked.resolutionRule).toBe("late counts");
    // mechanics version frozen per prediction (#13)
    expect(locked.scoringVersion).toBe(SCORING_VERSION);
    expect(locked.studyArm).toBe("A_feedback");
  });

  it("a locked forecast is NEVER edited merely because it is unresolved (#2)", () => {
    const frozen = makeRecord(); // window 2020 — long matured, unresolved
    const entry = makeEntry({ prediction: frozen });
    let current: Entry[] = [entry];
    const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
    const { savePrediction } = useEntries(current, setEntries as never);
    savePrediction(entry.id, { confidence: 0.99 });
    expect(current[0].prediction).toEqual(frozen);
    expect(current[0].predictionHistory ?? []).toHaveLength(0);
  });

  it("changing your mind BEFORE maturity creates a NEW record with a NEW id (#3); the evaluated one is preserved and marked withdrawn", () => {
    // window ends far in the future so supersession is allowed
    const original = makeRecord({ windowEndsAt: "2099-01-01", createdAt: "2020-08-20T10:00:00.000Z" });
    const entry = makeEntry({ prediction: original });
    let current: Entry[] = [entry];
    const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
    const { savePrediction } = useEntries(current, setEntries as never);
    savePrediction(entry.id, { confidence: 0.4 });
    const revised = current[0].prediction!;
    expect(revised.id).not.toBe(original.id);
    expect(revised.createdAt).not.toBe(original.createdAt);
    expect(revised.confidence).toBe(0.4);
    expect(revised.withdrawnAt).toBeNull();
    // history holds the untouched evaluated commitment
    expect(current[0].predictionHistory).toHaveLength(1);
    const prior = current[0].predictionHistory![0];
    expect(prior.id).toBe(original.id);
    expect(prior.confidence).toBe(original.confidence);
    expect(prior.withdrawnAt).toBeTruthy();
    expect(prior.outcome).toBeNull();
  });

  it("edits are impossible once windowEndsAt has passed, even unresolved (#4)", () => {
    const matured = makeRecord({ windowEndsAt: "2020-01-01" });
    const entry = makeEntry({ prediction: matured });
    let current: Entry[] = [entry];
    const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
    const { savePrediction } = useEntries(current, setEntries as never);
    savePrediction(entry.id, { confidence: 0.99 });
    expect(current[0].prediction).toEqual(matured); // identical — nothing moved
    expect(current[0].predictionHistory ?? []).toHaveLength(0);
  });

  it("resolution stays write-once — a second resolve cannot overwrite the outcome", () => {
    const frozen = makeRecord({ windowEndsAt: "2020-01-01" });
    const entry = makeEntry({ prediction: frozen });
    let current: Entry[] = [entry];
    const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
    const { resolvePrediction } = useEntries(current, setEntries as never);
    resolvePrediction(entry.id, { outcome: "happened" });
    const first = current[0].prediction!;
    resolvePrediction(entry.id, { outcome: "not_happened" });
    expect(current[0].prediction!).toEqual(first);
  });

  it("unrelated follow-up edits leave the frozen record untouched", () => {
    const frozen = makeRecord({ windowEndsAt: "2099-01-01" });
    const entry = makeEntry({ prediction: frozen });
    let current: Entry[] = [entry];
    const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
    const { updateFollowUp } = useEntries(current, setEntries as never);
    updateFollowUp(entry.id, "2099-09-05", "note");
    expect(current[0].prediction).toEqual(frozen);
  });

  it("scoring can never score a withdrawn revision instead of the original (#6)", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
      const original = makeRecord({
        createdAt: "2026-01-01T10:00:00.000Z",
        windowEndsAt: "2026-01-03T00:00:00.000Z",
        confidence: 0.95,
      });
      const entry = makeEntry({ prediction: original });
      let current: Entry[] = [entry];
      const setEntries = (fn: unknown) => { current = (fn as (c: Entry[]) => Entry[])(current); };
      const { savePrediction, resolvePrediction } = useEntries(current, setEntries as never);

      // Change of mind while the window is still open: original becomes a
      // withdrawn audit record, replacement becomes the live commitment.
      savePrediction(entry.id, { confidence: 0.05 });

      // Reality can only be recorded once that SAME frozen window has matured.
      vi.setSystemTime(new Date("2026-01-04T12:00:00.000Z"));
      resolvePrediction(entry.id, { outcome: "happened" });

      // Only the live (final) commitment is scored; the withdrawn original is
      // visible in the funnel but never gets a convenient second score.
      const r = buildPredictionCalibrationReport([current[0]]);
      expect(r.funnel.withdrawn).toBe(1);
      expect(r.scored).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ── stage-gated consumer report ──────────────────────────────────────────

describe("buildPredictionCalibrationReport stages", () => {
  it("below 5 scored predictions: not enough history", () => {
    const entries = [scored(0.8, "happened", 1), scored(0.3, "not_happened", 2)];
    const r = buildPredictionCalibrationReport(entries);
    expect(r.stage).toBe("insufficient");
    expect(r.headline.toLowerCase()).toContain("not enough history");
    expect(r.notes.join(" ")).toContain("Scored 2");
  });

  it("5–14: early pattern leads with Brier and counts — no percentage in the headline", () => {
    const entries = [
      scored(0.85, "happened", 1),
      scored(0.8, "not_happened", 2),
      scored(0.75, "happened", 3),
      scored(0.7, "not_happened", 4),
      scored(0.9, "happened", 5),
    ];
    const r = buildPredictionCalibrationReport(entries);
    expect(r.stage).toBe("early");
    // verdict colour may follow the Brier-led counts, but no % ever leads
    expect(r.headline).toMatch(/^Early pattern: Brier \d\.\d{2} across 5 scored predictions — 3 landed, 2 didn't\./);
    expect(r.happenedRate).toBeCloseTo(0.6, 5);
    expect(r.headline).not.toContain("%");
  });

  it("15+: BRIER IS THE HEADLINE, with uncertainty available separately", () => {
    const entries = Array.from({ length: 16 }, (_, i) =>
      scored(i % 4 === 0 ? 0.95 : 0.75, i % 3 === 0 ? "not_happened" : "happened", i),
    );
    const r = buildPredictionCalibrationReport(entries);
    expect(r.stage).toBe("descriptive");
    expect(r.brier).toBeGreaterThan(0);
    expect(r.headline.startsWith("Brier")).toBe(true);
    expect(r.happenedCi).not.toBeNull();
    expect(r.averageConfidenceBias).not.toBeNull();
    expect(r.happenedCi![1] - r.happenedCi![0]).toBeLessThan(0.45);
  });

  it("ADVERSARIAL: zero average bias with terrible Brier must NOT be called well calibrated (#9)", () => {
    // 90% → miss and 10% → hit, repeated equally: mean(p − y) = 0, Brier ≈ 0.81
    const entries: Entry[] = [];
    for (let i = 0; i < 16; i++) {
      entries.push(i % 2 === 0 ? scored(0.9, "not_happened", i) : scored(0.1, "happened", i));
    }
    const r = buildPredictionCalibrationReport(entries);
    expect(r.stage).toBe("descriptive");
    expect(Math.abs(r.averageConfidenceBias!)).toBeLessThan(0.001);
    expect(r.brier!).toBeCloseTo(0.81, 5);
    expect(r.verdict).toBe("inconsistent");
    const rendered = `${r.headline} ${r.notes.join(" ")}`.toLowerCase();
    expect(rendered).toContain("brier");
    expect(rendered).not.toContain("well calibrated");
    expect(rendered).toContain("misleading");
  });

  it("overconfident verdict appears once there is enough history", () => {
    const hot = Array.from({ length: 5 }, (_, i) => scored(0.95, "not_happened", i));
    const early = buildPredictionCalibrationReport(hot);
    expect(early.verdict).toBe("overconfident");
    expect(early.headline).toContain("didn't");
    const descriptive = buildPredictionCalibrationReport(Array.from({ length: 15 }, (_, i) => scored(0.95, "not_happened", i)));
    expect(descriptive.verdict).toBe("overconfident");
    expect(descriptive.headline.toLowerCase()).toContain("ran ahead of outcomes");
  });

  it("shows the resolution funnel — rates cannot hide an unresolved denominator (#12)", () => {
    const entries = [
      scored(0.8, "happened", 1),
      // overdue: created 2020-08-03, window closed 2020-09-05, still no
      // outcome recorded. The window must be a real one — a windowEndsAt that
      // PREDATES the commitment (the old "2020-01-01") is not a valid
      // commitment at all, so normalizePredictionRecord discards it and the
      // record is then counted as open instead of matured-unresolved. That
      // would make the headline coverage rate improve by ignoring exactly the
      // predictions this row exists to keep visible.
      scored(0.8, null, 2, { windowEndsAt: "2020-09-05" }), // matured, unresolved
      scored(null as unknown as number, null, 3, { windowEndsAt: "2099-01-01" }), // made, no probability, still open
    ];
    entries[2].prediction!.confidence = null;
    const r = buildPredictionCalibrationReport(entries);
    expect(r.funnel.made).toBe(3);
    expect(r.funnel.unresolved).toBe(1);
    expect(r.funnel.open).toBe(1);
    expect(r.funnel.matured).toBe(2);
    expect(r.funnel.coverage).toBeCloseTo(0.5, 5);
    expect(JSON.stringify(r.notes)).toContain("matured unresolved");
  });

  it("'couldn't test' is tracked separately and excluded from scoring", () => {
    const e = scored(0.8, null, 1, { windowEndsAt: "2020-01-01" });
    e.longitudinalReview = { actualActionTaken: null, actualOutcome: null, assumptionVerdict: null, calibrationNote: null, reviewedAt: null, predictionRating: "not_testable", nextTimePrediction: null };
    const r = buildPredictionCalibrationReport([e]);
    expect(r.scored).toBe(0);
    expect(r.funnel.couldNotTest).toBe(1);
    expect(r.funnel.unresolved).toBe(0);
  });

  it("'couldn't test' still counts in the denominator — the coverage rate must not improve", () => {
    // Marking a commitment untestable used to drop it out of `matured`
    // entirely, so coverage = resolved/matured rose without a single
    // prediction being resolved. That is the "denominator quietly shrinks to
    // flatter the user" failure the module's own header forbids.
    const resolved = scored(0.8, "happened", 1);
    const untestable = scored(0.8, null, 2);
    untestable.longitudinalReview = {
      actualActionTaken: null, actualOutcome: null, assumptionVerdict: null,
      calibrationNote: null, reviewedAt: "2020-09-02T12:00:00.000Z",
      predictionRating: "not_testable", nextTimePrediction: null,
    };
    const r = buildPredictionCalibrationReport([resolved, untestable]);
    expect(r.scored).toBe(1);
    expect(r.funnel.made).toBe(2);
    expect(r.funnel.couldNotTest).toBe(1);
    // The honest denominator: one resolved + one untestable, still matured.
    expect(r.funnel.matured).toBe(2);
    // And it never appears as a missed commitment that could still be resolved.
    expect(r.funnel.unresolved).toBe(0);
    expect(r.funnel.coverage).toBeCloseTo(0.5, 5);
  });

  it("partial outcomes count but stay out of binary Brier (#11)", () => {
    const entries = [scored(0.8, "partial", 1), scored(0.6, "happened", 2)];
    const r = buildPredictionCalibrationReport(entries);
    expect(r.partialCount).toBe(1);
    expect(r.scored).toBe(1);
  });

  it("negative-expectation drift needs n>=3 pessimistic resolutions", () => {
    const two = [scored(0.85, "not_happened", 1, { direction: "worsen" }), scored(0.85, "not_happened", 2, { direction: "worsen" })];
    expect(buildPredictionCalibrationReport(two).negativeExpectation.note).toBeNull();
    const three = [...two, scored(0.85, "partial", 3, { direction: "worsen" })];
    expect(buildPredictionCalibrationReport(three).negativeExpectation.note).toContain("expected worse than what occurred");
  });

  it("negative-expectation drift states its sample size instead of implying a trait", () => {
    // "You often expect worse outcomes than occur" is a frequency claim about
    // the person. From three cases with no count shown it reads as a settled
    // trait, which is the overclaiming the rest of this module is careful to
    // avoid — predictionFeedback says "(N so far)" and the sibling insight in
    // learningInsights names its counts for the same reason.
    const three = [
      scored(0.85, "not_happened", 1, { direction: "worsen" }),
      scored(0.85, "not_happened", 2, { direction: "worsen" }),
      scored(0.85, "partial", 3, { direction: "worsen" }),
    ];
    const note = buildPredictionCalibrationReport(three).negativeExpectation.note!;
    expect(note).toContain("3 checked pessimistic predictions");
    // 3 IS the strong-claim floor (MIN_EVIDENCE_FOR_STRONG_CLAIM), so at exactly
    // three cases the claim stands without the early caveat — but the count is
    // always present, which is the part that was missing.
    expect(note).toMatch(/landed 1 time/);
    expect(note).not.toMatch(/still early/i);
  });

  it("negative-expectation drift drops the early caveat once there is enough history", () => {
    const many = [
      scored(0.85, "not_happened", 1, { direction: "worsen" }),
      scored(0.85, "not_happened", 2, { direction: "worsen" }),
      scored(0.85, "not_happened", 3, { direction: "worsen" }),
      scored(0.85, "not_happened", 4, { direction: "worsen" }),
      scored(0.85, "not_happened", 5, { direction: "worsen" }),
    ];
    const note = buildPredictionCalibrationReport(many).negativeExpectation.note!;
    expect(note).toContain("5 checked pessimistic predictions");
    expect(note).not.toMatch(/still early/i);
    // The count is always present, whatever the sample.
    expect(note).toMatch(/landed 0 times/);
  });

  it("trajectory stays silent below 6 scored predictions", () => {
    const entries = Array.from({ length: 5 }, (_, i) => scored(0.9, "not_happened", i));
    expect(buildPredictionCalibrationReport(entries).trajectory.n).toBeLessThan(6);
  });
});

// A bare "too vague to score" count is not actionable. These lock in that the
// report names WHY commitments could not be scored, and that the explanation
// can never disagree with the funnel count it sits next to.
describe("uninformative predictions are explained, not just counted", () => {
  function unscorable(statement: string, i: number): Entry {
    const e = scored(0.8, null, i, { statement, windowEndsAt: "2099-01-01" });
    return e;
  }

  it("agrees with the funnel count it is displayed beside", () => {
    const entries = [
      unscorable("Things will be fine", 1),          // unfalsifiable → structural
      unscorable("I will send the email", 2),        // self-determined → structural
      scored(0.8, "happened", 3),                    // informative, scored
    ];
    const r = buildPredictionCalibrationReport(entries);
    expect(r.uninformative.count).toBe(2);
    expect(r.uninformative.count).toBe(r.funnel.uninformative);
  });

  it("names the dominant weakness and says what it means", () => {
    const entries = [
      unscorable("I will send the email", 1),
      unscorable("I will call her tomorrow", 2),
      unscorable("Things will be fine", 3),
    ];
    const r = buildPredictionCalibrationReport(entries);
    expect(r.uninformative.byIssue.self_determined).toBe(2);
    expect(r.uninformative.byIssue.vague).toBe(1);
    expect(r.uninformative.note).toMatch(/follow-through/);
    // Never phrased as the user being wrong.
    expect(r.uninformative.note).toMatch(/saying nothing is not the same as being right/i);
  });

  it("says nothing when every commitment is scorable", () => {
    const r = buildPredictionCalibrationReport([scored(0.8, "happened", 1)]);
    expect(r.uninformative.count).toBe(0);
    expect(r.uninformative.note).toBeNull();
  });

  it("counts unscorable commitments in the denominator rather than dropping them", () => {
    // The failure mode this guards: a vague prediction that is quietly excluded
    // makes the scored share look better than the record supports.
    const entries = [unscorable("Things will be fine", 1), scored(0.8, "happened", 2)];
    const r = buildPredictionCalibrationReport(entries);
    expect(r.funnel.made).toBe(2);
    expect(r.scored).toBe(1);
    expect(r.funnel.uninformative).toBe(1);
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
    expect(validatePrediction(makeRecord({ outcome: "happened", resolvedAt: "2020-09-02T12:00:00.000Z" }))).toEqual([]);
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

    const outcome = parseImport(JSON.stringify([entry]));
    expect(outcome.ok).toBe(true);
    expect(outcome.entries[0].prediction?.outcome).toBe("partial");
    expect(outcome.entries[0].prediction?.resolvedAt).toBeTruthy();
  });

  it("preserves provenance fields (scoring version, arm, withdrawal)", () => {
    const entry = scored(0.7, null, 1, { studyArm: "B_no_feedback" });
    entry.predictionHistory = [makeRecord({ id: "rec-w", entryId: "p1", confidence: 0.9, withdrawnAt: "2020-08-25T00:00:00.000Z" })];
    const outcome = parseImport(JSON.stringify([entry]));
    expect(outcome.entries[0].prediction?.studyArm).toBe("B_no_feedback");
    expect(outcome.entries[0].prediction?.scoringVersion).toBe(SCORING_VERSION);
    expect(outcome.entries[0].predictionHistory?.[0]?.withdrawnAt).toBeTruthy();
    // a record cannot be both resolved and withdrawn
    const both = scored(0.7, "happened", 2);
    both.prediction!.withdrawnAt = "2020-08-25T00:00:00.000Z";
    const cleanBoth = sanitizeEntry(JSON.parse(JSON.stringify(both)), 1)!;
    expect(cleanBoth.prediction!.withdrawnAt ?? null).toBeNull();
    expect(cleanBoth.prediction!.outcome).toBe("happened");
  });

  it("upgrades legacy v1 shapes instead of dropping them", () => {
    const legacy = {
      schemaVersion: 1,
      statement: "they will reply by Friday",
      confidence: 0.7,
      horizonAt: "2020-09-04",
      recordedAt: "2020-08-31T10:00:00.000Z",
    };
    const clean = sanitizeEntry({ ...JSON.parse(JSON.stringify(makeEntry())), id: "legacy-1", prediction: legacy }, 0)!;
    expect(clean.prediction!.schemaVersion).toBe(2);
    expect(clean.prediction!.windowEndsAt).toBe("2020-09-04");
    expect(clean.prediction!.createdAt).toBe("2020-08-31T10:00:00.000Z");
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
        longitudinalReview: { actualActionTaken: null, actualOutcome: secret, assumptionVerdict: "unsupported", calibrationNote: secret, reviewedAt: "2020-09-01T12:00:00.000Z", predictionRating: "inaccurate", nextTimePrediction: null },
      }),
    ];
    const snapshot = reflectSnapshot(entries);
    const json = JSON.stringify(snapshot);
    expect(json).not.toContain(secret);
    expect(json).not.toContain("clarify the deadline");
    expect(json).not.toContain("reply by Friday");
  });
});
