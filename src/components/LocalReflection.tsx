"use client";

import { useRef, useState } from "react";
import type {
  BiasFlag,
  Entry,
  Message,
  PredictionRecord,
  ReflectionSummary,
} from "@/lib/types";
import type { Correction } from "@/lib/corrections";
import { dateAfterDays } from "@/lib/localDate";
import { REFLECT_JOB_PIPELINE_LABEL } from "@/lib/reflectJob";
import ContextPicker from "./ContextPicker";
import SummaryView from "./SummaryView";

// LocalReflection — completely AI-free guided reflection.
// The richer trace remains intact internally, but the user-facing structure is
// the product contract: event → assumptions → alternatives → action → follow-up.
// Supporting fields (emotion, outcome, prediction) live inside those boxes
// rather than appearing as extra top-level steps.

type FieldKey =
  | "observations"
  | "assumptions"
  | "namedEmotion"
  | "alternatives"
  | "intendedOutcome"
  | "intendedAction"
  | "predictedOutcome"
  | "falsifiers";

interface FieldDef {
  key: FieldKey;
  prompt: string;
  hint: string;
  multiline?: boolean;
  /** Never blocks the box. Used where the answer genuinely may not exist. */
  optional?: boolean;
}

const FIELDS: FieldDef[] = [
  { key: "observations", prompt: "What can you verify actually happened?", hint: "Facts only — what was said or done. One per line.", multiline: true },
  { key: "namedEmotion", prompt: "What emotion best describes your reaction?", hint: "A short label is enough, e.g. hurt, anxiety, anger, relief." },
  { key: "assumptions", prompt: "What are you assuming?", hint: "The inferences you're treating as fact. One per line — 'none' is okay.", multiline: true },
  // Optional on purpose. An assumption with no stated falsifier is a real
  // gap, and surfacing that gap is what realityChecks.ts does — but forcing a
  // box on it would punish a reader for an assumption they cannot yet test,
  // and would push people toward writing a token falsifier to get past it.
  { key: "falsifiers", prompt: "What would show you one of these is wrong?", hint: "One concrete thing you could observe — what would count against it. One per assumption, in the same order. Skip if you wrote 'none'.", multiline: true, optional: true },
  { key: "alternatives", prompt: "What's another plausible explanation?", hint: "A different reading of the same facts. One per line.", multiline: true },
  { key: "intendedOutcome", prompt: "What outcome do you want?", hint: "What you actually want to happen." },
  { key: "intendedAction", prompt: "What action would help?", hint: "Choose one concrete next step." },
  { key: "predictedOutcome", prompt: "What do you predict will happen?", hint: "Make it observable enough to check later." },
];

const FIELD_BY_KEY = Object.fromEntries(FIELDS.map((field) => [field.key, field])) as Record<FieldKey, FieldDef>;
const FOLLOW_UP_PROMPT = "When should you check back?";

const BOXES: {
  id: "event" | "assumptions" | "alternatives" | "action" | "follow-up";
  title: string;
  description: string;
  fields: FieldKey[];
}[] = [
  {
    id: "event",
    title: "Event",
    description: "Separate the situation you entered from what you can actually verify.",
    fields: ["observations", "namedEmotion"],
  },
  {
    id: "assumptions",
    title: "Assumptions",
    description: "Name the story or inference your mind added.",
    fields: ["assumptions", "falsifiers"],
  },
  {
    id: "alternatives",
    title: "Alternatives",
    description: "Generate at least one other reading that also fits the facts.",
    fields: ["alternatives"],
  },
  {
    id: "action",
    title: "Action",
    description: "Choose what you want, one next move, and what you expect that move to produce.",
    fields: ["intendedOutcome", "intendedAction", "predictedOutcome"],
  },
  {
    id: "follow-up",
    title: "Follow-up",
    description: "Pick when you will compare the prediction with what actually happened.",
    fields: [],
  },
];

function restoreProgress(entry: Entry): { answers: Record<string, string>; box: number; followUpAt: string | null } {
  const answers: Record<string, string> = {};
  let followUpAt: string | null = null;

  for (const message of entry.messages) {
    if (message.role !== "user") continue;
    let matchedField = false;
    for (const field of FIELDS) {
      const prefix = `${field.prompt}\n`;
      if (!message.content.startsWith(prefix)) continue;
      answers[field.key] = message.content.slice(prefix.length).trim();
      matchedField = true;
      break;
    }
    if (matchedField) continue;
    const followUpPrefix = `${FOLLOW_UP_PROMPT}\n`;
    if (message.content.startsWith(followUpPrefix)) {
      const savedDate = message.content.slice(followUpPrefix.length).trim();
      if (savedDate) followUpAt = savedDate;
    }
  }

  const firstIncomplete = BOXES.findIndex((box) =>
    box.fields.some((key) => !(answers[key] ?? "").trim()),
  );
  return {
    answers,
    box: firstIncomplete === -1 ? BOXES.length - 1 : firstIncomplete,
    followUpAt,
  };
}

