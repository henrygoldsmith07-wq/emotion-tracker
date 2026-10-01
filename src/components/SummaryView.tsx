"use client";

import { useState } from "react";
import type {
  BiasFlag,
  Entry,
  LongitudinalReview,
  PredictionOutcome,
  PredictionRating,
  PredictionRecord,
  ReflectionSummary,
} from "@/lib/types";
import { patternKey, type Correction } from "@/lib/corrections";
import FiveBoxSummary from "./FiveBoxSummary";
import ReasoningDetails from "./ReasoningDetails";
import PredictionCard from "./PredictionCard";
import FollowUpCard from "./FollowUpCard";
import OutcomeReview from "./OutcomeReview";

/**
 * The completed-reflection screen.
 *
 * This used to be one ~800-line component that rendered the five boxes, the
 * bias readings, the evidence links, the other side's perspective, the caution
 * flags, the prediction form, the follow-up scheduler and the outcome review —
 * all at once, all expanded. The information was good; the shape was the bug.
 * A user opening a finished reflection had to scroll past a confidence
 * percentage and three hedge disclaimers before reaching the thing they wrote.
 *
 * Now the order of priority is explicit:
 *   1. the five boxes, always;
 *   2. the prediction, if there is one to test;
 *   3. the check-in scheduler;
 *   4. what actually happened;
 *   5. everything else, behind "Evidence & reasoning".
 *
 * State is deliberately local: the only thing worth remembering across renders
 * is which bias readings the user dismissed this session, and that belongs here
 * rather than in a parent that has to thread it through five children.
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
  onSaveReview,
  onSavePrediction,
  onResolvePrediction,
  onClearReview,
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
  onSaveReview?: (patch: Partial<LongitudinalReview>) => void;
  onSavePrediction?: (patch: Partial<Pick<PredictionRecord, "statement" | "confidence" | "direction" | "contextTag" | "targetOutcome" | "windowEndsAt" | "resolutionRule" | "studyArm">>) => void;
  onResolvePrediction?: (outcome: PredictionOutcome, rating: PredictionRating) => void;
  onClearReview?: () => void;
  onDismissPattern?: (bias: BiasFlag) => void;
}) {
  // Bias dismissals made in THIS session. Persisted ones arrive via
  // `corrections` and are matched by ReasoningDetails on the pattern key, so
  // they are deliberately not merged in here — CorrectionKind has no "bias"
  // member because a dismissed bias reading is stored as a "pattern"
  // correction keyed by patternKey({ kind: "bias", ... }).
  const [sessionDismissals, setSessionDismissals] = useState<string[]>([]);

  function handleDismissBias(bias: BiasFlag) {
    const key = patternKey({ kind: "bias", label: bias.type });
    setSessionDismissals((current) => (current.includes(key) ? current : [...current, key]));
    onDismissPattern?.(bias);
  }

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

      <OutcomeReview
        review={longitudinalReview ?? null}
        createdAt={entry.createdAt}
        onSaveReview={onSaveReview}
        onResolvePrediction={onResolvePrediction}
        onClearReview={onClearReview}
      />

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
