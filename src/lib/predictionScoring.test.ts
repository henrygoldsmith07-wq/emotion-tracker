import { describe, it, expect } from "vitest";
import type { Entry, PredictionRecord } from "./types";
import {
  averageConfidenceBias,
  binaryPairs,
  brierScore,
  brierTrajectory,
  bandCalibration,
  collectWithdrawn,
  discrimination,
  normalizePredictionRecord,
  ratingToOutcome,
  resolutionFunnel,
  wilsonInterval,
  STAGE_THRESHOLDS,
} from "./predictionScoring";

function entryWithPrediction(id: string, prediction: unknown, overrides: Partial<Entry> = {}): Entry {
  return {
    id,
    createdAt: "2026-08-01T09:00:00.000Z",
    title: id,
    messages: [{ role: "user", content: "s" }],
    status: "complete",
    summary: null,
    longitudinalReview: null,
    prediction: prediction as never,
    ...overrides,
  };
}

// ── Brier score ──────────────────────────────────────────────────────────

describe("brierScore", () => {
  it("computes mean (p − outcome)² on known values", () => {
    // p=.7,y=1 → .09 ; p=.7,y=0 → .49 ; mean = .29
    expect(brierScore([{ id: "a", p: 0.7, y: 1 }, { id: "b", p: 0.7, y: 0 }])).toBeCloseTo(0.29, 6);
    // perfect certainty about a coin flip is the worst possible call
    expect(brierScore([{ id: "c", p: 0, y: 1 }, { id: "d", p: 1, y: 0 }])).toBe(1);
    // always saying 50% scores 0.25 regardless of outcomes
    expect(brierScore([{ id: "e", p: 0.5, y: 1 }, { id: "f", p: 0.5, y: 0 }])).toBeCloseTo(0.25, 6);
  });

  it("is null with no scored pairs", () => {
    expect(brierScore([])).toBeNull();
  });
});

// ── averageConfidenceBias is drift, not quality (#8/#9) ──────────────────

describe("averageConfidenceBias", () => {
  it("computes mean(p − outcome)", () => {
    expect(averageConfidenceBias([{ id: "a", p: 0.7, y: 1 }, { id: "b", p: 0.7, y: 0 }])).toBeCloseTo(0.2, 6);
    expect(averageConfidenceBias([])).toBeNull();
  });

  it("the adversarial fixture averages to zero while being terrible", () => {
    const pairs = [
      ...Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, p: 0.9, y: 0 as const })),
      ...Array.from({ length: 8 }, (_, i) => ({ id: `h${i}`, p: 0.1, y: 1 as const })),
    ];
    expect(Math.abs(averageConfidenceBias(pairs)!)).toBeLessThan(0.001);
    expect(brierScore(pairs)!).toBeCloseTo(0.81, 5); // Brier catches what bias hides
  });
});

// ── Wilson intervals: 2/3 ≠ 20/30 ────────────────────────────────────────

describe("wilsonInterval", () => {
  it("gives the same point estimate very different widths", () => {
    const thin = wilsonInterval(2, 3);
    const thick = wilsonInterval(20, 30);
    const point = 2 / 3;
    // both intervals bracket the same .67 point estimate…
    for (const [lo, hi] of [thin, thick]) {
      expect(lo).toBeLessThan(point);
      expect(hi).toBeGreaterThan(point);
    }
    // …but 2/3 is far less informative than 20/30
    expect(thin[1] - thin[0]).toBeGreaterThan(thick[1] - thick[0] + 0.15);
  });

  it("degrades honestly at the edges and with n=0", () => {
    const [lo, hi] = wilsonInterval(0, 4);
    expect(lo).toBe(0);
    expect(hi).toBeLessThan(0.55); // zero-for-four rules out "likely to happen"
    expect(wilsonInterval(1, 0)).toEqual([0, 1]);
  });
});

// ── probability bands (documented cut-points) ────────────────────────────

