"use client";

import { useEffect, useState } from "react";
import type { ReflectionMode } from "@/lib/types";
import { clearDraft, formatDraftAge, loadDraft, saveDraft } from "@/lib/draft";

interface Props {
  onSubmit: (situation: string, mode: ReflectionMode, offline?: boolean) => void;
  initialMode?: ReflectionMode;
}

export default function NewEntryForm({ onSubmit, initialMode = "full", allowOffline = false }: Props & { allowOffline?: boolean }) {
  const [situation, setSituation] = useState("");
  const [mode, setMode] = useState<ReflectionMode>(initialMode);
  // Draft restore runs after mount (SSR-safe). Until `hydrated` flips true,
  // the autosave effect is inert — otherwise its first pass would see "" and
  // erase the stored draft in the same tick that reads it.
  const [hydrated, setHydrated] = useState(false);
  const [restoredAt, setRestoredAt] = useState<string | null>(null);
  const [draftDismissed, setDraftDismissed] = useState(false);

  useEffect(() => {
    const draft = loadDraft();
    if (draft) {
      setSituation(draft.situation);
      setMode(draft.mode);
      setRestoredAt(draft.savedAt);
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    if (!situation.trim()) {
      clearDraft();
      return;
    }
    const timer = window.setTimeout(() => saveDraft({ situation, mode }), 400);
    return () => window.clearTimeout(timer);
  }, [situation, mode, hydrated]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!situation.trim()) return;
    onSubmit(situation.trim(), mode);
    clearDraft();
    setSituation("");
    setRestoredAt(null);
    setDraftDismissed(false);
  }

  function handleOfflineSubmit() {
    if (!situation.trim()) return;
    onSubmit(situation.trim(), mode, true);
    clearDraft();
    setSituation("");
    setRestoredAt(null);
    setDraftDismissed(false);
  }

  function handleDiscardDraft() {
    clearDraft();
    setSituation("");
    setRestoredAt(null);
    setDraftDismissed(true);
  }

  return (
    <div className="mx-auto flex h-full max-w-xl flex-col justify-center gap-6 p-6 animate-fade-in">
      <div className="text-center sm:text-left">
        <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/10 text-2xl">
          🪞
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">What happened?</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Describe the specific event and your first read on it. Reflect will walk
          through <span className="font-medium text-foreground">event → observations → assumptions → emotion → alternatives → outcome → action</span>,
          and check back on you later — not just log a mood.
        </p>
      </div>

      {/* Toggle buttons (aria-pressed) rather than a fake radiogroup — real
          radio semantics require arrow-key roving focus we don't implement. */}
      <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="Reflection length">
        {([
          ["quick", "Quick reflection", "One focused question · about 2 minutes"],
          ["full", "Full reflection", "A deeper pass · up to 5 questions"],
        ] as const).map(([value, label, detail]) => (
          <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)} className={`rounded-xl border p-3 text-left transition-colors ${mode === value ? "border-accent bg-accent/8 ring-1 ring-accent/20" : "border-border bg-card hover:bg-card-hover"}`}>
            <span className="text-sm font-medium">{label}</span>
            <span className="mt-1 block text-xs text-muted">{detail}</span>
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {restoredAt && !draftDismissed && situation.trim() && (
          <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3.5 py-2.5 text-xs">
            <span className="text-emerald-700">
              Draft restored · saved {formatDraftAge(restoredAt, Date.now())}
            </span>
            <button type="button" onClick={handleDiscardDraft} className="rounded-lg border border-border px-2.5 py-1 font-medium hover:bg-card-hover">
              Discard
            </button>
          </div>
        )}
        <label htmlFor="situation-input" className="sr-only">Describe the situation and your first read on it</label>
        <textarea
          id="situation-input"
          value={situation}
          onChange={(e) => setSituation(e.target.value)}
          rows={7}
          placeholder="What happened, who was there, what was said or done, and how did you interpret it at first?"
          className="resize-none rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:ring-2 focus:ring-accent/20"
          autoFocus
        />
        <button
          type="submit"
          disabled={!situation.trim()}
          className="self-start rounded-xl bg-accent px-6 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-accent-hover disabled:opacity-40"
        >
          Start {mode === "quick" ? "quick" : "full"} reflection →
        </button>
        {allowOffline && (
          <button
            type="button"
            disabled={!situation.trim()}
            onClick={handleOfflineSubmit}
            className="self-start rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-medium text-muted hover:bg-card-hover disabled:opacity-40"
          >
            Walk me through it myself — no AI (offline)
          </button>
        )}
      </form>

      <p className="text-center text-xs text-muted/70 sm:text-left">
        Private · stored only in this browser · no account needed · not a diagnosis
      </p>
    </div>
  );
}
