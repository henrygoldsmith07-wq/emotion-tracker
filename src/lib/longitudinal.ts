import type { Entry, LongitudinalReview } from "./types";
import { withoutDismissed, annotatePatterns, annotateAssumptionGroups, contradictionKey, dismissedKeys } from "./corrections";
import type { Correction, AnnotatedPattern } from "./corrections";
import { norm, tokens, jaccard, simTokens } from "./tokens";
import { localIsoDate, parseLocalDate } from "./localDate";
import { semanticAssumptionSimilarity, temporalEvidenceBoost } from "./semantic";

// ── helpers ──────────────────────────────────────────────────────────────

function assumptionSim(a: string, b: string): number {
  const ta = new Set(simTokens(a));
  const tb = new Set(simTokens(b));
  if (ta.size === 0 || tb.size === 0) return jaccard(a, b);
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const union = ta.size + tb.size - inter;
  return union === 0 ? 0 : inter / union;
}

const POLARITY_WORDS = ["not", "never", "always"] as const;

/** Coarse polarity signature: which polarity words appear (word-bounded).
 *  Assumptions with different signatures must not group together —
 *  "they will never help me" and "they will always help me" are opposites,
 *  even though their stemmed tokens are near-identical. */
function polaritySignature(s: string): string {
  const n = ` ${norm(s)} `;
  return POLARITY_WORDS.filter((w) => n.includes(` ${w} `)).join("+");
}

function hasWord(s: string, word: string): boolean {
  return s.includes(` ${word} `);
}

function parseDate(s: string | null | undefined): number | null {
  // Stored check-in dates are LOCAL calendar days and are read as one; full
  // timestamps keep their instant. `localDate` owns that distinction — see the
  // note there for what reading a date-only string as UTC cost.
  const date = parseLocalDate(s);
  return date ? date.getTime() : null;
}

// ── recurring assumptions ──────────────────────────────────────────────

export interface RecurringAssumption {
  representative: string;
  members: { entryId: string; assumption: string; createdAt: string }[];
  count: number;
}

/** Group similar assumptions. Default: lexical Jaccard ≥ threshold.
 *  opts.semantic enables the hybrid pipeline (semantic → lexical → entity →
 *  temporal) so differently-worded versions of the same interpretation group
 *  while polarity guards and min-length substring rules stay intact. */
export function detectRecurringAssumptions(entries: readonly Entry[], threshold = 0.4, opts: { semantic?: boolean } = {}): RecurringAssumption[] {
  const all: { entryId: string; assumption: string; createdAt: string }[] = [];
  for (const e of entries) {
    if (!e.summary) continue;
    for (const a of e.summary.trace.assumptions) {
      if (a.trim()) all.push({ entryId: e.id, assumption: a, createdAt: e.createdAt });
    }
  }
  const groups: RecurringAssumption[] = [];
  const used = new Set<number>();
  for (let i = 0; i < all.length; i++) {
    if (used.has(i)) continue;
    const g: RecurringAssumption = { representative: all[i].assumption, members: [all[i]], count: 1 };
    used.add(i);
    const polarityI = polaritySignature(all[i].assumption);
    for (let j = i + 1; j < all.length; j++) {
      if (used.has(j)) continue;
      if (polaritySignature(all[j].assumption) !== polarityI) continue; // opposites never group
      let sim: number;
      const pairSim = (x: string, y: string) => {
        if (!opts.semantic) return assumptionSim(x, y);
        const daysApart =
          (Math.abs(new Date(all[i].createdAt).getTime() - new Date(all[j].createdAt).getTime()) / 86400000) || null;
        return semanticAssumptionSimilarity(x, y, { threshold }) + temporalEvidenceBoost(daysApart, 30);
      };
      if (opts.semantic) {
        // compare against every existing member, not just the seed
        sim = Math.max(...g.members.map((m) => pairSim(m.assumption, all[j].assumption)));
      } else {
        sim = pairSim(all[i].assumption, all[j].assumption);
      }
      const sub =
        norm(all[i].assumption).includes(norm(all[j].assumption)) ||
        norm(all[j].assumption).includes(norm(all[i].assumption));
      if (sim >= threshold || (sub && Math.min(all[i].assumption.length, all[j].assumption.length) >= 12)) {
        g.members.push(all[j]);
        used.add(j);
      }
    }
    if (g.members.length >= 2) {
      g.count = g.members.length;
      groups.push(g);
    }
  }
  return groups.sort((a, b) => b.count - a.count);
}

