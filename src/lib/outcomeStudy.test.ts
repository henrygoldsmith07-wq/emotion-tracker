import { describe, expect, it } from "vitest";
import { capStudyEvents, MAX_STUDY_EVENTS, outcomeStudySummary, type OutcomeStudyEvent } from "./outcomeStudy";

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
