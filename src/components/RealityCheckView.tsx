"use client";

import { useState } from "react";
import type {
  Entry,
  LongitudinalReview,
  PredictionOutcome,
  PredictionRating,
} from "@/lib/types";
import { canResolvePrediction } from "@/lib/predictionPolicy";
import { dateAfterDays } from "@/lib/localDate";
import { suggestFollowUp } from "@/lib/longitudinal";
import { buildHistoricalNote } from "@/lib/realityCheckComparison";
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
  // Per-falsifier verdicts. The reflection-level verdict below is one answer
  // for the whole reflection; when it carries several falsifiers, recording
  // that single answer used to retire all of them. These keep them individual.
  const [checkVerdicts, setCheckVerdicts] = useState<Record<string, AssumptionVerdict>>(
    () => ({ ...(entry.longitudinalReview?.checkVerdicts ?? {}) }),
  );
  const [submitted, setSubmitted] = useState(false);
  const [nextCheckDate, setNextCheckDate] = useState("");
  // Why the pre-filled date is what it is. suggestFollowUp was implemented and
  // tested but never wired, so this card used to offer an EMPTY date field and
  // ask the user to invent a check-in interval themselves -- the one moment the
  // product knows something they do not (an unsupported reading needs a short
  // re-check; a supported one can wait).
  const [suggestedReason, setSuggestedReason] = useState<string | null>(null);
  // Session timing for friction measurement (how long a Reality Check takes).
  // Local only — never engagement scoring, capped like the entry duration.
  const [openedAt] = useState(() => Date.now());

  // Historical comparison — surfaced only when backed by enough evidence.
  // Three or more prior checked assumptions of the same shape, never a bare
  // echo of a single earlier case.
  const mainAssumption = trace?.assumptions?.[0] ?? entry.title;
  const historicalNote = buildHistoricalNote(allEntries, entry.id, mainAssumption);

  // Falsifiers written when the reflection was made, in the same order. Each
  // can be answered on its own; none of them is required.
  const falsifierRows = (trace?.assumptionChecks ?? [])
    .map((c, i) => ({ index: i, assumption: c.assumption, falsifier: c.falsifier }))
    .filter((r) => r.falsifier?.trim());

  const canSubmit = Boolean(verdict) && (actualOutcome.trim() || actualAction.trim() || remember.trim());

  function submit(): void {
    if (!verdict || !canSubmit) return;
    const rating = predictionCheck ? RATING_FOR_CHECK[predictionCheck] : null;
    const elapsed = Date.now() - openedAt;
    onSaveReview(entry.id, {
      actualOutcome: actualOutcome.trim() || null,
      actualActionTaken: actualAction.trim() || null,
      assumptionVerdict: verdict,
      checkVerdicts: Object.keys(checkVerdicts).length > 0 ? checkVerdicts : null,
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
    // Pre-fill the next check-in with verdict-aware timing rather than leaving
    // the field empty. The suggestion is computed from the review as it was just
    // saved, so an "unsupported" verdict suggests a short re-check and a
    // "supported" one suggests a fortnight -- and a missing action log pulls it
    // sooner either way. The user can change or clear it; nothing is scheduled
    // until they press the button.
    const suggested = suggestFollowUp({
      ...entry,
      longitudinalReview: {
        actualActionTaken: actualAction.trim() || null,
        actualOutcome: actualOutcome.trim() || null,
        assumptionVerdict: verdict,
        calibrationNote: remember.trim() || null,
        reviewedAt: new Date().toISOString(),
        predictionRating: rating,
        checkVerdicts: Object.keys(checkVerdicts).length > 0 ? checkVerdicts : null,
        durationMs: elapsed >= 0 && elapsed <= 2 * 60 * 60 * 1000 ? elapsed : null,
      },
    });
    setSuggestedReason(suggested.reason);
    setNextCheckDate(suggested.followUpAt);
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
          {suggestedReason && (
            <p className="mt-2 text-[11px] leading-relaxed text-muted" data-testid="next-check-reason">
              {suggestedReason}
            </p>
          )}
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
            className="rounded-xl bg-accent px-6 py-2.5 text-sm font-medium text-onaccent hover:bg-accent-hover"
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

        {falsifierRows.length > 0 && (
          <fieldset>
            <legend className="text-sm font-medium">
              And the falsifiers you wrote
              <span className="ml-1 text-xs font-normal text-muted">
                (optional — answer what you actually observed)
              </span>
            </legend>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              Each one was a way to disprove a specific reading. Answering these separately keeps
              the ones you could not check on the list instead of closing them along with the rest.
            </p>
            <ul className="mt-3 flex flex-col gap-3">
              {falsifierRows.map((row) => (
                <li key={row.index} className="rounded-xl border border-border bg-background p-3">
                  <p className="text-[11px] text-muted">
                    To disprove “{row.assumption || mainAssumption}”
                  </p>
                  <p className="mt-0.5 text-sm font-medium leading-snug">{row.falsifier}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {ASSUMPTION_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={checkVerdicts[String(row.index)] === option.value}
                        onClick={() =>
                          setCheckVerdicts((prev) => {
                            const next = { ...prev };
                            if (next[String(row.index)] === option.value) delete next[String(row.index)];
                            else next[String(row.index)] = option.value;
                            return next;
                          })
                        }
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                          checkVerdicts[String(row.index)] === option.value
                            ? "border-accent bg-accent text-onaccent"
                            : "border-border bg-background hover:bg-card-hover"
                        }`}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </fieldset>
        )}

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
          className="rounded-xl bg-accent px-6 py-2.5 text-sm font-medium text-onaccent shadow-sm hover:bg-accent-hover disabled:opacity-40"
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
        Recorded once, on this device. This is the only thing Reflect counts as evidence about your own reasoning.
        It never grades you: a reading that came back {verdictLabel("unsupported").toLowerCase()} is simply one that
        reality has since answered, and the check is what let it be answered.
      </p>
    </div>
  );
}
