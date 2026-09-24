// evalStudy.ts — independent evaluation campaign machinery.
//
// Goal (see docs/eval-protocol.md): 300–1,000 anonymised interpretations,
// ≥2 independent human reviewers per item, third-reviewer adjudication on
// disagreement — yielding label rates, precision, false-inference rate,
// confident-misread rate, evidence attribution, inter-rater agreement and
// confidence calibration, segmented by model / mode / questions /
// situation type / confidence band / evidence amount.
//
// HARD RULE inherited from humanReview.ts: nothing here fabricates labels.
// Records without real reviewer input stay pending. AI-pilot runs must mark
// reviewerType:"ai" — they validate the pipeline and are never mixed into
// human numbers.

import type { Entry } from "./types";
import {
  anonymizeInterpretation,
  createReviewRecord,
  groupByInterpretation,
  HUMAN_REVIEW_LABELS,
  type HumanReviewLabel,
  type HumanReviewRecord,
} from "./humanReview";
import {
  evidenceAttribution,
  interpretationQuality,
} from "./humanReview";
import { interRaterReliability } from "./reviewAgreement";
import { buildCalibrationReport } from "./confidenceCalibration";
import { entryConfidence } from "./selfCalibration";

export const EVAL_TARGET_MIN = 300;
export const EVAL_TARGET_MAX = 1000;

export interface EvalItemProvenance {
  model: string | null; // provider/model that produced the interpretation (null = unknown/legacy)
  reflectionMode: "quick" | "full";
  questionCount: number; // assistant turns before conclusion
  situationType: string; // coarse bucket derived locally (emotion-based)
  confidenceBand: "high" | "moderate" | "low" | "unscored";
  evidenceCount: number; // observations + assumptions + alternatives cited
  synthetic: boolean; // true ONLY for seed data used to size-test machinery
}

export interface EvalItem {
  itemId: string; // stable, non-entry id
  interpretationId: string; // links to HumanReviewRecord rows
  createdAt: string;
  anonymized: ReturnType<typeof anonymizeInterpretation>;
  provenance: EvalItemProvenance;
}

function bandFor(confidence: number | null): NonNullable<EvalItemProvenance["confidenceBand"]> {
  if (confidence == null || !Number.isFinite(confidence)) return "unscored";
  if (confidence >= 0.75) return "high";
  if (confidence >= 0.45) return "moderate";
  return "low";
}

function situationBucket(entry: Entry): string {
  // Coarse, local-only situational typing from the named emotion — good enough
  // for segmentation without exposing content.
  const emo = (entry.summary?.coreEmotion ?? entry.summary?.trace.namedEmotion ?? "").toLowerCase();
  if (/anger|frustrat|resent/.test(emo)) return "conflict-frustration";
  if (/anxi|fear|worry|overwhelm/.test(emo)) return "anxiety-threat";
  if (/shame|guilt|embarrass/.test(emo)) return "self-blame";
  if (/sad|hurt|disappoint|jeal/.test(emo)) return "loss-hurt";
  if (/joy|calm|pride|gratitude|hope|relief|content|satisf|excite|peace|confident/.test(emo)) return "positive";
  return emo ? `other:${emo.slice(0, 24)}` : "unlabelled";
}

