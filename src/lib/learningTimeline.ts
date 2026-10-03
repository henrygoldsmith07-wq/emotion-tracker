// learningTimeline.ts — development over time, told as completed loops.
//
// Each timeline item is one full cycle made tangible:
//   initial assumption → prediction → what happened → lesson
// It is deliberately NOT a streak system: ordering is by when reality was
// recorded, entries appear only once a check-in exists, and there are no
// counts of consecutive days anywhere. The product rewards learning, not
// app usage.

import type { Entry } from "./types";
import { contextSummary } from "./contextTags";

export interface TimelineItem {
  entryId: string;
  /** When reality was recorded (falls back to the reflection date). */
  date: string;
  /** The assumption the user started with. */
  assumption: string;
  /** The prediction, when one was locked or written. */
  prediction: string | null;
  /** Confidence at prediction time, 0..1, when recorded. */
  confidence: number | null;
  /** What actually happened. */
  reality: string | null;
  /** The recorded verdict on the assumption. */
  verdict: NonNullable<Entry["longitudinalReview"]>["assumptionVerdict"];
  /** The lesson the user wrote. */
  lesson: string | null;
  /** One-line context chips, when tagged. */
  context: string | null;
  /** A one-sentence rendering for the compact timeline. */
  summary: string;
}

function firstNonEmpty(...values: (string | null | undefined)[]): string | null {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

export function learningTimeline(entries: readonly Entry[]): TimelineItem[] {
  const items: TimelineItem[] = [];

  for (const entry of entries) {
    const review = entry.longitudinalReview;
    if (!review) continue;
    const verdict = review.assumptionVerdict;
    if (!verdict) continue;

    const trace = entry.summary?.trace;
    const assumption = firstNonEmpty(trace?.assumptions?.[0], entry.title) ?? entry.title;
    const prediction = firstNonEmpty(entry.prediction?.statement, trace?.predictedOutcome);
    const reality = firstNonEmpty(review.actualOutcome);
    const lesson = firstNonEmpty(review.calibrationNote);
    const confidence = typeof entry.prediction?.confidence === "number" ? entry.prediction.confidence : null;
    const date = review.reviewedAt ?? entry.createdAt;

    const realityPhrase = reality ? reality : "reality was recorded";
    const verdictPhrase =
      verdict === "unsupported"
        ? "assumption marked unsupported"
        : verdict === "partial"
          ? "assumption partly supported"
          : verdict === "supported"
            ? "assumption supported"
            : "verdict unclear";

    const startsWithThought = /^(i think|i thought|thought)\b/i.test(assumption.trim());
    const lead = startsWithThought ? assumption.trim() : `Thought ${lowerFirst(assumption)}`;

    const summary = prediction
      ? `${lead} → predicted ${lowerFirst(prediction)} → ${lowerFirst(realityPhrase)} → ${verdictPhrase}.`
      : `${lead} → ${lowerFirst(realityPhrase)} → ${verdictPhrase}.`;

    items.push({
      entryId: entry.id,
      date,
      assumption,
      prediction,
      confidence,
      reality,
      verdict,
      lesson,
      context: contextSummary(entry.context),
      summary,
    });
  }

  return items.sort((a, b) => b.date.localeCompare(a.date));
}

function lowerFirst(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return trimmed;
  return trimmed[0].toLowerCase() + trimmed.slice(1).replace(/\.$/, "");
}
