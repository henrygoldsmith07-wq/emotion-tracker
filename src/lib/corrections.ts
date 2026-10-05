// corrections.ts — user corrections over inferred patterns.
// Reflect's patterns are tentative by design; users may reject one and it must
// never resurface (in summaries, insights, or reviews). A correction stores
// the rejected interpretation + context so future outputs respect it.

import { embeddingSimilarity } from "./semantic";

/** Semantic blocking bar — deliberately MUCH stricter than pattern grouping
 *  (≈0.62): a correction must not veto loosely-related new ideas. */
export const CORRECTION_SEMANTIC_THRESHOLD = 0.8;

export type CorrectionKind =
  | "pattern" // detectRecurringPatterns
  | "assumption" // detectRecurringAssumptions group
  | "contradiction"
  | "calibration"
  | "unresolved"
  /** The user confirmed a reading. Records agreement; suppresses nothing. */
  | "accepted";

/**
 * Kinds that withdraw a claim. An "accepted" row is deliberately absent: it is
 * the opposite verdict, and treating every row as a dismissal would make
 * confirming an insight hide it.
 */
const SUPPRESSING_KINDS: readonly CorrectionKind[] = ["pattern", "assumption", "contradiction", "calibration", "unresolved"];

export function isSuppressingCorrection(c: Correction): boolean {
  return SUPPRESSING_KINDS.includes(c.kind);
}

export interface Correction {
  key: string;
  kind: CorrectionKind;
  rejectedAt: string; // ISO
  reason?: string; // why the user rejected it
  // Rich propagation fields — all optional for backwards compat
  rejectedInterpretation?: string; // verbatim rejected interpretation
  affectedFacts?: string[]; // facts/observations that were misread
  affectedPatterns?: string[]; // pattern labels affected
  replacementUnderstanding?: string | null; // user's corrected reading if provided
  timestamp?: string; // alias for rejectedAt
}

export interface AnnotatedPattern {
  key: string;
  kind: string;
  label: string;
  count: number;
  entryIds: string[];
  contexts: string[];
}

export interface AnnotatedAssumptionGroup {
  key: string;
  representative: string;
  members: { entryId: string; assumption: string; createdAt: string }[];
  count: number;
}

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

/** Stable key for a recurring pattern (kind + normalised label). */
export function patternKey(p: { kind: string; label: string }): string {
  return `pattern:${p.kind}:${norm(p.label).slice(0, 80)}`;
}

/** Stable key for a recurring-assumption group (normalised representative). */
export function assumptionGroupKey(representative: string): string {
  return `assumption:${norm(representative).slice(0, 80)}`;
}

export function contradictionKey(entryA: string, entryB: string): string {
  return `contradiction:${[entryA, entryB].sort().join(":")}`;
}

/** Keys of claims the user has actually withdrawn. Acceptances are excluded. */
export function dismissedKeys(corrections: readonly Correction[]): Set<string> {
  return new Set((corrections || []).filter(isSuppressingCorrection).map((c) => c.key));
}

/** True when a recurring-assumption group was rejected by the user — either
 *  as a whole ("stop showing this pattern") or as a grouping ("these aren't
 *  actually similar"). Every surface that surfaces a group claim must consult
 *  this, so a rejected interpretation never quietly returns. */
export function isGroupDismissed(
  representative: string,
  corrections: readonly Correction[],
): boolean {
  const key = assumptionGroupKey(representative);
  return (corrections || []).some((c) => c.key === key || c.key === `${key}:not-similar`);
}

/** Filter inferred items (already carrying a stable `key`) by corrections. */
export function withoutDismissed<T extends { key: string }>(items: T[], corrections: readonly Correction[]): T[] {
  const d = dismissedKeys(corrections);
  return (items || []).filter((i) => !d.has(i.key));
}

