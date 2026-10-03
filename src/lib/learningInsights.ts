// learningInsights.ts — the evidence layer behind "What have I learned?".
//
// The Learn screen opens with a question, not a chart: what has following up
// actually taught the user about their own reasoning? Every insight here is
// built only from data the user recorded at a Reality Check — verdicts,
// outcomes, what they actually did — never from model inference about them.
//
// Three rules, enforced by construction:
//   1. Evidence-first. Each insight carries its entry links and sample size.
//      Anything below MIN_EVIDENCE_FOR_STRONG_CLAIM says so in its own text.
//   2. Association, not causation. Wording never says an action caused an
//      outcome; it says what happened together, with the count.
//   3. Nothing is invented. If the data does not support a claim, the insight
//      is simply absent. An empty Learn screen says so instead of guessing.

import type { Entry, LongitudinalReview, PredictionRecord } from "./types";
import { assumptionGroupKey, type Correction } from "./corrections";
import { detectRecurringAssumptions } from "./longitudinal";
import { actionOutcomes, learningSnapshot, MIN_INSTANCES_FOR_CLAIM } from "./learningSignals";
import { allTopics } from "./search";

/** Below this many independent Reality Checks, an insight may still appear
 *  but must carry an explicit weak-evidence line. */
export const MIN_EVIDENCE_FOR_STRONG_CLAIM = 3;

/** Hard floor: an aggregate claim never appears below this many reviews. */
export const MIN_EVIDENCE_FOR_ANY_CLAIM = 2;

export type InsightCategory =
  | "assumption-contradicted"
  | "prediction-bias"
  | "recurring-context"
  | "action-outcome"
  | "emotion-context"
  | "evidence-shift"
  | "open-questions";

export interface LearningInsight {
  key: string;
  category: InsightCategory;
  /** One sentence. Always names its own evidence. */
  headline: string;
  /** Where the evidence lives, in the user's own words. */
  detail: string | null;
  /** Number of independent Reality Checks behind the claim. */
  evidenceCount: number;
  /** Explicit sample-size honesty when evidence is thin. */
  weakEvidence: boolean;
  /** Underlying reflections this claim rests on. */
  entryIds: string[];
  /** Caveat shown to the user: association, ambiguity, or small n. */
  caveat: string | null;
}

interface Reviewed {
  entry: Entry;
  review: LongitudinalReview;
  verdict: NonNullable<LongitudinalReview["assumptionVerdict"]>;
}

function reviewedEntries(entries: readonly Entry[]): Reviewed[] {
  const out: Reviewed[] = [];
  for (const entry of entries) {
    const review = entry.longitudinalReview;
    const verdict = review?.assumptionVerdict;
    if (!review || !verdict) continue;
    out.push({ entry, review, verdict });
  }
  return out;
}

function weaknessCaveat(n: number): string | null {
  return n < MIN_EVIDENCE_FOR_STRONG_CLAIM
    ? `Based on ${n} check-in${n === 1 ? "" : "s"} — early signal, not a settled pattern.`
    : null;
}

