"use client";

import { useState } from "react";
import type {
  BiasFlag,
  Entry,
  LongitudinalReview,
  Message,
  PredictionOutcome,
  PredictionRecord,
  ReflectionSummary,
} from "@/lib/types";
import type { Correction } from "@/lib/corrections";
import { dateAfterDays } from "@/lib/followUp";
import SummaryView from "./SummaryView";

// LocalReflection — completely AI-free guided reflection.
// The initial situation is already captured before this component mounts, so
// the local flow starts with the first NEW question instead of asking the user
// to type "what happened?" twice. Each answered prompt is persisted as a
// message, which also lets us reconstruct progress after navigation/reload.

const STEPS: { key: string; prompt: string; hint: string; multiline?: boolean; kind: "text" | "lines" }[] = [
  { key: "observations", prompt: "What can you verify actually happened?", hint: "One verifiable fact per line — what was said or done.", multiline: true, kind: "lines" },
  { key: "assumptions", prompt: "What are you assuming?", hint: "The inferences you're treating as fact. One per line — it's fine to write 'none'.", multiline: true, kind: "lines" },
  { key: "namedEmotion", prompt: "What emotion best describes your reaction?", hint: "e.g. hurt, anxiety, anger, relief.", kind: "text" },
  { key: "alternatives", prompt: "What's another plausible explanation?", hint: "A different reading of the same facts. One per line.", multiline: true, kind: "lines" },
  { key: "intendedOutcome", prompt: "What outcome do you want?", hint: "What you actually want to happen.", kind: "text" },
  { key: "intendedAction", prompt: "What action would help?", hint: "The single next step.", kind: "text" },
  { key: "predictedOutcome", prompt: "What do you predict will happen?", hint: "This becomes the check-in anchor.", kind: "text" },
];

function restoreProgress(entry: Entry): { answers: Record<string, string>; step: number } {
  const answers: Record<string, string> = {};
  const recorded = new Set<string>();

  for (const message of entry.messages) {
    if (message.role !== "user") continue;
    for (const item of STEPS) {
      const prefix = `${item.prompt}\n`;
      if (!message.content.startsWith(prefix)) continue;
      answers[item.key] = message.content.slice(prefix.length).trim();
      recorded.add(item.key);
      break;
    }
  }

  const firstMissing = STEPS.findIndex((item) => !recorded.has(item.key));
  return {
    answers,
    step: firstMissing === -1 ? STEPS.length - 1 : firstMissing,
  };
}