// ── recurring behaviour / pattern (without diagnostic labels) ──────────

export interface BehaviourPattern {
  kind: "emotion" | "trigger" | "action" | "bias";
  label: string;
  count: number;
  entryIds: string[];
  contexts: string[];
}

export function detectRecurringPatterns(entries: Entry[]): BehaviourPattern[] {
  const completed = entries.filter((e) => e.summary);
  const out: BehaviourPattern[] = [];

  // emotions
  const emo = new Map<string, { ids: string[]; contexts: string[] }>();
  for (const e of completed) {
    const k = norm(e.summary!.coreEmotion || e.summary!.trace.namedEmotion);
    if (!k) continue;
    const v = emo.get(k) || { ids: [], contexts: [] };
    v.ids.push(e.id);
    v.contexts.push(e.summary!.trace.event.slice(0, 80));
    emo.set(k, v);
  }
  for (const [k, v] of emo) if (v.ids.length >= 2) out.push({ kind: "emotion", label: k, count: v.ids.length, entryIds: v.ids, contexts: v.contexts });

  // triggers
  const trig = new Map<string, { ids: string[]; contexts: string[] }>();
  for (const e of completed) {
    for (const t of e.summary!.underlyingTriggers) {
      const k = norm(t);
      if (!k) continue;
      const v = trig.get(k) || { ids: [], contexts: [] };
      if (!v.ids.includes(e.id)) { v.ids.push(e.id); v.contexts.push(t.slice(0, 80)); }
      trig.set(k, v);
    }
  }
  for (const [k, v] of trig) if (v.ids.length >= 2) out.push({ kind: "trigger", label: k, count: v.ids.length, entryIds: v.ids, contexts: v.contexts });

  // biases as descriptive patterns, not diagnoses.
  //
  // EVIDENCE GATE: a bias flag is generated text, not an observation. A flag
  // that cites nothing substantive is a guess; two identical guesses are two
  // guesses, not a "recurring pattern" — and this function feeds TrustPanel,
  // provider memory (lib/memory.ts) and the outcome-stability metric, all of
  // which read `count` as evidence. So only occurrences backed by a cited
  // passage (evidenceFor, substantive — same bar outputValidation sets at
  // generation time) may build a pattern. Unsourced occurrences remain fully
  // visible in InsightsView, labelled as guesses; they simply cannot
  // aggregate into a claim here.
  const bias = new Map<string, { ids: string[]; contexts: string[] }>();
  for (const e of completed) {
    for (const b of e.summary!.possibleBiases) {
      const k = norm(b.type);
      if (!k || !(b.evidenceFor ?? []).some((s) => s.trim().length >= 8)) continue;
      const v = bias.get(k) || { ids: [], contexts: [] };
      v.ids.push(e.id);
      v.contexts.push(b.description.slice(0, 80));
      bias.set(k, v);
    }
  }
  for (const [k, v] of bias) if (v.ids.length >= 2) out.push({ kind: "bias", label: `pattern: ${k}`, count: v.ids.length, entryIds: v.ids, contexts: v.contexts });

  return out.sort((a, b) => b.count - a.count);
}

// ── contradictions ─────────────────────────────────────────────────────

export interface Contradiction {
  entryA: string;
  entryB: string;
  reason: string;
  assumptions: [string, string];
}

