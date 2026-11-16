// realityChecks.ts — resurface the RIGHT question at the right moment.
//
// WHY THIS EXISTS
// Reflect's loop closes on a reality check, but the app only knew one way to
// ask for one: `trace.followUpAt`. That is a DATE, not a QUESTION. So the home
// screen surfaced "5 days ago · <first assumption>" and asked the user to go
// and remember what happened. Three kinds of open question were invisible:
//
//   1. MATURED PREDICTION, NO OUTCOME — the forecast window closed days ago and
//      nobody recorded what happened. This is not merely a to-do item: it is a
//      silent hole in the calibration denominator. Until it is answered, the
//      Brier score quietly rests on a self-selected subset.
//   2. A FALSIFIER NEVER CHECKED — Reflect wrote "if they bring up my deadline
//      unprompted, 'they see me as replaceable' weakens". That is a specific,
//      answerable observable. It was rendered inside a collapsed panel at
//      reflection time and never resurfaced. The most precise question in the
//      entire product was being thrown away.
//   3. NO FOLLOW-UP DATE AT ALL — a completed reflection with no date set was
//      counted as open but had no trigger and no question.
//
// This module answers all three with ONE ranked queue, and — critically —
// carries the SPECIFIC question to ask. "What actually happened?" is the
// weakest possible prompt. "Did they bring up the deadline unprompted?" is
// checkable, and answering it is the whole point.
//
// RANKING (deliberate):
//   prediction_window > falsifier > follow_up
// A matured-unresolved forecast outranks everything: it is the only item that
// is simultaneously an unanswered question AND a hole in the measurement. A
// falsifier outranks a generic follow-up because it is answerable from one
// observable. Within a kind, longer overdue first.

import type { Entry } from "./types";
import { normalizePredictionRecord } from "./predictionScoring";
import { localDaysBetween } from "./localDate";

export type RealityCheckKind = "prediction_window" | "falsifier" | "follow_up";

export const REALITY_CHECK_LABEL: Record<RealityCheckKind, string> = {
  prediction_window: "Prediction came due",
  falsifier: "Check this falsifier",
  follow_up: "Follow-up due",
};

/** Higher sorts first. Exported so tests can assert the intent, not the sort. */
export const REALITY_CHECK_PRIORITY: Record<RealityCheckKind, number> = {
  prediction_window: 100,
  falsifier: 50,
  follow_up: 10,
};

export interface RealityCheck {
  /** Stable per item: `${kind}:${entryId}` (plus a discriminator when needed). */
  id: string;
  entryId: string;
  kind: RealityCheckKind;
  /** THE question to put in front of the user. Specific, answerable, plain. */
  question: string;
  /** What was originally committed, for context above the question. */
  committed: string;
  /** ISO date the check became answerable; null when it never got a date. */
  dueAt: string | null;
  /** Days since it became answerable. 0 when unknown. */
  daysOpen: number;
  /** Why this is on the list right now. */
  reason: string;
  priority: number;
  /** For falsifier checks — the exact observable to look for. */
  falsifier?: string;
  /** For prediction windows — what the user said would count as it happening. */
  targetOutcome?: string | null;
  /** For prediction windows — the user's own edge-case rule, if they set one. */
  resolutionRule?: string | null;
  /** Whether this item also blocks a calibration score. */
  blocksCalibration: boolean;
}

function daysSince(iso: string | null, now: Date): number | null {
  // A stored check-in date is a LOCAL calendar day ("2026-03-05"), so it is
  // read as one. `new Date` parses a date-only string as UTC midnight, which
  // put every user west of UTC a day ahead of the date they actually picked:
  // the check fired early, and on the real day it said "set 1 day ago".
  //
  // `localDaysBetween` counts whole local days and rounds rather than floors,
  // so a daylight-saving boundary cannot understate a 7-day gap as 6.
  // The sign is (now − the stored date): positive once the day has passed.
  //
  // NOT clamped to zero: a future date must stay negative so callers can tell
  // "not due yet" (negative) from "due exactly today" (0) from "overdue" (>0).
  return localDaysBetween(iso, now);
}

