"use client";

import { useState } from "react";
import type {
  BiasFlag,
  Entry,
  LongitudinalReview,
  PredictionRecord,
  ReflectionSummary,
} from "@/lib/types";
import { patternKey, type Correction } from "@/lib/corrections";
import FiveBoxSummary from "./FiveBoxSummary";
import ReasoningDetails from "./ReasoningDetails";
import PredictionCard from "./PredictionCard";
import FollowUpCard from "./FollowUpCard";
import { displayDate, verdictLabel, verdictTone } from "./summaryUi";

/**
 * The completed-reflection screen.
 *
 * The information hierarchy is explicit:
 *   1. the five boxes, always;
 *   2. the prediction, if there is one to test;
 *   3. the check-in scheduler;
 *   4. what reality said — read-only, with a button into the Reality Check
 *      experience instead of an inline form;
 *   5. everything else, behind "Evidence & reasoning".
 *
 * Recording an outcome is the Reality Check's job (a focused, under-a-minute
 * flow). Duplicating that form here is what made finished reflections feel
 * like dashboards, so this screen only ever shows what was recorded.
 */
export default function SummaryView({
  summary,
  longitudinalReview,
  prediction = null,
  corrections = [],
  allEntries = [],
  withdrawnCount = 0,
  calibrationFeedbackDisabled = false,
  entry,
  onFollowUp,
  onSavePrediction,
  onOpenRealityCheck,
  onDismissPattern,
}: {
  summary: ReflectionSummary;
  longitudinalReview?: LongitudinalReview | null;
  prediction?: PredictionRecord | null;
  /** Persisted dismissals — hidden patterns must survive remounts. */
  corrections?: Correction[];
  /** All entries — powers aggregate band feedback after resolution. */
  allEntries?: Entry[];
  /** Superseded commitments kept in this entry's history — shown, never scored. */
  withdrawnCount?: number;
  calibrationFeedbackDisabled?: boolean;
  /** The entry being viewed; ReasoningDetails reads it for evidence links. */
  entry: Entry;
  onFollowUp?: (at: string | null, note: string | null) => void;
  onSavePrediction?: (patch: Partial<Pick<PredictionRecord, "statement" | "confidence" | "direction" | "contextTag" | "targetOutcome" | "windowEndsAt" | "resolutionRule" | "studyArm">>) => void;
  /** Opens the dedicated Reality Check flow for this entry. */
  onOpenRealityCheck?: () => void;
  onDismissPattern?: (bias: BiasFlag) => void;
}) {
  // Bias dismissals made in THIS session. Persisted ones arrive via
  // `corrections` and are matched by ReasoningDetails on the pattern key.
  const [sessionDismissals, setSessionDismissals] = useState<string[]>([]);

  function handleDismissBias(bias: BiasFlag) {
    const key = patternKey({ kind: "bias", label: bias.type });
    setSessionDismissals((current) => (current.includes(key) ? current : [...current, key]));
    onDismissPattern?.(bias);
  }

  const review = longitudinalReview ?? null;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <FiveBoxSummary
        trace={summary.trace}
        prediction={prediction}
        predictedOutcome={summary.trace.predictedOutcome}
      />

      <PredictionCard
        summary={summary}
        prediction={prediction}
        predictedOutcome={summary.trace.predictedOutcome}
        allEntries={allEntries}
        withdrawnCount={withdrawnCount}
        calibrationFeedbackDisabled={calibrationFeedbackDisabled}
        onSavePrediction={onSavePrediction}
      />

      <FollowUpCard trace={summary.trace} onFollowUp={onFollowUp} />

      {/* What reality said — read-only. Recording happens in Reality Check. */}
      <section aria-label="What actually happened" className="rounded-xl border border-border bg-card px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            What actually happened?
          </h3>
          {review?.assumptionVerdict && (
            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${verdictTone(review.assumptionVerdict)}`}>
              {verdictLabel(review.assumptionVerdict)}
            </span>
          )}
        </div>

        {review?.assumptionVerdict ? (
          <div className="mt-2 flex flex-col gap-1.5 text-sm leading-relaxed">
            {review.actualOutcome && <p>{review.actualOutcome}</p>}
            {review.actualActionTaken && (
              <p className="text-muted"><span className="text-xs font-medium">Did:</span> {review.actualActionTaken}</p>
            )}
            {review.calibrationNote && (
              <p className="text-muted"><span className="text-xs font-medium">Remember:</span> {review.calibrationNote}</p>
            )}
            <p className="text-[11px] text-muted">
              Checked {review.reviewedAt ? displayDate(review.reviewedAt) : "—"} · recorded once
            </p>
          </div>
        ) : (
          <p className="mt-1.5 text-sm leading-relaxed text-muted">
            Not checked yet. When the date comes, the Reality Check walks you through it in under a minute.
          </p>
        )}

        {onOpenRealityCheck && (
          <button
            type="button"
            onClick={onOpenRealityCheck}
            className="mt-2.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold hover:bg-card-hover"
          >
            {review?.assumptionVerdict ? "Check in again →" : "Check what happened →"}
          </button>
        )}
      </section>

      <ReasoningDetails
        summary={summary}
        entry={entry}
        corrections={corrections}
        dismissedBiasKeys={sessionDismissals}
        onDismissPattern={handleDismissBias}
      />
    </div>
  );
}
