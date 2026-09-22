import type { AssumptionVerdict, PredictionOutcome, ReflectionMode } from "./types";
import { getAll, replaceAll } from "./db";

export const OUTCOME_STUDY_OPT_IN_KEY = "reflectOutcomeStudyOptIn";
export const MAX_STUDY_EVENTS = 5000;

// prediction_locked / prediction_resolved are the P3 experiment's groundwork:
// they let a future A/B compare calibration feedback vs no feedback on
// prospective forecast calibration. Counts only — never statement text.
export type OutcomeStudyEventType =
  | "reflection_started"
  | "reflection_completed"
  | "follow_up_scheduled"
  | "outcome_reviewed"
  | "pattern_corrected"
  | "focus_mode_used"
  | "prediction_locked"
  | "prediction_resolved";

export interface OutcomeStudyEvent {
  id: string;
  type: OutcomeStudyEventType;
  at: string;
  mode?: ReflectionMode;
  verdict?: AssumptionVerdict;
  withProbability?: boolean;
  predictionOutcome?: PredictionOutcome;
}

function canUseStorage(): boolean {
  return typeof window !== "undefined";
}

export function isOutcomeStudyOptIn(): boolean {
  return canUseStorage() && (() => { try { return window.localStorage.getItem(OUTCOME_STUDY_OPT_IN_KEY) === "1"; } catch { return false; } })();
}

export function setOutcomeStudyOptIn(value: boolean): void {
  if (!canUseStorage()) return;
  try {
    if (value) window.localStorage.setItem(OUTCOME_STUDY_OPT_IN_KEY, "1");
    else window.localStorage.removeItem(OUTCOME_STUDY_OPT_IN_KEY);
  } catch { /* blocked storage */ }
}

export async function getStudyEvents(): Promise<OutcomeStudyEvent[]> {
  if (!canUseStorage()) return [];
  const rows = await getAll<OutcomeStudyEvent>("studyEvents");
  return rows.filter((e) => e && typeof e.id === "string" && typeof e.type === "string" && typeof e.at === "string");
}

export function capStudyEvents(events: OutcomeStudyEvent[]): OutcomeStudyEvent[] {
  return events.slice(-MAX_STUDY_EVENTS);
}

export async function addStudyEvent(
  event: Omit<OutcomeStudyEvent, "id" | "at"> & { at?: string },
): Promise<void> {
  if (!isOutcomeStudyOptIn()) return;
  const next: OutcomeStudyEvent = {
    ...event,
    id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
    at: event.at ?? new Date().toISOString(),
  };
  const events = capStudyEvents([...(await getStudyEvents()), next]);
  // Replacement is intentional: putMany cannot remove rows that fell off the
  // cap, so it would let the supposedly bounded event store grow forever.
  await replaceAll("studyEvents", events);
}

export async function clearStudyEvents(): Promise<void> {
  if (!canUseStorage()) return;
  try {
    const { clearStore } = await import("./db");
    await clearStore("studyEvents");
  } catch { /* blocked */ }
}

export function outcomeStudySummary(events: OutcomeStudyEvent[]) {
  return {
    started: events.filter((event) => event.type === "reflection_started").length,
    completed: events.filter((event) => event.type === "reflection_completed").length,
    followUpsScheduled: events.filter((event) => event.type === "follow_up_scheduled").length,
    outcomesReviewed: events.filter((event) => event.type === "outcome_reviewed").length,
    predictionsLocked: events.filter((event) => event.type === "prediction_locked").length,
    predictionsResolved: events.filter((event) => event.type === "prediction_resolved").length,
  };
}

// Async-first API (IndexedDB-backed); legacy names aliased for callers.
export const getOutcomeStudyEvents = getStudyEvents;
export const clearOutcomeStudyEvents = clearStudyEvents;
/** Fire-and-forget logger — callers don't await it. */
export function logOutcomeStudyEvent(event: Omit<OutcomeStudyEvent, "id" | "at"> & { at?: string }): void {
  void addStudyEvent(event);
}
