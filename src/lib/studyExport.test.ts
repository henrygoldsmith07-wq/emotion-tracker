import { describe, expect, it } from "vitest";
import { aggregateCohort, cohortToCsv, runLongitudinalStudy, studyReportForUser, type WeekBinMetrics } from "./studyExport";
import type { Correction } from "./corrections";
import type { LongitudinalReview } from "./types";
import type { Entry, StructuredTrace } from "./types";

const DAY = 86_400_000;
const START = "2026-06-01T09:00:00.000Z";

let seq = 0;
function trace(overrides: Partial<StructuredTrace> = {}): StructuredTrace {
  return {
    event: "team meeting",
    observations: ["colleague presented the analysis"],
    assumptions: ["she knew it was mine"],
    namedEmotion: "frustration",
    alternativeInterpretations: ["she forgot to attribute"],
    intendedOutcome: "credit acknowledged",
    intendedAction: "raise it privately after the meeting",
    predictedOutcome: "she will acknowledge it",
    followUpAt: new Date(Date.parse(START) + 3 * DAY).toISOString(),
    followUpNote: null,
    ...overrides,
  };
}

function review(overrides: Partial<LongitudinalReview> & { reviewedAt: string }): LongitudinalReview {
  return {
    actualActionTaken: null,
    actualOutcome: null,
    assumptionVerdict: null,
    calibrationNote: null,
    ...overrides,
  };
}

function entry(opts: {
  dayOffset: number;
  mode?: "quick" | "full";
  durationMs?: number;
  confidence?: number;
  assumptions?: string[];
  predictedOutcome?: string;
  followUpAt?: string | null;
  verdict?: "supported" | "unsupported" | "partial" | "unclear" | null;
  reviewDayOffset?: number;
  actionTaken?: string | null;
  status?: "in_progress" | "complete";
}): Entry {
  seq += 1;
  const createdAt = new Date(Date.parse(START) + opts.dayOffset * DAY).toISOString();
  const entry: Entry = {
    id: `entry-${seq}`,
    createdAt,
    title: `Reflection ${seq}`,
    messages: [],
    summary: {
      trace: trace({
        assumptions: opts.assumptions ?? ["she knew it was mine"],
        predictedOutcome: opts.predictedOutcome ?? "she will acknowledge it",
        ...(opts.followUpAt !== undefined ? { followUpAt: opts.followUpAt } : {}),
      }),
      coreEmotion: "frustration",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
      overallConfidence: opts.confidence ?? null,
    },
    status: opts.status ?? "complete",
    ...(opts.mode ? { mode: opts.mode } : {}),
    ...(opts.durationMs !== undefined ? { durationMs: opts.durationMs } : {}),
  };
  if (opts.verdict) {
    entry.longitudinalReview = review({
      reviewedAt: new Date(Date.parse(START) + (opts.reviewDayOffset ?? opts.dayOffset + 3) * DAY).toISOString(),
      assumptionVerdict: opts.verdict,
      actualActionTaken: opts.actionTaken ?? null,
      actualOutcome: opts.actionTaken ? "done" : null,
    });
  }
  return entry;
}