/**
 * True when a correction suppresses a *synthesised* insight.
 *
 * Insights are keyed `insight:<builder>:<baseKey>`, while a rejection of the
 * same idea from another surface stores the bare `<baseKey>` — a user who
 * dismisses an assumption group on the Patterns panel was rejecting the same
 * reading the Learn tab phrases as an insight. Comparing keys with `===`
 * alone therefore let the rejected conclusion return in a new wording, which is
 * the single most trust-breaking thing this product can do.
 *
 * Containment, not equality, is the match: it is the same prefix semantics the
 * key builders already use (keys truncate to 80 characters), and it catches
 * both the bare key and any builder-prefixed variant of it.
 */
export function suppressesInsight(
  insight: { key: string; headline?: string | null },
  corrections: readonly Correction[],
): boolean {
  for (const c of corrections || []) {
    if (!c.key) continue;
    if (insight.key === c.key || insight.key.includes(c.key)) return true;
    // The insight may have been rebuilt under a different key but the same
    // wording; fall back to the recorded rejection text.
    const rejected = c.rejectedInterpretation?.trim();
    const headline = insight.headline?.trim();
    if (rejected && headline && norm(rejected) === norm(headline)) return true;
  }
  return false;
}

/** Attach stable keys to BehaviourPattern[] so they can be filtered. */
export function annotatePatterns(patterns: { kind: string; label: string; count: number; entryIds: string[]; contexts: string[] }[]): AnnotatedPattern[] {
  return patterns.map((p) => ({ ...p, key: patternKey(p) }));
}

/** Attach stable keys to RecurringAssumption[] so they can be filtered. */
export function annotateAssumptionGroups(groups: { representative: string; members: { entryId: string; assumption: string; createdAt: string }[]; count: number }[]): AnnotatedAssumptionGroup[] {
  return groups.map((g) => ({ ...g, key: assumptionGroupKey(g.representative) }));
}

// ── correction propagation ────────────────────────────────────────────

export function createCorrection(params: {
  key: string;
  kind: CorrectionKind;
  rejectedInterpretation?: string;
  reason?: string;
  affectedFacts?: string[];
  affectedPatterns?: string[];
  replacementUnderstanding?: string | null;
  timestamp?: string;
}): Correction {
  const at = params.timestamp ?? new Date().toISOString();
  return {
    key: params.key,
    kind: params.kind,
    rejectedAt: at,
    timestamp: at,
    reason: params.reason,
    rejectedInterpretation: params.rejectedInterpretation,
    affectedFacts: params.affectedFacts,
    affectedPatterns: params.affectedPatterns,
    replacementUnderstanding: params.replacementUnderstanding ?? null,
  };
}

/** Prompt suffix that tells the model to respect prior corrections. */
export function correctionPromptHint(corrections: Correction[], max = 6): string | null {
  const recent = (corrections || []).slice(-max);
  if (recent.length === 0) return null;
  const lines = recent.map((c) => {
    const what = c.rejectedInterpretation ?? c.key;
    const repl = c.replacementUnderstanding ? ` — corrected to: "${c.replacementUnderstanding.slice(0, 120)}"` : "";
    const reason = c.reason ? ` (reason: ${c.reason.slice(0, 80)})` : "";
    return `- Do NOT repeat: "${what.slice(0, 120)}"${reason}${repl}`;
  });
  return `USER CORRECTIONS — the user previously rejected these interpretations; do not reintroduce them without new evidence:\n${lines.join("\n")}`;
}

/** Minimum normalised length before substring matching is allowed —
 *  shorter strings match too broadly and would veto unrelated assumptions. */
const MIN_CONTAINMENT_LENGTH = 12;

/** Check if a candidate assumption would violate a stored correction.
 *  Lexical checks first; then a STRICT semantic check against the rejected
 *  interpretation so differently-worded resurfacing is still caught. */