function trimWords(text: string, max = 90): string {
  const clean = text.trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

// ── 1. assumptions repeatedly contradicted by outcomes ─────────────────

function assumptionContradictionInsight(items: Reviewed[]): LearningInsight | null {
  const contradicted = items.filter((r) => r.verdict === "unsupported" || r.verdict === "partial");
  if (contradicted.length < MIN_EVIDENCE_FOR_ANY_CLAIM) return null;

  // Group the user's own assumption wording across the contradicted entries.
  const groupable = contradicted
    .flatMap((r) => (r.entry.summary?.trace.assumptions ?? []).map((assumption) => ({ r, assumption })))
    .filter((x) => x.assumption.trim());
  if (groupable.length < MIN_EVIDENCE_FOR_ANY_CLAIM) return null;

  const groups = detectRecurringAssumptions(
    contradicted.map((r) => r.entry),
    0.4,
  );
  const worst = groups
    .map((g) => ({
      representative: g.representative,
      entryIds: [...new Set(g.members.map((m) => m.entryId))],
      contradictedCount: g.members.filter((m) => contradicted.some((r) => r.entry.id === m.entryId)).length,
    }))
    .filter((g) => g.contradictedCount >= MIN_EVIDENCE_FOR_ANY_CLAIM)
    .sort((a, b) => b.contradictedCount - a.contradictedCount)[0];
  if (!worst) return null;

  const n = worst.contradictedCount;
  return {
    key: `insight:assumption:${assumptionGroupKey(worst.representative)}`,
    category: "assumption-contradicted",
    headline: `“${trimWords(worst.representative)}” — this assumption has not held ${n} time${n === 1 ? "" : "s"}.`,
    detail: `It appeared in ${n} reflection${n === 1 ? "" : "s"} where the Reality Check came back unsupported or only partly supported.`,
    evidenceCount: n,
    weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
    entryIds: worst.entryIds,
    caveat: weaknessCaveat(n),
  };
}

// ── 2. predictions systematically too optimistic / pessimistic ────────

function predictionBiasInsight(entries: readonly Entry[]): LearningInsight | null {
  const snapshot = learningSnapshot(entries);
  const confidence = snapshot.confidence;
  if (confidence.scored < MIN_EVIDENCE_FOR_ANY_CLAIM || confidence.gap == null) return null;
  if (Math.abs(confidence.gap) < 0.1) return null;

  const optimistic = confidence.gap > 0;
  const n = confidence.scored;
  const scoredIds = entries
    .filter((e) => e.prediction && !e.prediction.withdrawnAt && e.prediction.outcome != null && typeof e.prediction.confidence === "number")
    .map((e) => e.id);

  return {
    key: `insight:prediction-bias:${optimistic ? "optimistic" : "pessimistic"}`,
    category: "prediction-bias",
    headline: optimistic
      ? "Your predictions have been coming true less often than your confidence implied."
      : "Your predictions have been coming true more often than your confidence implied.",
    detail: `Across ${n} resolved predictions you said ${Math.round((confidence.said ?? 0) * 100)}% on average; ${Math.round((confidence.reality ?? 0) * 100)}% of them actually happened.`,
    evidenceCount: n,
    weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
    entryIds: scoredIds,
    caveat: weaknessCaveat(n),
  };
}

/** Band-level companion: "your 70–90% predictions have happened less often
 *  than you expected", from the same resolved records. */
function bandInsight(entries: readonly Entry[]): LearningInsight | null {
  const scored: { entryId: string; confidence: number; value: number }[] = [];
  for (const entry of entries) {
    const record = entry.prediction;
    if (!record || record.withdrawnAt || record.outcome == null || typeof record.confidence !== "number") continue;
    scored.push({
      entryId: entry.id,
      confidence: record.confidence,
      value: record.outcome === "happened" ? 1 : record.outcome === "partial" ? 0.5 : 0,
    });
  }
  for (const [lo, hi, label] of [[0.7, 0.9, "70–90%"], [0.5, 0.7, "50–70%"]] as const) {
    const band = scored.filter((s) => s.confidence >= lo && s.confidence <= hi + 0.001);
    if (band.length < MIN_EVIDENCE_FOR_ANY_CLAIM) continue;
    const said = band.reduce((a, b) => a + b.confidence, 0) / band.length;
    const real = band.reduce((a, b) => a + b.value, 0) / band.length;
    if (said - real < 0.15 && real - said < 0.15) continue;
    const n = band.length;
    return {
      key: `insight:band:${label}`,
      category: "prediction-bias",
      headline: said > real
        ? `Your ${label} predictions have happened less often than you expected.`
        : `Your ${label} predictions have happened more often than you expected.`,
      detail: `You put ${Math.round(said * 100)}% on these; ${Math.round(real * 100)}% of them landed (partly counts as half).`,
      evidenceCount: n,
      weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
      entryIds: band.map((b) => b.entryId),
      caveat: weaknessCaveat(n),
    };
  }
  return null;
}

// ── 3. recurring contexts where a familiar assumption appears ─────────

function recurringContextInsight(entries: readonly Entry[]): LearningInsight | null {
  const topics = allTopics(entries).filter((t) => t.count >= MIN_EVIDENCE_FOR_ANY_CLAIM);
  const groups = detectRecurringAssumptions(entries, 0.4);
  for (const topic of topics) {
    const topicSet = new Set(topic.entryIds);
    const recurring = groups
      .map((g) => ({
        representative: g.representative,
        entryIds: g.members.map((m) => m.entryId),
        inTopic: g.members.filter((m) => topicSet.has(m.entryId)).length,
      }))
      .filter((g) => g.inTopic >= MIN_EVIDENCE_FOR_ANY_CLAIM)
      .sort((a, b) => b.inTopic - a.inTopic)[0];
    if (!recurring) continue;
    const n = recurring.inTopic;
    return {
      key: `insight:context:${topic.tag}:${assumptionGroupKey(recurring.representative)}`,
      category: "recurring-context",
      headline: `“${trimWords(recurring.representative)}” keeps coming up in ${topic.tag} reflections.`,
      detail: `You wrote a version of this assumption in ${n} of your ${topic.tag} reflections.`,
      evidenceCount: n,
      weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
      entryIds: [...new Set(recurring.entryIds.filter((id) => topicSet.has(id)))],
      caveat: "Repetition is not proof — it may reflect what you tend to write about here, not what is true.",
    };
  }
  return null;
}

// ── 4. actions repeatedly associated with particular outcomes ─────────

function actionOutcomeInsight(entries: readonly Entry[]): LearningInsight | null {
  const actions = actionOutcomes(entries);
  const candidates = [
    ...actions.associatedWithWorse.map((a) => ({ ...a, side: "worse" as const })),
    ...actions.associatedWithBetter.map((a) => ({ ...a, side: "better" as const })),
  ].filter((a) => a.count >= MIN_EVIDENCE_FOR_ANY_CLAIM);

  // Prefer the strongest single action association.
  const best = candidates.sort((a, b) => b.count - a.count)[0];
  if (!best) return null;

  // Collect the entries where this action text actually appears.
  const ids = entries
    .filter((e) => {
      const verb = (e.longitudinalReview?.actualActionTaken || e.summary?.trace.intendedAction || "").trim();
      return verb === best.action && e.longitudinalReview?.assumptionVerdict;
    })
    .map((e) => e.id);
  const n = best.count;

  return {
    key: `insight:action:${best.side}:${best.action.slice(0, 80).toLowerCase()}`,
    category: "action-outcome",
    headline: best.side === "worse"
      ? `When you did “${trimWords(best.action, 60)}”, the assumption was unsupported ${n} of ${n} times.`
      : `When you did “${trimWords(best.action, 60)}”, the assumption held ${n} of ${n} times.`,
    detail: "Association only, from your own check-ins — other things differed too.",
    evidenceCount: n,
    weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
    entryIds: ids,
    caveat: "This is what happened alongside that action, not evidence the action caused it.",
  };
}

// ── 5. emotions frequently associated with certain contexts ───────────

function emotionContextInsight(entries: readonly Entry[]): LearningInsight | null {
  const topics = allTopics(entries).filter((t) => t.count >= MIN_EVIDENCE_FOR_ANY_CLAIM);
  for (const topic of topics) {
    const topicSet = new Set(topic.entryIds);
    const counts = new Map<string, { label: string; ids: string[] }>();
    for (const entry of entries) {
      if (!topicSet.has(entry.id)) continue;
      const label = entry.summary?.coreEmotion.trim().toLowerCase();
      if (!label) continue;
      const bucket = counts.get(label) ?? { label: entry.summary!.coreEmotion.trim(), ids: [] };
      bucket.ids.push(entry.id);
      counts.set(label, bucket);
    }
    const top = [...counts.values()].sort((a, b) => b.ids.length - a.ids.length)[0];
    if (!top || top.ids.length < MIN_EVIDENCE_FOR_ANY_CLAIM) continue;
    const n = top.ids.length;
    return {
      key: `insight:emotion:${topic.tag}:${top.label.toLowerCase()}`,
      category: "emotion-context",
      headline: `“${top.label}” is the feeling you name most often in ${topic.tag} reflections.`,
      detail: `You labelled ${n} of your ${topicSet.size} ${topic.tag} reflections this way. Descriptive only — a label you chose, not a diagnosis.`,
      evidenceCount: n,
      weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
      entryIds: top.ids,
      caveat: null,
    };
  }
  return null;
}

// ── 6. assumptions whose evidence has strengthened or weakened ───────

function evidenceShiftInsight(entries: readonly Entry[]): LearningInsight | null {
  const groups = detectRecurringAssumptions(entries, 0.4);
  for (const group of groups) {
    const members = group.members
      .map((m) => {
        const entry = entries.find((e) => e.id === m.entryId);
        return entry ? { entry, verdict: entry.longitudinalReview?.assumptionVerdict ?? null } : null;
      })
      .filter((x): x is { entry: Entry; verdict: LongitudinalReview["assumptionVerdict"] } => x !== null)
      .sort((a, b) => a.entry.createdAt.localeCompare(b.entry.createdAt));
    const reviewed = members.filter((m) => m.verdict);
    if (reviewed.length < MIN_EVIDENCE_FOR_ANY_CLAIM) continue;

    const isSupported = (v: LongitudinalReview["assumptionVerdict"]) => v === "supported";
    const isNot = (v: LongitudinalReview["assumptionVerdict"]) => v === "unsupported" || v === "partial";
    const first = reviewed[0];
    const last = reviewed[reviewed.length - 1];
    if (first === last) continue;

    const weakening = isSupported(first.verdict) && isNot(last.verdict);
    const strengthening = isNot(first.verdict) && isSupported(last.verdict);
    if (!weakening && !strengthening) continue;

    const n = reviewed.length;
    return {
      key: `insight:shift:${assumptionGroupKey(group.representative)}`,
      category: "evidence-shift",
      headline: weakening
        ? `“${trimWords(group.representative)}” used to hold up — the more recent checks say otherwise.`
        : `“${trimWords(group.representative)}” was contradicted at first, but recent checks support it.`,
      detail: `${reviewed.filter((m) => isSupported(m.verdict)).length} of ${n} check-ins support this assumption now.`,
      evidenceCount: n,
      weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
      entryIds: reviewed.map((m) => m.entry.id),
      caveat: weaknessCaveat(n),
    };
  }
  return null;
}

// ── 7. open questions (never a claim, always actionable) ──────────────

function openQuestionsInsight(entries: readonly Entry[], now = new Date()): LearningInsight | null {
  const snapshot = learningSnapshot(entries, now);
  const waiting = snapshot.awaitingOutcome.length;
  const unreviewed = snapshot.awaitingReview;
  const total = waiting + unreviewed;
  if (total < MIN_EVIDENCE_FOR_ANY_CLAIM) return null;

  const parts: string[] = [];
  if (waiting > 0) parts.push(`${waiting} prediction${waiting === 1 ? "" : "s"} still waiting for an outcome`);
  if (unreviewed > 0) parts.push(`${unreviewed} reflection${unreviewed === 1 ? "" : "s"} with no check-in yet`);

  return {
    key: "insight:open-questions",
    category: "open-questions",
    headline: `You have ${total} open question${total === 1 ? "" : "s"}: ${parts.join(", and ")}.`,
    detail: "Nothing can be learned from these until reality is recorded — the loop closes at the check-in.",
    evidenceCount: total,
    weakEvidence: false,
    entryIds: [
      ...snapshot.awaitingOutcome.map((a) => a.entryId),
      ...entries.filter((e) => e.status === "complete" && e.summary && !e.longitudinalReview?.assumptionVerdict).map((e) => e.id),
    ],
    caveat: null,
  };
}

// ── synthesis ─────────────────────────────────────────────────────────

const CATEGORY_PRIORITY: InsightCategory[] = [
  "assumption-contradicted",
  "open-questions",
  "prediction-bias",
  "evidence-shift",
  "action-outcome",
  "recurring-context",
  "emotion-context",
];

/** How many observations the synthesis shows at once. Anything beyond this
 *  is still in `learnedInsights` for the full list, just not on the card. */
export const MAX_SYNTHESIZED_INSIGHTS = 5;

export interface LearningSynthesis {
  /** Ordered, ready to render. At most MAX_SYNTHESIZED_INSIGHTS lead. */
  insights: LearningInsight[];
  /** Every insight including the overflow. */
  all: LearningInsight[];
  /** True when reality checks exist but support no claim at all. */
  honestEmpty: boolean;
}

export function learnedInsights(entries: readonly Entry[], corrections: Correction[] = [], now = new Date()): LearningSynthesis {
  const reviewed = reviewedEntries(entries);
  const dismissed = (insight: LearningInsight) => corrections.some((c) => c.key === insight.key);

  const candidates: (LearningInsight | null)[] = [
    assumptionContradictionInsight(reviewed),
    openQuestionsInsight(entries, now),
    predictionBiasInsight(entries),
    bandInsight(entries),
    evidenceShiftInsight(entries),
    actionOutcomeInsight(entries),
    recurringContextInsight(entries),
    emotionContextInsight(entries),
  ];

  const all = candidates
    .filter((c): c is LearningInsight => c !== null && !dismissed(c))
    .sort((a, b) => {
      const rank = CATEGORY_PRIORITY.indexOf(a.category) - CATEGORY_PRIORITY.indexOf(b.category);
      if (rank !== 0) return rank;
      return b.evidenceCount - a.evidenceCount;
    });

  return {
    insights: all.slice(0, MAX_SYNTHESIZED_INSIGHTS),
    all,
    honestEmpty: all.length === 0 && reviewed.length > 0,
  };
}

/** Companion counts for the Learn header — plain facts, no interpretation. */
export interface LearningCounts {
  checkIns: number;
  stillOpen: number;
  unsupported: number;
  supported: number;
  partial: number;
  unclear: number;
}

export function learningCounts(entries: readonly Entry[], now = new Date()): LearningCounts {
  const reviewed = reviewedEntries(entries);
  const snapshot = learningSnapshot(entries, now);
  return {
    checkIns: reviewed.length,
    stillOpen: snapshot.awaitingReview,
    unsupported: reviewed.filter((r) => r.verdict === "unsupported").length,
    supported: reviewed.filter((r) => r.verdict === "supported").length,
    partial: reviewed.filter((r) => r.verdict === "partial").length,
    unclear: reviewed.filter((r) => r.verdict === "unclear").length,
  };
}

/** Prediction records a Reality Check can still resolve (window closed). */
export function resolvablePrediction(entry: Entry, now = new Date()): PredictionRecord | null {
  const record = entry.prediction;
  if (!record || record.withdrawnAt || record.resolvedAt) return null;
  const end = record.windowEndsAt ? new Date(record.windowEndsAt).getTime() : NaN;
  if (!Number.isFinite(end) || end > now.getTime()) return null;
  return record;
}