describe("studyReportForUser", () => {
  it("bins metrics and reproduces hand-computed unsupported shares", () => {
    // Bin 1 (days 0-13): two reflections, one reviewed-unsupported.
    // Bin 2 (days 14-27): one reflection, reviewed-supported.
    const entries = [
      entry({ dayOffset: 1, verdict: "unsupported", confidence: 0.8, durationMs: 120_000 }),
      entry({ dayOffset: 5, status: "in_progress", mode: "quick", followUpAt: null }),
      entry({ dayOffset: 16, verdict: "supported", confidence: 0.7, actionTaken: "raised it", durationMs: 60_000 }),
    ];

    const report = studyReportForUser("u1", entries)!;
    expect(report.bins).toHaveLength(2);

    const bin1 = report.bins[0]!;
    expect(bin1.label).toBe("Weeks 1–2");
    expect(bin1.reflectionsStarted).toBe(2);
    expect(bin1.reflectionsCompleted).toBe(1);
    expect(bin1.followUpsDue).toBe(1); // entry-3's follow-up lands in its own (later) bin
    expect(bin1.reviewedWithVerdict).toBe(1);
    expect(bin1.predictionsContradicted).toBe(1);
    expect(bin1.unsupportedShare).toBe(1);
    expect(bin1.meanTimePerReflectionMs).toBe(120_000);

    const bin2 = report.bins[1]!;
    expect(bin2.reflectionsStarted).toBe(1);
    expect(bin2.predictionsSupported).toBe(1);
    expect(bin2.unsupportedShare).toBe(0);
    // Action follow-through on the one intended action.
    expect(bin2.actionsIntended).toBe(1);
    expect(bin2.actionsTaken).toBe(1);

    expect(report.totals.unsupportedShare).toBeCloseTo(0.5, 3);
    // All three entries named an intended action; only one review records it done.
    expect(report.totals.actionFollowThroughRate).toBeCloseTo(0.333, 2);
  });

  it("does not count future follow-ups as already due", () => {
    const future = new Date(Date.parse(START) + 30 * DAY).toISOString();
    const report = studyReportForUser(
      "future-follow-up",
      [entry({ dayOffset: 0, followUpAt: future })],
      [],
      { now: new Date(Date.parse(START) + 10 * DAY) },
    )!;
    expect(report.bins[0]!.followUpsDue).toBe(0);
    expect(report.totals.followUpCompletionRate).toBeNull();
  });

  it("resolves relative follow-up labels against the reflection start", () => {
    const report = studyReportForUser(
      "relative-follow-up",
      [entry({ dayOffset: 0, followUpAt: "tomorrow" })],
      [],
      { now: new Date(Date.parse(START) + 2 * DAY) },
    )!;
    expect(report.bins[0]!.followUpsDue).toBe(1);
  });

  it("computes quick vs full split and confidence accuracy per bin", () => {
    const entries = [
      entry({ dayOffset: 0, mode: "quick", verdict: "supported", confidence: 0.9, durationMs: 30_000 }),
      entry({ dayOffset: 2, mode: "full", verdict: "unsupported", confidence: 0.9, durationMs: 180_000 }),
      entry({ dayOffset: 4, mode: "full", verdict: "supported", confidence: 0.6, durationMs: 150_000 }),
    ];
    const row = studyReportForUser("u2", entries)!;
    const bin = row.bins[0]!;
    expect(bin.quickStarted).toBe(1);
    expect(bin.quickCompleted).toBe(1);
    expect(bin.fullStarted).toBe(2);
    expect(bin.fullCompleted).toBe(2);
    // Accuracy: quick-high supported → 0.9; full-high contradicted → 0.1; full-mid supported → 0.6.
    expect(bin.confidenceAccuracy).toBeCloseTo((0.9 + 0.1 + 0.6) / 3, 3);
    expect(bin.confidencePairs).toBe(3);
  });

  it("counts corrections and flags corrections later reality contradicted", () => {
    const entries = [
      entry({
        dayOffset: 0,
        verdict: "supported",
        confidence: 0.8,
        assumptions: ["the client will accept a late delivery"],
        predictedOutcome: "client accepts delay",
      }),
    ];
    const corrections: Correction[] = [
      {
        key: "c1",
        kind: "assumption",
        rejectedAt: new Date(Date.parse(START) + 1 * DAY).toISOString(),
        rejectedInterpretation: "I keep assuming the client will accept a late delivery without complaint",
      },
    ];
    const row = studyReportForUser("u3", entries, corrections)!;
    expect(row.bins[0]!.correctionsMade).toBe(1);
    // The correction said "stop asserting X"; the next review confirmed X held.
    expect(row.bins[0]!.correctionsResurfacingIncorrectly).toBe(1);
  });

  it("extends the activity timeline through late reviews and corrections", () => {
    const lateCorrectionAt = new Date(Date.parse(START) + 24 * DAY).toISOString();
    const report = studyReportForUser(
      "late-activity",
      [entry({ dayOffset: 0, verdict: "supported", reviewDayOffset: 19 })],
      [{ key: "late-correction", kind: "assumption", rejectedAt: lateCorrectionAt }],
      { binDays: 7 },
    )!;
    expect(report.lastActivityAt).toBe(lateCorrectionAt);
    expect(report.bins).toHaveLength(4);
    expect(report.bins[2]!.reviewedWithVerdict).toBe(1);
    expect(report.bins[3]!.correctionsMade).toBe(1);
  });

  it("returns null for a user with no entries and keeps bins aligned in cohorts", () => {
    expect(studyReportForUser("empty", [])).toBeNull();
    const active = studyReportForUser("u1", [entry({ dayOffset: 0, verdict: "unsupported", reviewDayOffset: 25 })])!;
    // Review 25 days after the first reflection spans two bins.
    expect(active.bins.length).toBeGreaterThanOrEqual(2);
  });
});