export function violatesCorrection(candidate: string, corrections: Correction[]): Correction | null {
  const n = norm(candidate);
  for (const c of corrections || []) {
    const rejected = c.rejectedInterpretation ?? (c.key.startsWith("assumption:") ? c.key.slice("assumption:".length) : "");
    const keys = [c.key, c.rejectedInterpretation ?? "", ...(c.affectedPatterns ?? []), ...(c.affectedFacts ?? [])]
      .map((s) => norm(s))
      .filter(Boolean);
    for (const k of keys) {
      if (n.length >= MIN_CONTAINMENT_LENGTH && k.length >= MIN_CONTAINMENT_LENGTH && (n.includes(k) || k.includes(n))) return c;
    }
    // direct key comparison: assumption:${norm}
    const normCand = `assumption:${n.slice(0, 80)}`;
    if (c.key === normCand) return c;
    if (n.length >= 20 && c.key.includes(n.slice(0, 20))) return c;
    // strict semantic check: same core meaning at a much higher bar than grouping
    if (rejected && n && embeddingSimilarity(candidate, rejected) >= CORRECTION_SEMANTIC_THRESHOLD) return c;
  }
  return null;
}

export function filterAssumptionsByCorrections(assumptions: string[], corrections: Correction[]): string[] {
  return assumptions.filter((a) => !violatesCorrection(a, corrections));
}

/**
 * Corrections that reference a deleted entry.
 *
 * A Correction carries verbatim `rejectedInterpretation` and `affectedFacts`
 * copied out of the reflection that produced it, and it keeps influencing
 * future readings via violatesCorrection. Deleting the reflection but keeping
 * the correction therefore leaves the user's own words behind in a store the
 * delete did not touch — and keeps their rejected conclusion suppressing
 * interpretations built from data that no longer exists.
 *
 * Links are matched by the entry ids that appear inside the key (the
 * contradiction key is `contradiction:<a>:<b>`, so both ids must be checked)
 * rather than by a separate field, because there is no other place an entry id
 * is recorded.
 */
export function correctionsReferencing(corrections: readonly Correction[], entryId: string): Set<string> {
  const out = new Set<string>();
  if (!entryId) return out;
  for (const c of corrections || []) {
    if (!c.key) continue;
    const key = c.key;
    // id appears as a whole token, so "e1" never matches inside "e10".
    if (new RegExp(`(^|:)${escapeRegExp(entryId)}(:|$)`).test(key)) out.add(c.key);
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface CorrectionSummary {
  key: string;
  kind: CorrectionKind;
  /** What Reflect claimed, in the user's terms where we recorded it. */
  claim: string;
  /** Why the user withdrew it, or what they think is actually going on. */
  why: string | null;
  correctedTo: string | null;
  at: string;
  accepted: boolean;
}

/**
 * Human-readable record of what the user has told Reflect.
 *
 * Until now a correction was write-only from the user's side: the product
 * counted them ("Corrections remembered", "Patterns corrected") and never once
 * showed which claim was withdrawn or why. A system that silently obeys you is
 * reassuring; a system that shows you what it changed because you corrected it
 * is trustworthy, and it is the only way to notice when it has quietly dropped
 * something you still care about.
 */
export function summarizeCorrections(
  corrections: readonly Correction[],
  opts: { includeAccepted?: boolean } = {},
): CorrectionSummary[] {
  return (corrections || [])
    .filter((c) => opts.includeAccepted || isSuppressingCorrection(c))
    .map((c) => {
      const accepted = !isSuppressingCorrection(c);
      const autoReason = c.reason?.startsWith("User asked to stop showing");
      return {
        key: c.key,
        kind: c.kind,
        // The internal key is the fallback so a claim is never rendered blank.
        claim: c.rejectedInterpretation?.trim() || c.key,
        // The old automatic reasons said nothing; showing them as if the user
        // had written them would be dishonest, so they collapse to null.
        why: autoReason ? null : c.reason?.trim() || null,
        correctedTo: c.replacementUnderstanding?.trim() || null,
        at: c.rejectedAt,
        accepted,
      };
    })
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}
