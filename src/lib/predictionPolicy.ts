import type { PredictionRecord } from "./types";

export function windowEndMs(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const parsed = new Date(dateStr).getTime();
  return Number.isNaN(parsed) ? null : parsed;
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