function trimTo(s: string, n: number): string {
  const t = String(s ?? "").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** "Did X happen?" — phrased so the answer is yes/no, not a free essay. */
function asQuestion(statement: string): string {
  const s = trimTo(statement.replace(/[.!?]+$/, ""), 140);
  if (!s) return "What actually happened?";
  return /^(did|does|do|is|are|was|were|will|has|have|can|would)\b/i.test(s)
    ? `${s}?`
    : `Did ${s.charAt(0).toLowerCase()}${s.slice(1)}?`;
}

function hasReview(entry: Entry): boolean {
  return Boolean(entry.longitudinalReview?.assumptionVerdict);
}

/** A live, unresolved, matured forecast whose window has closed. */
function predictionWindowChecks(entries: Entry[], now: Date): RealityCheck[] {
  const out: RealityCheck[] = [];
  for (const entry of entries) {
    const record = normalizePredictionRecord(entry.prediction, entry.id, entry.createdAt);
    if (!record || record.withdrawnAt || record.outcome) continue;
    const rating = entry.longitudinalReview?.predictionRating;
    if (rating && rating !== "not_testable") continue;
    if (!record.windowEndsAt) continue;
    const daysOpen = daysSince(record.windowEndsAt, now);
    if (daysOpen === null || daysOpen < 0) continue; // window has not closed yet

    const target = record.targetOutcome?.trim() || record.statement;
    const question = record.confidence != null
      ? `You said ${Math.round(record.confidence * 100)}%. Did ${trimTo(target, 120)}?`
      : asQuestion(target);

    out.push({
      id: `prediction_window:${entry.id}`,
      entryId: entry.id,
      kind: "prediction_window",
      question,
      committed: trimTo(record.statement, 160),
      dueAt: record.windowEndsAt,
      daysOpen,
      reason: `The window closed ${daysOpen === 0 ? "today" : `${daysOpen} day${daysOpen === 1 ? "" : "s"} ago`} with no outcome recorded — until this is answered it is missing from your calibration.`,
      priority: REALITY_CHECK_PRIORITY.prediction_window,
      targetOutcome: record.targetOutcome,
      resolutionRule: record.resolutionRule,
      blocksCalibration: true,
    });
  }
  return out;
}

/**
 * Falsifiers whose follow-up date has arrived on a reflection that has not
 * been reviewed. The falsifier IS the question — no rephrasing needed.
 */
function falsifierChecks(entries: Entry[], now: Date): RealityCheck[] {
  const out: RealityCheck[] = [];
  for (const entry of entries) {
    if (!entry.summary) continue;
    const review = entry.longitudinalReview;
    const checks = entry.summary.trace.assumptionChecks ?? [];
    if (checks.length === 0) continue;
    const due = entry.summary.trace.followUpAt ?? null;
    const daysOpen = daysSince(due, now);
    // With no follow-up date the trigger never fires; fall back to the entry's
    // own age so an undated reflection still eventually asks its question.
    // Carry that age into `daysOpen` too: otherwise every undated falsifier
    // reports "Due today" and ties in ranking, so a month-old question never
    // outranks one written last week.
    let age: number | null = null;
    if (due) {
      if (daysOpen === null || daysOpen < 0) continue;
    } else {
      if (!entry.status) continue;
      age = daysSince(entry.createdAt, now);
      if (age === null || age < 7) continue; // give it a week before asking
    }
    const open = daysOpen ?? Math.max(0, age ?? 0);
    for (let i = 0; i < checks.length; i++) {
      const check = checks[i];
      if (!check?.falsifier || !check.falsifier.trim()) continue;
      // Per-falsifier, not per-entry. `assumptionVerdict` is one answer for the
      // whole reflection, so treating it as covering every falsifier silently
      // retired the ones nobody checked. Where per-check verdicts exist they
      // decide; a legacy review with none still silences the reflection, since
      // there is no way to know which of its questions was actually answered.
      if (review?.checkVerdicts && Object.keys(review.checkVerdicts).length > 0) {
        if (review.checkVerdicts[String(i)]) continue;
      } else if (hasReview(entry)) {
        continue;
      }
      out.push({
        id: `falsifier:${entry.id}:${i}`,
        entryId: entry.id,
        kind: "falsifier",
        question: `Did ${trimTo(check.falsifier.replace(/[.]+$/, ""), 140)}?`,
        committed: trimTo(check.assumption, 160),
        dueAt: due,
        daysOpen: open,
        reason: `Written as a way to disprove “${trimTo(check.assumption, 60)}” — it has never been checked.`,
        priority: REALITY_CHECK_PRIORITY.falsifier,
        falsifier: check.falsifier,
        blocksCalibration: false,
      });
    }
  }
  return out;
}

/** The original mechanism: a dated follow-up on an unreviewed reflection. */
function followUpChecks(entries: Entry[], now: Date): RealityCheck[] {
  const out: RealityCheck[] = [];
  for (const entry of entries) {
    if (!entry.summary || hasReview(entry)) continue;
    const due = entry.summary.trace.followUpAt;
    const daysOpen = daysSince(due, now);
    if (daysOpen === null || daysOpen < 0) continue;
    const first = entry.summary.trace.assumptions.find((a) => a.trim());
    out.push({
      id: `follow_up:${entry.id}`,
      entryId: entry.id,
      kind: "follow_up",
      question: first
        ? `Is “${trimTo(first, 90)}” still what happened?`
        : "What actually happened?",
      committed: trimTo(entry.title || entry.summary.trace.event, 160),
      dueAt: due,
      daysOpen,
      reason: `Follow-up was set for ${daysOpen === 0 ? "today" : `${daysOpen} day${daysOpen === 1 ? "" : "s"} ago`}.`,
      priority: REALITY_CHECK_PRIORITY.follow_up,
      blocksCalibration: false,
    });
  }
  return out;
}

/**
 * Every open reality check, ranked. The one function the home screen, the
 * history chips and the patterns panel should all call, so "what needs my
 * attention" stops being three different answers.
 */
export function realityCheckQueue(entries: Entry[], now = new Date(), topK = 8): RealityCheck[] {
  const all = [...predictionWindowChecks(entries, now), ...falsifierChecks(entries, now), ...followUpChecks(entries, now)];
  all.sort((a, b) => b.priority - a.priority || b.daysOpen - a.daysOpen || a.id.localeCompare(b.id));
  return topK > 0 ? all.slice(0, topK) : all;
}

/** Just the IDs of entries with at least one open check — for nav badges. */
export function entriesNeedingRealityCheck(entries: Entry[], now = new Date()): Set<string> {
  return new Set(realityCheckQueue(entries, now, 0).map((c) => c.entryId));
}

/** One row of the queue: a reflection and its single most important question. */
export interface OpenRealityCheck {
  entry: Entry;
  /** Highest-priority open question on this entry. */
  check: RealityCheck;
  /** Further open questions answered in the same review session. */
  alsoOpen: number;
}

/**
 * The canonical "what reality can answer right now" — one row per reflection,
 * in priority order. The nav badge, the Check tab gate, the home screen and
 * the Pulse snapshot all read this, so they cannot disagree about whether
 * something is due.
 *
 * The entry is the unit, not the question. A reflection with two unchecked
 * falsifiers is still one Review session, and the Check tab opens one review
 * screen per entry; counting questions instead would make the "N things to
 * check" header disagree with the cards actually rendered beneath it.
 */
export function openRealityChecks(entries: Entry[], now = new Date()): OpenRealityCheck[] {
  const byEntry = new Map<string, RealityCheck[]>();
  // realityCheckQueue already sorts by priority, then by how long it is open.
  for (const check of realityCheckQueue(entries, now, 0)) {
    const list = byEntry.get(check.entryId);
    if (list) list.push(check);
    else byEntry.set(check.entryId, [check]);
  }
  const out: OpenRealityCheck[] = [];
  for (const [entryId, checks] of byEntry) {
    const entry = entries.find((e) => e.id === entryId);
    if (!entry) continue;
    out.push({ entry, check: checks[0], alsoOpen: checks.length - 1 });
  }
  return out;
}

/** Counts by kind for a single honest sentence. */
export function realityCheckSummary(checks: RealityCheck[]): string | null {
  if (checks.length === 0) return null;
  const windows = checks.filter((c) => c.kind === "prediction_window").length;
  const falsifiers = checks.filter((c) => c.kind === "falsifier").length;
  const followUps = checks.filter((c) => c.kind === "follow_up").length;
  const parts: string[] = [];
  if (windows) parts.push(`${windows} prediction${windows === 1 ? "" : "s"} came due without an outcome`);
  if (falsifiers) parts.push(`${falsifiers} falsifier${falsifiers === 1 ? "" : "s"} never checked`);
  if (followUps) parts.push(`${followUps} follow-up${followUps === 1 ? "" : "s"} open`);
  return `${parts.join(" · ")}.`;
}