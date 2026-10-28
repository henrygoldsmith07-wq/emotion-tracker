import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Entry, LongitudinalReview, PredictionRecord, StructuredTrace } from "./types";
import {
  DEFAULT_HISTORY_FILTERS,
  emotionOptions,
  filterHistory,
  filtersActive,
} from "./historyFilters";

function trace(partial: Partial<StructuredTrace> = {}): StructuredTrace {
  return {
    event: "Something happened.",
    observations: [],
    assumptions: [],
    namedEmotion: "",
    alternativeInterpretations: [],
    intendedOutcome: "",
    intendedAction: "",
    predictedOutcome: "",
    followUpAt: null,
    followUpNote: null,
    ...partial,
  };
}

function entry(overrides: {
  id: string;
  createdAt?: string;
  mode?: "quick" | "full";
  emotion?: string;
  verdict?: LongitudinalReview["assumptionVerdict"] | null;
  followUpAt?: string | null;
  prediction?: Partial<PredictionRecord> | null;
}): Entry {
  return {
    id: overrides.id,
    createdAt: overrides.createdAt ?? "2026-09-10T10:00:00.000Z",
    title: `Entry ${overrides.id}`,
    messages: [{ role: "user", content: "text" }],
    status: "complete",
    mode: overrides.mode ?? "full",
    summary: {
      trace: trace({ followUpAt: overrides.followUpAt ?? null }),
      coreEmotion: overrides.emotion ?? "",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    longitudinalReview: overrides.verdict
      ? {
          actualActionTaken: null,
          actualOutcome: "something",
          assumptionVerdict: overrides.verdict,
          calibrationNote: null,
          reviewedAt: "2026-09-12T10:00:00.000Z",
          predictionRating: null,
          nextTimePrediction: null,
        }
      : null,
    prediction: overrides.prediction
      ? ({
          schemaVersion: 2,
          id: `p-${overrides.id}`,
          entryId: overrides.id,
          createdAt: overrides.createdAt ?? "2026-09-10T10:00:00.000Z",
          statement: "It will happen",
          targetOutcome: "It will happen",
          windowEndsAt: "2026-09-15",
          confidence: 0.7,
          resolutionRule: null,
          direction: null,
          contextTag: null,
          outcome: null,
          resolvedAt: null,
          notes: null,
          withdrawnAt: null,
          scoringVersion: 2,
          ...overrides.prediction,
        } satisfies PredictionRecord)
      : null,
  };
}

const rows: Entry[] = [
  entry({ id: "quick1", mode: "quick", emotion: "anxious", createdAt: "2026-09-01T10:00:00.000Z" }),
  entry({ id: "full1", mode: "full", emotion: "relief", verdict: "supported", createdAt: "2026-09-15T10:00:00.000Z" }),
  entry({
    id: "due1",
    followUpAt: "2026-09-01",
    prediction: { outcome: null, windowEndsAt: "2026-09-01" },
    createdAt: "2026-08-25T10:00:00.000Z",
  }),
  entry({
    id: "pred1",
    prediction: { outcome: "happened", resolvedAt: "2026-09-16T10:00:00.000Z" },
    verdict: "supported",
    createdAt: "2026-09-05T10:00:00.000Z",
  }),
];

describe("filterHistory", () => {
  const originalTz = process.env.TZ;

  beforeAll(() => {
    process.env.TZ = "America/New_York";
  });

  afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it("filters by mode", () => {
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, mode: "quick" }).map((e) => e.id)).toEqual(["quick1"]);
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, mode: "full" }).map((e) => e.id)).toContain("full1");
  });

  it("filters by review status", () => {
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, reviewed: "reviewed" }).map((e) => e.id).sort()).toEqual(["full1", "pred1"]);
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, reviewed: "not-reviewed" }).map((e) => e.id).sort()).toEqual(["due1", "quick1"]);
  });

  it("filters by prediction outcome including waiting records", () => {
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, outcome: "happened" }).map((e) => e.id)).toEqual(["pred1"]);
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, outcome: "waiting" }).map((e) => e.id)).toEqual(["due1"]);
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, outcome: "no-prediction" }).map((e) => e.id).sort()).toEqual(["full1", "quick1"]);
  });

  it("filters by follow-up state", () => {
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, followUp: "due" }).map((e) => e.id)).toEqual(["due1"]);
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, followUp: "none" }).map((e) => e.id).length).toBe(3);
  });

  // "Due" has to mean one thing across the app. The nav badge, Home and Check
  // all read openRealityChecks(), which also catches a prediction window that
  // closed with no outcome and a falsifier never checked — neither of which has
  // a followUpAt date. Given the canonical set, History agrees with them.
  it("uses the canonical due set rather than a date-only test", () => {
    const canonical = new Set(["due1", "full1"]);
    expect(
      filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, followUp: "due" }, { dueEntryIds: canonical })
        .map((e) => e.id)
        .sort(),
    ).toEqual(["due1", "full1"]);
  });

  it("an empty canonical set means nothing is due", () => {
    expect(
      filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, followUp: "due" }, { dueEntryIds: new Set() }),
    ).toEqual([]);
  });

  it("filters by date range and emotion", () => {
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, from: "2026-09-04" }).map((e) => e.id).sort()).toEqual(["full1", "pred1"]);
    expect(filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, emotion: "anx" }).map((e) => e.id)).toEqual(["quick1"]);
  });

  it("treats date-range boundaries as local calendar days", () => {
    const boundary = entry({ id: "boundary", createdAt: "2026-09-05" });
    expect(
      filterHistory([boundary], { ...DEFAULT_HISTORY_FILTERS, from: "2026-09-05" }).map((e) => e.id),
    ).toEqual(["boundary"]);
  });

  it("never mutates the stored entries", () => {
    const before = JSON.stringify(rows);
    filterHistory(rows, { ...DEFAULT_HISTORY_FILTERS, mode: "quick", reviewed: "reviewed", outcome: "happened", from: "2020-01-01" });
    expect(JSON.stringify(rows)).toBe(before);
  });

  it("reports whether filters are active", () => {
    expect(filtersActive(DEFAULT_HISTORY_FILTERS)).toBe(false);
    expect(filtersActive({ ...DEFAULT_HISTORY_FILTERS, emotion: "anxious" })).toBe(true);
    expect(filtersActive({ ...DEFAULT_HISTORY_FILTERS, followUp: "due" })).toBe(true);
  });
});

describe("emotionOptions", () => {
  it("lists distinct labels without duplicates or mutation", () => {
    const before = JSON.stringify(rows);
    expect(emotionOptions(rows)).toEqual(["anxious", "relief"]);
    expect(JSON.stringify(rows)).toBe(before);
  });
});
