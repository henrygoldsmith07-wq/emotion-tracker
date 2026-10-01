"use client";

import type { LongitudinalReview, PredictionOutcome, PredictionRating } from "@/lib/types";
import {
  RATING_LABELS,
  RATING_TO_OUTCOME,
  displayDate,
  inputClass,
  ratingTone,
  verdictLabel,
  verdictTone,
} from "./summaryUi";

/**
 * "What actually happened?" — the write-once outcome record.
 *
 * This is the other half of the loop and the reason the whole product exists.
 * It is deliberately plain: what you did, what really happened, and whether the
 * assumption you made turned out to hold. No scoring language, no judgement
 * framing — the number that comes out of it is computed elsewhere, from data
 * the user entered without being asked to be impressive.
 */
export default function OutcomeReview({
  review,
  createdAt,
  onSaveReview,
  onResolvePrediction,
  onClearReview,
}: {
  review: LongitudinalReview | null | undefined;
  createdAt: string;
  onSaveReview?: (patch: Partial<LongitudinalReview>) => void;
  onResolvePrediction?: (outcome: PredictionOutcome, rating: PredictionRating) => void;
  onClearReview?: () => void;
}) {
  const existing = review ?? null;
  if (!onSaveReview) return null;

  return (
    <section aria-label="Record what actually happened" className="rounded-xl border border-border bg-card px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">What actually happened?</h3>
        {existing?.assumptionVerdict && (
          <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${verdictTone(existing.assumptionVerdict)}`}>
            {verdictLabel(existing.assumptionVerdict)}
          </span>
        )}
      </div>

      <p className="mt-1 text-[11px] leading-relaxed text-muted">
        Recorded {existing?.reviewedAt ? displayDate(existing.reviewedAt) : "not yet"}. This is the only thing
        Reflect will ever count as evidence about your own reasoning.
      </p>

      <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">What did you actually do?</span>
          <textarea
            rows={2}
            value={existing?.actualActionTaken ?? ""}
            placeholder="Did you take the action? Something else?"
            onChange={(e) => onSaveReview({ actualActionTaken: e.target.value || null })}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">What actually happened?</span>
          <textarea
            rows={2}
            value={existing?.actualOutcome ?? ""}
            placeholder="Facts only — what you saw or heard."
            onChange={(e) => onSaveReview({ actualOutcome: e.target.value || null })}
            className={inputClass}
          />
        </label>
      </div>

      <fieldset className="mt-2.5">
        <legend className="text-xs font-medium text-muted">Was the main assumption right?</legend>
        <div className="mt-1.5 flex flex-wrap gap-2">
          {(["supported", "partial", "unsupported", "unclear"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={existing?.assumptionVerdict === v}
              onClick={() => onSaveReview({ assumptionVerdict: existing?.assumptionVerdict === v ? null : v })}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${
                existing?.assumptionVerdict === v ? verdictTone(v) : "border-border bg-background text-muted hover:bg-card-hover"
              }`}
            >
              {verdictLabel(v)}
            </button>
          ))}
        </div>
      </fieldset>

      <label className="mt-2.5 flex flex-col gap-1">
        <span className="text-xs font-medium text-muted">What would you tell yourself next time? (optional)</span>
        <textarea
          rows={2}
          value={existing?.calibrationNote ?? ""}
          placeholder="e.g. I assumed silence meant rejection. It meant the calendar."
          onChange={(e) => onSaveReview({ calibrationNote: e.target.value || null })}
          className={inputClass}
        />
      </label>

      <label className="mt-2.5 flex flex-col gap-1">
        <span className="text-xs font-medium text-muted">What do you predict for next time? (optional)</span>
        <input
          type="text"
          value={existing?.nextTimePrediction ?? ""}
          placeholder="A fresh, testable forecast"
          onChange={(e) => onSaveReview({ nextTimePrediction: e.target.value || null })}
          className={inputClass}
        />
      </label>

      {onResolvePrediction && (
        <fieldset className="mt-3 rounded-lg border border-border bg-background px-3 py-2.5">
          <legend className="px-1 text-xs font-medium text-muted">Did your prediction come true?</legend>
          <p className="text-[11px] text-muted">Recorded once and compared against the probability you froze.</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {(["accurate", "partial", "inaccurate", "not_testable"] as const).map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={existing?.predictionRating === r}
                onClick={() => {
                  if (r === "not_testable") {
                    onSaveReview({ predictionRating: r });
                  } else {
                    onResolvePrediction(RATING_TO_OUTCOME[r], r);
                    onSaveReview({ predictionRating: r });
                  }
                }}
                className={`rounded-full border px-3 py-1 text-xs font-medium ${
                  existing?.predictionRating === r ? ratingTone(r) : "border-border bg-card text-muted hover:bg-card-hover"
                }`}
              >
                {RATING_LABELS[r]}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {existing && onClearReview && (
          <button
            type="button"
            onClick={() => {
              if (window.confirm("Clear this review? The recorded outcome and verdict will be removed.")) {
                onClearReview();
              }
            }}
            className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted hover:bg-card-hover"
          >
            Clear review
          </button>
        )}
      </div>
      <p className="mt-2 text-[11px] text-muted">Reflection from {displayDate(createdAt)}.</p>
    </section>
  );
}