export default function LocalReflection({
  entry,
  entries = [],
  corrections = [],
  onAppendMessage,
  onComplete,
  onUpdateFollowUp,
  onSavePrediction,
  calibrationFeedbackDisabled = false,
  onOpenRealityCheck,
  onUpdateContext,
  onDismissPattern,
}: {
  entry: Entry;
  entries?: Entry[];
  corrections?: Correction[];
  onAppendMessage: (id: string, message: Message) => void;
  onComplete: (id: string, summary: ReflectionSummary, generation?: import("@/lib/types").GenerationMetadata) => void;
  onUpdateFollowUp?: (id: string, at: string | null, note: string | null) => void;
  onSavePrediction?: (id: string, patch: Partial<Pick<PredictionRecord, "statement" | "confidence" | "direction" | "contextTag" | "targetOutcome" | "windowEndsAt" | "resolutionRule" | "studyArm">>) => void;
  calibrationFeedbackDisabled?: boolean;
  /** Opens the dedicated Reality Check flow for this entry. */
  onOpenRealityCheck?: (id: string) => void;
  /** Persists optional context chips. */
  onUpdateContext?: (id: string, context: import("@/lib/types").ReflectionContext) => void;
  onDismissPattern?: (bias: BiasFlag) => void;
}) {
  const restored = restoreProgress(entry);
  const [boxIndex, setBoxIndex] = useState(restored.box);
  const [answers, setAnswers] = useState<Record<string, string>>(restored.answers);
  const persistedAnswers = useRef<Record<string, string>>({ ...restored.answers });
  const persistedFollowUp = useRef(restored.followUpAt ?? "");
  const [followUpAt, setFollowUpAt] = useState(entry.summary?.trace.followUpAt ?? restored.followUpAt ?? dateAfterDays(entry.mode === "quick" ? 3 : 5));
  const [context, setContext] = useState<import("@/lib/types").ReflectionContext>(entry.context ?? {});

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
                entry={entry}
                longitudinalReview={entry.longitudinalReview ?? null}
                prediction={entry.prediction ?? null}
                corrections={corrections}
                allEntries={entries}
                withdrawnCount={entry.predictionHistory?.length ?? 0}
                calibrationFeedbackDisabled={calibrationFeedbackDisabled}
                onFollowUp={onUpdateFollowUp ? (at, note) => onUpdateFollowUp(entry.id, at, note) : undefined}
                onSavePrediction={onSavePrediction ? (patch) => onSavePrediction(entry.id, patch) : undefined}
                onOpenRealityCheck={onOpenRealityCheck ? () => onOpenRealityCheck(entry.id) : undefined}
                onDismissPattern={onDismissPattern}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const currentBox = BOXES[boxIndex];
  const eventText = entry.messages[0]?.role === "user" ? entry.messages[0].content.trim() : entry.title;
  const canAdvance = currentBox.id === "follow-up"
    ? Boolean(followUpAt)
    : currentBox.fields
        .filter((key) => !FIELD_BY_KEY[key].optional)
        .every((key) => Boolean((answers[key] ?? "").trim()));

  function persistField(key: FieldKey): void {
    const value = (answers[key] ?? "").trim();
    if (!value || persistedAnswers.current[key] === value) return;
    persistedAnswers.current[key] = value;
    const field = FIELD_BY_KEY[key];
    onAppendMessage(entry.id, { role: "user", content: `${field.prompt}\n${value}` });
  }

  function persistFollowUp(): void {
    if (!followUpAt || persistedFollowUp.current === followUpAt) return;
    persistedFollowUp.current = followUpAt;
    onAppendMessage(entry.id, { role: "user", content: `${FOLLOW_UP_PROMPT}\n${followUpAt}` });
  }

  function recordCurrentBox(): void {
    for (const key of currentBox.fields) persistField(key);
    if (currentBox.id === "follow-up") persistFollowUp();
  }

  function goNext(): void {
    if (!canAdvance || boxIndex >= BOXES.length - 1) return;
    recordCurrentBox();
    setBoxIndex((index) => Math.min(index + 1, BOXES.length - 1));
  }

  function complete(): void {
    if (!canAdvance) return;
    recordCurrentBox();
    onUpdateContext?.(entry.id, context);

    const now = new Date().toISOString();
    const lines = (k: string) => (answers[k] ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
    const assumptions = lines("assumptions").filter((a) => !/^none$/i.test(a));
    const observations = lines("observations");
    // Falsifiers are the USER's, paired to assumptions by position, not a
    // fabricated template. The previous version wrote the same generic sentence
    // for every assumption and referenced the first observation regardless —
    // it satisfied the schema while naming no observable at all, which is
    // manufactured falsifiability: the reflection looked testable and could
    // never actually be scored. Now an assumption with no stated falsifier
    // simply has no check, and the UI says so honestly.
    const falsifierLines = lines("falsifiers").filter((f) => f.trim().length > 0 && !/^none$/i.test(f));
    const checks = assumptions
      .map((assumption, i) => ({ assumption, falsifier: falsifierLines[i] }))
      .filter((c): c is { assumption: string; falsifier: string } => Boolean(c.falsifier));

    const summary: ReflectionSummary = {
      trace: {
        event: eventText,
        observations,
        assumptions,
        namedEmotion: (answers.namedEmotion ?? "").trim(),
        alternativeInterpretations: lines("alternatives"),
        intendedOutcome: (answers.intendedOutcome ?? "").trim(),
        intendedAction: (answers.intendedAction ?? "").trim(),
        predictedOutcome: (answers.predictedOutcome ?? "").trim(),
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
      suggestedNextSteps: [(answers.intendedAction ?? "").trim()].filter(Boolean),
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-accent">{entry.mode === "quick" ? "Quick" : "Full"} hand-written reflection</p>
              <p className="mt-1 text-xs text-muted">{REFLECT_JOB_PIPELINE_LABEL}</p>
            </div>
            <span className="rounded-full border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-muted">Box {boxIndex + 1} of {BOXES.length}</span>
          </div>

          <div className="rounded-xl border border-border bg-card/60 px-4 py-3 text-xs text-muted">
            <span className="font-medium text-foreground">Situation:</span> {eventText}
          </div>

          <section className="rounded-2xl border border-border bg-card p-5" aria-labelledby={`local-box-${currentBox.id}`}>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-accent">Box {boxIndex + 1} · {currentBox.title}</p>
            <h1 id={`local-box-${currentBox.id}`} className="mt-1 text-lg font-semibold">{currentBox.title}</h1>
            <p className="mt-1 text-xs leading-relaxed text-muted">{currentBox.description}</p>
            {entry.mode === "quick" && currentBox.id !== "follow-up" && (
              <p className="mt-2 text-[11px] text-muted">Quick mode: one short line per field is enough.</p>
            )}

            {currentBox.id === "follow-up" ? (
              <div className="mt-5 flex flex-col gap-4">
                <div className="rounded-xl border border-border bg-background p-4">
                  <label className="flex flex-col gap-2 text-sm font-medium">
                    When should you check what actually happened?
                    <input
                      aria-label="Follow-up date"
                      type="date"
                      value={followUpAt}
                      min={dateAfterDays(1)}
                      onChange={(e) => setFollowUpAt(e.target.value)}
                      onBlur={persistFollowUp}
                      className="w-fit rounded-lg border border-border bg-card px-3 py-2 text-sm font-normal outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                    />
                  </label>
                  <p className="mt-2 text-xs text-muted">This anchors the prediction to a real check-in. Follow-up reminders are the only notification Reflect uses.</p>
                </div>
                <ContextPicker
                  context={context}
                  onChange={setContext}
                  compact
                />
              </div>
            ) : (
              <div className="mt-5 flex flex-col gap-4">
                {currentBox.fields.map((key, fieldIndex) => {
                  const field = FIELD_BY_KEY[key];
                  return (
                    <label key={key} className="flex flex-col gap-1.5">
                      <span className="text-sm font-medium">{field.prompt}</span>
                      <span className="text-xs text-muted">{field.hint}</span>
                      <textarea
                        aria-label={field.prompt}
                        autoFocus={fieldIndex === 0}
                        rows={entry.mode === "quick" ? (field.multiline ? 2 : 1) : (field.multiline ? 4 : 2)}
                        value={answers[key] ?? ""}
                        onChange={(e) => setAnswers((current) => ({ ...current, [key]: e.target.value }))}
                        onBlur={() => persistField(key)}
                        className="resize-none rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                      />
                    </label>
                  );
                })}
              </div>
            )}
          </section>

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={boxIndex === 0}
              onClick={() => { recordCurrentBox(); setBoxIndex((index) => Math.max(0, index - 1)); }}
              className="rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-card-hover disabled:invisible"
            >
              ← Back
            </button>
            {boxIndex < BOXES.length - 1 ? (
              <button
                type="button"
                disabled={!canAdvance}
                onClick={goNext}
                className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-onaccent disabled:opacity-40"
              >
                Next box →
              </button>
            ) : (
              <button
                type="button"
                disabled={!canAdvance}
                onClick={complete}
                className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-onaccent disabled:opacity-40"
              >
                Complete reflection ✓
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
