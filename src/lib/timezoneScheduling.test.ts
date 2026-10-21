import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRealityChecks, realityCheckQueue } from "./realityChecks";
import { dueFollowUps, unresolvedEntries } from "./longitudinal";
import { isCheckEligible } from "./productMetrics";
import { isFuturePredictionWindow, windowEndMs } from "./predictionPolicy";
import { isDue, displayDate } from "@/components/summaryUi";
import { sanitizeEntryRow } from "./entrySchema";
import { buildLongitudinalEvidenceReport } from "./evidenceReport";
import type { Entry } from "./types";

// REGRESSION SUITE — the scheduling half of Reflect→Predict→Check→Learn was
// a day early for every user west of UTC.
//
// A check-in date is stored as a LOCAL calendar day ("2026-03-05"), because
// that is what the user picked in a date input. JavaScript parses a date-only
// string as UTC midnight, so reading it back as an instant resolved to the
// PREVIOUS local day for the whole Americas.
//
// The visible consequences, all of them fixed by localDate.ts:
//   - the user picked the 5th and the app said "Due 4 Mar";
//   - the follow-up fired a day early;
//   - on the day it was actually set for, the app said it was "set 1 day ago";
//   - the closed-loop rate counted a reflection as eligible before its
//     check-in was due, inflating the denominator of the headline metric;
//   - a forecast's evaluation window closed the evening before.
//
// These tests run under America/New_York on purpose. At or east of UTC the
// bug does not exist, which is why a suite running on a European machine
// never saw it.

const ORIGINAL_TZ = process.env.TZ;

