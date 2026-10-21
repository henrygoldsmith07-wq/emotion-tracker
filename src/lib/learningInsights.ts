// learningInsights.ts — the evidence layer behind "What have I learned?".
//
// The Learn screen opens with a question, not a chart: what has following up
// actually taught the user about their own reasoning? Every insight here is
// built only from data the user recorded at a Reality Check — verdicts,
// outcomes, what they actually did — never from model inference about them.
//
// Three rules, enforced by construction:
//   1. Evidence-first. Each insight carries its supporting, contradictory and
//      unresolved case counts plus its entry links. Anything below
//      MIN_EVIDENCE_FOR_STRONG_CLAIM says so in its own text.
//   2. Association, not causation. Wording never says an action caused an
//      outcome; it says what happened together, with the counts.
//   3. Nothing is invented. If the data does not support a claim, the insight
//      is simply absent. An empty Learn screen says so instead of guessing.

import type { Entry, LongitudinalReview, PredictionRecord } from "./types";
import { assumptionGroupKey, suppressesInsight, type Correction } from "./corrections";
import { detectRecurringAssumptions } from "./longitudinal";
import { actionOutcomes, learningSnapshot } from "./learningSignals";
import { allTopics } from "./search";
import { pessimisticForecasts } from "./predictionScoring";
import { parseLocalDate } from "./localDate";
import {
  MAX_SYNTHESIZED_INSIGHTS,
  MIN_EVIDENCE_FOR_ANY_CLAIM,
  MIN_EVIDENCE_FOR_STRONG_CLAIM,
  evidenceTier,
  type EvidenceTier,
} from "./productContract";

/** Evidence tiers live in productContract.ts — re-exported so insight code and
 *  its callers keep one import surface. */
export { MIN_EVIDENCE_FOR_ANY_CLAIM, MIN_EVIDENCE_FOR_STRONG_CLAIM, MAX_SYNTHESIZED_INSIGHTS, evidenceTier };

/** What the per-category builders produce; the synthesis attaches the tier
 *  (derived from checked cases) and the evidence-grounded takeaway. */
export type LearningInsightDraft = Omit<LearningInsight, "tier" | "takeaway" | "groupTexts"> & {
  /** Populated by group-based builders; others leave it out. */
  groupTexts?: string[];
};

export type InsightCategory =
  | "assumption-contradicted"
  | "prediction-bias"
  | "negative-expectation"
  | "context-contrast"
  | "recurring-context"
  | "action-outcome"
  | "emotion-context"
  | "evidence-shift"
  | "open-questions";

export interface InsightCases {
  /** Reality Checks where the claim held. */
  supported: number;
  /** Reality Checks where it did not. */
  contradicted: number;
  /** Cases that exist but cannot be judged yet. */
  unresolved: number;
  /** Total cases behind the claim (the three above plus partial/unclear). */
  total: number;
}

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
  /** Evidence tier — the headline's grammar matches this. */
  tier: EvidenceTier;
  /** Supporting / contradictory / unresolved breakdown. */
  cases: InsightCases;
  /** Underlying reflections this claim rests on. */
  entryIds: string[];
  /** Caveat shown to the user: association, ambiguity, or small n. */
  caveat: string | null;
  /** One small practical takeaway, only where evidence supports one. */
  takeaway: string | null;
  /** The user's own wording of the grouped cases, for "why was this grouped"
   *  inspection. Empty for insights that do not group. */
  groupTexts: string[];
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

function emptyCases(): InsightCases {
  return { supported: 0, contradicted: 0, unresolved: 0, total: 0 };
}

/** Case breakdown for one recurring-assumption group across all entries. */
function groupCases(entries: readonly Entry[], memberIds: string[]): InsightCases {
  const cases = emptyCases();
  for (const id of memberIds) {
    const entry = entries.find((e) => e.id === id);
    if (!entry) continue;
    cases.total += 1;
    const verdict = entry.longitudinalReview?.assumptionVerdict ?? null;
    if (verdict === "supported") cases.supported += 1;
    else if (verdict === "unsupported" || verdict === "partial") cases.contradicted += 1;
    else cases.unresolved += 1;
  }
  return cases;
}

// ── 1. assumptions repeatedly contradicted by outcomes ─────────────────

