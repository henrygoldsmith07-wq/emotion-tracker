// adaptivePrompt.ts — reflections that learn from your own history.
//
// Once Reflect has evidence about repeated patterns, the current reflection
// should not pretend it is the first one. This module produces ONE short note
// for the prompt the user is on, drawn strictly from their own past Reality
// Checks:
//
//   - a repeated assumption that reality has contradicted before
//   - a repeated assumption with too little evidence to call a pattern
//   - a habit of overestimating negative outcomes (prompt for a probability)
//
// Rules: one note at a time (never a wall of history), never preachy, never
// repeats a dismissed/corrected interpretation, and absent entirely below the
// evidence floor. Correlation is never presented as prediction.

import type { Entry } from "./types";
import { type Correction, CORRECTION_SEMANTIC_THRESHOLD } from "./corrections";
import { detectRecurringAssumptions } from "./longitudinal";
import { embeddingSimilarity } from "./semantic";
import { MIN_EVIDENCE_FOR_ANY_CLAIM, MIN_EVIDENCE_FOR_STRONG_CLAIM } from "./learningInsights";

export interface EvidenceNote {
  /** Stable key for tests and dedup. */
  key: string;
  /** The one sentence shown inline with the current question. */
  text: string;
  /** How many cases back it. */
  evidenceCount: number;
}

function dismissedByCorrection(
  text: string,
  corrections: readonly Correction[],
): boolean {
  return corrections.some((c) => {
    const target = c.rejectedInterpretation ?? c.reason ?? "";
    return target && embeddingSimilarity(text, target) >= CORRECTION_SEMANTIC_THRESHOLD;
  });
}

/**
 * The note for the current reflection's assumption step, or null when there is
 * no evidence worth surfacing. `currentText` is what the user has typed so far
 * in this reflection; when it is empty the note is about the general pattern.
 */
export function assumptionEvidenceNote(
  entries: readonly Entry[],
  corrections: readonly Correction[] = [],
  currentText = "",
): EvidenceNote | null {
  const groups = detectRecurringAssumptions(entries, 0.4);
  const nowNorm = currentText.trim().toLowerCase();

  for (const group of groups) {
    if (group.count < MIN_EVIDENCE_FOR_ANY_CLAIM) continue;
    if (dismissedByCorrection(group.representative, corrections)) continue;

    const members = group.members.map((m) => entries.find((e) => e.id === m.entryId)).filter((x): x is Entry => Boolean(x));
    const checked = members.filter((e) => e.longitudinalReview?.assumptionVerdict);
    const contradicted = checked.filter((e) =>
      ["unsupported", "partial"].includes(e.longitudinalReview!.assumptionVerdict!),
    );

    // Only talk about THIS kind of assumption: if the user has typed something
    // already, the group must relate to it; otherwise surface the top pattern.
    const relatesToCurrent =
      !nowNorm ||
      group.members.some((m) => {
        const a = m.assumption.toLowerCase();
        return a.slice(0, 24) === nowNorm.slice(0, 24) || nowNorm.includes(a.slice(0, 18)) || a.includes(nowNorm.slice(0, 18));
      });
    if (!relatesToCurrent) continue;

    if (contradicted.length >= MIN_EVIDENCE_FOR_ANY_CLAIM) {
      return {
        key: `note:contradicted:${group.count}`,
        text: `Last time a version of this assumption came up ${checked.length > 1 ? `(${checked.length} times, ${contradicted.length} of them contradicted)` : ""} reality contradicted it. What evidence is different this time?`,
        evidenceCount: contradicted.length,
      };
    }

    if (checked.length < MIN_EVIDENCE_FOR_STRONG_CLAIM && group.count >= MIN_EVIDENCE_FOR_ANY_CLAIM) {
      return {
        key: `note:weak:${group.count}`,
        text: `This looks similar to ${group.count - 1} earlier situation${group.count - 1 === 1 ? "" : "s"}, but only ${checked.length} ${checked.length === 1 ? "has" : "have"} enough follow-up evidence to judge — not enough to call it a pattern.`,
        evidenceCount: checked.length,
      };
    }
  }
  return null;
}

/**
 * Probability nudge for users who repeatedly expect worse outcomes than
 * reality delivers. Only appears once pessimistic forecasts have actually
 * been checked and mostly missed.
 */
export function negativeExpectationNote(entries: readonly Entry[]): EvidenceNote | null {
  const doom = entries.filter(
    (e) =>
      e.prediction &&
      !e.prediction.withdrawnAt &&
      e.prediction.direction === "worsen" &&
      e.prediction.outcome != null,
  );
  const checked = doom.filter((e) => e.prediction!.outcome !== "partial");
  if (checked.length < MIN_EVIDENCE_FOR_ANY_CLAIM) return null;
  const missed = checked.filter((e) => e.prediction!.outcome === "not_happened").length;
  if (missed / checked.length < 0.5) return null;

  return {
    key: `note:negative:${doom.length}`,
    text: `You have expected the worst ${doom.length} times and reality confirmed it in ${checked.length - missed} of the ${checked.length} you checked. What probability would you give this before seeing the outcome?`,
    evidenceCount: checked.length,
  };
}

/** The single note to show on the prediction step, or null. */
export function predictionEvidenceNote(entries: readonly Entry[]): EvidenceNote | null {
  return negativeExpectationNote(entries);
}
