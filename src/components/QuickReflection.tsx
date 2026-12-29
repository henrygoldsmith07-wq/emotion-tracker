"use client";

import { useRef, useState } from "react";
import type { Entry, Message, ReflectionContext, ReflectionSummary } from "@/lib/types";
import { dateAfterDays } from "@/lib/localDate";
import { isFuturePredictionWindow } from "@/lib/predictionPolicy";
import {
  buildQuickSummary,
  quickAnswerPrefix,
  QUICK_ALTERNATIVE_PROMPT,
  QUICK_QUESTIONS,
  quickPredictionMessages,
  restoreQuickProgress,
  quickResumeStep,
  type QuickQuestionKey,
  type QuickState,
} from "@/lib/quickReflection";
import ContextPicker from "./ContextPicker";

// QuickReflection — the cognitive reset in under a minute.
//
// Three questions one at a time (what happened / what might you be assuming /
// what will you do next), then an OPTIONAL prediction. A collapsible "another
// explanation" lives inside the assumption step for people who want it; it is
// never a required screen. Context chips are optional and one tap each.
// Answers persist as they are typed (see lib/quickReflection) so an unfinished
// Quick reflection resumes after a reload.

export default function QuickReflection({
  entry,
  onAppendMessage,
  onComplete,
  onLockPrediction,
  onSetFollowUp,
  onUpdateContext,
  evidenceNote,
  predictionNote,
}: {
  entry: Entry;
  onAppendMessage: (id: string, message: Message) => void;
  onComplete: (id: string, summary: ReflectionSummary) => void;
  onLockPrediction: (
    id: string,
    patch: { statement: string; confidence: number | null; windowEndsAt: string },
  ) => void;
  onSetFollowUp: (id: string, at: string | null, note: string | null) => void;
  onUpdateContext?: (id: string, context: ReflectionContext) => void;
  /** Adaptive note drawn from past Reality Checks, when evidence exists. */
  evidenceNote?: string | null;
  /** Probability nudge on the prediction step, once forecasts have been
   *  checked and mostly missed. Absent below the evidence floor. */
  predictionNote?: string | null;
}) {
  const restored = restoreQuickProgress(entry.messages);
  const [step, setStep] = useState<number>(() => quickResumeStep(restored));
  const [answers, setAnswers] = useState<Partial<Record<QuickQuestionKey, string>>>(restored.answers);
  const [showAlternative, setShowAlternative] = useState(Boolean(restored.answers.alternative?.trim()));
  const [prediction, setPrediction] = useState(restored.prediction);
  const [probability, setProbability] = useState(restored.probability ?? 60);
  const [probTouched, setProbTouched] = useState(restored.probability != null);
  // A restored check date that has already passed must not kill the
  // prediction: roll it forward to a fresh default instead. The user came
  // back late — that is the product's whole premise, not a reason to drop
  // the forecast they wrote.
  const [checkDate, setCheckDate] = useState(() =>
    restored.checkDate && isFuturePredictionWindow(restored.checkDate)
      ? restored.checkDate
      : dateAfterDays(3),
  );
  const [context, setContext] = useState<ReflectionContext>(entry.context ?? {});
  const persisted = useRef<{ answers: Partial<Record<QuickQuestionKey, string>>; prediction: string }>({
    answers: { ...restored.answers },
    prediction: restored.prediction,
  });

  const inQuestions = step < QUICK_QUESTIONS.length;
  const question = inQuestions ? QUICK_QUESTIONS[step] : null;
  const isAssumptionStep = question?.key === "assumption";

  function persist(key: QuickQuestionKey, value: string): void {
    const trimmed = value.trim();
    if (!trimmed || persisted.current.answers[key] === trimmed) return;
    persisted.current.answers[key] = trimmed;
    onAppendMessage(entry.id, { role: "user", content: `${quickAnswerPrefix(key)}${trimmed}` });
  }

  function persistPrediction(): void {
    const trimmed = prediction.trim();
    if (!trimmed || persisted.current.prediction === trimmed) return;
    persisted.current.prediction = trimmed;
    const state: QuickState = {
      answers,
      prediction: trimmed,
      probability: probTouched ? probability : null,
      checkDate,
    };
    for (const message of quickPredictionMessages(state)) onAppendMessage(entry.id, message);
  }

  function goNext(): void {
    if (question) persist(question.key, answers[question.key] ?? "");
    if (isAssumptionStep && showAlternative) persist("alternative", answers.alternative ?? "");
    setStep((s) => Math.min(s + 1, QUICK_QUESTIONS.length));
  }

  function goBack(): void {
    setStep((s) => Math.max(0, s - 1));
  }

  function finish(skipPrediction: boolean): void {
    if (question) persist(question.key, answers[question.key] ?? "");
    // A prediction is never dropped for a stale date: if the chosen
    // check-in has already passed (resumed late), roll it forward rather
    // than silently discarding the forecast the user wrote.
    const effectiveDate = isFuturePredictionWindow(checkDate) ? checkDate : dateAfterDays(3);
    const state: QuickState = skipPrediction
      ? { answers, prediction: "", probability: null, checkDate: null }
      : {
          answers,
          prediction: prediction.trim(),
          probability: probTouched ? probability : null,
          checkDate: prediction.trim() ? effectiveDate : null,
        };
    if (!skipPrediction) persistPrediction();
    onUpdateContext?.(entry.id, context);
    onComplete(entry.id, buildQuickSummary(entry, state));
    if (state.prediction && state.checkDate) {
      onLockPrediction(entry.id, {
        statement: state.prediction,
        confidence: state.probability != null ? state.probability / 100 : null,
        windowEndsAt: state.checkDate,
      });
      onSetFollowUp(entry.id, state.checkDate, null);
    }
  }

  return (
    <div className="mx-auto flex max-w-lg flex-col gap-5 p-5 animate-fade-in sm:p-8" data-testid="quick-reflection">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Quick</p>
          <p className="mt-1 text-xs text-muted">
            {inQuestions
              ? `Question ${step + 1} of ${QUICK_QUESTIONS.length} · under a minute`
              : "Optional last step"}
          </p>
        </div>
        {/* Progress dots — decorative; the step text above carries the count. */}
        <div aria-hidden="true" className="flex items-center gap-1.5">
          {QUICK_QUESTIONS.map((q, i) => (
            <span
              key={q.key}
              className={`h-1.5 rounded-full transition-all ${i < step ? "w-4 bg-accent" : i === step ? "w-6 bg-accent" : "w-4 bg-border"}`}
            />
          ))}
        </div>
      </header>

      {question ? (
        <section key={question.key} aria-labelledby={`quick-q-${question.key}`} className="animate-fade-in">
          <h1 id={`quick-q-${question.key}`} className="text-2xl font-semibold tracking-tight">
            {question.prompt}
          </h1>
          <p className="mt-1.5 text-sm text-muted">{question.hint}</p>

          {evidenceNote && isAssumptionStep && (
            <p className="mt-3 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-sky-800" data-testid="evidence-note">
              {evidenceNote}
            </p>
          )}

          <textarea
            key={question.key}
            autoFocus
            rows={3}
            aria-label={question.prompt}
            placeholder={question.placeholder}
            defaultValue={answers[question.key] ?? ""}
            onChange={(e) => setAnswers((current) => ({ ...current, [question.key]: e.target.value }))}
            onBlur={(e) => persist(question.key, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) goNext();
            }}
            className="mt-4 w-full resize-none rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
          />

          {isAssumptionStep && (
            <div className="mt-3">
              {showAlternative ? (
                <div>
                  <label htmlFor="quick-alternative" className="text-xs font-medium text-muted">
                    {QUICK_ALTERNATIVE_PROMPT} <span className="font-normal">(optional)</span>
                  </label>
                  <textarea
                    id="quick-alternative"
                    aria-label={QUICK_ALTERNATIVE_PROMPT}
                    rows={2}
                    placeholder="A different reading of the same facts…"
                    defaultValue={answers.alternative ?? ""}
                    onChange={(e) => setAnswers((current) => ({ ...current, alternative: e.target.value }))}
                    onBlur={(e) => persist("alternative", e.target.value)}
                    className="mt-1.5 w-full resize-none rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm leading-relaxed outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowAlternative(true)}
                  className="text-xs font-medium text-accent underline decoration-dotted underline-offset-2 hover:text-accent-hover"
                >
                  + Another explanation (optional)
                </button>
              )}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!(answers[question.key] ?? "").trim()}
              onClick={goNext}
              className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-onaccent shadow-sm hover:bg-accent-hover disabled:opacity-40"
            >
              Next →
            </button>
            {step > 0 && (
              <button
                type="button"
                onClick={goBack}
                className="rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-medium text-muted hover:bg-card-hover"
              >
                ← Back
              </button>
            )}
            <span className="text-[11px] text-muted">Ctrl/⌘ + Enter also works</span>
          </div>
        </section>
      ) : (
        <section aria-labelledby="quick-prediction" className="animate-fade-in">
          <h1 id="quick-prediction" className="text-2xl font-semibold tracking-tight">
            What do you think will happen?
          </h1>
          <p className="mt-1.5 text-sm text-muted">
            Optional — but a prediction you can be wrong about is where the learning comes from.
          </p>

          <textarea
            rows={3}
            aria-label="What do you think will happen?"
            placeholder="Something specific enough to check later…"
            value={prediction}
            onChange={(e) => setPrediction(e.target.value)}
            onBlur={persistPrediction}
            className="mt-4 w-full resize-none rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
          />

          {predictionNote && (
            <p className="mt-3 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-sky-800" data-testid="prediction-note">
              {predictionNote}
            </p>
          )}

          {prediction.trim() && (
            <div className="mt-4 flex flex-col gap-4 rounded-2xl border border-border bg-card p-4">
              <label className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">
                  How likely? <span className="tabular-nums text-accent">{probTouched ? probability : 60}%</span>
                </span>
                <input
                  type="range"
                  min={5}
                  max={95}
                  step={5}
                  value={probTouched ? probability : 60}
                  onChange={(e) => {
                    setProbTouched(true);
                    setProbability(Number(e.target.value));
                  }}
                  aria-label="How likely? — probability"
                  aria-valuetext={`${probTouched ? probability : 60} percent`}
                  className="accent-[var(--accent,#6366f1)]"
                />
                {!probTouched && (
                  <span className="text-[11px] text-muted">
                    Slide only if you want your own number recorded — nothing is stored until you do.
                  </span>
                )}
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">When will you know?</span>
                <input
                  type="date"
                  aria-label="When will you know?"
                  value={checkDate}
                  min={dateAfterDays(1)}
                  onChange={(e) => setCheckDate(e.target.value)}
                  className="w-fit rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                />
                <span className="text-[11px] text-muted">
                  You’ll compare this with reality later, so Reflect keeps the original prediction unchanged.
                </span>
              </label>
            </div>
          )}

          <div className="mt-5">
            <ContextPicker context={context} onChange={setContext} compact />
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => finish(false)}
              className="rounded-xl bg-accent px-6 py-2.5 text-sm font-medium text-onaccent shadow-sm hover:bg-accent-hover"
            >
              {prediction.trim() ? "Finish & lock prediction ✓" : "Finish ✓"}
            </button>
            <button
              type="button"
              onClick={() => finish(true)}
              className="rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-medium text-muted hover:bg-card-hover"
            >
              Skip prediction
            </button>
            <button type="button" onClick={goBack} className="text-xs font-medium text-muted hover:text-foreground">
              ← Back
            </button>
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-muted">
            Emotion, evidence, calibration and the deeper analysis are all optional — the Full reflection
            has them when you want to slow down.
          </p>
        </section>
      )}
    </div>
  );
}