function assumptionContradictionInsight(items: Reviewed[], entries: readonly Entry[]): LearningInsightDraft | null {
  const contradicted = items.filter((r) => r.verdict === "unsupported" || r.verdict === "partial");
  if (contradicted.length < MIN_EVIDENCE_FOR_ANY_CLAIM) return null;

  const groups = detectRecurringAssumptions(
    contradicted.map((r) => r.entry),
    0.4,
  );
  const worst = groups
    .map((g) => ({
      representative: g.representative,
      memberIds: [...new Set(g.members.map((m) => m.entryId))],
      memberTexts: g.members.map((m) => m.assumption.trim()).filter(Boolean),
      contradictedCount: g.members.filter((m) => contradicted.some((r) => r.entry.id === m.entryId)).length,
    }))
    .filter((g) => g.contradictedCount >= MIN_EVIDENCE_FOR_ANY_CLAIM)
    .sort((a, b) => b.contradictedCount - a.contradictedCount)[0];
  if (!worst) return null;

  const cases = groupCases(entries, worst.memberIds);
  const n = worst.contradictedCount;
  return {
    key: `insight:assumption:${assumptionGroupKey(worst.representative)}`,
    category: "assumption-contradicted",
    headline: `“${trimWords(worst.representative)}” — this assumption has not held ${n} time${n === 1 ? "" : "s"}.`,
    detail:
      cases.unresolved > 0
        ? `Of ${cases.total} reflection${cases.total === 1 ? "" : "s"} where it appeared, ${cases.contradicted} came back unsupported or partly unsupported, ${cases.supported} supported, and ${cases.unresolved} can’t be judged yet.`
        : `It appeared in ${n} reflection${n === 1 ? "" : "s"} where the Reality Check came back unsupported or only partly supported.`,
    evidenceCount: n,
    weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
    cases,
    entryIds: worst.memberIds,
    groupTexts: worst.memberTexts,
    caveat: weaknessCaveat(n),
  };
}

// ── 2. predictions systematically too optimistic / pessimistic ────────

function predictionBiasInsight(entries: readonly Entry[]): LearningInsightDraft | null {
  const snapshot = learningSnapshot(entries);
  const confidence = snapshot.confidence;
  if (confidence.scored < MIN_EVIDENCE_FOR_ANY_CLAIM || confidence.gap == null) return null;
  if (Math.abs(confidence.gap) < 0.1) return null;

  const optimistic = confidence.gap > 0;
  const n = confidence.scored;
  const scored = entries.filter(
    (e) => e.prediction && !e.prediction.withdrawnAt && e.prediction.outcome != null && typeof e.prediction.confidence === "number",
  );
  const cases = emptyCases();
  for (const entry of scored) {
    cases.total += 1;
    if (entry.prediction!.outcome === "happened") cases.supported += 1;
    else if (entry.prediction!.outcome === "not_happened") cases.contradicted += 1;
  }

  return {
    key: `insight:prediction-bias:${optimistic ? "optimistic" : "pessimistic"}`,
    category: "prediction-bias",
    headline: optimistic
      ? "Your predictions have been coming true less often than your confidence implied."
      : "Your predictions have been coming true more often than your confidence implied.",
    detail: `Across ${n} resolved predictions you said ${Math.round((confidence.said ?? 0) * 100)}% on average; ${Math.round((confidence.reality ?? 0) * 100)}% of them actually happened.`,
    evidenceCount: n,
    weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
    cases,
    entryIds: scored.map((e) => e.id),
    caveat: weaknessCaveat(n),
  };
}

/** Band-level companion: "your 70–90% predictions have happened less often
 *  than you expected", from the same resolved records. */