export default function LocalReflection({
  entry,
  entries = [],
  corrections = [],
  onAppendMessage,
  onComplete,
  onUpdateFollowUp,
  onSaveReview,
  onSavePrediction,
  onResolvePrediction,
  calibrationFeedbackDisabled = false,
  onClearReview,
  onDismissPattern,
}: {
  entry: Entry;
  entries?: Entry[];
  corrections?: Correction[];
  onAppendMessage: (id: string, message: Message) => void;
  onComplete: (id: string, summary: ReflectionSummary, generation?: import("@/lib/types").GenerationMetadata) => void;
  onUpdateFollowUp?: (id: string, at: string | null, note: string | null) => void;
  onSaveReview?: (id: string, patch: Partial<LongitudinalReview>) => void;
  onSavePrediction?: (id: string, patch: Partial<Pick<PredictionRecord, "statement" | "confidence" | "direction" | "contextTag" | "targetOutcome" | "windowEndsAt" | "resolutionRule" | "studyArm">>) => void;
  onResolvePrediction?: (id: string, outcome: PredictionOutcome, notes?: string | null) => void;
  calibrationFeedbackDisabled?: boolean;
  onClearReview?: (id: string) => void;
  onDismissPattern?: (bias: BiasFlag) => void;
}) {
  const restored = restoreProgress(entry);
  const [step, setStep] = useState(restored.step);
  const [answers, setAnswers] = useState<Record<string, string>>(restored.answers);
  const [followUpAt, setFollowUpAt] = useState(entry.summary?.trace.followUpAt ?? dateAfterDays(5));

  if (entry.status === "complete" && entry.summary) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto flex max-w-2xl flex-col gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-accent">Hand-written reflection</p>
              <p className="mt-1 text-xs text-muted">Reflection complete · prediction ready for follow-up</p>
            </div>
            <div className="rounded-2xl border border-border bg-card p-6 shadow-sm animate-fade-in">
              <SummaryView
                summary={entry.summary}
                longitudinalReview={entry.longitudinalReview ?? null}
                prediction={entry.prediction ?? null}
                corrections={corrections}
                allEntries={entries}
                withdrawnCount={entry.predictionHistory?.length ?? 0}
                calibrationFeedbackDisabled={calibrationFeedbackDisabled}
                onFollowUp={onUpdateFollowUp ? (at, note) => onUpdateFollowUp(entry.id, at, note) : undefined}
                onSaveReview={onSaveReview ? (patch) => onSaveReview(entry.id, patch) : undefined}
                onSavePrediction={onSavePrediction ? (patch) => onSavePrediction(entry.id, patch) : undefined}
                onResolvePrediction={onResolvePrediction ? (outcome, notes) => onResolvePrediction(entry.id, outcome, notes) : undefined}
                onClearReview={onClearReview ? () => onClearReview(entry.id) : undefined}
                onDismissPattern={onDismissPattern}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const current = STEPS[step];
  const value = answers[current.key] ?? "";
  const canAdvance = value.trim().length > 0;
  const eventText = entry.messages[0]?.role === "user" ? entry.messages[0].content.trim() : entry.title;

  function record(advance: boolean): void {
    onAppendMessage(entry.id, { role: "user", content: `${current.prompt}\n${value.trim()}` });
    if (advance) setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  function complete(): void {
    const now = new Date().toISOString();
    const lines = (k: string) => (answers[k] ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
    const assumptions = lines("assumptions").filter((a) => !/^none$/i.test(a));
    const observations = lines("observations");
    const checks = assumptions.map((a) => ({
      assumption: a,
      falsifier: `Review at the follow-up date — if ${observations[0] ?? "the observable facts"} read differently than expected, this reading weakens.`,
    }));

    const summary: ReflectionSummary = {
      trace: {
        event: eventText,
        observations,
        assumptions,
        namedEmotion: (answers.namedEmotion ?? "").trim(),
        alternativeInterpretations: lines("alternatives"),
        intendedOutcome: answers.intendedOutcome ?? "",
        intendedAction: answers.intendedAction ?? "",
        predictedOutcome: answers.predictedOutcome ?? "",
        followUpAt,
        followUpNote: null,
        assumptionChecks: checks,
      },
      coreEmotion: (answers.namedEmotion ?? "").trim(),
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: lines("alternatives")[0] ?? "",
      balancedAssessment: "Recorded without AI interpretation. At the follow-up, compare your prediction with what actually happened — that comparison is where insight comes from.",
      cautionFlags: [],
      suggestedNextSteps: [answers.intendedAction ?? ""].filter(Boolean),
      hedgedDisclaimer: null,
      overallConfidence: null,
    };

    onComplete(
      entry.id,
      summary,
      { engine: "local", provider: null, model: null, promptVersion: null, schemaVersion: 1, startedAt: entry.createdAt, completedAt: now, attempts: 1, latencyMs: null },
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto flex max-w-2xl flex-col gap-4">
          <div className="rounded-xl border border-border bg-card/60 px-4 py-3 text-xs text-muted">
            <span className="font-medium text-foreground">Already captured:</span> {eventText}
          </div>
          <div className="rounded-2xl border border-border bg-card px-5 py-4 self-start max-w-[90%]">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-accent">Offline guided reflection · step {step + 1} of {STEPS.length}</p>
            <p className="mt-2 text-base font-medium">{current.prompt}</p>
            <p className="mt-1 text-xs text-muted">{current.hint}</p>
          </div>
          <textarea
            aria-label={current.prompt}
            autoFocus
            rows={current.multiline ? 4 : 2}
            value={value}
            onChange={(e) => setAnswers((a) => ({ ...a, [current.key]: e.target.value }))}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canAdvance) { record(step < STEPS.length - 1); } }}
            className="self-end w-full max-w-[85%] resize-none rounded-2xl border border-border bg-card px-4 py-3 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
          />
          {step === STEPS.length - 1 && (
            <label className="self-end flex items-center gap-2 text-xs text-muted">
              Ask me again on
              <input type="date" value={followUpAt} min={dateAfterDays(1)} onChange={(e) => setFollowUpAt(e.target.value)} className="rounded-lg border border-border bg-card px-2 py-1" />
            </label>
          )}
          <div className="self-end flex gap-2">
            {step > 0 && <button type="button" onClick={() => setStep((s) => Math.max(0, s - 1))} className="rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-card-hover">Back</button>}
            {step < STEPS.length - 1 ? (
              <button type="button" disabled={!canAdvance} onClick={() => record(true)} className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-40">Next →</button>
            ) : (
              <button type="button" disabled={!canAdvance} onClick={() => { record(false); complete(); }} className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-40">Complete reflection ✓</button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
