"use client";

import { useState } from "react";
import type { PredictionDirection, PredictionRecord, ReflectionSummary } from "@/lib/types";
import { confidenceLanguage } from "@/lib/confidence";
import { vaguePredictionReason } from "@/lib/validation";
import { assessPrediction } from "@/lib/falsifiability";
import { predictionFeedback } from "@/lib/predictionCalibration";
import { isFuturePredictionWindow, predictionWindowMatured } from "@/lib/predictionPolicy";
import { dateAfterDays } from "@/lib/localDate";
import { PREDICTION_LOCK_COPY } from "@/lib/productContract";
import { DIRECTION_LABELS, displayDate, Disclosure, inputClass, inputClassShort } from "./summaryUi";

/**
 * The commitment card: what was predicted, at what probability, frozen when.
 *
 * The default interaction is three things only —
 *   What do you think will happen?   (prefilled from the reflection)
 *   How likely?                      (probability slider)
 *   When will you know?              (evaluation date)
 * — with the research-grade fields (target outcome, direction, context tag,
 * resolution rule) behind "Advanced options". The underlying prediction record
 * is unchanged: whatever the UI collects still freezes immutably at lock time
 * and is scored exactly as before.
 *
 * Everything probabilistic is still explicit: a confidence slider never
 * silently writes a number the user didn't choose.
 */