export function detectContradictions(entries: Entry[]): Contradiction[] {
  const out: Contradiction[] = [];
  const completed = entries.filter((e) => e.summary);
  for (let i = 0; i < completed.length; i++) {
    for (let j = i + 1; j < completed.length; j++) {
      const a = completed[i];
      const b = completed[j];
      const aAss = a.summary!.trace.assumptions;
      const bAss = b.summary!.trace.assumptions;
      for (const aa of aAss) {
        for (const bb of bAss) {
          const na = norm(aa);
          const nb = norm(bb);
          const naP = ` ${na} `;
          const nbP = ` ${nb} `;
          // simple negation detection (word-bounded so "noted"/"nothing"/"another" don't count)
          if (
            (hasWord(naP, "not") !== hasWord(nbP, "not") && jaccard(aa, bb) >= 0.45) ||
            (hasWord(naP, "always") && hasWord(nbP, "sometimes") && jaccard(aa, bb) >= 0.35) ||
            (hasWord(naP, "never") && hasWord(nbP, "sometimes") && jaccard(aa, bb) >= 0.35) ||
            (hasWord(naP, "always") && hasWord(nbP, "never") && jaccard(aa, bb) >= 0.35) ||
            (hasWord(naP, "never") && hasWord(nbP, "always") && jaccard(aa, bb) >= 0.35)
          ) {
            out.push({ entryA: a.id, entryB: b.id, reason: "Opposing assumptions about a similar situation", assumptions: [aa, bb] });
          }
        }
      }
      // also: same trigger, opposite emotion (valence-shift wording if the
      // emotion moved between a negative and a positive pole)
      const emoA = norm(a.summary!.coreEmotion);
      const emoB = norm(b.summary!.coreEmotion);
      if (emoA && emoB && emoA !== emoB) {
        const trigA = a.summary!.underlyingTriggers.map(norm);
        const trigB = b.summary!.underlyingTriggers.map(norm);
        const sharedTrigger = trigA.find((t) => trigB.includes(t));
        if (sharedTrigger !== undefined) {
          const shifted =
            (NEGATIVE_EMOTIONS.has(emoA) && POSITIVE_EMOTIONS.has(emoB)) ||
            (NEGATIVE_EMOTIONS.has(emoB) && POSITIVE_EMOTIONS.has(emoA));
          // cite a trigger both entries actually share (display text, not normalised)
          const sharedDisplay =
            a.summary!.underlyingTriggers.find((t) => norm(t) === sharedTrigger) ?? a.summary!.underlyingTriggers[0] ?? sharedTrigger;
          const reason = shifted
            ? `Same trigger (“${sharedDisplay.slice(0, 80)}”) but emotion shifted between ${emoA} and ${emoB} — possible change worth noting`
            : `Same trigger (“${sharedDisplay.slice(0, 80)}”) but different emotion: ${emoA} vs ${emoB}`;
          out.push({ entryA: a.id, entryB: b.id, reason, assumptions: [emoA, emoB] });
        }
      }
    }
  }
  return out;
}

// ── calibration & interpretation outcomes ─────────────────────────────
//
// NAMING (deliberate): everything in THIS file scores INTERPRETATIONS —
// "was my reading of the situation later supported?" A user verdict about an
// assumption is NOT a scored future prediction. Real predictions (precommitted
// forecasts with a confidence and a resolution) live in the prediction record
// and are scored by lib/predictionScoring.ts. Never blur the two.

export interface Calibration {
  totalReviewed: number;
  supported: number;
  unsupported: number;
  partial: number;
  unclear: number;
  /** % of reviewed readings that held up (supported ÷ reviewed). Higher = more
   *  readings survived contact with reality. */
  accuracy: number | null;
  /** 0..100 — how often a reviewed reading did NOT fully hold
   *  (unsupported + half-credit for partial, ÷ reviewed). This is the share of
   *  readings that were challenged, NOT a quality score: higher means more
   *  readings were tested and pushed back on, which is the point of the loop.
   *  Never present it where a higher number looks like "better judgement" —
   *  it is the count of useful friction, renamed from the old, misleadingly
   *  "calibrationScore" (which read as higher=better while rewarding failure). */
  challengeRate: number | null;
}

export function calibrationFor(entries: Entry[]): Calibration {
  const reviewed = entries.filter((e) => e.longitudinalReview?.assumptionVerdict);
  const totalReviewed = reviewed.length;
  let supported = 0, unsupported = 0, partial = 0, unclear = 0;
  for (const e of reviewed) {
    const v = e.longitudinalReview!.assumptionVerdict;
    if (v === "supported") supported++;
    else if (v === "unsupported") unsupported++;
    else if (v === "partial") partial++;
    else if (v === "unclear") unclear++;
  }
  const denom = totalReviewed || 0;
  // accuracy = supported rate. How often the reading survived reality.
  const accuracy = denom ? Math.round((supported / denom) * 100) : null;
  // challengeRate = share of readings that were pushed back on (fully or
  // partly). This is the friction that produces learning, NOT a skill score:
  // it is deliberately NOT framed as "higher is better judgement" anywhere.
  const challengeRate = denom ? Math.round(((unsupported + partial * 0.5) / denom) * 100) : null;
  return { totalReviewed, supported, unsupported, partial, unclear, accuracy, challengeRate };
}

/** One reviewed reading: the predicted-outcome text shown next to it is
 *  context for the ASSUMPTION verdict that was actually scored. */
export interface VerdictPoint {
  date: string;
  verdict: NonNullable<LongitudinalReview["assumptionVerdict"]>;
  predicted: string;
  actual: string;
}

