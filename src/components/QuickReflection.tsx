"use client";

import { useRef, useState } from "react";
import type { Entry, Message, ReflectionSummary } from "@/lib/types";
import { dateAfterDays } from "@/lib/followUp";
import { isFuturePredictionWindow } from "@/lib/predictionPolicy";
import {
  buildQuickSummary,
  quickAnswerPrefix,
  QUICK_QUESTIONS,
  quickPredictionMessages,
  restoreQuickProgress,
  type QuickQuestionKey,
  type QuickState,
} from "@/lib/quickReflection";

// QuickReflection — the 60–90 second cognitive reset.
//
// Four questions, one at a time, then an OPTIONAL prediction step (what
// happens next, how likely, when to check). Emotion, desired outcome,
// prediction wording and the research fields stay out of the flow entirely.
// Answers persist as they are typed into entry.messages (see lib/
// quickReflection) so an unfinished Quick reflection resumes after a reload.

export default function QuickReflection({
  entry,
  onAppendMessage,
  onComplete,
  onLockPrediction,
  onSetFollowUp,
}: {
  entry: Entry;
  onAppendMessage: (id: string, message: Message) => void;
  onComplete: (id: string, summary: ReflectionSummary) => void;
  onLockPrediction: (
    id: string,
    patch: { statement: string; confidence: number | null; windowEndsAt: string },
  ) => void;
  onSetFollowUp: (id: string, at: string | null, note: string | null) => void;
}) {
  const restored = restoreQuickProgress(entry.messages);
  const [step, setStep] = useState<number>(() => quickResumeFrom(restored));
  const [answers, setAnswers] = useState<Partial<Record<QuickQuestionKey, string>>>(restored.answers);
  const [prediction, setPrediction] = useState(restored.prediction);
  const [probability, setProbability] = useState(restored.probability ?? 60);
  const [probTouched, setProbTouched] = useState(restored.probability != null);
  const [checkDate, setCheckDate] = useState(restored.checkDate ?? dateAfterDays(3));
  const persisted = useRef<{ answers: Partial<Record<QuickQuestionKey, string>>; prediction: string }>({
    answers: { ...restored.answers },
    prediction: restored.prediction,
  });

  const inQuestions = step < QUICK_QUESTIONS.length;
  const question = inQuestions ? QUICK_QUESTIONS[step] : null;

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
    setStep((s) => Math.min(s + 1, QUICK_QUESTIONS.length));
  }

  function goBack(): void {
    setStep((s) => Math.max(0, s - 1));
  }

  function finish(skipPrediction: boolean): void {
    if (question) persist(question.key, answers[question.key] ?? "");
    const state: QuickState = skipPrediction
      ? { answers, prediction: "", probability: null, checkDate: null }
      : {
          answers,
          prediction: prediction.trim(),
          probability: probTouched ? probability : null,
          checkDate: prediction.trim() && isFuturePredictionWindow(checkDate) ? checkDate : null,
        };
    if (!skipPrediction) persistPrediction();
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
    <div className="mx-auto flex max-w-xl flex-col gap-5 p-6 animate-fade-in sm:p-8" data-testid="quick-reflection">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Quick reflection</p>
          <p className="mt-1 text-xs text-muted">
            {inQuestions
              ? `Question ${step + 1} of ${QUICK_QUESTIONS.length} · about a minute`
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
          <textarea
            key={question.key}
            autoFocus
            rows={4}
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
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!(answers[question.key] ?? "").trim()}
              onClick={goNext}
              className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-accent-hover disabled:opacity-40"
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
            What do you think will happen next?
          </h1>
          <p className="mt-1.5 text-sm text-muted">
            Optional — but a prediction you can be wrong about is where the learning comes from.
          </p>

          <textarea
            rows={3}
            aria-label="What do you think will happen next?"
            placeholder="Something specific enough to check later…"
            value={prediction}
            onChange={(e) => setPrediction(e.target.value)}
            onBlur={persistPrediction}
            className="mt-4 w-full resize-none rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
          />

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
                  Reflect will bring this back as a Reality Check on that date.
                </span>
              </label>
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => finish(false)}
              className="rounded-xl bg-accent px-6 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-accent-hover"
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
            Everything else — emotion labels, desired outcomes, research fields — is optional and stays out of your way
            here. The Full reflection has the deeper process when you want it.
          </p>
        </section>
      )}
    </div>
  );
}

function quickResumeFrom(state: QuickState): number {
  const firstUnanswered = QUICK_QUESTIONS.findIndex((q) => !(state.answers[q.key] ?? "").trim());
  return firstUnanswered === -1 ? QUICK_QUESTIONS.length : firstUnanswered;
}
