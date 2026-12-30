// ---------------------------------------------------------------------------
// Longitudinal study metrics.
//
// The reflection loop only earns trust if, over weeks, the numbers move in
// measurable ways: fewer unsupported assumptions, follow-ups actually done,
// confidence that tracks reality. This module turns stored entries and
// corrections into those per-week metrics for one user, and aggregates many
// users into cohort-level trends — the shape a 20–50 person, 8–12 week study
// needs at collection time.
//
// It computes nothing that is not already stored. Where a signal is absent
// (legacy entries without durations, reviews without verdicts) the metric is
// null or the denominator shrinks — never fabricated, never imputed.
// Pure TypeScript: same entry/correction types the app persists.
// ---------------------------------------------------------------------------

import type { AssumptionVerdict, Entry } from "./types";
import type { Correction } from "./corrections";
import { dateAfterDays, localDayStartMs, parseLocalDate } from "./localDate";

export interface StudyOptions {
  /** Bin width in days. Default 14 — "weeks 1–2", "weeks 3–4", … */
  binDays?: number;
  /** Reference instant for "due" computations. Defaults to now. */
  now?: Date;
}

export interface WeekBinMetrics {
  /** Human label like "Weeks 1–2". */
  label: string;
  binStart: string;
  binEnd: string;
  weekIndex: number;
  reflectionsStarted: number;
  reflectionsCompleted: number;
  followUpsDue: number;
  followUpsCompleted: number;
  /** Entries that named an intended action. */
  actionsIntended: number;
  /** Of those, how many reviews record an action actually taken. */
  actionsTaken: number;
  reviewedWithVerdict: number;
  predictionsSupported: number;
  predictionsContradicted: number;
  predictionsPartialOrUnclear: number;
  /** unsupported / reviewedWithVerdict. Null when nothing was reviewed. */
  unsupportedShare: number | null;
  correctionsMade: number;
  /**
   * Heuristic: a rejected assumption whose interpretation later overlaps a
   * reviewed entry whose verdict came back "supported" — i.e. the correction
   * told us to stop asserting something reality kept confirming.
   */
  correctionsResurfacingIncorrectly: number;
  /** Mean continuous wall-clock completion time. Long resumed sessions are
   * excluded at capture time rather than counting idle gaps as reflection. */
  meanTimePerReflectionMs: number | null;
  timeSamples: number;
  quickStarted: number;
  quickCompleted: number;
  fullStarted: number;
  fullCompleted: number;
  /** Mean calibrated accuracy within this bin (see confidenceAccuracyFor). */
  confidenceAccuracy: number | null;
  confidencePairs: number;
}

export interface UserStudyReport {
  userId: string;
  firstEntryAt: string | null;
  lastActivityAt: string | null;
  bins: WeekBinMetrics[];
  totals: {
    reflections: number;
    completed: number;
    reviewedWithVerdict: number;
    unsupportedShare: number | null;
    followUpCompletionRate: number | null;
    actionFollowThroughRate: number | null;
  };
}

export interface CohortWeek {
  weekIndex: number;
  label: string;
  usersContributing: number;
  pooledUnsupportedShare: number | null;
  meanConfidenceAccuracy: number | null;
  pooledFollowUpCompletionRate: number | null;
}

export interface CohortStudyReport {
  users: number;
  binDays: number;
  /** Max weekIndex any user reached — how far along the study window we are. */
  maxWeekIndex: number;
  weeks: CohortWeek[];
  headline: {
    /** Pooled unsupported share in each half of every user's own timeline. */
    unsupportedShareEarly: number | null;
    unsupportedShareLate: number | null;
    absoluteChangeInPoints: number | null;
    confidenceAccuracyEarly: number | null;
    confidenceAccuracyLate: number | null;
    note: string;
  };
  perUser: UserStudyReport[];
}

