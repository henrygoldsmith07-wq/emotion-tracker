"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { useLocalStorage } from "@/lib/useLocalStorage";
import { LOCAL_ONLY_KEY } from "@/lib/localOnly";
import { useApiKey } from "@/lib/apiKey";
import { coerceStoredEntry, useDbCollection, isValidEntry, isValidCorrection } from "@/lib/db";
import { useEntries } from "@/lib/useEntries";
import type { BiasFlag, Entry, LongitudinalReview, PredictionOutcome, PredictionRecord, ReflectionMode, ReflectionSummary, ToastState } from "@/lib/types";
import { openRealityChecks } from "@/lib/realityChecks";
import { emitPulseGuarded } from "@/lib/pulse";
import { deliverDueReminder } from "@/lib/reminders";
import { requestPersistence } from "@/lib/storagePersistence";
import { aiLockedCopy, aiUnlocked, handwrittenCount } from "@/lib/reflectJob";
import { shouldShowOnboarding } from "@/lib/onboarding";
import { ONBOARDING_DISMISSED_KEY } from "@/lib/productContract";
import { canResolvePrediction } from "@/lib/predictionPolicy";
import { patternKey, correctionsReferencing, type Correction } from "@/lib/corrections";
import { assumptionEvidenceNote, predictionEvidenceNote } from "@/lib/adaptivePrompt";
import {
  isOutcomeStudyOptIn,
  logOutcomeStudyEvent,
  shouldLogCorrection,
  shouldLogFollowUpScheduled,
  shouldLogOutcomeReviewed,
  shouldLogReflectionCompletion,
} from "@/lib/outcomeStudy";
import { assignStudyArmIfEnrolled, calibrationFeedbackEnabled, type StudyArm } from "@/lib/experiment";
import { type LearningInsight } from "@/lib/learningInsights";
import MainNav, { type MainView } from "@/components/MainNav";
import HistoryView from "@/components/HistoryView";
import LearnView from "@/components/LearnView";
import SettingsView from "@/components/SettingsView";
import NewEntryForm from "@/components/NewEntryForm";
import OnboardingPanel from "@/components/OnboardingPanel";
import HomeView from "@/components/HomeView";
import CheckView from "@/components/CheckView";
import LocalReflection from "@/components/LocalReflection";
import ReflectionSession from "@/components/ReflectionSession";
import QuickReflection from "@/components/QuickReflection";
import RealityCheckView from "@/components/RealityCheckView";
import CompletionView from "@/components/CompletionView";
import Toast from "@/components/Toast";
import OfflineBanner from "@/components/OfflineBanner";
import ServiceWorkerRegistrar from "@/components/ServiceWorkerRegistrar";

// The app shell owns exactly one mental model:
//   Reflect → Check → Learn → History → Settings.
// Due Reality Checks render as the top of Home and under Check; the amber
// header banner is gone on purpose — the queue IS the content now.

type Screen =
  | { kind: "entry"; id: string }
  | { kind: "reality-check"; id: string }
  | { kind: "complete"; id: string }
  | { kind: "new" }
  | { kind: "view"; view: MainView };

