"use client";

import type { Entry, PredictionRecord, ReflectionSummary } from "@/lib/types";
import { displayDate } from "./summaryUi";

// CompletionView — the "you're finished" state.
//
// When a reflection ends, the user should feel DONE, not handed another form
// to inspect. This screen distils the loop into five lines — your read,
// another possibility, next move, prediction, check back — and offers exactly
// two actions: Done, or View full evidence for the people who want it.

export default function CompletionView({
  entry,
  summary,
  prediction,
  mode,
  onDone,
  onViewEvidence,
}: {
  entry: Entry;
  summary: ReflectionSummary;
  prediction: PredictionRecord | null;
  mode: "quick" | "full";
  onDone: () => void;
  onViewEvidence: () => void;
}) {
  const trace = summary.trace;
  const assumption = trace.assumptions[0] ?? "";
  const alternative = trace.alternativeInterpretations[0] ?? summary.otherPerspective ?? "";
  const action = trace.intendedAction || summary.suggestedNextSteps[0] || "";
  const predicted = prediction?.statement || trace.predictedOutcome || "";
  const checkBack = prediction?.windowEndsAt ?? trace.followUpAt ?? null;

  return (
    <div
      className="mx-auto flex max-w-xl flex-col gap-5 p-6 animate-fade-in sm:p-8"
      data-testid="reflection-complete"
    >
      <header className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-700">
          {mode === "quick" ? "Quick reflection complete" : "Reflection complete"}
        </p>
        <h1 className="mt-2 text-xl font-semibold tracking-tight">That’s it — you’re done.</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-foreground/80">
          {checkBack
            ? <>Reflect will bring this back as a Reality Check on {displayDate(checkBack)}.</>
            : "Set a check-in later if you want reality to grade this one."}
        </p>
      </header>

      <section aria-label="Your reflection in five lines" className="flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-4">
        <Line label="Your read">
          {assumption || <span className="text-muted">No assumption recorded.</span>}
        </Line>
        <Line label="Another possibility">
          {alternative || <span className="text-muted">None recorded — that’s fine.</span>}
        </Line>
        <Line label="Next move">{action || <span className="text-muted">Nothing planned yet.</span>}</Line>
        <Line label="Prediction">
          {predicted ? (
            <>
              {predicted}
              {typeof prediction?.confidence === "number" && (
                <span className="ml-1.5 text-xs text-muted">({Math.round(prediction.confidence * 100)}% likely)</span>
              )}
            </>
          ) : (
            <span className="text-muted">No prediction — add one if you want this tested.</span>
          )}
        </Line>
        <Line label="Check back">
          {checkBack ? (
            <>
              {displayDate(checkBack)}
              {prediction && (
                <span className="ml-1.5 text-xs text-muted">
                  prediction locked until then — nothing can change it
                </span>
              )}
            </>
          ) : (
            <span className="text-muted">No date set.</span>
          )}
        </Line>
      </section>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onDone}
          className="rounded-xl bg-accent px-6 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-accent-hover"
        >
          Done
        </button>
        <button
          type="button"
          onClick={onViewEvidence}
          className="rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-medium text-muted hover:bg-card-hover"
        >
          View full evidence
        </button>
      </div>

      <p className="text-[11px] leading-relaxed text-muted">
        Stored privately in this browser. Follow-up reminders are the only notification Reflect uses.
      </p>
    </div>
  );
}

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-background px-3.5 py-2.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-accent">{label}</p>
      <p className="mt-0.5 text-sm leading-relaxed">{children}</p>
    </div>
  );
}