export function verdictOutcomeSeries(entries: Entry[]): VerdictPoint[] {
  return entries
    .filter((e) => e.longitudinalReview?.assumptionVerdict && e.summary?.trace.predictedOutcome)
    .map((e) => ({
      date: e.longitudinalReview!.reviewedAt || e.createdAt,
      verdict: e.longitudinalReview!.assumptionVerdict!,
      predicted: e.summary!.trace.predictedOutcome,
      actual: e.longitudinalReview!.actualOutcome || "",
    }))
    .sort((a, b) => (parseDate(a.date) || 0) - (parseDate(b.date) || 0));
}

// ── unresolved / due / overdue ─────────────────────────────────────────

export function unresolvedEntries(entries: Entry[], now = new Date()): Entry[] {
  const t = new Date(now); t.setHours(0, 0, 0, 0);
  return entries.filter((e) => {
    if (!e.summary || e.longitudinalReview?.assumptionVerdict) return false;
    const d = parseDate(e.summary.trace.followUpAt);
    if (d === null) return e.status === "complete"; // no date but complete = still open
    const dd = new Date(d); dd.setHours(0, 0, 0, 0);
    return dd.getTime() <= t.getTime();
  });
}

export function dueFollowUps(entries: Entry[], now = new Date()): Entry[] {
  const t = new Date(now); t.setHours(0, 0, 0, 0);
  return entries.filter((e) => {
    if (!e.summary || e.longitudinalReview?.assumptionVerdict) return false;
    const d = parseDate(e.summary.trace.followUpAt);
    if (d === null) return false;
    const dd = new Date(d); dd.setHours(0, 0, 0, 0);
    return dd.getTime() <= t.getTime();
  });
}

// ── evidence-linked observations ───────────────────────────────────────

export interface EvidenceLink {
  observation: string;
  linkedAssumptions: string[];
  linkedAlternatives: string[];
}

export function evidenceLinksFor(entry: Entry): EvidenceLink[] {
  if (!entry.summary) return [];
  const { observations, assumptions, alternativeInterpretations } = entry.summary.trace;
  return observations.map((obs) => {
    const obsTokens = tokens(obs);
    const linkedAssumptions = assumptions.filter((a) => {
      const at = tokens(a);
      let inter = 0;
      for (const t of obsTokens) if (at.has(t)) inter++;
      return inter >= 2 || jaccard(obs, a) >= 0.35;
    });
    const linkedAlternatives = alternativeInterpretations.filter((alt) => {
      const at = tokens(alt);
      let inter = 0;
      for (const t of obsTokens) if (at.has(t)) inter++;
      return inter >= 1 || jaccard(obs, alt) >= 0.25;
    });
    return { observation: obs, linkedAssumptions, linkedAlternatives };
  });
}

// ── weekly / monthly review ────────────────────────────────────────────

export interface PeriodReview {
  period: string; // YYYY-WW or YYYY-MM
  entries: Entry[];
  emotions: string[];
  topAssumption: string | null;
  calibration: Calibration;
  unresolved: number;
  // review-quality extras: the patterns, contradictions and actions surfaced
  // in this period, each linked to its supporting entries
  patterns?: AnnotatedPattern[];
  contradictions?: Contradiction[];
  actionsOutstanding?: number;
}

/** YYYY-WW by LOCAL calendar day. ISO-8601 weeks: Monday-start, week 1 holds
 *  the first Thursday. A date-only string ("2026-01-05") is a LOCAL calendar
 *  day and is read as one — `new Date` parses it as UTC midnight, which read
 *  the whole Americas a day early and so shifted every entry that fell on a
 *  Monday into the previous ISO week (see localDate.ts for the full story). */
function isoWeekKey(dateInput: string | Date): string {
  const d = parseLocalDate(dateInput);
  if (!d) return "";
  const utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() - dayNum + 3);
  const isoYear = utc.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
  const week = 1 + Math.round((utc.getTime() - firstThursday.getTime()) / 604800000);
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

/** YYYY-MM by LOCAL calendar day — same day-anchor as isoWeekKey, so an entry
 *  lands in the same period whether grouped by week or month. Shared with the
 *  evidence report to keep period counts reconcilable. */