export default function PredictionCard({
  summary,
  prediction,
  predictedOutcome,
  allEntries,
  withdrawnCount,
  calibrationFeedbackDisabled,
  onSavePrediction,
}: {
  summary: ReflectionSummary;
  prediction?: PredictionRecord | null;
  predictedOutcome?: string | null;
  allEntries: import("@/lib/types").Entry[];
  withdrawnCount: number;
  calibrationFeedbackDisabled: boolean;
  onSavePrediction?: (patch: Partial<Pick<PredictionRecord, "statement" | "confidence" | "direction" | "contextTag" | "targetOutcome" | "windowEndsAt" | "resolutionRule" | "studyArm">>) => void;
}) {
  // A maturing forecast can no longer be changed or withdrawn.
  const windowMatured = prediction ? predictionWindowMatured(prediction) : false;
  const canChangeMind = Boolean(prediction) && !prediction!.resolvedAt && !windowMatured;
  const [showForm, setShowForm] = useState(false);
  const [draftStatement, setDraftStatement] = useState(prediction?.statement ?? predictedOutcome ?? "");
  const [draftConfidence, setDraftConfidence] = useState<number>(
    prediction?.confidence != null ? Math.round(prediction.confidence * 100) : 60,
  );
  const [draftDirection, setDraftDirection] = useState<PredictionDirection | null>(prediction?.direction ?? null);
  const [draftContextTag, setDraftContextTag] = useState(prediction?.contextTag ?? "");
  const [draftTargetOutcome, setDraftTargetOutcome] = useState(prediction?.targetOutcome ?? "");
  const [draftResolutionRule, setDraftResolutionRule] = useState(prediction?.resolutionRule ?? "");
  const [initialWindow] = useState(() => {
    const candidate = prediction?.windowEndsAt ?? summary.trace.followUpAt;
    if (candidate && /^\d{4}-\d{2}-\d{2}/.test(candidate) && isFuturePredictionWindow(candidate)) {
      return candidate.slice(0, 10);
    }
    return dateAfterDays(3);
  });
  const [draftWindowEndsAt, setDraftWindowEndsAt] = useState(initialWindow);

  if (!predictedOutcome && !prediction) return null;

  const vague = !prediction && vaguePredictionReason(predictedOutcome ?? "");
  // Full falsifiability check (unfalsifiable / self-determined / unbounded),
  // run against whatever will actually be locked — and kept visible AFTER the
  // lock, because the honest disclosure matters most once the commitment is
  // frozen. Pre-lock we surface even advisory notes; post-lock only the
  // structural ones (the ones that actually affect scoring).
  const lockedStatement = prediction?.statement ?? predictedOutcome ?? "";
  const assessment = assessPrediction(lockedStatement);
  const showFalsifiability = prediction
    ? assessment.uninformative
    : assessment.issues.length > 0;
  const targetAssessment = assessPrediction(prediction ? prediction.targetOutcome ?? "" : draftTargetOutcome ?? "");
  const showTargetNote = targetAssessment.uninformative;

  return (
    <section
      aria-label="Your testable prediction"
      className="rounded-xl border-2 border-accent/30 bg-accent/5 px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-accent">
          {prediction?.resolvedAt ? "Prediction — resolved" : "Prediction"}
        </h3>
        {prediction?.outcome && (
          <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted">
            {prediction.outcome.replace("_", " ")}
          </span>
        )}
      </div>

      <p className="mt-1 text-sm font-medium leading-relaxed">{prediction?.statement ?? predictedOutcome}</p>

      {(vague || showFalsifiability) && (
        <div className="mt-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800">
          {vague && <p>Heads-up: {vague}</p>}
          {showFalsifiability && (
            <p className="mt-1 leading-relaxed">
              {assessment.uninformative
                ? "As written this can't be scored — "
                : "Worth tightening — "}
              {assessment.guidance}
            </p>
          )}
        </div>
      )}

      {showTargetNote && (
        <p className="mt-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800">
          The &ldquo;counts as landed&rdquo; line is what your probability is scored against —{" "}
          {targetAssessment.guidance}
        </p>
      )}

      {prediction ? (
        <p className="mt-1 text-xs text-muted">
          {typeof prediction.confidence === "number"
            ? `You predicted this with ${Math.round(prediction.confidence * 100)}% confidence`
            : "No probability was recorded"}
          {prediction.contextTag ? ` · ${prediction.contextTag}` : ""}
          {prediction.windowEndsAt && ` · check back ${displayDate(prediction.windowEndsAt)}`}
        </p>
      ) : (
        typeof summary.overallConfidence === "number" && (
          <p className="mt-0.5 text-xs text-muted">
            Reflect’s reading: {confidenceLanguage(summary.overallConfidence).label.toLowerCase()} (
            {Math.round(summary.overallConfidence * 100)}%) — that is its confidence, not yours. Add your own below.
          </p>
        )
      )}

      {prediction && (
        <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
          Frozen on {displayDate(prediction.createdAt)} — this exact probability is what gets scored.
        </p>
      )}

      {withdrawnCount > 0 && (
        <p className="mt-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px] leading-relaxed text-muted">
          {withdrawnCount} earlier commitment{withdrawnCount === 1 ? "" : "s"} withdrawn before the window closed — kept
          in the entry history, counted as made, never scored.
        </p>
      )}

      {/* Post-resolution feedback — informative, never judgmental. Suppressed for
          enrolled no-feedback study participants (arm B); their outcomes are
          still recorded and scored. */}
      {!calibrationFeedbackDisabled && prediction?.resolvedAt && typeof prediction.confidence === "number" && (
        <ResolvedFeedback allEntries={allEntries} prediction={prediction} />
      )}

      {onSavePrediction && !prediction?.resolvedAt && showForm && (
        <div className="mt-3 rounded-lg border border-border bg-background p-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted">What do you think will happen?</span>
            <textarea
              value={draftStatement}
              onChange={(e) => setDraftStatement(e.target.value)}
              rows={2}
              placeholder="Something specific enough to check later…"
              className={inputClass}
            />
          </label>

          <label className="mt-2 flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted">
              How likely? <span className="tabular-nums text-foreground">{draftConfidence}%</span>
            </span>
            <input
              type="range"
              min={5}
              max={95}
              step={5}
              value={draftConfidence}
              onChange={(e) => setDraftConfidence(Number(e.target.value))}
              className="accent-[var(--accent,#6366f1)]"
              aria-label="How likely? — probability"
              aria-valuetext={`${draftConfidence} percent`}
            />
          </label>

          <label className="mt-2 flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted">When will you know?</span>
            <input
              type="date"
              value={draftWindowEndsAt}
              min={dateAfterDays(1)}
              onChange={(e) => setDraftWindowEndsAt(e.target.value)}
              aria-label="When will you know? — evaluation date"
              className={inputClassShort}
            />
            <span className="text-[11px] text-muted">The forecast cannot be resolved or scored until this date.</span>
          </label>

          <Disclosure
            summary="Advanced options"
            hint="target outcome, direction, context, edge-case rule"
          >
            <div className="flex flex-col gap-2.5">
              {!prediction && (
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted">
                    What would count as it happening? (defaults to your prediction wording)
                  </span>
                  <textarea
                    value={draftTargetOutcome}
                    onChange={(e) => setDraftTargetOutcome(e.target.value)}
                    rows={2}
                    placeholder="e.g. A reply about the deadline arrives by Friday evening."
                    className={inputClass}
                  />
                </label>
              )}
              <fieldset>
                <legend className="text-xs font-medium text-muted">Which way do you expect it to go?</legend>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {(Object.keys(DIRECTION_LABELS) as PredictionDirection[]).map((d) => (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={draftDirection === d}
                      onClick={() => setDraftDirection(draftDirection === d ? null : d)}
                      className={`rounded-full border px-3 py-1 text-xs font-medium ${draftDirection === d ? "border-accent bg-accent/10 text-accent" : "border-border bg-card text-muted hover:bg-card-hover"}`}
                    >
                      {DIRECTION_LABELS[d]}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted">Area of life (optional)</span>
                <input
                  type="text"
                  value={draftContextTag}
                  onChange={(e) => setDraftContextTag(e.target.value)}
                  placeholder="work, family…"
                  maxLength={60}
                  className={inputClassShort}
                />
              </label>
              {!prediction && (
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted">Edge-case rule (optional)</span>
                  <input
                    type="text"
                    value={draftResolutionRule}
                    onChange={(e) => setDraftResolutionRule(e.target.value)}
                    placeholder="A late reply still counts · silence counts as no"
                    maxLength={200}
                    className={inputClassShort}
                  />
                </label>
              )}
            </div>
          </Disclosure>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!draftStatement.trim() || !isFuturePredictionWindow(draftWindowEndsAt)}
              title={
                !draftStatement.trim()
                  ? "Say what you think will happen"
                  : !isFuturePredictionWindow(draftWindowEndsAt)
                    ? "Choose a future evaluation date"
                    : undefined
              }
              onClick={() => {
                onSavePrediction({
                  statement: draftStatement.trim(),
                  confidence: draftConfidence / 100,
                  direction: draftDirection,
                  contextTag: draftContextTag.trim() || null,
                  targetOutcome: draftTargetOutcome.trim() || undefined,
                  resolutionRule: draftResolutionRule.trim() || null,
                  windowEndsAt: draftWindowEndsAt,
                });
                setShowForm(false);
              }}
              className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-onaccent hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {prediction ? "Lock new prediction" : "Lock prediction"}
            </button>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted hover:bg-card-hover"
            >
              Cancel
            </button>
            <span className="self-center text-[11px] text-muted">
              {prediction
                ? "Creates a NEW record — the earlier commitment stays frozen in history (counted, never scored)."
                : PREDICTION_LOCK_COPY}
            </span>
          </div>
        </div>
      )}

      {onSavePrediction && !showForm && (!prediction || canChangeMind) && (
        <button
          type="button"
          onClick={() => setShowForm(true)}
          aria-expanded={showForm}
          className="mt-2 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-onaccent hover:bg-accent-hover"
        >
          {prediction ? "Changed your mind? Lock a new prediction" : "Make it a testable prediction"}
        </button>
      )}
    </section>
  );
}

function ResolvedFeedback({
  allEntries,
  prediction,
}: {
  allEntries: import("@/lib/types").Entry[];
  prediction: PredictionRecord;
}) {
  const confidence = prediction.confidence;
  if (typeof confidence !== "number") return null;
  const feedback = predictionFeedback(allEntries, confidence);
  return (
    <div className="mt-2 rounded-lg border border-accent/20 bg-background px-3 py-2 text-sm">
      <p>
        {feedback.personal}
        {prediction.outcome === "happened"
          ? " It happened."
          : prediction.outcome === "not_happened"
            ? " It did not happen."
            : " It partly happened."}
      </p>
      {feedback.aggregate && <p className="mt-1 text-xs text-muted">{feedback.aggregate}</p>}
    </div>
  );
}