export default function Home() {
  // Canonical reflection data lives in IndexedDB; localStorage keeps only tiny settings.
  const [entries, setEntries, entriesDb] = useDbCollection<Entry>("entries", isValidEntry, coerceStoredEntry);
  const [corrections, setCorrections, correctionsDb] = useDbCollection<Correction>("corrections", isValidCorrection);
  // Session-first: the key stays in memory unless the user explicitly asks for
  // it to be remembered on this device (Settings → Guided AI key).
  const { apiKey, setApiKey, storageMode, setRememberOnDevice, forgetApiKey } = useApiKey();
  const [localOnly, setLocalOnly] = useLocalStorage<boolean>(LOCAL_ONLY_KEY, false);
  const [screen, setScreen] = useState<Screen>({ kind: "view", view: "reflect" });
  const [newMode, setNewMode] = useState<ReflectionMode>("full");
  /** Prefill for a new reflection — a learning's takeaway seeds the loop. */
  const [newSeed, setNewSeed] = useState("");
  const [toast, setToast] = useState<ToastState | null>(null);

  const { startEntry, appendMessage, completeEntry, updateFollowUp, savePrediction, resolvePrediction, updateLongitudinalReview, continueByHand, updateContext, deleteEntry } = useEntries(entries, setEntries);
  const selectedEntry = screen.kind === "entry" || screen.kind === "reality-check" || screen.kind === "complete"
    ? entries.find((entry) => entry.id === screen.id) ?? null
    : null;
  const due = useMemo(() => openRealityChecks(entries), [entries]);
  // Adaptive note from past Reality Checks — shown only when evidence exists.
  const quickEvidenceNote = useMemo(
    () => assumptionEvidenceNote(entries, corrections)?.text ?? null,
    [entries, corrections],
  );
  // Its prediction-step sibling: a probability nudge once pessimistic
  // forecasts have actually been checked and mostly missed. The function was
  // tested since introduction but never rendered — the Quick prediction step
  // is where it belongs.
  const quickPredictionNote = useMemo(
    () => predictionEvidenceNote(entries)?.text ?? null,
    [entries],
  );
  const storageReady = entriesDb.ready && correctionsDb.ready;
  const storageError = entriesDb.loadError ?? correctionsDb.loadError;
  const storageWriteError = entriesDb.writeError ?? correctionsDb.writeError;
  // First-run panel. Non-blocking: it never replaces or hides the primary
  // action, it only explains what makes the loop come back with answers.
  const [onboardingDismissed, setOnboardingDismissed] = useLocalStorage(ONBOARDING_DISMISSED_KEY, false);
  const showOnboarding = shouldShowOnboarding({
    dismissed: onboardingDismissed,
    storageReady,
    entryCount: entries.length,
  });

  useEffect(() => {
    if (!storageReady || storageError) return;
    // Pulse is explicit opt-in only (guarded at the API level) and emits a
    // counts-only snapshot — never bulk history or verbatim text.
    const timer = window.setTimeout(() => { emitPulseGuarded(entries); }, 400);
    return () => window.clearTimeout(timer);
  }, [entries, storageReady, storageError]);

  // The follow-up reminder. Delivery is opportunistic by necessity: this app
  // has no server and no push subscription, so the browser can only surface a
  // notification while the app is running. It fires at most once per local day
  // and only for a question that is genuinely due (reminders.ts owns the
  // policy, including the "never nag" rule).
  //
  // This is honest rather than complete, and the Settings copy says so: a user
  // who never opens the app will not be reminded. Closing that gap requires a
  // push service, which would mean a server holding a subscription — a
  // privacy trade this product should not make silently.
  useEffect(() => {
    if (!storageReady || storageError || entries.length === 0) return;
    const timer = window.setTimeout(() => { deliverDueReminder(entries); }, 1500);
    return () => window.clearTimeout(timer);
  }, [entries, storageReady, storageError]);

  // Ask the browser not to evict the journal. IndexedDB is best-effort by
  // default, and docs/backup-design.md names eviction as the top risk to this
  // product's core value: months of Reality Checks cannot be re-lived.
  // Fire-and-forget — a storage hint must never block or break the app.
  useEffect(() => {
    if (!storageReady || storageError) return;
    const timer = window.setTimeout(() => { void requestPersistence(); }, 2000);
    return () => window.clearTimeout(timer);
  }, [storageReady, storageError]);

  // SPA view swaps leave keyboard focus stranded on the nav button that was
  // clicked, and screen readers announce nothing — there is no page load to
  // announce. Moving focus to the main region (with tabIndex -1) restores
  // normal tab order from the top of the new content, and the polite live
  // region names the view so the change is heard, not silent. The live text is
  // derived during render rather than set in an effect, so the announcement
  // cannot cause a cascading render.
  const mainRef = useRef<HTMLElement>(null);
  const viewAnnouncement: Record<MainView, string> = {
    reflect: "Reflect — start or continue a reflection",
    check: "Check — reality checks waiting for review",
    learn: "Learn — what your evidence shows",
    history: "History — all reflections",
    settings: "Settings — privacy, backup and AI keys",
  };
  const announcedView = screen.kind === "view" ? viewAnnouncement[screen.view] ?? "" : "";
  useEffect(() => {
    if (screen.kind !== "view") return;
    // Entry, reality-check and completion screens manage their own focus
    // through their headings; only the view swap needs this.
    mainRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen.kind === "view" ? screen.view : null]);

  function switchView(next: MainView): void {
    setScreen({ kind: "view", view: next });
  }

  function handleNew(mode: ReflectionMode = "full", seed?: string): void {
    setNewMode(mode);
    setNewSeed(seed ?? "");
    setScreen({ kind: "new" });
  }

  function handleStart(situation: string, mode: ReflectionMode, offline = false): void {
    // Quick is its own product: the four-question flow is always hand-written,
    // on-device and fast. Guided AI is a Full-reflection capability.
    // ReflectJob guardrail: guided AI stays off until HANDWRITTEN_THRESHOLD
    // hand-written entries (productContract.ts).
    // The entry form disables the AI path while locked; this is defense in
    // depth — a locked AI request becomes a hand-written (local) entry.
    const useLocal = mode === "quick" || offline || localOnly || !aiUnlocked(entries);
    if (mode !== "quick" && !offline && !localOnly && !aiUnlocked(entries)) {
      // Copy comes from the contract's own helper so the number it quotes can
      // never drift from HANDWRITTEN_THRESHOLD — this toast used to say "after
      // 3" while the contract, its tests and the README all said one.
      setToast({ message: aiLockedCopy(entries) });
    }
    const entry = startEntry(situation, mode, useLocal ? "local" : "ai");
    if (isOutcomeStudyOptIn()) logOutcomeStudyEvent({ type: "reflection_started", mode });
    setScreen({ kind: "entry", id: entry.id });
  }

  function handleSelect(id: string): void {
    setScreen({ kind: "entry", id });
  }

  function handleRealityCheck(id: string): void {
    setScreen({ kind: "reality-check", id });
  }

  function handleDelete(id: string): void {
    const index = entries.findIndex((entry) => entry.id === id);
    const deleted = index >= 0 ? entries[index] : null;
    if (!deleted) return;

    // Corrections carry verbatim text copied out of the reflection that
    // produced them, so they are part of what "delete this reflection" means.
    // They are purged alongside it — and restored by undo, or Undo would
    // silently return a reflection whose corrections had vanished.
    const removedKeys = correctionsReferencing(corrections, id);
    const removedCorrections = corrections.filter((c) => removedKeys.has(c.key));
    const purgedCorrections = corrections.filter((c) => !removedKeys.has(c.key));

    deleteEntry(id);
    setCorrections(purgedCorrections);
    if (screen.kind !== "view" && screen.kind !== "new" && screen.id === id) setScreen({ kind: "view", view: "reflect" });
    setToast({
      message: removedCorrections.length > 0
        ? "Reflection deleted, along with the corrections you made from it."
        : "Reflection deleted.",
      actionLabel: "Undo",
      onAction: () => {
        setEntries((current) => {
          if (current.some((entry) => entry.id === deleted.id)) return current;
          const restored = [...current];
          restored.splice(Math.min(index, restored.length), 0, deleted);
          return restored;
        });
        if (removedCorrections.length > 0) {
          setCorrections((current) => {
            const present = new Set(current.map((c) => c.key));
            return [...current, ...removedCorrections.filter((c) => !present.has(c.key))];
          });
        }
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
    // A finished reflection lands on the completion state — a clear "you're
    // done", not a dense summary page to inspect. "View full evidence" opens
    // the entry from there.
    setScreen({ kind: "complete", id });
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

  function handleDismissInsight(
    insight: LearningInsight,
    detail?: { reason?: string; replacement?: string },
  ): void {
    const at = new Date().toISOString();
    // A reason the user actually wrote is the whole point of the correction —
    // it is what Reflect reads next time something similar shows up. The old
    // fixed string made every rejection indistinguishable and meaningless.
    const reason = detail?.reason?.trim() ? detail.reason.trim() : "User asked to stop showing this learning insight.";
    const replacement = detail?.replacement?.trim() ? detail.replacement.trim() : null;
    handleDismissCorrection({
      key: insight.key,
      kind: "pattern",
      rejectedAt: at,
      timestamp: at,
      reason,
      rejectedInterpretation: insight.headline,
      affectedPatterns: [insight.category],
      replacementUnderstanding: replacement,
    });
  }

  /** Confirming a reading is the opposite verdict — it withdraws nothing. */
  function handleAcceptInsight(insight: LearningInsight): void {
    const at = new Date().toISOString();
    setCorrections((current) => {
      // Replacing any earlier rejection of the same claim: the user's latest
      // word on it is the one that counts.
      const without = current.filter((c) => c.key !== insight.key);
      return [...without, {
        key: insight.key,
        kind: "accepted" as const,
        rejectedAt: at,
        timestamp: at,
        reason: "User confirmed this reading.",
        rejectedInterpretation: insight.headline,
        affectedPatterns: [insight.category],
        replacementUnderstanding: null,
      }];
    });
    setToast({ message: "Kept. Reflect will keep showing readings like this one." });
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

  const currentView: MainView = screen.kind === "view" ? screen.view : "reflect";

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      {/* The standalone app draws under the notch and the home indicator
          (viewportFit: "cover"), so the insets have to be honoured here or
          the first line of the header sits behind the clock. Outside a
          standalone app the insets are zero and this is just py-3. */}
      <header
        className="sticky top-0 z-10 border-b border-border bg-background/95 px-4 py-3 backdrop-blur-sm sm:px-6"
        style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top, 0px))" }}
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3">
          <button type="button" onClick={() => switchView("reflect")} className="flex items-center gap-2.5 text-left">
            <Image src="/logo.svg" alt="" width={32} height={32} className="h-8 w-8 rounded-lg" aria-hidden="true" />
            <span><span className="block text-sm font-semibold tracking-tight">Reflect</span><span className="block text-[10px] text-muted">Make space for a better read</span></span>
          </button>
          <div className="ml-auto min-w-0 max-w-full overflow-x-auto">
            <MainNav view={currentView} dueCount={due.length} onChange={switchView} />
          </div>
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

      {/* The connection dropped; the journal did not. */}
      <OfflineBanner />

      <main
        id="main-content"
        ref={mainRef}
        tabIndex={-1}
        className="flex-1 overflow-y-auto outline-none"
        style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom, 0px))" }}
      >
        <div aria-live="polite" className="sr-only">{announcedView}</div>
        {screen.kind === "reality-check" && selectedEntry ? (
          <RealityCheckView
            key={selectedEntry.id}
            entry={selectedEntry}
            allEntries={entries}
            onSaveReview={handleSaveReview}
            onResolvePrediction={handleResolvePrediction}
            onSetFollowUp={handleUpdateFollowUp}
            onDone={() => switchView(due.length > 0 ? "check" : "reflect")}
            onOpenReflection={handleSelect}
          />
        ) : screen.kind === "complete" && selectedEntry ? (
          <CompletionView
            key={selectedEntry.id}
            summary={selectedEntry.summary!}
            prediction={selectedEntry.prediction ?? null}
            mode={selectedEntry.mode ?? "full"}
            onDone={() => switchView("reflect")}
            onViewEvidence={() => handleSelect(selectedEntry.id)}
          />
        ) : screen.kind === "entry" && selectedEntry ? (
          selectedEntry.mode === "quick" && selectedEntry.reflectionEngine === "local" && selectedEntry.status === "in_progress" ? (
            <QuickReflection
              key={selectedEntry.id}
              entry={selectedEntry}
              onAppendMessage={appendMessage}
              onComplete={handleCompleteEntry}
              onLockPrediction={handleSavePrediction}
              onSetFollowUp={handleUpdateFollowUp}
              onUpdateContext={updateContext}
              evidenceNote={quickEvidenceNote}
              predictionNote={quickPredictionNote}
            />
          ) : selectedEntry.reflectionEngine === "local" ? (
            <LocalReflection
                key={selectedEntry.id}
                entry={selectedEntry}
                entries={entries}
                corrections={corrections}
                onAppendMessage={appendMessage}
                onComplete={(id, summary, generation) => { handleCompleteEntry(id, summary, generation); }}
                onUpdateFollowUp={handleUpdateFollowUp}
                onSavePrediction={handleSavePrediction}
                calibrationFeedbackDisabled={calibrationFeedbackDisabled}
                onOpenRealityCheck={handleRealityCheck}
                onUpdateContext={updateContext}
                onDismissPattern={handleDismissBias}
              />
          ) : (
          <ReflectionSession key={selectedEntry.id} entry={selectedEntry} entries={entries} corrections={corrections} apiKey={apiKey} onContinueByHand={continueByHand} onAppendMessage={appendMessage} onCompleteEntry={handleCompleteEntry} onUpdateFollowUp={handleUpdateFollowUp} onSavePrediction={handleSavePrediction} calibrationFeedbackDisabled={calibrationFeedbackDisabled} onOpenRealityCheck={handleRealityCheck} onDismissPattern={handleDismissBias} onError={(message) => setToast({ message })} />
          )
        ) : screen.kind === "new" ? (
          <NewEntryForm key={newSeed} initialMode={newMode} initialSituation={newSeed} allowOffline handwrittenTotal={handwrittenCount(entries)} forceLocal={localOnly} onSubmit={handleStart} />
        ) : screen.kind === "view" && screen.view === "history" ? (
          <HistoryView entries={entries} selectedId={null} onSelect={handleSelect} onDelete={handleDelete} onNew={handleNew} onRealityCheck={handleRealityCheck} />
        ) : screen.kind === "view" && screen.view === "check" ? (
          due.length > 0 ? (
            <CheckView entries={entries} onRealityCheck={handleRealityCheck} onNew={() => handleNew("quick")} />
          ) : (
            <div className="mx-auto flex max-w-2xl flex-col items-center gap-3 p-10 text-center animate-fade-in" data-testid="check-empty">
              <p className="text-3xl opacity-70">✓</p>
              <h1 className="text-xl font-semibold tracking-tight">Nothing to check right now</h1>
              <p className="max-w-md text-sm leading-relaxed text-muted">
                When a prediction or check-in comes due, it appears here as a quick Reality Check.
                Until then, the loop lives on the Reflect tab.
              </p>
              <button type="button" onClick={() => switchView("reflect")} className="mt-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white hover:bg-accent-hover">
                Back to Reflect
              </button>
            </div>
          )
        ) : screen.kind === "view" && screen.view === "learn" ? (
          <LearnView
            entries={entries}
            corrections={corrections}
            onSelect={handleSelect}
            onDismissInsight={handleDismissInsight}
            onAcceptInsight={handleAcceptInsight}
            onDismissPattern={handleDismissCorrection}
            onUseTakeaway={(insight) => handleNew("quick", insight.takeaway ?? undefined)}
            onNew={() => handleNew("quick")}
          />
        ) : screen.kind === "view" && screen.view === "settings" ? (
          <SettingsView entries={entries} setEntries={setEntries} corrections={corrections} setCorrections={setCorrections} apiKey={apiKey} setApiKey={setApiKey} storageMode={storageMode} onRememberChange={setRememberOnDevice} onForgetKey={forgetApiKey} localOnly={localOnly} setLocalOnly={setLocalOnly} />
        ) : (
          <>
            {showOnboarding && <OnboardingPanel onDismiss={() => setOnboardingDismissed(true)} />}
            <HomeView entries={entries} onNew={handleNew} onSelect={handleSelect} onRealityCheck={handleRealityCheck} startAsSecondary={showOnboarding} />
          </>
        )}
      </main>
      {toast && <Toast message={toast.message} actionLabel={toast.actionLabel} onAction={toast.onAction} onDismiss={() => setToast(null)} />}
      <ServiceWorkerRegistrar />
    </div>
  );
}