function bandInsight(entries: readonly Entry[]): LearningInsightDraft | null {
  const scored: { entry: Entry; confidence: number; value: number }[] = [];
  for (const entry of entries) {
    const record = entry.prediction;
    if (!record || record.withdrawnAt || record.outcome == null || typeof record.confidence !== "number") continue;
    scored.push({
      entry,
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
    const cases = emptyCases();
    for (const s of band) {
      cases.total += 1;
      if (s.entry.prediction!.outcome === "happened") cases.supported += 1;
      else if (s.entry.prediction!.outcome === "not_happened") cases.contradicted += 1;
    }
    return {
      key: `insight:band:${label}`,
      category: "prediction-bias",
      // "than you expected" asserts an inner expectation the product cannot read —
      // what it can read is the number the user wrote down. Stating the drift
      // as a comparison between two recorded numbers keeps the finding and
      // drops the mind-reading.
      headline: said > real
        ? `Your ${label} predictions landed less often than the probability you gave them.`
        : `Your ${label} predictions landed more often than the probability you gave them.`,
      detail: `You put ${Math.round(said * 100)}% on these; ${Math.round(real * 100)}% of them landed (partly counts as half).`,
      evidenceCount: n,
      weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
      cases,
      entryIds: band.map((b) => b.entry.id),
      caveat: weaknessCaveat(n),
    };
  }
  return null;
}

/** Pessimistic forecasts that reality did not confirm ("expected a negative
 *  reaction N times — it did not happen in X of the M checked"). */
function negativeExpectationInsight(entries: readonly Entry[]): LearningInsightDraft | null {
  // The shared pessimistic-forecast core; the `confidence` requirement is this
  // claim's own, because it reports how often the worst thing did not happen.
  const doom = pessimisticForecasts(entries).filter((e) => e.prediction!.confidence != null);
  if (doom.length < MIN_EVIDENCE_FOR_ANY_CLAIM) return null;

  const checked = doom.filter((e) => e.prediction!.outcome !== "partial");
  const notHappened = checked.filter((e) => e.prediction!.outcome === "not_happened");
  if (checked.length < MIN_EVIDENCE_FOR_ANY_CLAIM || notHappened.length < MIN_EVIDENCE_FOR_ANY_CLAIM) return null;
  // Claim only when at least half of the checkable pessimistic forecasts
  // missed. "Most" would be a stronger claim than the code makes, and the
  // headline reports the raw counts rather than a percentage — so 0.5 is a
  // floor on how much evidence there is, not a claim that the user was
  // "usually" right about their own forecasts.
  if (notHappened.length / checked.length < 0.5) return null;

  const cases = emptyCases();
  for (const e of doom) {
    cases.total += 1;
    if (e.prediction!.outcome === "not_happened") cases.supported += 1;
    else if (e.prediction!.outcome === "happened") cases.contradicted += 1;
  }

  const n = doom.length;
  return {
    key: "insight:negative-expectation",
    category: "negative-expectation",
    headline: `You expected the worst ${n} time${n === 1 ? "" : "s"}. Reality did not confirm it in ${notHappened.length} of the ${checked.length} cases that could be checked.`,
    detail: "Pessimistic predictions you locked — the outcomes you later recorded next to them.",
    evidenceCount: n,
    weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
    cases,
    entryIds: doom.map((e) => e.id),
    caveat: weaknessCaveat(n),
  };
}

// ── 3. recurring contexts where a familiar assumption appears ─────────

function recurringContextInsight(entries: readonly Entry[]): LearningInsightDraft | null {
  const topics = allTopics(entries).filter((t) => t.count >= MIN_EVIDENCE_FOR_ANY_CLAIM);
  const groups = detectRecurringAssumptions(entries, 0.4);
  for (const topic of topics) {
    const topicSet = new Set(topic.entryIds);
    const recurring = groups
      .map((g) => ({
        representative: g.representative,
        entryIds: g.members.map((m) => m.entryId),
        memberTexts: g.members.map((m) => m.assumption.trim()).filter(Boolean),
        inTopic: g.members.filter((m) => topicSet.has(m.entryId)).length,
      }))
      .filter((g) => g.inTopic >= MIN_EVIDENCE_FOR_ANY_CLAIM)
      .sort((a, b) => b.inTopic - a.inTopic)[0];
    if (!recurring) continue;
    const ids = [...new Set(recurring.entryIds.filter((id) => topicSet.has(id)))];
    const n = recurring.inTopic;
    return {
      key: `insight:context:${topic.tag}:${assumptionGroupKey(recurring.representative)}`,
      category: "recurring-context",
      headline: `“${trimWords(recurring.representative)}” keeps coming up in ${topic.tag} reflections.`,
      detail: `You wrote a version of this assumption in ${n} of your ${topic.tag} reflections.`,
      evidenceCount: n,
      weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
      cases: groupCases(entries, ids),
      entryIds: ids,
      groupTexts: recurring.memberTexts,
      caveat: "Repetition is not proof — it may reflect what you tend to write about here, not what is true.",
    };
  }
  return null;
}

/** Context contrast: the same kind of assumption checked more often in one
 *  context than another (e.g. text vs face-to-face). Requires real checked
 *  cases on BOTH sides — no comparison from one side alone. */
function contextContrastInsight(entries: readonly Entry[]): LearningInsightDraft | null {
  const contrasts: { a: string; b: string; labelA: string; labelB: string }[] = [
    { a: "text", b: "in-person", labelA: "over text", labelB: "face-to-face" },
    { a: "online", b: "social", labelA: "online", labelB: "in-person social" },
    { a: "school", b: "family", labelA: "at school", labelB: "at home" },
  ];

  for (const contrast of contrasts) {
    const sideA = entries.filter((e) => e.context?.interaction === contrast.a || e.context?.situation === contrast.a);
    const sideB = entries.filter((e) => e.context?.interaction === contrast.b || e.context?.situation === contrast.b);
    const checkedA = sideA.filter((e) => e.longitudinalReview?.assumptionVerdict);
    const checkedB = sideB.filter((e) => e.longitudinalReview?.assumptionVerdict);
    if (checkedA.length < MIN_EVIDENCE_FOR_ANY_CLAIM || checkedB.length < MIN_EVIDENCE_FOR_ANY_CLAIM) continue;

    const contraA = checkedA.filter((e) => ["unsupported", "partial"].includes(e.longitudinalReview!.assumptionVerdict!)).length;
    const contraB = checkedB.filter((e) => ["unsupported", "partial"].includes(e.longitudinalReview!.assumptionVerdict!)).length;
    const rateA = contraA / checkedA.length;
    const rateB = contraB / checkedB.length;
    if (Math.abs(rateA - rateB) < 0.34) continue;

    const higher = rateA > rateB ? "a" : "b";
    const cases = emptyCases();
    for (const e of [...checkedA, ...checkedB]) {
      cases.total += 1;
      const v = e.longitudinalReview!.assumptionVerdict!;
      if (v === "supported") cases.supported += 1;
      else if (v === "unsupported" || v === "partial") cases.contradicted += 1;
    }

    return {
      key: `insight:context-contrast:${contrast.a}:${contrast.b}`,
      category: "context-contrast",
      headline:
        higher === "a"
          ? `Assumptions made ${contrast.labelA} were contradicted more often than ones made ${contrast.labelB}.`
          : `Assumptions made ${contrast.labelB} were contradicted more often than ones made ${contrast.labelA}.`,
      detail:
        higher === "a"
          ? `${contraA} of ${checkedA.length} checked ${contrast.labelA} vs ${contraB} of ${checkedB.length} ${contrast.labelB}.`
          : `${contraB} of ${checkedB.length} checked ${contrast.labelB} vs ${contraA} of ${checkedA.length} ${contrast.labelA}.`,
      evidenceCount: checkedA.length + checkedB.length,
      weakEvidence: checkedA.length + checkedB.length < MIN_EVIDENCE_FOR_STRONG_CLAIM * 2,
      cases,
      entryIds: [...checkedA, ...checkedB].map((e) => e.id),
      caveat: "Association only — the situations differed in more than just the medium. Not proof that the medium caused it.",
    };
  }
  return null;
}

// ── 4. actions repeatedly associated with particular outcomes ─────────

function actionOutcomeInsight(entries: readonly Entry[]): LearningInsightDraft | null {
  const actions = actionOutcomes(entries);
  const candidates = [
    ...actions.associatedWithWorse.map((a) => ({ ...a, side: "worse" as const })),
    ...actions.associatedWithBetter.map((a) => ({ ...a, side: "better" as const })),
  ].filter((a) => a.count >= MIN_EVIDENCE_FOR_ANY_CLAIM);

  const best = candidates.sort((a, b) => b.count - a.count)[0];
  if (!best) return null;

  const related = entries.filter((e) => {
    const verb = (e.longitudinalReview?.actualActionTaken || e.summary?.trace.intendedAction || "").trim();
    return verb === best.action && e.longitudinalReview?.assumptionVerdict;
  });
  const cases = emptyCases();
  for (const e of entries) {
    const verb = (e.longitudinalReview?.actualActionTaken || e.summary?.trace.intendedAction || "").trim();
    if (verb !== best.action) continue;
    const verdict = e.longitudinalReview?.assumptionVerdict ?? null;
    cases.total += 1;
    if (verdict === "supported") cases.supported += 1;
    else if (verdict === "unsupported" || verdict === "partial") cases.contradicted += 1;
    else cases.unresolved += 1;
  }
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
    cases,
    entryIds: related.map((e) => e.id),
    caveat: "This is what happened alongside that action, not evidence the action caused it.",
  };
}

// ── 5. emotions frequently associated with certain contexts ───────────

function emotionContextInsight(entries: readonly Entry[]): LearningInsightDraft | null {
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
    // This insight used to assert a flat fact about the user's inner state —
    // "shame is the feeling you name most often" — with no caveat at all, at as
    // few as two reflections. It is the one place in this file where the
    // grammar outran the evidence, and the one place the product speaks about
    // what someone feels rather than what they wrote.
    //
    // Two changes, both about staying inside the data: report the count rather
    // than asserting the superlative, and carry the standard weakness caveat so
    // a two-reflection sample is labelled as the early signal it is. The detail
    // line still says plainly that this is a label the user chose.
    const superlative = top.ids.length >= MIN_EVIDENCE_FOR_STRONG_CLAIM ? "most often" : "most often so far";
    return {
      key: `insight:emotion:${topic.tag}:${top.label.toLowerCase()}`,
      category: "emotion-context",
      headline: `In your ${topic.tag} reflections you named “${top.label}” ${superlative} — ${n} of ${topicSet.size}.`,
      detail: `That is what you wrote down, not a claim about what you felt. Descriptive only — a label you chose, not a diagnosis.`,
      evidenceCount: n,
      weakEvidence: n < MIN_EVIDENCE_FOR_STRONG_CLAIM,
      cases: groupCases(entries, top.ids),
      entryIds: top.ids,
      caveat: weaknessCaveat(n),
    };
  }
  return null;
}