export function monthKey(dateInput: string | Date): string {
  const d = parseLocalDate(dateInput);
  if (!d) return typeof dateInput === "string" ? dateInput.slice(0, 7) : "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function weeklyReviews(entries: Entry[]): PeriodReview[] {
  const byWeek = new Map<string, Entry[]>();
  for (const e of entries.filter((x) => x.summary)) {
    const key = isoWeekKey(e.createdAt);
    const arr = byWeek.get(key) || [];
    arr.push(e);
    byWeek.set(key, arr);
  }
  return [...byWeek.entries()].map(([period, list]) => enrichPeriodReview(period, list)).sort((a, b) => a.period.localeCompare(b.period));
}

export function monthlyReviews(entries: Entry[]): PeriodReview[] {
  const byMonth = new Map<string, Entry[]>();
  for (const e of entries.filter((x) => x.summary)) {
    const key = monthKey(e.createdAt);
    const arr = byMonth.get(key) || [];
    arr.push(e);
    byMonth.set(key, arr);
  }
  return [...byMonth.entries()].map(([period, list]) => enrichPeriodReview(period, list)).sort((a, b) => a.period.localeCompare(b.period));
}

// Shared period-review enrichment: patterns + contradictions + outstanding
// actions, each insight still linked to the entries that produced it.
function enrichPeriodReview(period: string, list: Entry[]): PeriodReview {
  const assumptions = list.flatMap((e) => e.summary!.trace.assumptions).filter((a) => norm(a));
  // "Top" means most frequent (consistent with the other detectors), not longest
  const counts = new Map<string, { text: string; n: number }>();
  for (const a of assumptions) {
    const k = norm(a);
    const cur = counts.get(k);
    counts.set(k, { text: cur?.text ?? a, n: (cur?.n ?? 0) + 1 });
  }
  let topAssumption: string | null = null;
  let bestN = 1; // require at least 2 occurrences to call something "top"
  for (const { text, n } of counts.values()) {
    if (n > bestN) { bestN = n; topAssumption = text; }
  }
  if (!topAssumption && assumptions.length > 0) {
    // no repeats this period — surface the first assumption rather than nothing
    topAssumption = assumptions[0];
  }
  return {
    period,
    entries: list,
    emotions: [...new Set(list.map((e) => e.summary!.coreEmotion))],
    topAssumption,
    calibration: calibrationFor(list),
    unresolved: unresolvedEntries(list).length,
    patterns: annotatePatterns(detectRecurringPatterns(list)),
    contradictions: detectContradictions(list),
    actionsOutstanding: list.filter((e) => !e.longitudinalReview?.actualActionTaken && e.status === "complete").length,
  };
}

const NEGATIVE_EMOTIONS = new Set(["anger","frustration","shame","anxiety","fear","sadness","guilt","jealousy","hurt","embarrassment","disappointment","overwhelmed","insecure","resentment"]);
const POSITIVE_EMOTIONS = new Set(["joy","calm","pride","gratitude","hope","relief","contentment","satisfaction","excitement","peace","confidence"]);

// ── quantified interpretation-outcome summary ─────────────────────────
// Scores assumptionVerdicts — interpretation calibration, NOT prediction
// accuracy. See predictionScoring.ts for real forecast scoring.

export interface AssumptionVerdictSummary {
  n: number;
  supportedPct: number | null;
  unsupportedPct: number | null;
  partialPct: number | null;
  unclearPct: number | null;
  note: string;
}

export function assumptionVerdictSummary(entries: Entry[]): AssumptionVerdictSummary {
  const c = calibrationFor(entries);
  if (c.totalReviewed === 0) {
    return { n: 0, supportedPct: null, unsupportedPct: null, partialPct: null, unclearPct: null, note: "No reviewed interpretations yet — complete a few follow-ups to quantify how readings held up." };
  }
  const pct = (n: number) => Math.round((n / c.totalReviewed) * 100);
  return {
    n: c.totalReviewed,
    supportedPct: pct(c.supported),
    unsupportedPct: pct(c.unsupported),
    partialPct: pct(c.partial),
    unclearPct: pct(c.unclear),
    note: `Later follow-ups supported ${pct(c.supported)}% of reviewed interpretations (unsupported ${pct(c.unsupported)}%, partial ${pct(c.partial)}%).`,
  };
}

// ── unresolved resurfacing (prioritised) ───────────────────────────────

export interface ResurfaceItem {
  entry: Entry;
  daysOverdue: number;
  score: number;
  reason: string;
}

