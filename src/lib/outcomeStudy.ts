import type { AssumptionVerdict, LongitudinalReview, PredictionOutcome, ReflectionMode } from "./types";
import { getAll, replaceAll } from "./db";

export const OUTCOME_STUDY_OPT_IN_KEY = "reflectOutcomeStudyOptIn";
export const MAX_STUDY_EVENTS = 5000;
let eventWriteChain: Promise<void> = Promise.resolve();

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

export function shouldLogReflectionCompletion(status: "in_progress" | "complete"): boolean {
  return status !== "complete";
}

export function shouldLogFollowUpScheduled(existingAt: string | null | undefined, nextAt: string | null): boolean {
  return !existingAt && Boolean(nextAt);
}

export function shouldLogOutcomeReviewed(
  existing: LongitudinalReview | null | undefined,
  patch: Partial<LongitudinalReview>,
): boolean {
  const hadCompleteReview = Boolean(existing?.actualOutcome?.trim() && existing?.assumptionVerdict);
  const nextOutcome = patch.actualOutcome ?? existing?.actualOutcome ?? null;
  const nextVerdict = patch.assumptionVerdict ?? existing?.assumptionVerdict ?? null;
  return !hadCompleteReview && Boolean(nextOutcome?.trim() && nextVerdict);
}

export function shouldLogCorrection(existingKeys: Iterable<string>, key: string): boolean {
  return !new Set(existingKeys).has(key);
}

export function capStudyEvents(events: OutcomeStudyEvent[]): OutcomeStudyEvent[] {
  return events.slice(-MAX_STUDY_EVENTS);
}

export function addStudyEvent(
  event: Omit<OutcomeStudyEvent, "id" | "at"> & { at?: string },
): Promise<void> {
  if (!isOutcomeStudyOptIn()) return Promise.resolve();
  const next: OutcomeStudyEvent = {
    ...event,
    id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
    at: event.at ?? new Date().toISOString(),
  };

  eventWriteChain = eventWriteChain
    .catch(() => {
      // Keep the queue usable after an earlier storage failure.
    })
    .then(async () => {
      const events = capStudyEvents([...(await getStudyEvents()), next]);
      await replaceAll("studyEvents", events);
    });
  return eventWriteChain;
}

export async function clearStudyEvents(): Promise<void> {
  if (!canUseStorage()) return;
  eventWriteChain = eventWriteChain
    .catch(() => {})
    .then(async () => {
      const { clearStore } = await import("./db");
      await clearStore("studyEvents");
    });
  try {
    await eventWriteChain;
  } catch {
    // blocked storage
  }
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