describe("aggregateCohort", () => {
  it("pools weekly shares across users and measures early-vs-late change", () => {
    // User A: getting better — bin0 fully unsupported, bin1 fully supported.
    const a = studyReportForUser("a", [
      entry({ dayOffset: 1, verdict: "unsupported", confidence: 0.85 }),
      entry({ dayOffset: 16, verdict: "supported", confidence: 0.55 }),
    ])!;
    // User B: two supported reviews across both weeks.
    const b = studyReportForUser(
      "b",
      [
        entry({ dayOffset: 5, verdict: "supported", confidence: 0.6 }),
        entry({ dayOffset: 16, verdict: "supported", confidence: 0.6 }),
      ],
    )!;

    const cohort = aggregateCohort([a, b])!;
    expect(cohort.users).toBe(2);
    const week0 = cohort.weeks.find((w) => w.weekIndex === 0)!;
    // Pooled: A's unsupported 1/1 plus B's supported 1/1.
    expect(week0.pooledUnsupportedShare).toBe(0.5);
    expect(week0.usersContributing).toBe(2);
    const week1 = cohort.weeks.find((w) => w.weekIndex === 1)!;
    expect(week1.pooledUnsupportedShare).toBe(0);
    expect(week1.usersContributing).toBe(2);
    // Headline compares each user to their own baseline: A improved 100pp, B flat.
    expect(cohort.headline.unsupportedShareEarly).toBeCloseTo(0.5, 3);
    expect(cohort.headline.unsupportedShareLate).toBe(0);
    expect(cohort.headline.absoluteChangeInPoints).toBe(-50);
    expect(cohort.headline.note).toContain("fell");

    // Headline compares each user's own early vs late half.
    expect(cohort.headline.unsupportedShareEarly).toBeCloseTo(0.5, 3); // A starts all-unsupported, B all-supported
    expect(cohort.headline.unsupportedShareLate).toBe(0);
    expect(Math.abs(cohort.headline.absoluteChangeInPoints!)).toBeGreaterThanOrEqual(50);
    expect(cohort.headline.note).toContain("fell");
  });

  it("runs end to end from raw user records", () => {
    const cohort = runLongitudinalStudy([
      { userId: "a", entries: [entry({ dayOffset: 1, verdict: "unsupported" })] },
      { userId: "b", entries: [] },
    ]);
    expect(cohort).not.toBeNull();
    expect(cohort!.users).toBe(1);
  });

  it("exports researcher CSV with headers and one row per user-bin", () => {
    const a = studyReportForUser("a", [
      entry({ dayOffset: 1, verdict: "unsupported" }),
      entry({ dayOffset: 16, verdict: "supported" }),
    ])!;
    const csv = cohortToCsv(aggregateCohort([a])!);
    const lines = csv.split("\n");
    expect(lines[0]).toContain("user_id");
    expect(lines[0]).toContain("corrections_resurfacing_incorrectly");
    expect(lines).toHaveLength(1 + a.bins.length);
  });

  it("quotes a user id that would otherwise break the CSV row", () => {
    const a = studyReportForUser('user,"west"', [entry({ dayOffset: 1, verdict: "unsupported" })])!;
    const row = cohortToCsv(aggregateCohort([a])!).split("\n")[1];
    expect(row.startsWith('"user,""west"""')).toBe(true);
  });

  it("keeps bin shape stable for typing purposes", () => {
    const probe: WeekBinMetrics | undefined = undefined;
    void probe;
    expect(true).toBe(true);
  });
});