// Rank open follow-ups: oldest overdue first, then those where no action was
// ever logged, then ones with no follow-up date at all (sitting in limbo).
// Reviews that ended "unclear" also resurface — the question is still open.
export function resurfacingQueue(entries: Entry[], now = new Date(), topK = 8): ResurfaceItem[] {
  const open = [
    ...unresolvedEntries(entries, now),
    // "unclear"-verdict entries never appear in unresolvedEntries (it excludes
    // any reviewed entry), but their question is still open — resurface them.
    ...entries.filter((e) => e.summary && e.longitudinalReview?.assumptionVerdict === "unclear"),
  ];
  const t = new Date(now); t.setHours(0, 0, 0, 0);
  return open
    .map((e) => {
      const d = parseDate(e.summary!.trace.followUpAt);
      const daysOverdue = d !== null ? Math.max(0, Math.round((t.getTime() - new Date(d).getTime()) / 86400000)) : 0;
      const parts: string[] = [];
      let score = daysOverdue;
      if (d !== null) parts.push(`${daysOverdue}d overdue`);
      else { score += 3; parts.push("no follow-up date set"); }
      if (!e.longitudinalReview?.actualActionTaken) { score += 5; parts.push("action never logged"); }
      if (e.longitudinalReview?.assumptionVerdict === "unclear") { score += 2; parts.push("reviewed unclear"); }
      return { entry: e, daysOverdue, score, reason: parts.join(" · ") };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

// ── follow-up timing (verdict-aware) ───────────────────────────────────

export interface FollowUpSuggestion {
  dueInDays: number;
  followUpAt: string; // ISO date
  reason: string;
}

// Better follow-up timing: unsupported assumptions need a short re-check (3d),
// supported ones can wait (14d); if the intended action was never logged, check
// back sooner — the loop hasn't closed.
export function suggestFollowUp(entry: Entry, now = new Date()): FollowUpSuggestion {
  const verdict = entry.longitudinalReview?.assumptionVerdict ?? null;
  let dueInDays = 7;
  let reason: string;
  if (verdict === "unsupported") { dueInDays = 3; reason = "Assumption was unsupported — check in 3 days to see if the new reading holds."; }
  else if (verdict === "partial") { dueInDays = 7; reason = "Partially supported — a week lets the pattern clarify."; }
  else if (verdict === "supported") { dueInDays = 14; reason = "Supported — a fortnight before re-checking keeps review cost low."; }
  else if (verdict === "unclear") { dueInDays = 7; reason = "Outcome unclear — check in a week with a sharper question."; }
  else if (entry.longitudinalReview) { dueInDays = 7; reason = "Reviewed but unresolved — check back in a week."; }
  else { dueInDays = 5; reason = "Fresh reflection — a 5-day check-in keeps momentum."; }
  if (!entry.longitudinalReview?.actualActionTaken) {
    dueInDays = Math.min(dueInDays, 5);
    reason += " Action wasn't logged — checking sooner closes the loop.";
  }
  const date = new Date(now);
  // local calendar day (with noon guard) so the suggested day matches the
  // follow-up picker everywhere, regardless of UTC offset — see followUp.ts
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + dueInDays);
  return { dueInDays, followUpAt: localIsoDate(date), reason };
}

// ── action tracking ────────────────────────────────────────────────────

export interface ActionFollowThrough {
  tracked: number;
  actionLogged: number;
  completed: number;
  actionLoggedPct: number | null;
  completedPct: number | null;
}

export function actionFollowThrough(entries: Entry[]): ActionFollowThrough {
  const reviewed = entries.filter((e) => e.longitudinalReview);
  const actionLogged = reviewed.filter((e) => e.longitudinalReview?.actualActionTaken && String(e.longitudinalReview.actualActionTaken).trim());
  const completed = actionLogged.filter((e) => e.longitudinalReview?.assumptionVerdict && e.longitudinalReview.assumptionVerdict !== "unclear");
  return {
    tracked: reviewed.length,
    actionLogged: actionLogged.length,
    completed: completed.length,
    actionLoggedPct: reviewed.length ? Math.round((actionLogged.length / reviewed.length) * 100) : null,
    completedPct: reviewed.length ? Math.round((completed.length / reviewed.length) * 100) : null,
  };
}

// ── does reflection improve later decisions? ───────────────────────────
// Split reviewed reflections chronologically and compare the
// unsupported-assumption rate across halves.
//
// HONESTY CONTRACT (deliberate, and deliberately stricter than it used to be):
// this used to fire at n=4 and report "reflection is tracking reality better
// over time" — a causal claim about the user, drawn from an observational
// before/after split of four data points. Three fixes:
//   1. the floor is raised to 8 reviewed reflections, and
//   2. a difference of one or two reflections cannot count as a trend, and
//   3. the wording is observational throughout. Nothing here can attribute a
//      change to the practice; harder weeks look identical to learning.
export const IMPROVEMENT_FLOOR = 8;

export function decisionImprovement(entries: Entry[]): {
  n: number;
  before: number | null;
  after: number | null;
  improved: boolean;
  /** True when the gap is too small, or n too low, to read as a trend. */
  inconclusive: boolean;
  note: string;
} {
  const withReview = entries.filter((e) => e.summary && e.longitudinalReview?.assumptionVerdict);
  if (withReview.length < IMPROVEMENT_FLOOR) {
    return {
      n: withReview.length, before: null, after: null, improved: false, inconclusive: true,
      note: `Comparing earlier and later readings needs ${IMPROVEMENT_FLOOR} reviewed reflections — ${withReview.length} so far.`,
    };
  }
  const sorted = withReview.slice().sort((a, b) => (parseDate(a.createdAt) || 0) - (parseDate(b.createdAt) || 0));
  const half = Math.ceil(sorted.length / 2);
  const earlier = sorted.slice(0, half);
  const later = sorted.slice(half);
  const unsupportedRate = (list: Entry[]) => {
    const u = list.filter((e) => e.longitudinalReview!.assumptionVerdict === "unsupported").length;
    return list.length ? Math.round((u / list.length) * 100) : null;
  };
  const before = unsupportedRate(earlier);
  const after = unsupportedRate(later);
  const rawImproved = before !== null && after !== null && after < before;
  // A single review moving between halves shifts the rate by ~12–25 points on
  // its own; anything smaller than that is noise, not movement.
  const meaningful = rawImproved && before - after >= 15;
  const inconclusive = !meaningful && Math.abs((before ?? 0) - (after ?? 0)) < 15;
  return {
    n: sorted.length,
    before,
    after,
    improved: meaningful,
    inconclusive,
    note: meaningful
      ? `Readings marked unsupported fell from ${before}% in earlier entries to ${after}% in later ones. That is a shift worth watching — it is not proof the practice caused it, and an easier stretch of weeks would look the same.`
      : inconclusive
        ? `Unsupported readings: ${before}% earlier, ${after}% later — too close to call at ${sorted.length} reviews.`
        : `Unsupported readings: ${before}% earlier, ${after}% later — no downward movement yet.`,
  };
}

// ── structured insights, every one linked to its supporting entries ────

export interface Insight {
  kind: "pattern" | "contradiction" | "calibration" | "unresolved";
  key: string;
  title: string;
  detail: string;
  entryIds: string[]; // every insight must cite the entries it came from
}

export function summaryInsights(entries: Entry[], corrections: Correction[] = [], now = new Date()): Insight[] {
  const out: Insight[] = [];
  for (const p of withoutDismissed(annotatePatterns(detectRecurringPatterns(entries)), corrections)) {
    out.push({ kind: "pattern", key: p.key, title: p.label, detail: `${p.kind} recurring across ${p.count} reflections`, entryIds: p.entryIds });
  }
  for (const g of withoutDismissed(annotateAssumptionGroups(detectRecurringAssumptions(entries).slice(0, 3)), corrections)) {
    out.push({ kind: "pattern", key: g.key, title: g.representative.slice(0, 64), detail: `Recurring assumption ×${g.count}`, entryIds: g.members.map((m) => m.entryId) });
  }
  for (const c of detectContradictions(entries).slice(0, 3)) {
    // contradictionKey() sorts the pair. Building the key by hand here made the
    // id order-dependent, so a rejection saved from the panel matched a
    // differently-ordered key and the contradiction resurfaced anyway.
    const key = contradictionKey(c.entryA, c.entryB);
    if (dismissedKeys(corrections).has(key)) continue;
    out.push({ kind: "contradiction", key, title: c.reason, detail: c.reason, entryIds: [c.entryA, c.entryB] });
  }
  const cal = calibrationFor(entries);
  if (cal.totalReviewed >= 1) {
    // Deliberately does NOT show a single "score": the challenged share and the
    // held share point in opposite directions, and collapsing them into one
    // number is what made the old "insight score" readable as a grade.
    out.push({
      kind: "calibration", key: "calibration",
      title: `${cal.supported} supported / ${cal.unsupported} unsupported predictions`,
      detail: `${cal.accuracy}% of reviewed readings held up; ${cal.challengeRate}% were pushed back on — that is where the useful correction happens.`,
      entryIds: entries.filter((e) => e.longitudinalReview?.assumptionVerdict).map((e) => e.id),
    });
  }
  for (const r of resurfacingQueue(entries, now).slice(0, 3)) {
    out.push({ kind: "unresolved", key: `unresolved:${r.entry.id}`, title: r.reason, detail: `Follow-up overdue — ${r.entry.title}`, entryIds: [r.entry.id] });
  }
  return out;
}

export function longitudinalSummary(entries: Entry[], corrections: Correction[] = []): string {
  const total = entries.filter((e) => e.summary).length;
  if (total === 0) return "No completed reflections yet — complete a few to see longitudinal patterns.";
  const cal = calibrationFor(entries);
  const recurring = withoutDismissed(annotateAssumptionGroups(detectRecurringAssumptions(entries)), corrections);
  const patterns = withoutDismissed(annotatePatterns(detectRecurringPatterns(entries)), corrections);
  const unresolved = unresolvedEntries(entries);
  const contras = detectContradictions(entries);
  const improvement = decisionImprovement(entries);
  const actions = actionFollowThrough(entries);
  const parts: string[] = [];
  parts.push(`${total} reflection${total === 1 ? "" : "s"} · ${cal.totalReviewed} reviewed.`);
  if (cal.totalReviewed > 0) parts.push(`Calibration: ${cal.unsupported} unsupported / ${cal.supported} supported${cal.accuracy !== null ? ` · ${cal.accuracy}% held up` : ""}.`);
  if (recurring.length) parts.push(`Recurring assumption: “${recurring[0].representative.slice(0, 60)}” ×${recurring[0].count}.`);
  if (patterns.length) parts.push(`Common pattern: ${patterns[0].label} ×${patterns[0].count}.`);
  if (contras.length) parts.push(`${contras.length} possible contradiction${contras.length === 1 ? "" : "s"} detected.`);
  if (unresolved.length) parts.push(`${unresolved.length} unresolved follow-up${unresolved.length === 1 ? "" : "s"} due.`);
  if (improvement.improved) parts.push(improvement.note);
  if (actions.actionLoggedPct != null && actions.actionLoggedPct < 50) parts.push(`Only ${actions.actionLoggedPct}% of reviewed reflections logged an action — tracking actions closes the loop.`);
  return parts.join(" ");
}

/** Counts-only summary for Pulse snapshots — the privacy contract for Pulse is
 *  "counts not content" (privacy.ts), so no verbatim entry text, quotes,
 *  triggers or pattern labels may appear here. */
export function pulseSafeSummary(entries: Entry[], corrections: Correction[] = []): string {
  const total = entries.filter((e) => e.summary).length;
  if (total === 0) return "No completed reflections yet.";
  const cal = calibrationFor(entries);
  const recurring = withoutDismissed(annotateAssumptionGroups(detectRecurringAssumptions(entries)), corrections);
  const patterns = withoutDismissed(annotatePatterns(detectRecurringPatterns(entries)), corrections).length;
  const contras = detectContradictions(entries).length;
  const unresolved = unresolvedEntries(entries).length;
  const improvement = decisionImprovement(entries);
  const actions = actionFollowThrough(entries);
  const parts: string[] = [];
  parts.push(`${total} reflection${total === 1 ? "" : "s"} · ${cal.totalReviewed} reviewed.`);
  if (cal.totalReviewed > 0) parts.push(`Calibration: ${cal.unsupported} unsupported / ${cal.supported} supported.`);
  if (recurring.length) parts.push(`${recurring.length} recurring assumption group${recurring.length === 1 ? "" : "s"}.`);
  if (patterns) parts.push(`${patterns} common pattern${patterns === 1 ? "" : "s"}.`);
  if (contras) parts.push(`${contras} possible contradiction${contras === 1 ? "" : "s"} detected.`);
  if (unresolved) parts.push(`${unresolved} unresolved follow-up${unresolved === 1 ? "" : "s"} due.`);
  if (improvement.improved) parts.push("Readings marked unsupported are lower in later entries (counts only).");
  if (actions.actionLoggedPct != null && actions.actionLoggedPct < 50) parts.push(`Only ${actions.actionLoggedPct}% of reviewed reflections logged an action.`);
  return parts.join(" ");
}