function entry(over: { followUpAt: string | null; reviewed?: boolean }): Entry {
  return {
    id: "e1",
    createdAt: "2026-03-01T10:00:00.000Z",
    title: "A standup",
    messages: [{ role: "user", content: "They said the deadline would slip." }],
    status: "complete",
    summary: {
      trace: {
        event: "Standup",
        observations: ["They mentioned the deadline again"],
        assumptions: ["they think I am incompetent"],
        namedEmotion: "shame",
        alternativeInterpretations: [],
        intendedOutcome: "It will be fine",
        intendedAction: "Ask for scope",
        predictedOutcome: "It slips",
        followUpAt: over.followUpAt,
        followUpNote: null,
      },
      coreEmotion: "shame",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    longitudinalReview: over.reviewed
      ? {
          actualActionTaken: "Asked",
          actualOutcome: "It did not slip",
          assumptionVerdict: "supported",
          calibrationNote: null,
          reviewedAt: "2026-03-02T00:00:00.000Z",
          predictionRating: null,
          nextTimePrediction: null,
        }
      : undefined,
  } as Entry;
}

describe("scheduling in a timezone west of UTC", () => {
  beforeAll(() => {
    process.env.TZ = "America/New_York";
  });

  afterAll(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
  });

  it("is actually running west of UTC", () => {
    expect(new Date().getTimezoneOffset()).toBeGreaterThan(0);
  });

  it("shows the user the date they picked", () => {
    // The date input wrote "2026-03-05"; the card read it back as 4 March.
    expect(displayDate("2026-03-05")).toBe(
      new Date(2026, 2, 5).toLocaleDateString(undefined, { day: "numeric", month: "short" }),
    );
  });

  it("does not call a check-in due before its day", () => {
    const rows = [entry({ followUpAt: "2026-03-05" })];
    // The day BEFORE the follow-up date.
    const dayBefore = new Date(2026, 2, 4, 9, 0, 0);
    expect(realityCheckQueue(rows, dayBefore, 0)).toHaveLength(0);
    expect(dueFollowUps(rows, dayBefore)).toHaveLength(0);
  });

  it("agrees with the wall clock about what is due", () => {
    // `isDue` reads the real clock, so it is checked against dates that are
    // unambiguously past and unambiguously future.
    expect(isDue("2020-01-01")).toBe(true);
    expect(isDue("2099-01-01")).toBe(false);
  });

  it("calls a check-in due on its day, and calls it due that day", () => {
    const rows = [entry({ followUpAt: "2026-03-05" })];
    const onTheDay = new Date(2026, 2, 5, 9, 0, 0);
    const queue = realityCheckQueue(rows, onTheDay, 0);
    const followUp = queue.find((c) => c.kind === "follow_up");
    expect(followUp).toBeDefined();
    // Not "1 day ago" — the check-in was set for today.
    expect(followUp!.daysOpen).toBe(0);
    expect(followUp!.reason).toContain("today");
    expect(dueFollowUps(rows, onTheDay)).toHaveLength(1);
    expect(unresolvedEntries(rows, onTheDay)).toHaveLength(1);
    expect(openRealityChecks(rows, onTheDay)).toHaveLength(1);
  });

  it("does not treat a reflection as eligible before its check-in is due", () => {
    // The closed-loop rate is eligible reflections ÷ completed reflections.
    // Counting a reflection as eligible before its check-in arrived inflated
    // the denominator of the product's headline metric.
    //
    // The old code read "2026-03-05" as 2026-03-05T00:00:00Z, which in New
    // York is 19:00 on the EVENING OF THE 4TH. So it went eligible at 7pm the
    // day before, and not before. The boundary is the thing to pin.
    const rows = [entry({ followUpAt: "2026-03-05" })];
    // 23:59 on 4 March, local — one minute before the old code said "due".
    expect(isCheckEligible(rows[0], new Date(2026, 2, 4, 23, 59, 0))).toBe(false);
    // 00:01 on 5 March, local — the day the user actually chose.
    expect(isCheckEligible(rows[0], new Date(2026, 2, 5, 0, 1, 0))).toBe(true);
  });

  it("keeps a prediction window open for the whole day the user set", () => {
    // A window set for 5 March must not close on the evening of the 4th.
    const end = windowEndMs("2026-03-05")!;
    expect(new Date(end).getDate()).toBe(5);
    expect(new Date(end).getMonth()).toBe(2);
    // Still open during 4 March, closed from 5 March onwards.
    expect(isFuturePredictionWindow("2026-03-05", new Date(2026, 2, 4, 23, 0, 0).getTime())).toBe(true);
    expect(isFuturePredictionWindow("2026-03-05", new Date(2026, 2, 5, 9, 0, 0).getTime())).toBe(false);
  });

  it("keeps a forecast locked in the evening of the day before its window", () => {
    // The schema requires a window to close AFTER the commitment was made.
    // Read as UTC midnight, a window of "2026-03-05" closed at 19:00 on the
    // 4TH, so a forecast locked at 20:00 on the 4th looked like it had a
    // window that had already ended — and the user's prediction was silently
    // dropped from the record.
    const createdAt = "2026-03-04T20:00:00.000-05:00";
    const normalised = sanitizeEntryRow(
      {
        id: "p1",
        createdAt,
        title: "A forecast",
        messages: [{ role: "user", content: "x" }],
        status: "complete",
        summary: null,
        prediction: {
          statement: "It will slip",
          confidence: 0.7,
          windowEndsAt: "2026-03-05",
        },
      },
      { mode: "import", now: createdAt },
    );
    expect(normalised?.prediction?.windowEndsAt).toBe("2026-03-05");
  });

  it("anchors the evidence report's window to the user's own days", () => {
    // The report's window is bounded by local days. Read as UTC, the window
    // ended at 19:59 on the 5th for anyone west of UTC — so a reflection
    // written at 21:00 that same evening fell outside its own window and was
    // left out of the report entirely.
    const evening = { ...entry({ followUpAt: null }), createdAt: "2026-03-05T21:00:00.000-05:00" };
    const report = buildLongitudinalEvidenceReport(
      [evening],
      { from: "2026-03-01", to: "2026-03-05", generatedAt: new Date(2026, 2, 5, 22, 0, 0) },
    );
    expect(report.summary.totalEntries).toBe(1);
    expect(report.range.from).toBe("2026-03-01");
    expect(report.range.to).toBe("2026-03-05");
  });

  it("keeps a reflection written late on the first day inside the window", () => {
    // The mirror case: 23:00 on 28 February is 28 February locally, and must
    // not be pulled into a window that starts on the 1st.
    const latePreviousDay = {
      ...entry({ followUpAt: null }),
      createdAt: "2026-02-28T23:00:00.000-05:00",
    };
    const report = buildLongitudinalEvidenceReport(
      [latePreviousDay],
      { from: "2026-03-01", to: "2026-03-05", generatedAt: new Date(2026, 2, 5, 22, 0, 0) },
    );
    expect(report.summary.totalEntries).toBe(0);
  });
});