describe("bandCalibration", () => {
  it("maps probabilities into the four documented bands", () => {
    const pairs = [
      { id: "a", p: 0.3, y: 1 as const },
      { id: "b", p: 0.55, y: 0 as const },
      { id: "c", p: 0.75, y: 1 as const },
      { id: "d", p: 0.95, y: 1 as const },
    ];
    const bands = bandCalibration(pairs);
    expect(bands.map((b) => b.n)).toEqual([1, 1, 1, 1]);
    expect(bands[2].label).toBe("70–89%");
    // band gap = stated − landed: the 50–69% band ran hot here
    expect(bands[1].gap).toBeCloseTo(0.55, 5);
  });

  it("empty bands report n=0 without fabricating rates", () => {
    const bands = bandCalibration([]);
    expect(bands.every((b) => b.n === 0 && b.happenedRate === null && b.ci === null)).toBe(true);
  });
});

// ── funnel & coverage (self-selection honesty) ───────────────────────────

describe("resolutionFunnel", () => {
  it("counts made / matured / resolved / unresolved / withdrawn and derives coverage (#12)", () => {
    const rec = (over: Record<string, unknown>): PredictionRecord => ({
      schemaVersion: 2, id: "x", entryId: "x", createdAt: "2020-08-01T00:00:00.000Z",
      statement: "s", targetOutcome: "s", windowEndsAt: "2020-09-01",
      confidence: 0.7, resolutionRule: null, direction: null, contextTag: null,
      outcome: null, resolvedAt: null, notes: null, ...over,
    });
    const entries: Entry[] = [
      entryWithPrediction("resolved", rec({ outcome: "happened", resolvedAt: "2020-09-02T00:00:00.000Z" })),
      entryWithPrediction("partial", rec({ outcome: "partial", resolvedAt: "2020-09-02T00:00:00.000Z" })),
      // overdue: the window closed before the injected clock (2020-09-10) and
      // no outcome was ever recorded. It must land in the matured denominator
      // as unresolved, or coverage silently improves by ignoring it.
      // (The earlier fixture used windowEndsAt 2020-01-01 against a createdAt
      // of 2020-08-01 — a window that PREDATES its own commitment, which
      // normalizePredictionRecord correctly discards. The record then had no
      // window at all and was counted as open, which is the opposite of what
      // this row is here to test.)
      entryWithPrediction("expired", rec({ windowEndsAt: "2020-09-05" })),
      entryWithPrediction("open", rec({ windowEndsAt: "2099-01-01" })),
      entryWithPrediction("noprob", rec({ confidence: null, windowEndsAt: "2099-01-01" })),
      // a superseded commitment: live record replaced pre-maturity
      entryWithPrediction("superseded", rec({ id: "v2-live", confidence: 0.5, windowEndsAt: "2099-01-01" }), {
        predictionHistory: [rec({ id: "old-1", confidence: 0.95, withdrawnAt: "2020-08-05T00:00:00.000Z" }) as PredictionRecord],
      }),
    ];
    const f = resolutionFunnel(entries, new Date("2020-09-10T00:00:00.000Z"));
    expect(f.made).toBe(7); // 6 live commitments + 1 withdrawn — withdrawal cannot shrink the denominator
    expect(f.withdrawn).toBe(1);
    expect(f.withStatedProbability).toBe(5);
    expect(f.resolved).toBe(2);
    expect(f.partial).toBe(1);
    expect(f.unresolved).toBe(1);
    expect(f.open).toBe(3);
    expect(f.matured).toBe(3);
    expect(f.coverage).toBeCloseTo(2 / 3, 5); // resolved ÷ matured
  });

  it("legacy ratings map onto outcomes; not_testable stays unresolved", () => {
    expect(ratingToOutcome("accurate")).toBe("happened");
    expect(ratingToOutcome("inaccurate")).toBe("not_happened");
    expect(ratingToOutcome("partial")).toBe("partial");
    expect(ratingToOutcome("not_testable")).toBeNull();
  });
});

// ── withdrawn records: visible, counted, never scored (#6) ──────────────

