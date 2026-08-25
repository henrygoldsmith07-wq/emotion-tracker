import type { Entry, LongitudinalReview, Message, PredictionDirection, PredictionOutcome, PredictionRecord, ReflectionMode, ReflectionSummary } from "./types";

type SetEntries = (value: Entry[] | ((current: Entry[]) => Entry[])) => void;

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function deriveTitle(situation: string): string {
  const firstLine = situation.trim().split("\n")[0];
  return firstLine.length > 60 ? `${firstLine.slice(0, 60)}...` : firstLine || "Untitled reflection";
}

export function useEntries(entries: Entry[], setEntries: SetEntries) {
  function startEntry(situation: string, mode: ReflectionMode = "full", reflectionEngine: "local" | "ai" = "ai"): Entry {
    const entry: Entry = {
      id: newId(),
      createdAt: new Date().toISOString(),
      title: deriveTitle(situation),
      messages: [{ role: "user", content: situation }],
      summary: null,
      status: "in_progress",
      mode,
      reflectionEngine,
    };
    setEntries((current) => [entry, ...current]);
    return entry;
  }

  function appendMessage(id: string, message: Message) {
    setEntries((current) =>
      current.map((e) => (e.id === id ? { ...e, messages: [...e.messages, message] } : e)),
    );
  }

  function completeEntry(id: string, summary: ReflectionSummary, generation?: import("./types").GenerationMetadata) {
    setEntries((current) =>
      current.map((e) => {
        if (e.id !== id) return e;
        // Wall-clock reflection time, for longitudinal time-per-reflection metrics.
        const durationMs = Date.now() - Date.parse(e.createdAt);
        return {
          ...e,
          summary,
          status: "complete" as const,
          durationMs: Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : undefined,
          generation: generation ?? e.generation,
        };
      }),
    );
  }

  function updateFollowUp(id: string, at: string | null, note: string | null) {
    setEntries((current) =>
      current.map((e) => {
        if (e.id !== id || !e.summary) return e;
        return {
          ...e,
          summary: {
            ...e.summary,
            trace: { ...e.summary.trace, followUpAt: at, followUpNote: note },
          },
        };
      }),
    );
  }

  /**
   * Lock or revise the prediction record. The FIRST save freezes the record:
   * id, createdAt, statement and confidence are written once. A later save
   * BEFORE resolution archives the previous version into predictionHistory
   * (append-only) — the original is never rewritten in place. After
   * resolution the record is immutable; edits are refused outright.
   */
  function savePrediction(
    id: string,
    patch: Partial<Pick<PredictionRecord, "statement" | "confidence" | "direction" | "contextTag" | "targetOutcome" | "windowEndsAt" | "resolutionRule">>,
  ) {
    setEntries((current) =>
      current.map((e) => {
        if (e.id !== id) return e;
        // Frozen means frozen: no post-resolution edits, not even revisions.
        if (e.prediction?.resolvedAt) return e;
        const next: PredictionRecord = {
          schemaVersion: 2,
          id: e.prediction?.id ?? newId(),
          entryId: e.id,
          createdAt: e.prediction?.createdAt ?? new Date().toISOString(),
          statement: (patch.statement ?? e.prediction?.statement ?? e.summary?.trace.predictedOutcome ?? "").trim(),
          targetOutcome: (patch.targetOutcome ?? e.prediction?.targetOutcome ?? "").trim() || (patch.statement ?? e.summary?.trace.predictedOutcome ?? "").trim(),
          windowEndsAt: patch.windowEndsAt !== undefined ? patch.windowEndsAt : (e.prediction?.windowEndsAt ?? e.summary?.trace.followUpAt ?? null),
          confidence: patch.confidence !== undefined ? patch.confidence : (e.prediction?.confidence ?? null),
          resolutionRule: patch.resolutionRule !== undefined ? patch.resolutionRule : (e.prediction?.resolutionRule ?? null),
          direction: (patch.direction ?? e.prediction?.direction ?? null) as PredictionDirection | null,
          contextTag: patch.contextTag !== undefined ? patch.contextTag : (e.prediction?.contextTag ?? null),
          outcome: null,
          resolvedAt: null,
          notes: null,
        };
        const history = e.prediction ? [...(e.predictionHistory ?? []), e.prediction] : (e.predictionHistory ?? []);
        return { ...e, prediction: next, predictionHistory: history };
      }),
    );
  }

  /**
   * Resolve a prediction ONCE the window has passed. Write-once by design:
   * a second call cannot overwrite the recorded outcome, so scoring always
   * compares the frozen at-prediction-time probability with what happened.
   */
  function resolvePrediction(id: string, result: { outcome: PredictionOutcome; notes?: string | null }) {
    setEntries((current) =>
      current.map((e) => {
        if (e.id !== id || !e.prediction || e.prediction.resolvedAt) return e;
        return {
          ...e,
          prediction: {
            ...e.prediction,
            outcome: result.outcome,
            resolvedAt: new Date().toISOString(),
            notes: result.notes ?? null,
          },
        };
      }),
    );
  }

  function updateLongitudinalReview(id: string, patch: Partial<LongitudinalReview>) {
    setEntries((current) =>
      current.map((e) => {
        if (e.id !== id) return e;
        const prev: LongitudinalReview = e.longitudinalReview ?? {
          actualActionTaken: null,
          actualOutcome: null,
          assumptionVerdict: null,
          calibrationNote: null,
          reviewedAt: null,
          predictionRating: null,
          nextTimePrediction: null,
        };
        const next: LongitudinalReview = {
          ...prev,
          ...patch,
          reviewedAt: patch.reviewedAt ?? new Date().toISOString(),
        };
        return { ...e, longitudinalReview: next };
      }),
    );
  }

  function clearLongitudinalReview(id: string) {
    setEntries((current) => current.map((e) => (e.id === id ? { ...e, longitudinalReview: null } : e)));
  }

  function deleteEntry(id: string) {
    setEntries((current) => current.filter((e) => e.id !== id));
  }

  return { startEntry, appendMessage, completeEntry, updateFollowUp, savePrediction, resolvePrediction, updateLongitudinalReview, clearLongitudinalReview, deleteEntry };
}
