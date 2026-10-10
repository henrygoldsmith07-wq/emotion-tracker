"use client";

import type { Entry, PredictionOutcome } from "@/lib/types";
import { isDue } from "@/components/summaryUi";

// historyFilters.ts — lightweight retrieval filters for History.
//
// Pure functions over the entry list: filters never touch stored rows, only
// produce the subset to render. Local-first and privacy-preserving — nothing
// here reads or writes anywhere but the array it is handed.

export type FollowUpFilter = "any" | "due" | "scheduled" | "none";

export interface HistoryFilterState {
  mode: "any" | "quick" | "full";
  reviewed: "any" | "reviewed" | "not-reviewed";
  /** How the prediction (if any) resolved. "waiting" = locked, no outcome yet. */
  outcome: "any" | PredictionOutcome | "waiting" | "no-prediction";
  followUp: FollowUpFilter;
  from: string;
  to: string;
  emotion: string;
}

export const DEFAULT_HISTORY_FILTERS: HistoryFilterState = {
  mode: "any",
  reviewed: "any",
  outcome: "any",
  followUp: "any",
  from: "",
  to: "",
  emotion: "",
};

export function filtersActive(f: HistoryFilterState): boolean {
  return (
    f.mode !== "any" ||
    f.reviewed !== "any" ||
    f.outcome !== "any" ||
    f.followUp !== "any" ||
    Boolean(f.from) ||
    Boolean(f.to) ||
    Boolean(f.emotion.trim())
  );
}

function dayStart(iso: string): number {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return NaN;
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function filterHistory(
  entries: readonly Entry[],
  f: HistoryFilterState,
  opts: { dueEntryIds?: ReadonlySet<string> } = {},
): Entry[] {
  const from = f.from ? dayStart(`${f.from}T00:00:00`) : null;
  const to = f.to ? dayStart(`${f.to}T00:00:00`) : null;
  const emotion = f.emotion.trim().toLowerCase();

  return entries.filter((entry) => {
    if (f.mode !== "any" && (entry.mode ?? "full") !== f.mode) return false;

    const reviewed = Boolean(entry.longitudinalReview?.assumptionVerdict);
    if (f.reviewed === "reviewed" && !reviewed) return false;
    if (f.reviewed === "not-reviewed" && reviewed) return false;

    if (f.outcome !== "any") {
      const prediction = entry.prediction ?? null;
      if (f.outcome === "no-prediction") {
        if (prediction) return false;
      } else if (f.outcome === "waiting") {
        if (!prediction || prediction.withdrawnAt || prediction.outcome) return false;
      } else {
        if (!prediction || prediction.outcome !== f.outcome) return false;
      }
    }

    if (f.followUp !== "any") {
      const followUpAt = entry.summary?.trace.followUpAt ?? null;
      // "Due" must mean the same thing here as it does on the nav badge, on
      // Home and in the Check tab. Those read the canonical queue, which covers
      // three kinds — a dated follow-up, a prediction window that closed with no
      // outcome, and a falsifier never checked. A date-only test saw just the
      // first, so History hid entries the rest of the app insisted were due.
      if (f.followUp === "due") {
        const due = opts.dueEntryIds
          ? opts.dueEntryIds.has(entry.id)
          : isDue(followUpAt) && !entry.longitudinalReview?.assumptionVerdict;
        if (!due) return false;
      }
      if (f.followUp === "scheduled" && (!followUpAt || isDue(followUpAt))) return false;
      if (f.followUp === "none" && followUpAt) return false;
    }

    if (from !== null || to !== null) {
      const created = dayStart(entry.createdAt);
      if (Number.isFinite(created)) {
        if (from !== null && created < from) return false;
        if (to !== null && created > to) return false;
      }
    }

    if (emotion) {
      const label = entry.summary?.coreEmotion.trim().toLowerCase() ?? "";
      if (!label.includes(emotion)) return false;
    }

    return true;
  });
}

/** Distinct emotion labels present in the list, for the filter datalist. */
export function emotionOptions(entries: readonly Entry[]): string[] {
  const seen = new Map<string, string>();
  for (const entry of entries) {
    const label = entry.summary?.coreEmotion.trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (!seen.has(key)) seen.set(key, label);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}