// ── 6. assumptions whose evidence has strengthened or weakened ───────

function evidenceShiftInsight(entries: readonly Entry[]): LearningInsightDraft | null {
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

    const ids = reviewed.map((m) => m.entry.id);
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
      cases: groupCases(entries, ids),
      entryIds: ids,
      groupTexts: group.members.map((m) => m.assumption.trim()).filter(Boolean),
      caveat: weaknessCaveat(n),
    };
  }
  return null;
}

// ── 7. open questions (never a claim, always actionable) ──────────────

function openQuestionsInsight(entries: readonly Entry[], now = new Date()): LearningInsightDraft | null {
  const snapshot = learningSnapshot(entries, now);
  const waiting = snapshot.awaitingOutcome.length;
  const unreviewed = snapshot.awaitingReview;
  const total = waiting + unreviewed;
  if (total < MIN_EVIDENCE_FOR_ANY_CLAIM) return null;

  const parts: string[] = [];
  if (waiting > 0) parts.push(`${waiting} prediction${waiting === 1 ? "" : "s"} still waiting for an outcome`);
  if (unreviewed > 0) parts.push(`${unreviewed} reflection${unreviewed === 1 ? "" : "s"} with no check-in yet`);
  const entryIds = [
    ...snapshot.awaitingOutcome.map((a) => a.entryId),
    ...entries.filter((e) => e.status === "complete" && e.summary && !e.longitudinalReview?.assumptionVerdict).map((e) => e.id),
  ];

  return {
    key: "insight:open-questions",
    category: "open-questions",
    headline: `You have ${total} open question${total === 1 ? "" : "s"}: ${parts.join(", and ")}.`,
    detail: "Nothing can be learned from these until reality is recorded — the loop closes at the check-in.",
    evidenceCount: total,
    weakEvidence: false,
    cases: { supported: 0, contradicted: 0, unresolved: total, total },
    entryIds,
    caveat: null,
  };
}

