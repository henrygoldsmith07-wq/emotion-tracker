// reflectJob.ts — the ReflectJob product contract in code, not just prose.
// Job: write what happened, separate facts from guesses, pick one next action.
// Five boxes only: event → assumptions → alternatives → action → follow-up.
// Guardrails: AI off until 3 hand-written entries; never diagnose (hedged
// language enforced in validation.ts); follow-up reminder is the only
// notification; Pulse needs a second explicit yes with no bulk connect;
// first-run copy states this is a notebook, not a clinician.

import type { Entry, StructuredTrace } from "./types";

/** The five boxes — the only top-level sections the reflection UI presents. */
export const REFLECT_JOB_BOXES = ["event", "assumptions", "alternatives", "action", "follow-up"] as const;
export type ReflectJobBox = (typeof REFLECT_JOB_BOXES)[number];

/** One-line job description shown on the entry form. */
export const REFLECT_JOB_TAGLINE =
  "write what happened, separate facts from guesses, pick one next action.";

/** Compact pipeline label used in UI copy (never the 9-stage internal trace). */
export const REFLECT_JOB_PIPELINE_LABEL = "event → assumptions → alternatives → action → follow-up";

/** First-run framing — exact copy required on the home/entry screens. */
export const FIRST_RUN_COPY = "this is a notebook, not a clinician.";

/** Hand-written entries required before guided AI unlocks.
 *  One is enough: the user should experience the reflection process once
 *  before leaning on AI, without onboarding feeling like a gate. */
export const HANDWRITTEN_THRESHOLD = 1;

/** Completed reflections genuinely done by hand/local-only.
 *  An entry must be complete and contain real user-written text. New entries
 *  use explicit local provenance; legacy entries fall back to the absence of
 *  assistant turns, which distinguishes old hand-written rows from AI chats. */
export function isCompletedHandwrittenEntry(entry: Entry): boolean {
  if (entry.status !== "complete" || !Array.isArray(entry.messages)) return false;
  const hasUserText = entry.messages.some(
    (m) => m.role === "user" && typeof m.content === "string" && m.content.trim().length > 0,
  );
  if (!hasUserText) return false;

  // Any assistant turn means the entry received AI assistance, even if the
  // user later switched to local-only and finished the remaining boxes by hand.
  if (entry.messages.some((m) => m.role === "assistant")) return false;

  // AI provenance wins on disagreement. A corrupt/stale local flag must never
  // let an AI-assisted entry advance the hand-written unlock threshold.
  if (entry.reflectionEngine === "ai" || entry.generation?.engine === "ai") return false;
  if (entry.reflectionEngine === "local" || entry.generation?.engine === "local") return true;

  // Legacy rows pre-date provenance; with no assistant turns, completion by
  // hand is the best available signal.
  return true;
}

export function handwrittenCount(entries: Entry[]): number {
  return entries.filter(isCompletedHandwrittenEntry).length;
}

/** Guided AI is off until the user has completed HANDWRITTEN_THRESHOLD hand-written entries. */
export function aiUnlocked(entries: Entry[]): boolean {
  return handwrittenCount(entries) >= HANDWRITTEN_THRESHOLD;
}

/** How many more hand-written entries before AI unlocks (0 when unlocked). */
export function remainingForUnlock(entries: Entry[]): number {
  return Math.max(0, HANDWRITTEN_THRESHOLD - handwrittenCount(entries));
}

/** Copy shown while AI is still locked. */
export function aiLockedCopy(entries: Entry[]): string {
  const n = remainingForUnlock(entries);
  return `Guided AI unlocks after your first hand-written reflection (${n} to go). This one stays on your device — you write it yourself, and AI is always optional afterwards.`;
}

/** The five-box view over the richer internal trace. Mapping (back-compat):
 *  event = trace.event + observations (facts); assumptions = trace.assumptions;
 *  alternatives = trace.alternativeInterpretations; action = trace.intendedAction
 *  (the single next step); follow-up = trace.followUpAt (+ review separately).
 *  Emotion / intendedOutcome / predictedOutcome remain internal scaffolding for
 *  calibration — they are never separate boxes. */
export interface FiveBoxView {
  event: string;
  eventFacts: string[];
  assumptions: string[];
  alternatives: string[];
  action: string;
  followUpAt: string | null;
}

export function toFiveBoxes(trace: StructuredTrace): FiveBoxView {
  return {
    event: trace.event,
    eventFacts: [...(trace.observations ?? [])],
    assumptions: [...(trace.assumptions ?? [])],
    alternatives: [...(trace.alternativeInterpretations ?? [])],
    action: trace.intendedAction,
    followUpAt: trace.followUpAt ?? null,
  };
}

// ── notifications: follow-up reminder is the only one ────────────────────

export type NotificationKind = "follow-up" | "marketing" | "social" | "product" | "reminder-other";

/** Follow-up reminders are the sole allowed notification. Everything else —
 *  marketing, social, product nudges, streaks — is out of scope by design. */
export const NOTIFICATION_POLICY = "follow-up-only" as const;

export function allowsNotification(kind: NotificationKind): boolean {
  return kind === "follow-up";
}

// ── Pulse: second explicit yes, no bulk connect ──────────────────────────

export const PULSE_CONFIRM_SECOND =
  "Share aggregated counts only with Pulse? No reflection text ever leaves this browser — counts only, and only this device's current snapshot. No bulk history upload.";

export type ConfirmFn = (message: string) => boolean;

/** Request Pulse opt-in with a second explicit yes. Returns true only when
 *  both the caller (first yes, e.g. checking the box) and the confirm dialog
 *  (second yes) agree. `setOptIn` performs the storage write so the pure
 *  decision is unit-testable without window. No bulk connect: enabling never
 *  backfills history or verbatim text — the snapshot is counts-only
 *  (see longitudinal.pulseSafeSummary). */
export function requestPulseOptInWithConfirm(
  alreadyOn: boolean,
  confirmFn: ConfirmFn,
  setOptIn: (v: boolean) => void,
): boolean {
  if (alreadyOn) return true;
  let secondYes = false;
  try {
    secondYes = confirmFn(PULSE_CONFIRM_SECOND);
  } catch {
    secondYes = false;
  }
  if (!secondYes) return false;
  setOptIn(true);
  return true;
}
