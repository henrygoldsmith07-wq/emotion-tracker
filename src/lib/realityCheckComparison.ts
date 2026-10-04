// realityCheckComparison.ts — the evidence-gated historical comparison shown
// on the Reality Check result screen.
//
// Pure logic, in the lib layer so its thresholds are unit-tested rather than
// trapped in a client component. The rule is deliberately conservative: a
// comparison is only shown when three or more prior check-ins of a similar
// shape exist. One or two similar cases are anecdotes, not a comparison, and
// the result screen must not imply a pattern the evidence cannot carry.

import type { Entry } from "./types";

/** Minimum prior checked cases before any comparison is shown. */
export const MIN_COMPARISON_CASES = 3;

/** Word-overlap count required to call two assumptions the same shape. */
const SHAPE_WORD_OVERLAP = 2;

/** Historical comparison for the result screen: only when enough prior
 *  checked assumptions of the same shape exist. Returns null otherwise. */
export function buildHistoricalNote(
  entries: readonly Entry[],
  currentId: string,
  mainAssumption: string,
): string | null {
  const words = new Set(mainAssumption.toLowerCase().split(/\W+/).filter((w) => w.length > 3));
  if (words.size === 0) return null;

  const similar = entries.filter((e) => {
    if (e.id === currentId) return false;
    const verdict = e.longitudinalReview?.assumptionVerdict;
    if (!verdict) return false;
    const own = (e.summary?.trace.assumptions[0] ?? "").toLowerCase().split(/\W+/);
    return own.filter((w) => words.has(w)).length >= SHAPE_WORD_OVERLAP;
  });
  if (similar.length < MIN_COMPARISON_CASES) return null;

  const contradicted = similar.filter((e) =>
    ["unsupported", "partial"].includes(e.longitudinalReview!.assumptionVerdict!),
  ).length;
  return contradicted > similar.length / 2
    ? `Across ${similar.length} earlier check-ins shaped like this one, reality contradicted the read ${contradicted} times.`
    : `Across ${similar.length} earlier check-ins shaped like this one, this read has held up most of the time.`;
}