describe("collectWithdrawn", () => {
  const rec = (over: Record<string, unknown>): PredictionRecord => ({
    schemaVersion: 2, id: "x", entryId: "e", createdAt: "2020-08-01T00:00:00.000Z",
    statement: "s", targetOutcome: "s", windowEndsAt: "2020-09-01",
    confidence: 0.7, resolutionRule: null, direction: null, contextTag: null,
    outcome: null, resolvedAt: null, notes: null, ...over,
  });

  it("keeps pre-maturity withdrawals and drops forged post-maturity ones", () => {
    const good = entryWithPrediction("good", rec({}), {
      predictionHistory: [rec({ id: "w1", withdrawnAt: "2020-08-15T00:00:00.000Z" })],
    });
    const forged = entryWithPrediction("forged", rec({}), {
      predictionHistory: [rec({ id: "w2", withdrawnAt: "2020-10-15T00:00:00.000Z" })], // after window end
    });
    const kept = collectWithdrawn([good, forged]);
    expect(kept.map((k) => k.record.id)).toEqual(["w1"]);
  });

  it("withdrawn commitments never enter binary scoring", () => {
    const e = entryWithPrediction("live", rec({ confidence: 0.9, outcome: "not_happened", resolvedAt: "2020-09-02T00:00:00.000Z" }), {
      predictionHistory: [rec({ id: "w1", confidence: 0.95, withdrawnAt: "2020-08-15T00:00:00.000Z", outcome: "happened", resolvedAt: "2020-09-02T00:00:00.000Z" })],
    });
    const pairs = binaryPairs([e]);
    expect(pairs.map((p) => p.id)).toEqual(["live"]); // only the live record scores
    expect(pairs[0].p).toBeCloseTo(0.9, 6);
  });
});

// ── discrimination gate ──────────────────────────────────────────────────

describe("discrimination", () => {
  it("refuses to report below 5 hits AND 5 misses", () => {
    const thin = discrimination([{ id: "a", p: 0.9, y: 1 }, { id: "b", p: 0.2, y: 0 }]);
    expect(thin.value).toBeNull();
    const hits = Array.from({ length: 5 }, (_, i) => ({ id: `h${i}`, p: 0.9, y: 1 as const }));
    const misses = Array.from({ length: 5 }, (_, i) => ({ id: `m${i}`, p: 0.3, y: 0 as const }));
    const full = discrimination([...hits, ...misses]);
    expect(full.value).toBeCloseTo(0.6, 6);
  });
});

// ── trajectory gating ────────────────────────────────────────────────────

describe("brierTrajectory", () => {
  it("stays silent below six scored predictions", () => {
    const t = brierTrajectory(
      [{ id: "a", p: 0.9, y: 1 }],
      [{ id: "a", createdAt: "2026-08-01T00:00:00.000Z" }],
    );
    expect(t.improvement).toBeNull();
    expect(t.note).toContain("6");
  });

  it("compares early vs late halves by creation time", () => {
    const pairs = Array.from({ length: 8 }, (_, i) => ({
      id: `p${i}`,
      p: i < 4 ? 0.95 : 0.5,
      y: (i < 4 ? 0 : 1) as 0 | 1,
    }));
    const stamps = pairs.map((p, i) => ({ id: p.id, createdAt: `2026-08-${String(i + 1).padStart(2, "0")}T00:00:00.000Z` }));
    const t = brierTrajectory(pairs, stamps);
    expect(t.n).toBe(8);
    // early: confident misses (.9025 each); late: half-right coin-flips (.25)
    expect(t.improvement!).toBeGreaterThan(0.02);
    expect(t.note).toContain("narrowed");
  });
});

// ── v1 → v2 normalisation ────────────────────────────────────────────────