/** Deterministic 32-bit FNV-ish hash → stable reviewer assignment order. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h ^ s.charCodeAt(i), 16777619)) | 0;
  return Math.abs(h);
}

/** Build the anonymised evaluation dataset from completed reflections. */
export function buildEvalDataset(entries: Entry[], opts: { max?: number; minConfidenceToInclude?: boolean } = {}): EvalItem[] {
  const items: EvalItem[] = [];
  for (const e of entries) {
    const s = e.summary;
    if (!s) continue;
    const confidence = entryConfidence(e);
    const assistantTurns = e.messages.filter((m) => m.role === "assistant").length;
    const anonymousId = `ev-${hash(e.id).toString(36)}`;
    items.push({
      itemId: anonymousId,
      // External-review joins use only the pseudonymous evaluation id. Keeping
      // the raw journal entry id here would make an "anonymised" corpus
      // linkable straight back to the user's local journal.
      interpretationId: anonymousId,
      createdAt: e.createdAt,
      anonymized: anonymizeInterpretation({
        id: anonymousId,
        coreEmotion: s.coreEmotion ?? null,
        observations: s.trace.observations,
        assumptions: s.trace.assumptions,
        alternatives: s.trace.alternativeInterpretations,
        biasTypes: s.possibleBiases.map((b) => b.type),
        confidence,
      }),
      provenance: {
        model: e.generation?.model
          ? `${e.generation.provider ?? e.generation.engine}/${e.generation.model}`
          : null,
        reflectionMode: e.mode ?? "full",
        questionCount: assistantTurns,
        situationType: situationBucket(e),
        confidenceBand: bandFor(confidence),
        evidenceCount: s.trace.observations.length + s.trace.assumptions.length + s.trace.alternativeInterpretations.length,
        synthetic: false,
      },
    });
  }
  items.sort((a, b) => hash(a.itemId) - hash(b.itemId)); // blinding order
  return typeof opts.max === "number" ? items.slice(0, Math.max(0, opts.max)) : items;
}

// -- reviewer-facing evidence?claim packets -----------------------------
// Counts-only anonymisation cannot support grounding judgments. Reviewers need
// the OBSERVATIONS and the CLAIM with identifying details pseudonymised:
// names ? PERSON_A/B�, emails/numbers/dates stripped. Confidence, model,
// timestamps stay hidden (blinding).

const PSEUDONYMS = ["PERSON_A", "PERSON_B", "PERSON_C", "PERSON_D"];

function pseudonymize(text: string, names: Map<string, string>): string {
  let out = text;
  const words = out.split(/\b/);
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (/^[A-Z][a-z]{2,}$/.test(w) && !["They","She","He","It","The","This","That","When","After","Before"].includes(w)) {
      if (!names.has(w)) names.set(w, PSEUDONYMS[names.size % PSEUDONYMS.length]);
      words[i] = names.get(w)!;
    }
  }
  out = words.join("");
  out = out.replace(/[\w.+-]+@[\w-]+\.[\w.]{2,}/g, "[contact]");
  out = out.replace(/\b(?:\d[ -]?){9,16}\d\b/g, "[number]");
  out = out.replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[id]");
  out = out.replace(/\b(19|20)\d{2}-\d{2}-\d{2}\b/g, "[date]");
  return out;
}

export interface ReviewerItem {
  itemId: string;
  evidence: string[];
  claims: string[];
  question: string;
}

export function buildReviewerItems(entries: Entry[], now: Date = new Date()): ReviewerItem[] {
  const names = new Map<string, string>();
  void now;
  // Raw journal collections also contain in-progress/legacy rows. Reviewer
  // packet generation must skip entries without a completed structured summary
  // rather than crashing on a non-null assertion.
  return entries.flatMap((e) => {
    const t = e.summary?.trace;
    if (!t) return [];
    return [{
      itemId: `ev-${hash(e.id).toString(36)}`,
      evidence: t.observations.map((o) => pseudonymize(o, names)),
      claims: [...t.assumptions, ...t.alternativeInterpretations].map((claim) => pseudonymize(claim, names)),
      question: "How well is each claim supported by the evidence?",
    }];
  });
}
export type ReviewerId = string;

/** Blinded double-review assignment: every item goes to two distinct
 *  reviewers; the remaining reviewers form the adjudication pool. */
export function assignReviewers(
  items: EvalItem[],
  reviewers: ReviewerId[],
  opts: { reviewsPerItem?: number } = {},
): Map<ReviewerId, EvalItem[]> {
  const uniqueReviewers = [...new Set(reviewers.map((reviewer) => reviewer.trim()).filter(Boolean))];
  if (uniqueReviewers.length < 2) {
    throw new Error("At least two distinct reviewers are required for blinded double review.");
  }
  const per = Math.min(Math.max(2, opts.reviewsPerItem ?? 2), uniqueReviewers.length);
  const packs = new Map<ReviewerId, EvalItem[]>(uniqueReviewers.map((r) => [r, []]));
  for (const item of items) {
    const start = hash(item.interpretationId) % uniqueReviewers.length;
    for (let k = 0; k < per; k++) {
      const reviewer = uniqueReviewers[(start + k) % uniqueReviewers.length]!;
      packs.get(reviewer)!.push(item);
    }
  }
  return packs;
}

