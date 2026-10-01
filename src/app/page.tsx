"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { useLocalStorage } from "@/lib/useLocalStorage";
import { LOCAL_ONLY_KEY } from "@/lib/localOnly";
import { useApiKey } from "@/lib/apiKey";
import { coerceStoredEntry, useDbCollection, isValidEntry, isValidCorrection } from "@/lib/db";
import { useEntries } from "@/lib/useEntries";
import type { BiasFlag, Entry, LongitudinalReview, PredictionOutcome, PredictionRecord, ReflectionMode, ReflectionSummary, ToastState } from "@/lib/types";
import { unresolvedEntries } from "@/lib/longitudinal";
import { automaticSearch } from "@/lib/search";
import { emitPulseGuarded } from "@/lib/pulse";
import { aiUnlocked, handwrittenCount } from "@/lib/reflectJob";
import { canResolvePrediction } from "@/lib/predictionPolicy";
import { patternKey, type Correction } from "@/lib/corrections";
import {
  isOutcomeStudyOptIn,
  logOutcomeStudyEvent,
  shouldLogCorrection,
  shouldLogFollowUpScheduled,
  shouldLogOutcomeReviewed,
  shouldLogReflectionCompletion,
} from "@/lib/outcomeStudy";
import { assignStudyArmIfEnrolled, calibrationFeedbackEnabled, type StudyArm } from "@/lib/experiment";
import MainNav, { type MainView } from "@/components/MainNav";
import HistoryView from "@/components/HistoryView";
import PatternsView from "@/components/PatternsView";
import SettingsView from "@/components/SettingsView";
import NewEntryForm from "@/components/NewEntryForm";
import HomeView from "@/components/HomeView";
import LocalReflection from "@/components/LocalReflection";
import ReflectionSession from "@/components/ReflectionSession";
import Toast from "@/components/Toast";

