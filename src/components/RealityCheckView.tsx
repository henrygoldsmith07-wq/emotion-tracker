"use client";

import { useState } from "react";
import type {
  Entry,
  LongitudinalReview,
  PredictionOutcome,
  PredictionRating,
} from "@/lib/types";
import { canResolvePrediction } from "@/lib/predictionPolicy";
import { dateAfterDays } from "@/lib/followUp";
import { displayDate, verdictLabel } from "./summaryUi";

// RealityCheckView — the dedicated check-in experience.
//
// Reviewing an old reflection must NOT feel like reopening the session. When a
// check-in comes due, this screen shows a compact "Then" panel (what you
// thought back then) and asks exactly what reality said: what happened, what
// you did, whether the assumption held, and whether the prediction landed.
// One final short question — what to remember next time — then Done.
//
// Everything writes through the same write-once records the rest of the app
// scores (LongitudinalReview, PredictionRecord resolution). Nothing here can
// edit the frozen prediction.

type AssumptionVerdict = NonNullable<LongitudinalReview["assumptionVerdict"]>;
type PredictionCheck = "happened" | "partial" | "not_happened" | "impossible";

const ASSUMPTION_OPTIONS: { value: AssumptionVerdict; label: string; hint: string }[] = [
  { value: "supported", label: "Supported", hint: "what happened matched your reading" },
  { value: "partial", label: "Partly supported", hint: "some of it held, some did not" },
  { value: "unsupported", label: "Unsupported", hint: "reality contradicted the reading" },
  { value: "unclear", label: "Unclear", hint: "not enough to say either way" },
];

const PREDICTION_OPTIONS: { value: PredictionCheck; label: string }[] = [
  { value: "happened", label: "Happened" },
  { value: "partial", label: "Partly happened" },
  { value: "not_happened", label: "Didn't happen" },
  { value: "impossible", label: "Impossible to judge" },
];

const RATING_FOR_CHECK: Record<PredictionCheck, PredictionRating | null> = {
  happened: "accurate",
  partial: "partial",
  not_happened: "inaccurate",
  impossible: "not_testable",
};

const OUTCOME_FOR_CHECK: Record<Exclude<PredictionCheck, "impossible">, PredictionOutcome> = {
  happened: "happened",
  partial: "partial",
  not_happened: "not_happened",
};

/** Historical comparison for the result screen: only when three or more prior
 *  checked assumptions of the same shape exist. Returns null otherwise —
 *  one similar case is an anecdote, not a comparison worth showing. */
export function buildHistoricalNote(
  entries: readonly Entry[],
  currentId: string,
  mainAssumption: string,
): string | null {
  const words = new Set(mainAssumption.toLowerCase().split(/\W+/).filter((w) => w.length > 3));
  if (words.size === 0) return null;

  const similar = entries.filter((e) => {
    if (e.id === currentId) return false;
    const verdict = e.longitudinalReview?.assumptionVerdict;
    if (!verdict) return false;
    const own = (e.summary?.trace.assumptions[0] ?? "").toLowerCase().split(/\W+/);
    return own.filter((w) => words.has(w)).length >= 2;
  });
  if (similar.length < 3) return null;

  const contradicted = similar.filter((e) =>
    ["unsupported", "partial"].includes(e.longitudinalReview!.assumptionVerdict!),
  ).length;
  return contradicted > similar.length / 2
    ? `Across ${similar.length} earlier check-ins shaped like this one, reality contradicted the read ${contradicted} times.`
    : `Across ${similar.length} earlier check-ins shaped like this one, this read has held up most of the time.`;
}