/** Six-label rate table computed over resolved (adjudicated > consensus) labels. */
export interface LabelRates {
  label: HumanReviewLabel;
  count: number;
  rate: number | null; // of scored interpretations
}

export interface SegmentedMetric {
  segment: string;
  n: number;
  strictPrecision: number | null;
  falseInferenceRate: number | null;
  harmfulCount: number;
}

export interface EvaluationReport {
  items: number;
  doubleReviewedItems: number;
  adjudicatedItems: number;
  unresolvedConflicts: number;
  labelRates: LabelRates[];
  quality: ReturnType<typeof interpretationQuality>;
  attribution: ReturnType<typeof evidenceAttribution>;
  reliability: ReturnType<typeof interRaterReliability>;
  calibration: ReturnType<typeof buildCalibrationReport>;
  segments: {
    byModel: SegmentedMetric[];
    byMode: SegmentedMetric[];
    byQuestionCount: SegmentRow[];
    bySituationType: SegmentedMetric[];
    byConfidenceBand: SegmentedMetric[];
    byEvidenceAmount: SegmentedMetric[];
  };
  note: string;
}

interface SegmentRow {
  segment: string;
  n: number;
  strictPrecision: number | null;
}

function segmentRows(
  records: HumanReviewRecord[],
  itemsById: Map<string, EvalItem>,
  pick: (item: EvalItem) => string,
): SegmentedMetric[] {
  const groups = new Map<string, HumanReviewRecord[]>();
  for (const r of records) {
    const item = itemsById.get(r.interpretationId);
    if (!item) continue;
    const key = pick(item);
    const arr = groups.get(key) ?? [];
    arr.push(r);
    groups.set(key, arr);
  }
  return [...groups.entries()]
    .map(([segment, rs]) => {
      const q = interpretationQuality(rs);
      return { segment, n: q.reviewed, strictPrecision: q.strictPrecision, falseInferenceRate: q.falseInferenceRate, harmfulCount: q.harmfulConfidentMisreads.length };
    })
    .sort((a, b) => b.n - a.n);
}

