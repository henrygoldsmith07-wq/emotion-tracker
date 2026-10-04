import type { Entry, LongitudinalReview, Message, PredictionDirection, PredictionOutcome, PredictionRecord, ReflectionMode, ReflectionSummary } from "./types";
import { SCORING_VERSION } from "./predictionScoring";
import { canResolvePrediction, canSupersedePrediction, isFuturePredictionWindow } from "./predictionPolicy";

type SetEntries = (value: Entry[] | ((current: Entry[]) => Entry[])) => void;

export const MAX_CONTINUOUS_REFLECTION_MS = 2 * 60 * 60 * 1000;

/** Wall-clock completion time is only meaningful for a continuous session.
 * If a reflection was left open and resumed much later, omit the sample rather
 * than claiming the idle gap was time spent reflecting. */
export function reflectionDurationMs(createdAt: string, completedAtMs = Date.now()): number | undefined {
  const startedAtMs = Date.parse(createdAt);
  const elapsed = completedAtMs - startedAtMs;
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > MAX_CONTINUOUS_REFLECTION_MS) return undefined;
  return elapsed;
}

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
        const durationMs = reflectionDurationMs(e.createdAt);
        return {
          ...e,
          summary,
          status: "complete" as const,
          durationMs,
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
   * Lock a forecast, or supersede one. Immutability rules (deliberate):
   * - The FIRST save is the explicit lock — statement, target outcome,
   *   probability, window end, resolution rule and direction freeze there.
   * - A locked record is NEVER edited or overwritten, whether resolved or not.
   * - Changing your mind BEFORE windowEndsAt creates a NEW PredictionRecord
   *   with a NEW id; the earlier commitment moves to predictionHistory with
   *   withdrawnAt set — still counted as made, never scored, never deleted.
   * - Past the window end (or after resolution) nothing can change at all:
   *   a maturing forecast cannot be dodged by withdrawing it late.
   */
  function savePrediction(
    id: string,
    patch: Partial<Pick<PredictionRecord, "statement" | "confidence" | "direction" | "contextTag" | "targetOutcome" | "windowEndsAt" | "resolutionRule" | "studyArm">>,
  ) {
    setEntries((current) =>
      current.map((e) => {
        if (e.id !== id) return e;
        const cur = e.prediction;
        const nowIso = new Date().toISOString();

        if (!cur) {
          // ── LOCK ──
          const next: PredictionRecord = {
            schemaVersion: 2,
            id: newId(),
            entryId: e.id,
            createdAt: nowIso,
            statement: (patch.statement ?? e.summary?.trace.predictedOutcome ?? "").trim(),
            // targetOutcome is stored exactly as written. It used to be
            // backfilled from the statement when blank, which meant a record
            // could carry an outcome criterion the user never actually wrote —
            // and the field's whole job is to be the crisp, observable test
            // that "it happened" is judged against. Blank stays blank and is
            // surfaced as blank; scoring never depended on it (binaryPairs
            // gates on the statement), so nothing is silently re-scored.
            targetOutcome: (patch.targetOutcome ?? "").trim(),
            windowEndsAt: patch.windowEndsAt !== undefined ? patch.windowEndsAt : (e.summary?.trace.followUpAt ?? null),
            confidence: patch.confidence !== undefined ? patch.confidence : null,
            resolutionRule: patch.resolutionRule !== undefined ? patch.resolutionRule : null,
            direction: (patch.direction ?? null) as PredictionDirection | null,
            contextTag: patch.contextTag !== undefined ? patch.contextTag : null,
            outcome: null,
            resolvedAt: null,
            notes: null,
            withdrawnAt: null,
            scoringVersion: SCORING_VERSION,
            studyArm: patch.studyArm ?? null,
          };
          // A lock needs the commitment itself. targetOutcome used to be required here
          // too, but nothing in the UI asks for it — PredictionCard only warns
          // when one is supplied and turns out to be unfalsifiable — so the
          // requirement silently rejected Quick-flow locks that were otherwise
          // complete, and a backfill hid it by copying the statement across.
          if (!next.statement) return e; // a lock without content is not a lock
          if (!isFuturePredictionWindow(next.windowEndsAt)) return e; // prospective forecasts need a real future horizon
          return { ...e, prediction: next };
        }

        // ── immutability guards ──
        if (!canSupersedePrediction(cur)) return e;

        // ── CHANGE OF MIND → new record, old one preserved & withdrawn ──
        const statement = (patch.statement ?? cur.statement).trim();
        const targetOutcome = (patch.targetOutcome ?? cur.targetOutcome).trim();
        if (!statement) return e;
        const withdrawn: PredictionRecord = { ...cur, withdrawnAt: nowIso };
        const next: PredictionRecord = {
          ...cur,
          id: newId(), // new commitment, new identity — the evaluated record keeps its own
          createdAt: nowIso,
          statement,
          targetOutcome,
          windowEndsAt: patch.windowEndsAt !== undefined ? patch.windowEndsAt : cur.windowEndsAt,
          confidence: patch.confidence !== undefined ? patch.confidence : cur.confidence,
          resolutionRule: patch.resolutionRule !== undefined ? patch.resolutionRule : cur.resolutionRule,
          direction: (patch.direction ?? cur.direction) as PredictionDirection | null,
          contextTag: patch.contextTag !== undefined ? patch.contextTag : cur.contextTag,
          outcome: null,
          resolvedAt: null,
          notes: null,
          withdrawnAt: null,
          scoringVersion: SCORING_VERSION,
        };
        if (!isFuturePredictionWindow(next.windowEndsAt)) return e;
        const history = [...(e.predictionHistory ?? []), withdrawn];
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
        if (e.id !== id || !e.prediction || !canResolvePrediction(e.prediction)) return e;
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

  function continueByHand(id: string) {
    setEntries((current) =>
      current.map((e) => (e.id === id ? { ...e, reflectionEngine: "local" as const } : e)),
    );
  }

  /** Persist optional context chips (where/how/who/state). */
  function updateContext(id: string, context: import("./types").ReflectionContext) {
    setEntries((current) =>
      current.map((e) => (e.id === id ? { ...e, context } : e)),
    );
  }

  function deleteEntry(id: string) {
    setEntries((current) => current.filter((e) => e.id !== id));
  }

  return { startEntry, appendMessage, completeEntry, updateFollowUp, savePrediction, resolvePrediction, updateLongitudinalReview, clearLongitudinalReview, continueByHand, updateContext, deleteEntry };
}
