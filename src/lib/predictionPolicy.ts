import type { PredictionRecord } from "./types";
import { parseLocalDate } from "./localDate";

export function windowEndMs(dateStr: string | null | undefined): number | null {
  // A window the user set is a LOCAL calendar day, so it is read as one.
  // Parsing "2026-03-05" as UTC midnight closed the window the evening
  // before for every user west of UTC — early enough that a forecast could be
  // scored before the window the user actually chose had ended.
  const parsed = parseLocalDate(dateStr);
  return parsed ? parsed.getTime() : null;
}

/** A newly locked forecast needs a real FUTURE evaluation window. */
export function isFuturePredictionWindow(
  dateStr: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  const end = windowEndMs(dateStr);
  return end !== null && end > nowMs;
}

/** A forecast is mature only when it has a valid, explicit window end. */
export function predictionWindowMatured(
  prediction: Pick<PredictionRecord, "windowEndsAt">,
  nowMs = Date.now(),
): boolean {
  const end = windowEndMs(prediction.windowEndsAt);
  return end !== null && end <= nowMs;
}

/** A frozen forecast can only be superseded before its window closes. */
export function canSupersedePrediction(
  prediction: Pick<PredictionRecord, "windowEndsAt" | "resolvedAt">,
  nowMs = Date.now(),
): boolean {
  if (prediction.resolvedAt) return false;
  const end = windowEndMs(prediction.windowEndsAt);
  // No explicit window keeps the forecast editable, but it also cannot be
  // resolved/scored until a real window is set.
  return end === null || end > nowMs;
}

/** Outcomes are write-once and can only be recorded after the forecast window. */
export function canResolvePrediction(
  prediction: Pick<PredictionRecord, "windowEndsAt" | "resolvedAt">,
  nowMs = Date.now(),
): boolean {
  return !prediction.resolvedAt && predictionWindowMatured(prediction, nowMs);
}
