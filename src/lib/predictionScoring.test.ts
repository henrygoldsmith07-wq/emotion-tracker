import { describe, it, expect } from "vitest";
import type { Entry } from "./types";
import {
  binaryPairs,
  brierScore,
  brierTrajectory,
  bandCalibration,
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
  it("counts made / resolved / expired-unresolved / open and derives coverage", () => {
    const rec = (over: Record<string, unknown>) => ({
      schemaVersion: 2, id: "x", entryId: "x", createdAt: "2026-08-01T00:00:00.000Z",
      statement: "s", targetOutcome: "s", windowEndsAt: "2026-09-01",
      confidence: 0.7, resolutionRule: null, direction: null, contextTag: null,
      outcome: null, resolvedAt: null, notes: null, ...over,
    });
    const entries: Entry[] = [
      entryWithPrediction("resolved", rec({ outcome: "happened", resolvedAt: "2026-09-02T00:00:00.000Z" })),
      entryWithPrediction("partial", rec({ outcome: "partial", resolvedAt: "2026-09-02T00:00:00.000Z" })),
      entryWithPrediction("expired", rec({ windowEndsAt: "2020-01-01" })),
      entryWithPrediction("open", rec({ windowEndsAt: "2099-01-01" })),
      entryWithPrediction("noprob", rec({ confidence: null, windowEndsAt: "2099-01-01" })),
    ];
    const f = resolutionFunnel(entries, new Date("2026-09-10T00:00:00.000Z"));
    expect(f.made).toBe(5);
    expect(f.withStatedProbability).toBe(4);
    expect(f.resolved).toBe(2);
    expect(f.partial).toBe(1);
    expect(f.expiredUnresolved).toBe(1);
    expect(f.open).toBe(2);
    expect(f.coverage).toBeCloseTo(2 / 3, 5); // 2 resolved ÷ (2 + 1 past-window)
  });

  it("legacy ratings map onto outcomes; not_testable stays unresolved", () => {
    expect(ratingToOutcome("accurate")).toBe("happened");
    expect(ratingToOutcome("inaccurate")).toBe("not_happened");
    expect(ratingToOutcome("partial")).toBe("partial");
    expect(ratingToOutcome("not_testable")).toBeNull();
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