describe("normalizePredictionRecord", () => {
  it("upgrades v1 fields without inventing data", () => {
    const v1 = { schemaVersion: 1, statement: "they will reply by Friday", confidence: 0.7, horizonAt: "2026-09-04", recordedAt: "2026-08-31T10:00:00.000Z" };
    const r = normalizePredictionRecord(v1, "entry-9", "2026-08-30T00:00:00.000Z")!;
    expect(r.schemaVersion).toBe(2);
    expect(r.id).toBe("entry-9-pred");
    expect(r.entryId).toBe("entry-9");
    expect(r.createdAt).toBe(v1.recordedAt);
    expect(r.windowEndsAt).toBe(v1.horizonAt);
    expect(r.targetOutcome).toBe(v1.statement);
    expect(r.outcome).toBeNull(); // legacy entries are never retro-resolved
    expect(r.confidence).toBe(0.7);
  });

  it("clamps bad probabilities and rejects empty statements", () => {
    const r = normalizePredictionRecord({ statement: "s", confidence: 7 }, "e", "2026-08-30T00:00:00.000Z")!;
    expect(r.confidence).toBe(1);
    expect(normalizePredictionRecord({ statement: "  " }, "e", "2026-08-30T00:00:00.000Z")).toBeNull();
  });

  it("drops impossible resolution and withdrawal chronology", () => {
    const earlyOutcome = normalizePredictionRecord({
      schemaVersion: 2,
      id: "early",
      statement: "They will reply",
      createdAt: "2026-08-01T10:00:00.000Z",
      windowEndsAt: "2026-08-10T00:00:00.000Z",
      outcome: "happened",
      resolvedAt: "2026-08-05T00:00:00.000Z",
      withdrawnAt: null,
    }, "e", "2026-08-01T10:00:00.000Z")!;
    expect(earlyOutcome.outcome).toBeNull();
    expect(earlyOutcome.resolvedAt).toBeNull();

    const lateWithdrawal = normalizePredictionRecord({
      schemaVersion: 2,
      id: "late",
      statement: "They will reply",
      createdAt: "2026-08-01T10:00:00.000Z",
      windowEndsAt: "2026-08-10T00:00:00.000Z",
      withdrawnAt: "2026-08-10T00:00:00.000Z",
    }, "e", "2026-08-01T10:00:00.000Z")!;
    expect(lateWithdrawal.withdrawnAt).toBeNull();
  });

  it("drops a forecast window that predates the commitment", () => {
    const r = normalizePredictionRecord({
      statement: "They will reply",
      createdAt: "2026-08-10T10:00:00.000Z",
      windowEndsAt: "2026-08-09T00:00:00.000Z",
    }, "e", "2026-08-10T10:00:00.000Z")!;
    expect(r.windowEndsAt).toBeNull();
  });

  it("binaryPairs prefers record outcomes, falls back to legacy ratings", () => {
    const v2Entry = entryWithPrediction("v2", {
      schemaVersion: 2, id: "r1", entryId: "v2", createdAt: "2026-08-01T00:00:00.000Z", statement: "s",
      targetOutcome: "s", windowEndsAt: "2026-09-01", confidence: 0.8, resolutionRule: null,
      direction: null, contextTag: null, outcome: "not_happened", resolvedAt: "2026-09-02T00:00:00.000Z", notes: null,
    });
    const legacyEntry = entryWithPrediction("legacy", {
      schemaVersion: 1, statement: "s", confidence: 0.6, horizonAt: "2026-09-01", recordedAt: "2026-08-01T00:00:00.000Z",
    }, {
      longitudinalReview: { actualActionTaken: null, actualOutcome: null, assumptionVerdict: null, calibrationNote: null, reviewedAt: "2026-09-05T00:00:00.000Z", predictionRating: "accurate", nextTimePrediction: null },
    });
    const noProbEntry = entryWithPrediction("noprob", {
      schemaVersion: 2, id: "r3", entryId: "noprob", createdAt: "2026-08-01T00:00:00.000Z", statement: "s",
      targetOutcome: "s", windowEndsAt: "2026-09-01", confidence: null, resolutionRule: null,
      direction: null, contextTag: null, outcome: "happened", resolvedAt: "2026-09-02T00:00:00.000Z", notes: null,
    });
    const pairs = binaryPairs([v2Entry, legacyEntry, noProbEntry]);
    expect(pairs.map((x) => x.id).sort()).toEqual(["legacy", "v2"]);
  });
});

// ── stage constants stay deliberate ─────────────────────────────────────

describe("stage thresholds", () => {
  it("keeps the documented cut-points", () => {
    expect(STAGE_THRESHOLDS.INSUFFICIENT_BELOW).toBe(5);
    expect(STAGE_THRESHOLDS.EARLY_BELOW).toBe(15);
  });
});
