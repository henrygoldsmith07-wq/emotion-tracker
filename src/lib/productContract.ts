// productContract.ts — the single source of truth for product-level facts.
//
// Anything a product decision fixes — how many hand-written reflections before
// guided AI unlocks, what Quick asks, what the pipeline is called, how many
// cases an insight needs — lives here exactly once. User-facing copy, docs,
// comments and tests derive from these values (or assert against them), so the
// README cannot claim one number while the code does another again.

import type { ReflectionMode } from "./types";

/** Hand-written reflections required before guided AI unlocks. One is
 *  deliberate: experience the loop once yourself, then AI is optional. */
export const HANDWRITTEN_THRESHOLD = 1;

/** The Quick flow: three core questions, asked in this order. */
export const QUICK_QUESTION_ORDER = ["happened", "assumption", "next"] as const;

/** Quick asks three questions plus an optional prediction step. */
export const QUICK_CORE_QUESTION_COUNT = QUICK_QUESTION_ORDER.length;

/** Human label for the internal pipeline shown in the everyday UI. The richer
 *  trace (observations, emotion, outcome, predicted outcome, checks) is
 *  scaffolding; the user-facing structure is this five-box sequence. */
export const REFLECT_JOB_PIPELINE_LABEL = "event → assumptions → alternatives → action → follow-up";

/** One-line job description. */
export const REFLECT_JOB_TAGLINE =
  "write what happened, separate facts from guesses, pick one next action.";

/** First-run framing — exact copy required on the home/entry screens. */
export const FIRST_RUN_COPY = "this is a notebook, not a clinician.";

/** Follow-up reminders are the sole allowed notification. */
export const NOTIFICATION_POLICY = "follow-up-only" as const;

/** Evidence tiers for Learn insights. A claim's grammar must match its tier:
 *  below MIN_EVIDENCE_FOR_ANY_CLAIM nothing is claimed at all; below
 *  MIN_EVIDENCE_FOR_STRONG_CLAIM the wording is explicitly tentative; only at
 *  ESTABLISHED_PATTERN_MIN does an insight speak plainly. */
export const MIN_EVIDENCE_FOR_ANY_CLAIM = 2;
export const MIN_EVIDENCE_FOR_STRONG_CLAIM = 3;
export const ESTABLISHED_PATTERN_MIN = 5;

export type EvidenceTier = "too-little" | "early" | "established";

export function evidenceTier(checkedCases: number): EvidenceTier {
  if (checkedCases < MIN_EVIDENCE_FOR_STRONG_CLAIM) return "too-little";
  if (checkedCases < ESTABLISHED_PATTERN_MIN) return "early";
  return "established";
}

/** Tier label shown on an insight card. */
export const EVIDENCE_TIER_LABELS: Record<EvidenceTier, string> = {
  "too-little": "too little evidence",
  early: "early signal",
  established: "established pattern",
};

/** How many observations the Learn synthesis shows at once. */
export const MAX_SYNTHESIZED_INSIGHTS = 5;

/** The two reflection products, described the way the entry screen does. */
export const MODE_DESCRIPTIONS: Record<ReflectionMode, { label: string; detail: string }> = {
  quick: {
    label: "Quick reflection",
    detail: `About a minute · ${QUICK_CORE_QUESTION_COUNT} questions · optional prediction`,
  },
  full: {
    label: "Full reflection",
    detail: "The deep pass · structured boxes · full evidence trail",
  },
};

/** Predictions are prospective: a lock needs a future evaluation date, and the
 *  record is never edited after locking (superseding creates a new record). */
export const PREDICTION_LOCK_COPY =
  "You’ll compare this with reality later, so Reflect keeps the original prediction unchanged once you save it.";