// ── synthesis ─────────────────────────────────────────────────────────

const CATEGORY_PRIORITY: InsightCategory[] = [
  "assumption-contradicted",
  "negative-expectation",
  "open-questions",
  "prediction-bias",
  "evidence-shift",
  "action-outcome",
  "context-contrast",
  "recurring-context",
  "emotion-context",
];

export interface LearningSynthesis {
  /** Ordered, ready to render. At most MAX_SYNTHESIZED_INSIGHTS lead. */
  insights: LearningInsight[];
  /** Every insight including the overflow. */
  all: LearningInsight[];
  /** True when reality checks exist but support no claim at all. */
  honestEmpty: boolean;
}

/** Tier-aware framing for a finding: tentative below the strong threshold,
 *  plain past it, with "so far" for the early band. Phrasing matches the
 *  evidence tier so a two-case observation never reads as an established
 *  pattern. */
export function tierFraming(checked: number, claim: string): string {
  const tier = evidenceTier(checked);
  if (tier === "too-little") return `Something to watch: ${claim}`;
  if (tier === "early") return `An early pattern may be forming: ${claim} (in the ${checked} checked cases so far).`;
  return claim;
}

/**
 * One small practical takeaway per insight, but only where the user's own
 *  evidence supports one. Never advice generator output — the wording stays
 *  conditional and points back at what their record showed.
 */
