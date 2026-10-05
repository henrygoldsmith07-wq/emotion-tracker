// onboarding.ts — when the first-run panel appears, as a pure decision.
//
// Kept out of the component so the rule is unit-tested: it is the one piece of
// state that must never fire twice, must never gate the primary action, and
// must never reappear once the user has a reflection to work with.

/**
 * Show onboarding only while there is nothing to learn from yet.
 *
 * Three conditions, all required:
 *  - the user has not dismissed it,
 *  - the entry list has finished loading (an empty list that is still loading
 *    would flash the panel at a returning user on every reload),
 *  - there are no reflections at all.
 *
 * `storageReady` is deliberately passed in rather than inferred: IndexedDB
 * loading and "genuinely zero entries" are indistinguishable from the UI until
 * it reports, and showing onboarding to someone with 40 reflections is worse
 * than showing it a moment late.
 */
export function shouldShowOnboarding(input: {
  dismissed: boolean;
  storageReady: boolean;
  entryCount: number;
}): boolean {
  if (input.dismissed) return false;
  if (!input.storageReady) return false;
  return input.entryCount === 0;
}