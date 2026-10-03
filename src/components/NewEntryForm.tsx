"use client";

import { useState } from "react";
import type { ReflectionMode } from "@/lib/types";
import { containsSensitiveData } from "@/lib/adversarial";
import {
  FIRST_RUN_COPY,
  HANDWRITTEN_THRESHOLD,
} from "@/lib/reflectJob";

// NewEntryForm — choosing Quick vs Full should feel like choosing between two
// genuinely different products:
//   Quick · about a minute — four questions and an optional prediction.
//   Full  · the deep pass  — the structured five-box process.
// The situation prompt itself is question 1 of Quick ("What happened?"), so
// typing here is already the reflection, not preamble.

interface Props {
  onSubmit: (situation: string, mode: ReflectionMode, offline?: boolean) => void;
  initialMode?: ReflectionMode;
  /** Completed hand-written entries so far — when below threshold, guided AI stays off. */
  handwrittenTotal?: number;
  /** Force the primary path into the private hand-written flow. */
  forceLocal?: boolean;
}

const MODES = [
  {
    value: "quick" as const,
    label: "Quick reflection",
    detail: "About a minute · four questions · optional prediction",
  },
  {
    value: "full" as const,
    label: "Full reflection",
    detail: "The deep pass · structured boxes · full evidence trail",
  },
];

export default function NewEntryForm({ onSubmit, initialMode = "quick", allowOffline = false, handwrittenTotal = HANDWRITTEN_THRESHOLD, forceLocal = false }: Props & { allowOffline?: boolean }) {
  const [situation, setSituation] = useState("");
  const [mode, setMode] = useState<ReflectionMode>(initialMode);
  const aiLocked = handwrittenTotal < HANDWRITTEN_THRESHOLD;
  const handWrittenOnly = aiLocked || forceLocal;

  function submitCurrent(offline: boolean): void {
    const trimmed = situation.trim();
    if (!trimmed) return;
    if (!offline && containsSensitiveData(trimmed)) {
      const proceed = window.confirm(
        "This first reflection looks like it contains personal data (such as an email, phone number or credential).\n" +
        "Starting guided AI would send this text to the Reflect server and selected AI provider.\n\n" +
        "Send anyway, or cancel and edit it first?",
      );
      if (!proceed) return;
    }
    onSubmit(trimmed, mode, offline);
    setSituation("");
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // During onboarding the primary action stays usable: it simply routes to
    // the private hand-written flow until guided AI unlocks.
    submitCurrent(handWrittenOnly);
  }

  return (
    <div className="mx-auto flex h-full max-w-xl flex-col justify-center gap-6 p-6 animate-fade-in">
      <div className="text-center sm:text-left">
        <h1 className="text-2xl font-semibold tracking-tight">What happened?</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Write the situation in a line or two. Reflect turns it into a testable
          prediction and checks back on reality later.
        </p>
        <p className="mt-1 text-xs italic text-muted">{FIRST_RUN_COPY}</p>
        {handWrittenOnly && (
          <p role="note" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-700">
            {forceLocal
              ? "Local-only mode is on. Press Start below and Reflect will keep this entry on your device while you work through it yourself."
              : <>AI is off until you've completed {HANDWRITTEN_THRESHOLD} reflections by hand ({HANDWRITTEN_THRESHOLD - handwrittenTotal} to go). Press Start below and Reflect will keep this entry on your device while you work through it yourself.</>}
          </p>
        )}
      </div>

      <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="Reflection length">
        {MODES.map((m) => (
          <button key={m.value} type="button" aria-pressed={mode === m.value} onClick={() => setMode(m.value)} className={`rounded-xl border p-3 text-left transition-colors ${mode === m.value ? "border-accent bg-accent/8 ring-1 ring-accent/20" : "border-border bg-card hover:bg-card-hover"}`}>
            <span className="text-sm font-medium">{m.label}</span>
            <span className="mt-1 block text-xs text-muted">{m.detail}</span>
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <label htmlFor="situation-input" className="sr-only">Describe the situation and your first read on it</label>
        <textarea
          id="situation-input"
          value={situation}
          onChange={(e) => setSituation(e.target.value)}
          rows={mode === "quick" ? 3 : 6}
          placeholder={mode === "quick"
            ? "What happened?"
            : "What happened, who was there, what was said or done, and how did you interpret it at first?"}
          className="resize-none rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:ring-2 focus:ring-accent/20"
          autoFocus
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={!situation.trim()}
            className="rounded-xl bg-accent px-6 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-accent-hover disabled:opacity-40"
          >
            {handWrittenOnly ? "Start by hand →" : `Start ${mode === "quick" ? "quick" : "full"} reflection →`}
          </button>
          {allowOffline && !handWrittenOnly && (
            <button
              type="button"
              disabled={!situation.trim()}
              onClick={() => submitCurrent(true)}
              className="rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-medium text-muted hover:bg-card-hover disabled:opacity-40"
            >
              Do it myself — no AI
            </button>
          )}
        </div>
      </form>

      <p className="text-center text-xs text-muted/70 sm:text-left">
        {handWrittenOnly
          ? <>This entry stays on this device · no account needed · {FIRST_RUN_COPY}</>
          : <>Journal stored in this browser · guided AI sends the current reflection to the Reflect server and selected provider · {FIRST_RUN_COPY}</>}
      </p>
    </div>
  );
}