function takeawayFor(draft: LearningInsightDraft): string | null {
  switch (draft.category) {
    case "assumption-contradicted":
    case "evidence-shift":
      return draft.evidenceCount >= MIN_EVIDENCE_FOR_ANY_CLAIM
        ? "When this assumption shows up again, give the alternative explanation more weight before you act on it."
        : null;
    case "negative-expectation":
      return "Before assuming something negative, wait for one more observable signal before you decide it is true.";
    case "prediction-bias":
      // "before you feel sure" presumes an internal state the product cannot see,
      // and "your record says your first number is worth keeping" overstates
      // what a sample of numbers shows. The suggestion is sound; the claim
      // underneath it was not.
      return draft.evidenceCount >= MIN_EVIDENCE_FOR_ANY_CLAIM
        ? "Next time, try writing your probability before you have settled on it — the numbers you recorded first have been tracking outcomes."
        : null;
    case "action-outcome":
      return "Notice what accompanies this action next time — your record shows a pattern worth watching, not a rule to follow.";
    case "context-contrast":
      return "In this context, it may be worth waiting for a clearer signal before you settle on your first reading.";
    case "open-questions":
      return null;
    default:
      return null;
  }
}

/** Checked-case count behind an insight (the tier's input). */
function checkedCases(draft: LearningInsightDraft): number {
  return draft.category === "open-questions"
    ? draft.evidenceCount
    : draft.cases.supported + draft.cases.contradicted;
}

function finalize(draft: LearningInsightDraft): LearningInsight {
  const checked = checkedCases(draft);
  const tier = draft.category === "open-questions" ? ("too-little" as const) : evidenceTier(checked);
  return {
    ...draft,
    // The claim's grammar matches its evidence tier: tentative wording for a
    // two-case observation, plain wording only for established patterns.
    headline: draft.category === "open-questions" ? draft.headline : tierFraming(checked, draft.headline),
    tier,
    takeaway: takeawayFor(draft),
    groupTexts: draft.groupTexts ?? [],
  };
}

function candidateInsights(entries: readonly Entry[], now: Date): (LearningInsightDraft | null)[] {
  const reviewed = reviewedEntries(entries);
  return [
    assumptionContradictionInsight(reviewed, entries),
    negativeExpectationInsight(entries),
    openQuestionsInsight(entries, now),
    predictionBiasInsight(entries),
    bandInsight(entries),
    evidenceShiftInsight(entries),
    actionOutcomeInsight(entries),
    contextContrastInsight(entries),
    recurringContextInsight(entries),
    emotionContextInsight(entries),
  ];
}

export function learnedInsights(entries: readonly Entry[], corrections: Correction[] = [], now = new Date()): LearningSynthesis {
  const reviewed = reviewedEntries(entries);
  const dismissed = (insight: LearningInsight) => suppressesInsight(insight, corrections);

  const all = candidateInsights(entries, now)
    .filter((c): c is LearningInsightDraft => c !== null)
    .map(finalize)
    .filter((c) => !dismissed(c))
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
  const end = record.windowEndsAt ? (parseLocalDate(record.windowEndsAt)?.getTime() ?? NaN) : NaN;
  if (!Number.isFinite(end) || end > now.getTime()) return null;
  return record;
}
