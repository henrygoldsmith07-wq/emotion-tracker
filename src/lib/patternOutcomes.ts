// patternOutcomes.ts — recurring assumptions paired with what actually happened.
//
// WHY THIS EXISTS
// Pattern detection answers "what keeps coming up". It is frequency counting,
// and frequency counting has a blind spot that matters enormously here: a
// pattern that recurs five times and was later SUPPORTED five times and a
// pattern that recurs five times and was UNSUPPORTED five times look identical
// to `patternEvidence.ts`. Both score `count: 5`.
//
// The second one is the most valuable thing in the product. "Readings shaped
// like this have not held five times" is actionable; "this keeps coming up" is
// not. Without per-pattern outcomes, the calibration report can only ever say
// *that* you are sometimes wrong (a global rate, `calibrationFor`), never
// *where* — so the user learns a number and changes nothing.
//
// HONESTY RULES (these mirror predictionScoring.ts exactly, on purpose)
// - Wilson 95% intervals on every rate. 1/1 and 20/20 must not look alike.
// - `reportable` is false below the floor. Below it, `unsupportedRate` is
//   still returned as a number for internal use, but `note` says nothing and
//   the UI must not show a percentage. Withheld, not dressed up.
// - "partial" is carried separately and never folded into either bucket.
// - Nothing here is a diagnosis, a trait, or advice about the person.

import type { Entry } from "./types";
import { detectRecurringAssumptions } from "./longitudinal";
import { wilsonInterval } from "./predictionScoring";
import { norm } from "./tokens";

/** Same floor the rest of the calibration stack uses. Below it: no claim. */
export const OUTCOME_FLOOR = 5;

export type OutcomeVerdict = "supported" | "partial" | "unsupported";

export interface PatternOutcome {
  /** Stable key, matching patternEvidence's `assumption:` prefix convention. */
  key: string;
  label: string;
  /** Reviewed entries whose assumptions fell into this group. */
  n: number;
  supported: number;
  partial: number;
  unsupported: number;
  /** unsupported ÷ n (partials excluded from the ratio, counted in n). */
  unsupportedRate: number | null;
  ci: [number, number] | null;
  entryIds: string[];
  /** True only at or above OUTCOME_FLOOR. Below it, no percentage is shown. */
  reportable: boolean;
  /** Honest, hedged, never a verdict about the person. */
  note: string;
}

function verdictOf(entry: Entry): OutcomeVerdict | null {
  const v = entry.longitudinalReview?.assumptionVerdict;
  if (v === "supported" || v === "partial" || v === "unsupported") return v;
  return null;
}

/**
 * Group every REVIEWED reflection by which recurring assumption it turned on,
 * then report how those readings held up.
 *
 * `entries` may be any slice; only entries carrying an assumption verdict
 * contribute to n, so an unreviewed reflection never inflates the denominator.
 */
export function assumptionOutcomePatterns(
  entries: Entry[],
  opts: { floor?: number } = {},
): PatternOutcome[] {
  const floor = Math.max(2, opts.floor ?? OUTCOME_FLOOR);
  const reviewed = entries.filter((e) => e.summary && verdictOf(e));
  if (reviewed.length === 0) return [];

  // Group the reviewed entries' assumptions with the same detector the rest of
  // the app uses, so a group here is the SAME group shown in Patterns.
  const groups = detectRecurringAssumptions(reviewed);
  const out: PatternOutcome[] = [];

  for (const g of groups) {
    const entryIds = [...new Set(g.members.map((m) => m.entryId))];
    const verdicts = entryIds
      .map((id) => reviewed.find((e) => e.id === id))
      .map((e) => (e ? verdictOf(e) : null))
      .filter((v): v is OutcomeVerdict => v !== null);

    if (verdicts.length === 0) continue;
    const supported = verdicts.filter((v) => v === "supported").length;
    const partial = verdicts.filter((v) => v === "partial").length;
    const unsupported = verdicts.filter((v) => v === "unsupported").length;
    // Partial is neither a hit nor a miss; excluding it from the ratio keeps
    // the rate honest instead of forcing it to 0 or 1.
    const decided = supported + unsupported;
    const rate = decided > 0 ? unsupported / decided : null;
    const reportable = verdicts.length >= floor;

    let note: string;
    if (!reportable) {
      note = `Only ${verdicts.length} reviewed reflection${verdicts.length === 1 ? "" : "s"} turned on this — not enough to say whether it holds.`;
    } else if (rate === null) {
      note = `${verdicts.length} reviewed, none resolved either way yet.`;
    } else if (rate === 0) {
      note = `Held up in all ${supported} reviewed reflection${supported === 1 ? "" : "s"} that turned on it.`;
    } else if (rate >= 0.75) {
      note = `Did not hold in ${unsupported} of ${decided} reviewed reflection${decided === 1 ? "" : "s"} that turned on it.`;
    } else if (rate >= 0.5) {
      note = `Held in ${supported} of ${decided} reviewed reflection${decided === 1 ? "" : "s"} that turned on it.`;
    } else {
      note = `Held in ${supported} of ${decided} reviewed reflection${decided === 1 ? "" : "s"} that turned on it.`;
    }

    out.push({
      key: `assumption:${norm(g.representative).slice(0, 80)}`,
      label: g.representative.slice(0, 80),
      n: verdicts.length,
      supported,
      partial,
      unsupported,
      unsupportedRate: rate,
      ci: rate != null ? wilsonInterval(unsupported, decided) : null,
      entryIds,
      reportable,
      note,
    });
  }

  // Most contradicted first, then by evidence, then alphabetically so the
  // ordering is stable across renders.
  return out.sort(
    (a, b) =>
      Number(b.reportable) - Number(a.reportable) ||
      (b.unsupportedRate ?? -1) - (a.unsupportedRate ?? -1) ||
      b.n - a.n ||
      a.key.localeCompare(b.key),
  );
}

/**
 * The single most contradicted reviewable pattern — the highest-value line in
 * the whole product, or null when nothing is reportable yet.
 */
export function topContradictedPattern(entries: Entry[], opts: { floor?: number } = {}): PatternOutcome | null {
  return assumptionOutcomePatterns(entries, opts).find((p) => p.reportable && (p.unsupportedRate ?? 0) > 0) ?? null;
}

/**
 * Outcome-based contradictions, keyed by entry id. Used to strengthen a
 * pattern's evidence status: an assumption the user later marked UNSUPPORTED
 * is a genuine counter-example, and it counts even though the lexical
 * contradiction detector in longitudinal.ts (which only sees negation and
 * valence flips) almost never fires.
 */
export function outcomeCounterExamples(entries: Entry[]): Set<string> {
  const ids = new Set<string>();
  for (const e of entries) {
    if (e.longitudinalReview?.assumptionVerdict === "unsupported") ids.add(e.id);
  }
  return ids;
}

/** One honest sentence summarising where readings are landing, or null. */
export function outcomePatternSummary(patterns: PatternOutcome[]): string | null {
  const reportable = patterns.filter((p) => p.reportable);
  if (reportable.length === 0) {
    const thin = patterns.reduce((s, p) => s + p.n, 0);
    return thin === 0
      ? null
      : `Not enough reviewed reflections yet to say whether recurring readings hold — ${thin} so far.`;
  }
  const top = reportable[0];
  return `${top.note} ${reportable.length} recurring reading${reportable.length === 1 ? "" : "s"} have enough history to judge.`;
}