export default function Home() {
  // Canonical reflection data lives in IndexedDB; localStorage keeps only tiny settings.
  const [entries, setEntries, entriesDb] = useDbCollection<Entry>("entries", isValidEntry, coerceStoredEntry);
  const [corrections, setCorrections, correctionsDb] = useDbCollection<Correction>("corrections", isValidCorrection);
  // Session-first: the key stays in memory unless the user explicitly asks for
  // it to be remembered on this device (Settings → Guided AI key).
  const { apiKey, setApiKey } = useApiKey();
  const [localOnly, setLocalOnly] = useLocalStorage<boolean>(LOCAL_ONLY_KEY, false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [newMode, setNewMode] = useState<ReflectionMode>("full");
  const [view, setView] = useState<MainView>("reflect");
  const [toast, setToast] = useState<ToastState | null>(null);
  const [query, setQuery] = useState("");

  const { startEntry, appendMessage, completeEntry, updateFollowUp, savePrediction, resolvePrediction, updateLongitudinalReview, clearLongitudinalReview, continueByHand, deleteEntry } = useEntries(entries, setEntries);
  const selectedEntry = entries.find((entry) => entry.id === selectedId) ?? null;
  const unresolved = useMemo(() => unresolvedEntries(entries), [entries]);
  const filteredEntries = useMemo(() => automaticSearch(entries, query, 50), [entries, query]);
  const storageReady = entriesDb.ready && correctionsDb.ready;
  const storageError = entriesDb.loadError ?? correctionsDb.loadError;
  const storageWriteError = entriesDb.writeError ?? correctionsDb.writeError;

  useEffect(() => {
    if (!storageReady || storageError) return;
    // Pulse is explicit opt-in only (guarded at the API level) and emits a
    // counts-only snapshot — never bulk history or verbatim text.
    const timer = window.setTimeout(() => { emitPulseGuarded(entries); }, 400);
    return () => window.clearTimeout(timer);
  }, [entries, storageReady, storageError]);

  function switchView(next: MainView): void {
    setSelectedId(null);
    setCreatingNew(false);
    setView(next);
  }

  function handleNew(mode: ReflectionMode = "full"): void {
    setNewMode(mode);
    setSelectedId(null);
    setCreatingNew(true);
    setView("reflect");
  }

  function handleStart(situation: string, mode: ReflectionMode, offline = false): void {
    // ReflectJob guardrail: guided AI stays off until 3 hand-written entries.
    // The entry form disables the AI path while locked; this is defense in
    // depth — a locked AI request becomes a hand-written (local) entry.
    const useLocal = offline || localOnly || !aiUnlocked(entries);
    if (!offline && !localOnly && !aiUnlocked(entries)) {
      setToast({ message: "AI unlocks after 3 completed hand-written reflections — this one stays on your device." });
    }
    const entry = startEntry(situation, mode, useLocal ? "local" : "ai");
    if (isOutcomeStudyOptIn()) logOutcomeStudyEvent({ type: "reflection_started", mode });
    setSelectedId(entry.id);
    setCreatingNew(false);
    setView("reflect");
  }

  function handleSelect(id: string): void {
    setSelectedId(id);
    setCreatingNew(false);
    setView("reflect");
  }

  function handleDelete(id: string): void {
    const index = entries.findIndex((entry) => entry.id === id);
    const deleted = index >= 0 ? entries[index] : null;
    if (!deleted) return;

    deleteEntry(id);
    if (selectedId === id) setSelectedId(null);
    setToast({
      message: "Reflection deleted.",
      actionLabel: "Undo",
      onAction: () => {
        setEntries((current) => {
          if (current.some((entry) => entry.id === deleted.id)) return current;
          const restored = [...current];
          restored.splice(Math.min(index, restored.length), 0, deleted);
          return restored;
        });
        setToast(null);
      },
    });
  }

  function handleCompleteEntry(id: string, summary: ReflectionSummary, generation?: import("@/lib/types").GenerationMetadata): void {
    const existing = entries.find((entry) => entry.id === id);
    completeEntry(id, summary, generation);
    if (existing && shouldLogReflectionCompletion(existing.status) && isOutcomeStudyOptIn()) {
      logOutcomeStudyEvent({ type: "reflection_completed", mode: existing.mode ?? "full" });
    }
  }

  function handleUpdateFollowUp(id: string, at: string | null, note: string | null): void {
    const existing = entries.find((entry) => entry.id === id);
    const previousAt = existing?.summary?.trace.followUpAt ?? null;
    updateFollowUp(id, at, note);
    if (existing && shouldLogFollowUpScheduled(previousAt, at) && isOutcomeStudyOptIn()) {
      logOutcomeStudyEvent({ type: "follow_up_scheduled", mode: existing.mode ?? "full" });
    }
  }

  function handleSaveReview(id: string, patch: Partial<LongitudinalReview>): void {
    const existing = entries.find((entry) => entry.id === id);
    updateLongitudinalReview(id, patch);
    if (existing && shouldLogOutcomeReviewed(existing.longitudinalReview, patch) && isOutcomeStudyOptIn()) {
      logOutcomeStudyEvent({
        type: "outcome_reviewed",
        mode: existing.mode ?? "full",
        verdict: patch.assumptionVerdict ?? existing.longitudinalReview?.assumptionVerdict ?? undefined,
      });
    }
  }

  function handleSavePrediction(id: string, patch: Partial<Pick<PredictionRecord, "statement" | "confidence" | "direction" | "contextTag" | "targetOutcome" | "windowEndsAt" | "resolutionRule" | "studyArm">>): void {
    const existing = entries.find((entry) => entry.id === id)?.prediction;
    // Prospective experiment: opt-in participants are assigned once, at their
    // first lock; the arm travels on every prediction record they lock.
    const arm: StudyArm | null = existing ? null : assignStudyArmIfEnrolled(isOutcomeStudyOptIn());
    savePrediction(id, arm ? { ...patch, studyArm: arm } : patch);
    if (!existing && isOutcomeStudyOptIn()) logOutcomeStudyEvent({ type: "prediction_locked", withProbability: typeof patch.confidence === "number" });
  }

  function handleResolvePrediction(id: string, outcome: PredictionOutcome, notes?: string | null): void {
    const prediction = entries.find((entry) => entry.id === id)?.prediction;
    if (!prediction || !canResolvePrediction(prediction)) return;
    resolvePrediction(id, { outcome, notes });
    if (isOutcomeStudyOptIn()) logOutcomeStudyEvent({ type: "prediction_resolved", predictionOutcome: outcome });
  }

  const calibrationFeedbackDisabled = !calibrationFeedbackEnabled();

  function handleDismissCorrection(correction: Correction): void {
    const isNew = shouldLogCorrection(corrections.map((item) => item.key), correction.key);
    setCorrections((current) => current.some((item) => item.key === correction.key) ? current : [...current, correction]);
    if (isNew && isOutcomeStudyOptIn()) logOutcomeStudyEvent({ type: "pattern_corrected" });
    setToast({ message: "Pattern hidden. You can still find the underlying reflections in History." });
  }

  function handleDismissBias(bias: BiasFlag): void {
    handleDismissCorrection({
      key: patternKey({ kind: "bias", label: bias.type }),
      kind: "pattern",
      rejectedAt: new Date().toISOString(),
      timestamp: new Date().toISOString(),
      reason: "User asked to stop showing this pattern.",
      rejectedInterpretation: bias.description,
      affectedPatterns: [bias.type],
      replacementUnderstanding: null,
    });
  }

  if (!storageReady) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
        <div role="status" className="max-w-md rounded-2xl border border-border bg-card p-6 text-center">
          <p className="text-sm font-medium">Opening your local journal…</p>
          <p className="mt-2 text-xs text-muted">Reflect waits for IndexedDB before enabling edits, so an empty loading state can never overwrite saved reflections.</p>
        </div>
      </main>
    );
  }

  if (storageError) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
        <div role="alert" className="max-w-lg rounded-2xl border border-danger/30 bg-card p-6">
          <p className="text-sm font-semibold">Your local journal could not be opened</p>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Reflect has disabled writes instead of starting an empty journal, so this error cannot overwrite existing IndexedDB data. Close other Reflect tabs if an upgrade is blocked, then try again.
          </p>
          <button type="button" onClick={() => window.location.reload()} className="mt-4 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white">
            Try again
          </button>
        </div>
      </main>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="border-b border-border bg-background/95 px-4 py-3 backdrop-blur-sm sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4">
          <button type="button" onClick={() => switchView("reflect")} className="flex items-center gap-2.5 text-left">
            <Image src="/logo.svg" alt="" width={32} height={32} className="h-8 w-8 rounded-lg" aria-hidden="true" />
            <span><span className="block text-sm font-semibold tracking-tight">Reflect</span><span className="block text-[10px] text-muted">Make space for a better read</span></span>
          </button>
          <div className="ml-auto"><MainNav view={view} onChange={switchView} /></div>
        </div>
      </header>

      {storageWriteError && (
        <div role="alert" className="border-b border-danger/25 bg-dangersoft px-4 py-2 text-xs text-danger">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2">
            <span className="font-medium">Local save failed.</span>
            <span>Recent changes are still in this tab but may not survive a reload.</span>
            <button type="button" onClick={() => switchView("settings")} className="ml-auto rounded-lg border border-danger/30 bg-card px-2.5 py-1 font-medium hover:bg-card-hover">
              Open backup controls
            </button>
          </div>
        </div>
      )}

      {unresolved.length > 0 && <div className="border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs"><div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2"><span className="font-medium text-amber-800">{unresolved.length} follow-up{unresolved.length === 1 ? "" : "s"} due</span><span className="text-amber-700/80">— compare what you predicted with what actually happened.</span>{unresolved.slice(0, 3).map((entry) => <button key={entry.id} type="button" onClick={() => handleSelect(entry.id)} className="rounded-full border border-amber-500/30 bg-card px-2 py-0.5 hover:bg-card-hover">{entry.title.slice(0, 28)}</button>)}<button type="button" onClick={() => switchView("patterns")} className="ml-auto rounded-lg bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-700">Review all →</button></div></div>}

      <main id="main-content" className="flex-1 overflow-y-auto">
        {selectedEntry ? (
          selectedEntry.reflectionEngine === "local" ? (
            <LocalReflection
                key={selectedEntry.id}
                entry={selectedEntry}
                entries={entries}
                corrections={corrections}
                onAppendMessage={appendMessage}
                onComplete={(id, summary, generation) => { handleCompleteEntry(id, summary, generation); }}
                onUpdateFollowUp={handleUpdateFollowUp}
                onSaveReview={handleSaveReview}
                onSavePrediction={handleSavePrediction}
                onResolvePrediction={handleResolvePrediction}
                calibrationFeedbackDisabled={calibrationFeedbackDisabled}
                onClearReview={clearLongitudinalReview}
                onDismissPattern={handleDismissBias}
              />
          ) : (
          <ReflectionSession key={selectedEntry.id} entry={selectedEntry} entries={entries} corrections={corrections} apiKey={apiKey} onContinueByHand={continueByHand} onAppendMessage={appendMessage} onCompleteEntry={handleCompleteEntry} onUpdateFollowUp={handleUpdateFollowUp} onSaveReview={handleSaveReview} onSavePrediction={handleSavePrediction} onResolvePrediction={handleResolvePrediction} calibrationFeedbackDisabled={calibrationFeedbackDisabled} onClearReview={clearLongitudinalReview} onDismissPattern={handleDismissBias} onError={(message) => setToast({ message })} />
          )
        ) : creatingNew ? (
          <NewEntryForm initialMode={newMode} allowOffline handwrittenTotal={handwrittenCount(entries)} forceLocal={localOnly} onSubmit={handleStart} />
        ) : view === "history" ? (
          <>
            <div className="mx-auto max-w-4xl px-5 pt-5 sm:px-8 sm:pt-8"><label className="sr-only" htmlFor="history-search">Search history</label><input id="history-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search your history…" className="w-full rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm outline-none placeholder:text-muted/60 focus:border-accent focus:ring-2 focus:ring-accent/20" />{query.trim() && <p className="mt-1.5 text-xs text-muted">{filteredEntries.length} result{filteredEntries.length === 1 ? "" : "s"} · automatic local relevance search</p>}</div>
            <HistoryView entries={filteredEntries} selectedId={selectedId} onSelect={handleSelect} onDelete={handleDelete} onNew={handleNew} />
          </>
        ) : view === "patterns" ? (
          <PatternsView entries={entries} corrections={corrections} onSelect={handleSelect} onDismissPattern={handleDismissCorrection} />
        ) : view === "settings" ? (
          <SettingsView entries={entries} setEntries={setEntries} corrections={corrections} setCorrections={setCorrections} apiKey={apiKey} setApiKey={setApiKey} localOnly={localOnly} setLocalOnly={setLocalOnly} />
        ) : (
          <HomeView entries={entries} onNew={handleNew} onSelect={handleSelect} />
        )}
      </main>
      {toast && <Toast message={toast.message} actionLabel={toast.actionLabel} onAction={toast.onAction} onDismiss={() => setToast(null)} />}
    </div>
  );
}
