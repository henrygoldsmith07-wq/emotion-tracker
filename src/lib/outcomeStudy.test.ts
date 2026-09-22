import { describe, expect, it } from "vitest";
import {
  capStudyEvents,
  MAX_STUDY_EVENTS,
  outcomeStudySummary,
  shouldLogCorrection,
  shouldLogFollowUpScheduled,
  shouldLogOutcomeReviewed,
  shouldLogReflectionCompletion,
  type OutcomeStudyEvent,
} from "./outcomeStudy";

describe("outcome study summary", () => {
  it("measures outcomes without needing reflection content", () => {
    const events: OutcomeStudyEvent[] = [
      { id: "1", type: "reflection_started", at: "2026-01-01T00:00:00.000Z", mode: "quick" },
      { id: "2", type: "reflection_completed", at: "2026-01-01T00:01:00.000Z", mode: "quick" },
      { id: "3", type: "follow_up_scheduled", at: "2026-01-01T00:01:00.000Z", mode: "quick" },
      { id: "4", type: "outcome_reviewed", at: "2026-01-03T00:01:00.000Z", mode: "quick", verdict: "unsupported" },
      { id: "5", type: "prediction_locked", at: "2026-01-04T00:00:00.000Z", withProbability: true },
      { id: "6", type: "prediction_resolved", at: "2026-01-08T00:00:00.000Z", predictionOutcome: "happened" },
    ];
    expect(outcomeStudySummary(events)).toEqual({
      started: 1,
      completed: 1,
      followUpsScheduled: 1,
      outcomesReviewed: 1,
      predictionsLocked: 1,
      predictionsResolved: 1,
    });
  });
});


describe("outcome study event cap", () => {
  it("keeps only the newest MAX_STUDY_EVENTS rows", () => {
    const events: OutcomeStudyEvent[] = Array.from({ length: MAX_STUDY_EVENTS + 3 }, (_, i) => ({
      id: String(i),
      type: "reflection_started",
      at: new Date(2026, 0, 1, 0, 0, i).toISOString(),
    }));
    const capped = capStudyEvents(events);
    expect(capped).toHaveLength(MAX_STUDY_EVENTS);
    expect(capped[0].id).toBe("3");
    expect(capped.at(-1)?.id).toBe(String(MAX_STUDY_EVENTS + 2));
  });
});


describe("outcome study transition logging", () => {
  it("counts completion only on the first transition", () => {
    expect(shouldLogReflectionCompletion("in_progress")).toBe(true);
    expect(shouldLogReflectionCompletion("complete")).toBe(false);
  });

  it("counts follow-up scheduling only when adding the first date", () => {
    expect(shouldLogFollowUpScheduled(null, "2026-10-01")).toBe(true);
    expect(shouldLogFollowUpScheduled("2026-10-01", "2026-10-05")).toBe(false);
    expect(shouldLogFollowUpScheduled(null, null)).toBe(false);
  });

  it("counts outcome review only when it first becomes complete", () => {
    expect(shouldLogOutcomeReviewed(null, { actualOutcome: "They replied.", assumptionVerdict: "unsupported" })).toBe(true);
    expect(shouldLogOutcomeReviewed(
      { actualActionTaken: null, actualOutcome: "They replied.", assumptionVerdict: "unsupported", calibrationNote: null, reviewedAt: "2026-10-01" },
      { calibrationNote: "Edited note" },
    )).toBe(false);
  });

  it("does not count the same correction twice", () => {
    expect(shouldLogCorrection(["a"], "b")).toBe(true);
    expect(shouldLogCorrection(["a"], "a")).toBe(false);
  });
});
