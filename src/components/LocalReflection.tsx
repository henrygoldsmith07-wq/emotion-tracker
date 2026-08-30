"use client";

import { useState } from "react";
import type { AssumptionCheck, Entry, Message, ReflectionSummary } from "@/lib/types";
import { dateAfterDays } from "@/lib/followUp";
import { moreSpecificThan } from "@/lib/emotionGranularity";

// LocalReflection — completely AI-free guided reflection.
// The model is an enhancement, not a dependency: this walks the same
// structured pipeline with static prompts and assembles a valid summary
// locally. Nothing leaves the device, ever.

const STEPS: { key: string; prompt: string; hint: string; multiline?: boolean; kind: "text" | "lines" | "date" }[] = [
  { key: "event", prompt: "What happened?", hint: "One or two sentences, facts first.", kind: "text" },
  { key: "observations", prompt: "What can you verify actually happened?", hint: "One verifiable fact per line — what was said or done.", multiline: true, kind: "lines" },
  { key: "assumptions", prompt: "What are you assuming?", hint: "The inferences you're treating as fact. One per line — it's fine to write 'none'.", multiline: true, kind: "lines" },
  { key: "namedEmotion", prompt: "What emotion best describes your reaction?", hint: "e.g. hurt, anxiety, anger, relief.", kind: "text" },
  { key: "alternatives", prompt: "What's another plausible explanation?", hint: "A different reading of the same facts. One per line.", multiline: true, kind: "lines" },
  { key: "intendedOutcome", prompt: "What outcome do you want?", hint: "What you actually want to happen.", kind: "text" },
  { key: "intendedAction", prompt: "What action would help?", hint: "The single next step.", kind: "text" },
  { key: "predictedOutcome", prompt: "What do you predict will happen?", hint: "This becomes the check-in anchor.", kind: "text" },
];

export default function LocalReflection({ entry, onAppendMessage, onComplete }: {
  entry: Entry;
  onAppendMessage: (id: string, message: Message) => void;
  onComplete: (id: string, summary: ReflectionSummary, generation?: import("@/lib/types").GenerationMetadata) => void;
}) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [followUpAt, setFollowUpAt] = useState(dateAfterDays(5));

  const current = STEPS[step];
  const value = answers[current.key] ?? "";
  const canAdvance = current.kind === "date" || value.trim().length > 0;
  // Offered only where a more specific word exists in the same family. An
  // already-precise word gets nothing — prompting anyway would imply the word
  // chosen was inadequate, and the point is accuracy, not vocabulary size.
  const sharperWords = current.key === "namedEmotion" ? moreSpecificThan(value) : [];

  function record(advance: boolean): void {
    onAppendMessage(entry.id, { role: "user", content: `${current.prompt}\n${value.trim()}` });
    if (advance) setStep((s) => s + 1);
  }

  function complete(): void {
    const now = new Date().toISOString();
    const lines = (k: string) => (answers[k] ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
    const assumptions = lines("assumptions").filter((a) => !/^none$/i.test(a));
    const checks: AssumptionCheck[] = assumptions.map((a) => ({
      assumption: a,
      falsifier: `Review at the follow-up date — if ${lines("observations")[0] ?? "the observable facts"} read differently than expected, this reading weakens.`,
    }));
    const summary: ReflectionSummary = {
      trace: {
        event: answers.event ?? "",
        observations: lines("observations"),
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
      possibleBiases: [], // no AI inference offline — patterns surface later, locally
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
          {sharperWords.length > 0 && (
            <div className="self-end w-full max-w-[85%] rounded-2xl border border-border bg-card/60 px-4 py-3">
              <p className="text-xs text-muted">
                If one of these is <em>more accurate</em>, it will make the follow-up easier to check.
                If not, keep your own word.
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {sharperWords.map((word) => (
                  <button
                    key={word}
                    type="button"
                    onClick={() => setAnswers((a) => ({ ...a, namedEmotion: word }))}
                    className="rounded-full border border-border px-2.5 py-1 text-xs hover:bg-card-hover"
                  >
                    {word}
                  </button>
                ))}
              </div>
            </div>
          )}
          {step === STEPS.length - 1 && (
            <label className="self-end flex items-center gap-2 text-xs text-muted">
              Ask me again on
              <input type="date" value={followUpAt} min={dateAfterDays(1)} onChange={(e) => setFollowUpAt(e.target.value)} className="rounded-lg border border-border bg-card px-2 py-1" />
            </label>
          )}
          <div className="self-end flex gap-2">
            {step > 0 && <button type="button" onClick={() => setStep((s) => s - 1)} className="rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-card-hover">Back</button>}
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