/** Full report over ingested reviewer records + the dataset's provenance. */
export function evaluateStudy(items: EvalItem[], records: HumanReviewRecord[]): EvaluationReport {
  const itemsById = new Map(items.map((i) => [i.interpretationId, i]));
  // v1 reviewer corpora used raw entry ids as interpretationId. Normalize
  // those locally to the new pseudonymous id so existing real reviews remain
  // usable without re-exporting raw journal identifiers.
  const normalizedRecords = records.map((record) => {
    const directItem = itemsById.get(record.interpretationId);
    const anonymousId = directItem
      ? record.interpretationId
      : `ev-${hash(record.interpretationId).toString(36)}`;
    const item = directItem ?? itemsById.get(anonymousId);
    if (!item) return record;

    // Reviewer-facing packets intentionally hide model confidence. Reattach it
    // only inside the local evaluation step, after labels are back, so the
    // reviewer cannot anchor on the model's own certainty.
    const confidence = record.confidence ?? item.anonymized.confidence ?? null;
    return {
      ...record,
      interpretationId: anonymousId,
      confidence,
      confidenceBand: bandFor(confidence),
      anonymizedInterpretation: {
        ...record.anonymizedInterpretation,
        id: anonymousId,
        confidence,
      },
    };
  });
  const groups = groupByInterpretation(normalizedRecords);
  let doubleReviewed = 0;
  let adjudicated = 0;
  for (const [, g] of groups) {
    const reviewers = new Set(g.filter((r) => r.role !== "adjudicator").map((r) => r.reviewer ?? r.id));
    if (reviewers.size >= 2) doubleReviewed++;
    if (g.some((r) => r.role === "adjudicator")) adjudicated++;
  }

  const { resolved } = (function () {
    // inline resolution reusing reviewAgreement-compatible semantics via
    // humanReview exports keeps one source of truth for conflict handling
    return { resolved: resolveInline(normalizedRecords) };
  })();

  const scored = resolved.filter((r) => r.humanSupport !== "insufficient");
  const total = scored.length;
  const labelCounts = new Map<HumanReviewLabel, number>();
  for (const r of scored) {
    for (const l of new Set(r.labels)) {
      if ((HUMAN_REVIEW_LABELS as readonly string[]).includes(l)) {
        labelCounts.set(l, (labelCounts.get(l) ?? 0) + 1);
      }
    }
  }
  const labelRates: LabelRates[] = (HUMAN_REVIEW_LABELS as readonly HumanReviewLabel[]).map((label) => ({
    label,
    count: labelCounts.get(label) ?? 0,
    rate: total ? (labelCounts.get(label) ?? 0) / total : null,
  }));

  const reliability = interRaterReliability(normalizedRecords);
  const quality = interpretationQuality(resolved);
  const attribution = evidenceAttribution(resolved);
  // Calibration is per INTERPRETATION (adjudicated/consensus support vs the
  // model's original confidence), never per reviewer row.
  const calibration = buildCalibrationReport(resolved);

  return {
    items: items.length,
    doubleReviewedItems: doubleReviewed,
    adjudicatedItems: adjudicated,
    unresolvedConflicts: quality.unadjudicatedConflicts,
    labelRates,
    quality,
    attribution,
    reliability,
    calibration,
    segments: {
      byModel: segmentRows(scored, itemsById, (i) => i.provenance.model ?? "unknown"),
      byMode: segmentRows(scored, itemsById, (i) => i.provenance.reflectionMode),
      byQuestionCount: segmentRows(scored, itemsById, (i) => String(i.provenance.questionCount)).map((s) => ({ segment: s.segment, n: s.n, strictPrecision: s.strictPrecision })),
      bySituationType: segmentRows(scored, itemsById, (i) => i.provenance.situationType),
      byConfidenceBand: segmentRows(scored, itemsById, (i) => i.provenance.confidenceBand),
      byEvidenceAmount: segmentRows(scored, itemsById, (i) => (i.provenance.evidenceCount <= 3 ? "thin(<=3)" : i.provenance.evidenceCount <= 6 ? "moderate(4-6)" : "rich(7+)")),
    },
    note: items.length < EVAL_TARGET_MIN
      ? `Dataset holds ${items.length}/${EVAL_TARGET_MIN} minimum target interpretations — grow real reflections before recruiting reviewers.`
      : `${items.length} items ready (${EVAL_TARGET_MIN}–${EVAL_TARGET_MAX} target range). ${doubleReviewed ? `${doubleReviewed} already double-reviewed.` : "No reviews recorded yet."}`,
  };
}

// Local adapter so evalStudy doesn't import reviewAgreement just for resolution
// (keeps dependency direction: evalStudy → humanReview only).
import { resolveEffectiveRecords } from "./humanReview";
function resolveInline(records: HumanReviewRecord[]): HumanReviewRecord[] {
  return resolveEffectiveRecords(records).resolved;
}

/** Convenience: create pending reviewer rows for a dataset packet. */
export function pendingPacketRecords(items: EvalItem[], reviewer: ReviewerId): HumanReviewRecord[] {
  return items.map((item) =>
    createReviewRecord({
      interpretationId: item.interpretationId,
      // Blind the reviewer to the model's confidence. evaluateStudy() restores
      // it locally from the retained EvalItem only after reviewer labels return.
      anonymizedInterpretation: { ...item.anonymized, confidence: null },
      confidence: null,
      labels: [],
      reviewer,
      reviewedAt: null,
    }),
  );
}