export default function RealityCheckView({
  entry,
  onSaveReview,
  onResolvePrediction,
  onSetFollowUp,
  onDone,
  onOpenReflection,
  allEntries = [],
}: {
  entry: Entry;
  onSaveReview: (id: string, patch: Partial<LongitudinalReview>) => void;
  onResolvePrediction: (id: string, outcome: PredictionOutcome, notes?: string | null) => void;
  onSetFollowUp: (id: string, at: string | null, note: string | null) => void;
  onDone: () => void;
  onOpenReflection: (id: string) => void;
  /** All entries — powers the historical comparison, evidence-gated. */
  allEntries?: Entry[];
}) {
  const trace = entry.summary?.trace;
  const prediction = entry.prediction ?? null;
  // The prediction is scoreable only after its own window — never before.
  const predictionMatured = prediction ? canResolvePrediction(prediction) : false;

  const [actualOutcome, setActualOutcome] = useState(entry.longitudinalReview?.actualOutcome ?? "");
  const [actualAction, setActualAction] = useState(entry.longitudinalReview?.actualActionTaken ?? "");
  const [verdict, setVerdict] = useState<AssumptionVerdict | null>(entry.longitudinalReview?.assumptionVerdict ?? null);
  const [predictionCheck, setPredictionCheck] = useState<PredictionCheck | null>(
    () => {
      const rating = entry.longitudinalReview?.predictionRating ?? null;
      if (rating === "accurate") return "happened";
      if (rating === "partial") return "partial";
      if (rating === "inaccurate") return "not_happened";
      if (rating === "not_testable") return "impossible";
      return null;
    },
  );
  const [remember, setRemember] = useState(entry.longitudinalReview?.calibrationNote ?? "");
  const [submitted, setSubmitted] = useState(false);
  const [nextCheckDate, setNextCheckDate] = useState("");
  // Session timing for friction measurement (how long a Reality Check takes).
  // Local only — never engagement scoring, capped like the entry duration.
  const [openedAt] = useState(() => Date.now());

  // Historical comparison — surfaced only when backed by enough evidence.
  // Three or more prior checked assumptions of the same shape, never a bare
  // echo of a single earlier case.
  const mainAssumption = trace?.assumptions?.[0] ?? entry.title;
  const historicalNote = buildHistoricalNote(allEntries, entry.id, mainAssumption);

  const canSubmit = Boolean(verdict) && (actualOutcome.trim() || actualAction.trim() || remember.trim());

  function submit(): void {
    if (!verdict || !canSubmit) return;
    const rating = predictionCheck ? RATING_FOR_CHECK[predictionCheck] : null;
    const elapsed = Date.now() - openedAt;
    onSaveReview(entry.id, {
      actualOutcome: actualOutcome.trim() || null,
      actualActionTaken: actualAction.trim() || null,
      assumptionVerdict: verdict,
      calibrationNote: remember.trim() || null,
      predictionRating: rating,
      // Friction measurement only: sessions longer than two hours are dropped
      // rather than counted (left open ≠ slow to complete), same rule as the
      // reflection duration.
      durationMs: elapsed >= 0 && elapsed <= 2 * 60 * 60 * 1000 ? elapsed : null,
    });
    // Resolve the frozen forecast exactly once — write-once, and only inside
    // its own evaluation window (guarded upstream and again here).
    if (prediction && predictionCheck && predictionCheck !== "impossible" && predictionMatured) {
      onResolvePrediction(entry.id, OUTCOME_FOR_CHECK[predictionCheck], remember.trim() || null);
    }
    setSubmitted(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function scheduleNext(): void {
    onSetFollowUp(entry.id, nextCheckDate || null, null);
    onDone();
  }

  if (submitted) {
    return (
      <div
        className="mx-auto flex max-w-xl flex-col gap-5 p-6 animate-fade-in sm:p-8"
        data-testid="reality-check-done"
      >
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-700">Recorded</p>
          <h1 className="mt-2 text-xl font-semibold tracking-tight">
            {verdict === "unsupported"
              ? "Your read didn’t hold — that’s the useful one."
              : verdict === "partial"
                ? "Partly right, partly not — both halves count."
                : verdict === "supported"
                  ? "Your read held up this time."
                  : "Recorded as unclear — an honest answer."}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-foreground/80">
            {remember.trim()
              ? <>What you’ll remember: “{remember.trim()}”</>
              : "Your Reality Check is saved. The learning comes from these accumulating over time."}
          </p>
          {prediction && predictionCheck && predictionCheck !== "impossible" && (
            <p className="mt-2 text-xs text-muted">
              Prediction marked “{PREDICTION_OPTIONS.find((o) => o.value === predictionCheck)?.label.toLowerCase()}”
              {typeof prediction.confidence === "number" && ` — scored against the ${Math.round(prediction.confidence * 100)}% you gave it`}.
            </p>
          )}
          {historicalNote && (
            <p className="mt-2 text-xs leading-relaxed text-foreground/70" data-testid="reality-check-history">
              {historicalNote}
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-border bg-card p-4">
          <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Want to check again later?</h2>
          <p className="mt-1 text-xs text-muted">
            Follow-up reminders are the only notification Reflect uses.
          </p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Date (optional)</span>
              <input
                type="date"
                aria-label="Next check-in date"
                value={nextCheckDate}
                min={dateAfterDays(1)}
                onChange={(e) => setNextCheckDate(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
              />
            </label>
            <button
              type="button"
              onClick={scheduleNext}
              className="rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium hover:bg-card-hover"
            >
              {nextCheckDate ? "Schedule & finish" : "Skip"}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onDone}
            className="rounded-xl bg-accent px-6 py-2.5 text-sm font-medium text-white hover:bg-accent-hover"
          >
            Done
          </button>
          <button
            type="button"
            onClick={() => onOpenReflection(entry.id)}
            className="rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-medium hover:bg-card-hover"
          >
            Open the full reflection
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="mx-auto flex max-w-xl flex-col gap-5 p-6 animate-fade-in sm:p-8"
      data-testid="reality-check"
    >
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-700">Reality check</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">What actually happened?</h1>
        <p className="mt-1.5 text-sm text-muted">
          A quick compare of what you thought then with what reality says now. Usually under a minute.
        </p>
      </header>

      {/* ── Then ─────────────────────────────────────────────────────── */}
      <section aria-labelledby="rc-then" className="rounded-2xl border border-border bg-card p-4">
        <h2 id="rc-then" className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
          Then · {displayDate(entry.createdAt)}
        </h2>
        <dl className="mt-3 flex flex-col gap-2.5 text-sm">
          <div>
            <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">What happened</dt>
            <dd className="mt-0.5 leading-relaxed">{trace?.event || entry.title}</dd>
          </div>
          <div>
            <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">Main assumption</dt>
            <dd className="mt-0.5 italic leading-relaxed">“{mainAssumption}”</dd>
          </div>
          {(prediction?.statement || trace?.predictedOutcome) && (
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">Prediction</dt>
              <dd className="mt-0.5 leading-relaxed">
                {prediction?.statement || trace?.predictedOutcome}
                {typeof prediction?.confidence === "number" && (
                  <span className="ml-1.5 text-xs text-muted">({Math.round(prediction.confidence * 100)}% confident)</span>
                )}
              </dd>
            </div>
          )}
          {trace?.intendedAction && (
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">Intended action</dt>
              <dd className="mt-0.5 leading-relaxed">{trace.intendedAction}</dd>
            </div>
          )}
        </dl>
      </section>

      {/* ── Now ──────────────────────────────────────────────────────── */}
      <section aria-labelledby="rc-now" className="flex flex-col gap-4 rounded-2xl border-2 border-emerald-500/30 bg-emerald-500/5 p-4">
        <h2 id="rc-now" className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-700">Now</h2>

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">What actually happened?</span>
          <textarea
            rows={2}
            aria-label="What actually happened?"
            value={actualOutcome}
            onChange={(e) => setActualOutcome(e.target.value)}
            placeholder="Facts only — what you saw or heard."
            className="resize-none rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">What did you actually do?</span>
          <textarea
            rows={2}
            aria-label="What did you actually do?"
            value={actualAction}
            onChange={(e) => setActualAction(e.target.value)}
            placeholder="The action you planned — or whatever you did instead."
            className="resize-none rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
          />
        </label>

        <fieldset>
          <legend className="text-sm font-medium">Was the main assumption…</legend>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {ASSUMPTION_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={verdict === option.value}
                onClick={() => setVerdict(option.value)}
                className={`rounded-xl border px-3 py-2.5 text-left text-sm font-medium transition-colors ${
                  verdict === option.value
                    ? "border-emerald-600 bg-emerald-600 text-white"
                    : "border-border bg-background hover:bg-card-hover"
                }`}
              >
                <span className="block">{option.label}</span>
                <span className={`mt-0.5 block text-[11px] font-normal ${verdict === option.value ? "text-emerald-50" : "text-muted"}`}>
                  {option.hint}
                </span>
              </button>
            ))}
          </div>
        </fieldset>

        {(prediction?.statement || trace?.predictedOutcome) && (
          <fieldset>
            <legend className="text-sm font-medium">
              Did the prediction…{!predictionMatured && prediction && (
                <span className="ml-1 text-xs font-normal text-muted">
                  (opens for scoring on {displayDate(prediction.windowEndsAt)})
                </span>
              )}
            </legend>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {PREDICTION_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={predictionCheck === option.value}
                  disabled={Boolean(prediction) && !predictionMatured && option.value !== "impossible"}
                  onClick={() => setPredictionCheck(option.value)}
                  className={`rounded-xl border px-3 py-2 text-sm font-medium transition-colors disabled:opacity-40 ${
                    predictionCheck === option.value
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-border bg-background hover:bg-card-hover"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {prediction && !predictionMatured && (
              <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                Predictions are only scored after their evaluation date — recording early would spoil the measurement.
              </p>
            )}
          </fieldset>
        )}

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">What would you want to remember next time?</span>
          <textarea
            rows={2}
            aria-label="What would you want to remember next time?"
            value={remember}
            onChange={(e) => setRemember(e.target.value)}
            placeholder="One line is enough."
            className="resize-none rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
          />
        </label>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!canSubmit}
          onClick={submit}
          className="rounded-xl bg-accent px-6 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-accent-hover disabled:opacity-40"
        >
          Record what happened
        </button>
        <button
          type="button"
          onClick={onDone}
          className="rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-medium text-muted hover:bg-card-hover"
        >
          Not now
        </button>
        {!canSubmit && (
          <span className="text-xs text-muted">
            Pick an answer for the assumption and add one line about what happened.
          </span>
        )}
      </div>

      <p className="text-[11px] leading-relaxed text-muted">
        Recorded once, on this device. This is the only thing Reflect counts as evidence about your own reasoning —
        it never grades you, and {verdictLabel("unsupported").toLowerCase()} is the outcome you learn the most from.
      </p>
    </div>
  );
}
