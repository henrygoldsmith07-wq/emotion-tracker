"use client";

import type { OpenRealityCheck } from "@/lib/realityChecks";
import { REALITY_CHECK_LABEL, type RealityCheck } from "@/lib/realityChecks";

// RealityCheckCard — one question reality can answer.
//
// Shared by Home (the three most pressing) and the Check tab (all of them).
// It was previously inline in HomeView, which meant the Check tab could only
// ever be a copy of Home: same component, same props, same three items.

/** Overdue label for a reality check that may be due today or in the future.
 *  Every kind reads `check.daysOpen` — computed once by the queue through
 *  localDaysBetween (whole local days, DST-safe) — so the card cannot disagree
 *  with the nav badge, the Check tab or the queue's own reason line about how
 *  overdue something is. The old follow-up path re-derived the count from the
 *  raw `dueAt` with `new Date()`, which parses a date-only string as UTC
 *  midnight and east of UTC showed a day-old check-in as "Due today".
 *  Follow-ups with no date were never scheduled, so they say so. */
function realityDueLabel(check: RealityCheck): string {
  if (check.kind === "follow_up" && !check.dueAt) return "Scheduled";
  if (check.daysOpen <= 0) return "Due today";
  return check.daysOpen === 1 ? "1 day overdue" : `${check.daysOpen} days overdue`;
}

export function RealityCheckCard({ item, onRealityCheck, entryTitle }: {
  item: OpenRealityCheck;
  onRealityCheck: (id: string) => void;
  entryTitle?: string;
}) {
  const { entry, check } = item;

  return (
    <li className="rounded-2xl border-2 border-amber-500/40 bg-amber-500/5 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[11px] font-medium uppercase tracking-wide text-amber-700">
          {REALITY_CHECK_LABEL[check.kind]} · {realityDueLabel(check)}
        </p>
        {check.blocksCalibration && (
          <span className="text-[10px] uppercase tracking-wide text-amber-700">affects your calibration</span>
        )}
      </div>
      <p className="mt-1.5 text-sm font-medium leading-relaxed">{check.question}</p>
      <p className="mt-1 text-sm italic leading-relaxed text-foreground/80">“{check.committed}”</p>
      <p className="mt-1 text-[11px] leading-relaxed text-muted">{check.reason}</p>
      {entryTitle && <p className="mt-1 text-[11px] text-muted">From: {entryTitle}</p>}
      <button
        type="button"
        onClick={() => onRealityCheck(entry.id)}
        className="mt-3 w-full rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 sm:w-auto"
      >
        {check.kind === "falsifier" ? "Check this →" : "Check what happened →"}
      </button>
    </li>
  );
}