const CONTENT_WORD = /[a-z']{3,}/g;

function contentTokens(text: string): Set<string> {
  return new Set((text.toLowerCase().match(CONTENT_WORD) ?? []));
}

function overlapRatio(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

function dayDiff(fromIso: string, toIso: string): number {
  return (Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000;
}

function followUpDue(followUpAt: string | null | undefined, createdAt: string, now: Date): boolean {
  if (!followUpAt) return false;
  const raw = followUpAt.trim().toLowerCase();

  // A stored check-in date is a LOCAL calendar day, so it is read as one.
  const stored = localDayStartMs(followUpAt);
  if (stored !== null) return stored <= localDayStartMs(now)!;

  // Free text ("tomorrow", "in 3 days") is still accepted by the importer.
  // It is resolved against the entry's own creation DAY rather than by adding
  // 24 hours: a day is 23 or 25 hours across a daylight-saving boundary.
  const created = parseLocalDate(createdAt);
  if (!created) return false;
  let days: number | null = null;
  if (raw === "tomorrow") days = 1;
  else if (raw === "in a week" || raw === "in one week") days = 7;
  else {
    const match = /^in\s+(\d{1,3})\s+days?$/.exec(raw);
    if (match) days = Number(match[1]);
  }
  if (days === null) return false;
  const due = localDayStartMs(dateAfterDays(days, created));
  return due !== null && due <= localDayStartMs(now)!;
}

function reviewed(entry: Entry): boolean {
  return entry.longitudinalReview?.assumptionVerdict != null;
}

function isQuick(entry: Entry): boolean {
  return entry.mode === "quick";
}

/** Confidence accuracy for one reviewed entry: did the stated confidence match the verdict? */
function confidenceAccuracyForEntry(entry: Entry): number | null {
  const confidence = entry.summary?.overallConfidence;
  const verdict = entry.longitudinalReview?.assumptionVerdict;
  if (typeof confidence !== "number" || verdict === null || verdict === undefined) return null;
  if (verdict === "supported") return confidence;
  if (verdict === "unsupported") return 1 - confidence;
  return null; // partial / unclear are not calibration evidence
}

function emptyBin(weekIndex: number, binDays: number, originIso: string): WeekBinMetrics {
  const start = new Date(Date.parse(originIso) + weekIndex * binDays * 86_400_000);
  const end = new Date(Date.parse(start.toISOString()) + binDays * 86_400_000);
  const label =
    binDays === 7
      ? `Week ${weekIndex + 1}`
      : `Weeks ${weekIndex * (binDays / 7) + 1}–${(weekIndex + 1) * (binDays / 7)}`;
  return {
    label,
    binStart: start.toISOString(),
    binEnd: end.toISOString(),
    weekIndex,
    reflectionsStarted: 0,
    reflectionsCompleted: 0,
    followUpsDue: 0,
    followUpsCompleted: 0,
    actionsIntended: 0,
    actionsTaken: 0,
    reviewedWithVerdict: 0,
    predictionsSupported: 0,
    predictionsContradicted: 0,
    predictionsPartialOrUnclear: 0,
    unsupportedShare: null,
    correctionsMade: 0,
    correctionsResurfacingIncorrectly: 0,
    meanTimePerReflectionMs: null,
    timeSamples: 0,
    quickStarted: 0,
    quickCompleted: 0,
    fullStarted: 0,
    fullCompleted: 0,
    confidenceAccuracy: null,
    confidencePairs: 0,
  };
}

/**
 * Full metric set for one user, binned from their first reflection. Bins with
 * no activity still appear (as zeros/nulls) so weekly series stay aligned
 * across users in a cohort.
 */
export function studyReportForUser(
  userId: string,
  entries: Entry[],
  corrections: Correction[] = [],
  opts: StudyOptions = {},
): UserStudyReport | null {
  if (entries.length === 0) return null;
  const binDays = opts.binDays ?? 14;
  const now = opts.now ?? new Date();

  const sorted = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const origin = sorted[0]!.createdAt;
  // Study activity continues after the reflection is created: reviews,
  // prediction resolutions and corrections must extend the timeline too.
  // Otherwise late activity is clamped into an earlier bin and lastActivityAt
  // falsely reports the last journal-start date.
  const activityTimes = [
    ...sorted.map((e) => e.createdAt),
    ...sorted.flatMap((e) => e.longitudinalReview?.reviewedAt ? [e.longitudinalReview.reviewedAt] : []),
    ...sorted.flatMap((e) => e.prediction?.resolvedAt ? [e.prediction.resolvedAt] : []),
    ...corrections.map((correction) => correction.rejectedAt),
  ].filter((iso) => Number.isFinite(Date.parse(iso)));
  const lastActivity = activityTimes.reduce(
    (latest, iso) => Date.parse(iso) > Date.parse(latest) ? iso : latest,
    origin,
  );
  const maxDay = Math.max(...activityTimes.map((iso) => dayDiff(origin, iso)), 0);
  const binCount = Math.floor(maxDay / binDays) + 1;
  const bins: WeekBinMetrics[] = Array.from({ length: binCount }, (_, i) => emptyBin(i, binDays, origin));

  const binOf = (iso: string): WeekBinMetrics => {
    const index = Math.min(bins.length - 1, Math.max(0, Math.floor(dayDiff(origin, iso) / binDays)));
    return bins[index]!;
  };

  // Reviewed assumptions indexed for the incorrect-resurfacing heuristic.
  interface ReviewedAssumption {
    assumptionTokens: Set<string>;
    verdict: AssumptionVerdict;
    reviewedAt: string;
  }
  const reviewedAssumptions: ReviewedAssumption[] = [];

  for (const entry of sorted) {
    const createdBin = binOf(entry.createdAt);
    createdBin.reflectionsStarted += 1;
    if (entry.status === "complete") createdBin.reflectionsCompleted += 1;
    if (isQuick(entry)) createdBin.quickStarted += 1;
    else createdBin.fullStarted += 1;
    if (entry.status === "complete") {
      if (isQuick(entry)) createdBin.quickCompleted += 1;
      else createdBin.fullCompleted += 1;
    }
    if (typeof entry.durationMs === "number" && entry.durationMs >= 0) {
      const total = (createdBin.meanTimePerReflectionMs ?? 0) * createdBin.timeSamples + entry.durationMs;
      createdBin.timeSamples += 1;
      createdBin.meanTimePerReflectionMs = Math.round(total / createdBin.timeSamples);
    }

    const trace = entry.summary?.trace;
    const review = entry.longitudinalReview;

    if (trace?.followUpAt && followUpDue(trace.followUpAt, entry.createdAt, now)) {
      createdBin.followUpsDue += 1;
      if (review?.reviewedAt || review?.actualOutcome) createdBin.followUpsCompleted += 1;
    }
    if (trace?.intendedAction && trace.intendedAction.trim()) {
      createdBin.actionsIntended += 1;
      if (review?.actualActionTaken && review.actualActionTaken.trim()) createdBin.actionsTaken += 1;
    }

    if (reviewed(entry)) {
      const reviewedAt = review!.reviewedAt ?? entry.createdAt;
      const verdictBin = binOf(reviewedAt);
      verdictBin.reviewedWithVerdict += 1;
      const verdict = review!.assumptionVerdict!;
      if (verdict === "supported") verdictBin.predictionsSupported += 1;
      else if (verdict === "unsupported") verdictBin.predictionsContradicted += 1;
      else verdictBin.predictionsPartialOrUnclear += 1;

      for (const assumption of trace?.assumptions ?? []) {
        reviewedAssumptions.push({
          assumptionTokens: contentTokens(`${assumption} ${trace?.predictedOutcome ?? ""}`),
          verdict,
          reviewedAt,
        });
      }

      const accuracy = confidenceAccuracyForEntry(entry);
      if (accuracy !== null) {
        const total = (verdictBin.confidenceAccuracy ?? 0) * verdictBin.confidencePairs + accuracy;
        verdictBin.confidencePairs += 1;
        verdictBin.confidenceAccuracy = Number((total / verdictBin.confidencePairs).toFixed(4));
      }
    }
  }

  for (const bin of bins) {
    bin.unsupportedShare =
      bin.reviewedWithVerdict === 0 ? null : Number((bin.predictionsContradicted / bin.reviewedWithVerdict).toFixed(4));
  }

  for (const correction of corrections) {
    const bin = binOf(correction.rejectedAt);
    bin.correctionsMade += 1;
    if (!correction.rejectedInterpretation) continue;
    const rejectedTokens = contentTokens(correction.rejectedInterpretation);
    const wronglyHeldUp = reviewedAssumptions.some(
      (reviewed) =>
        reviewed.reviewedAt > correction.rejectedAt &&
        reviewed.verdict === "supported" &&
        overlapRatio(rejectedTokens, reviewed.assumptionTokens) >= 0.5,
    );
    if (wronglyHeldUp) bin.correctionsResurfacingIncorrectly += 1;
  }

  const totals = {
    reflections: sorted.length,
    completed: sorted.filter((e) => e.status === "complete").length,
    reviewedWithVerdict: bins.reduce((sum, b) => sum + b.reviewedWithVerdict, 0),
    unsupportedShare: null as number | null,
    followUpCompletionRate: null as number | null,
    actionFollowThroughRate: null as number | null,
  };
  const contradicted = bins.reduce((sum, b) => sum + b.predictionsContradicted, 0);
  totals.unsupportedShare =
    totals.reviewedWithVerdict === 0 ? null : Number((contradicted / totals.reviewedWithVerdict).toFixed(4));
  const due = bins.reduce((sum, b) => sum + b.followUpsDue, 0);
  const doneFollowUps = bins.reduce((sum, b) => sum + b.followUpsCompleted, 0);
  totals.followUpCompletionRate = due === 0 ? null : Number((doneFollowUps / due).toFixed(4));
  const intended = bins.reduce((sum, b) => sum + b.actionsIntended, 0);
  const taken = bins.reduce((sum, b) => sum + b.actionsTaken, 0);
  totals.actionFollowThroughRate = intended === 0 ? null : Number((taken / intended).toFixed(4));

  return {
    userId,
    firstEntryAt: origin,
    lastActivityAt: lastActivity,
    bins,
    totals,
  };
}

function pooledShare(numeratorOf: (bin: WeekBinMetrics) => number, denominatorOf: (bin: WeekBinMetrics) => number, reports: UserStudyReport[], weekIndex: number): { value: number | null; users: number } {
  let num = 0;
  let den = 0;
  let users = 0;
  for (const report of reports) {
    const bin = report.bins.find((b) => b.weekIndex === weekIndex);
    if (!bin) continue;
    const d = denominatorOf(bin);
    if (d <= 0) continue;
    num += numeratorOf(bin);
    den += d;
    users += 1;
  }
  return { value: den === 0 ? null : Number((num / den).toFixed(4)), users };
}

/** Aggregate individual reports into cohort-level weekly trends. */
export function aggregateCohort(reports: UserStudyReport[]): CohortStudyReport | null {
  if (reports.length === 0) return null;
  const maxWeekIndex = Math.max(...reports.map((r) => r.bins.length - 1));
  const weeks: CohortWeek[] = [];
  for (let w = 0; w <= maxWeekIndex; w += 1) {
    const unsupported = pooledShare((b) => b.predictionsContradicted, (b) => b.reviewedWithVerdict, reports, w);
    const followUp = pooledShare((b) => b.followUpsCompleted, (b) => b.followUpsDue, reports, w);
    const confidences = reports
      .map((r) => r.bins.find((b) => b.weekIndex === w)?.confidenceAccuracy)
      .filter((v): v is number => typeof v === "number");
    weeks.push({
      weekIndex: w,
      label: reports[0]!.bins[w]?.label ?? `Weeks ${w}`,
      usersContributing: unsupported.users,
      pooledUnsupportedShare: unsupported.value,
      meanConfidenceAccuracy:
        confidences.length === 0 ? null : Number((confidences.reduce((a, b) => a + b, 0) / confidences.length).toFixed(4)),
      pooledFollowUpCompletionRate: followUp.value,
    });
  }

  // Early vs late halves of each user's OWN timeline, pooled. Comparing a user
  // to their own baseline controls for who they were when they arrived.
  const halves = reports.map((report) => {
    const rated = report.bins.filter((b) => b.reviewedWithVerdict > 0);
    if (rated.length < 2) return null;
    const mid = Math.ceil(rated.length / 2);
    const early = rated.slice(0, mid);
    const late = rated.slice(mid);
    const share = (bins: typeof rated) => {
      const reviewed = bins.reduce((sum, b) => sum + b.reviewedWithVerdict, 0);
      const contradicted = bins.reduce((sum, b) => sum + b.predictionsContradicted, 0);
      return reviewed === 0 ? null : contradicted / reviewed;
    };
    const accuracy = (bins: typeof rated) => {
      const pairs = bins.filter((b) => b.confidenceAccuracy !== null);
      if (pairs.length === 0) return null;
      return pairs.reduce((sum, b) => sum + (b.confidenceAccuracy as number), 0) / pairs.length;
    };
    return { earlyShare: share(early), lateShare: share(late), earlyAcc: accuracy(early), lateAcc: accuracy(late) };
  }).filter((h): h is NonNullable<typeof h> => h !== null);

  const meanOf = (values: number[]) => (values.length === 0 ? null : Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(4)));
  const earlyShares = halves.map((h) => h.earlyShare).filter((v): v is number => v !== null);
  const lateShares = halves.map((h) => h.lateShare).filter((v): v is number => v !== null);
  const earlyAcc = halves.map((h) => h.earlyAcc).filter((v): v is number => v !== null);
  const lateAcc = halves.map((h) => h.lateAcc).filter((v): v is number => v !== null);

  const unsupportedShareEarly = meanOf(earlyShares);
  const unsupportedShareLate = meanOf(lateShares);
  const change =
    unsupportedShareEarly !== null && unsupportedShareLate !== null
      ? Number(((unsupportedShareLate - unsupportedShareEarly) * 100).toFixed(1))
      : null;

  return {
    users: reports.length,
    binDays: reports[0]!.bins.length > 1 ? Math.round((Date.parse(reports[0]!.bins[1]!.binStart) - Date.parse(reports[0]!.bins[0]!.binStart)) / 86_400_000) : 14,
    maxWeekIndex,
    weeks,
    headline: {
      unsupportedShareEarly,
      unsupportedShareLate,
      absoluteChangeInPoints: change,
      confidenceAccuracyEarly: meanOf(earlyAcc),
      confidenceAccuracyLate: meanOf(lateAcc),
      note:
        change === null
          ? "Not enough reviewed entries yet to compare early vs late behaviour."
          : change < -1
            ? `Unsupported assumptions fell ${Math.abs(change)} percentage points from each user's early to late period.`
            : change > 1
              ? `Unsupported assumptions rose ${change} percentage points — calibration is getting worse, not better.`
              : "No meaningful change in unsupported-assumption share between early and late periods.",
    },
    perUser: reports,
  };
}

/** Convenience wrapper: one call from raw persisted state. */
export function runLongitudinalStudy(
  users: { userId: string; entries: Entry[]; corrections?: Correction[] }[],
  opts: StudyOptions = {},
): CohortStudyReport | null {
  const reports = users
    .map((u) => studyReportForUser(u.userId, u.entries, u.corrections ?? [], opts))
    .filter((r): r is UserStudyReport => r !== null);
  return aggregateCohort(reports);
}

/** One CSV cell — quoted only when the text would otherwise break the row. */
function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Researcher-facing CSV: one row per user-bin with the core denominators. */
export function cohortToCsv(report: CohortStudyReport): string {
  const header = [
    "user_id", "week_index", "label", "reflections_started", "reflections_completed",
    "follow_ups_due", "follow_ups_completed", "actions_intended", "actions_taken",
    "reviewed_with_verdict", "predictions_supported", "predictions_contradicted",
    "unsupported_share", "corrections_made", "corrections_resurfacing_incorrectly",
    "mean_time_per_reflection_ms", "confidence_accuracy",
  ].join(",");
  const rows = report.perUser.flatMap((user) =>
    user.bins.map((bin) =>
      [
        csvCell(user.userId), bin.weekIndex, csvCell(bin.label), bin.reflectionsStarted, bin.reflectionsCompleted,
        bin.followUpsDue, bin.followUpsCompleted, bin.actionsIntended, bin.actionsTaken,
        bin.reviewedWithVerdict, bin.predictionsSupported, bin.predictionsContradicted,
        bin.unsupportedShare ?? "", bin.correctionsMade, bin.correctionsResurfacingIncorrectly,
        bin.meanTimePerReflectionMs ?? "", bin.confidenceAccuracy ?? "",
      ].join(","),
    ),
  );
  return [header, ...rows].join("\n");
}
