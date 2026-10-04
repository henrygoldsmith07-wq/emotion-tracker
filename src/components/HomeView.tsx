"use client";

import { useEffect, useState } from "react";
import type { Entry } from "@/lib/types";
import { resurfacingQueue } from "@/lib/longitudinal";
import { openRealityChecks, REALITY_CHECK_LABEL, type RealityCheck } from "@/lib/realityChecks";
import {
  HANDWRITTEN_THRESHOLD,
  handwrittenCount,
} from "@/lib/reflectJob";

// HomeView — the daily loop's front door.
//
// When Reality Checks are due they ARE the home screen: a strong
// "N things to check" block with one action per card. Once they are done,
// Home returns to the calm reflection-first state. Nothing else competes
// with the core loop — no analytics, no banners.
//
// The due queue comes from lib/realityChecks.ts rather than a plain date scan,
// because a date is not a question. It also surfaces the two items a date-only
// queue misses entirely: a prediction whose window closed with no outcome (a
// hole in the calibration denominator), and a falsifier that was written but
// never checked — the most precise question Reflect ever produces.

function daysAgoLabel(iso: string | null, nowMs: number | null): string {
  if (!iso) return "Scheduled";
  if (nowMs == null) return "";
  const days = Math.floor((nowMs - new Date(iso).getTime()) / 86400000);
  if (days <= 0) return "Today";
  if (days === 1) return "1 day overdue";
  return `${days} days overdue`;
}

/** Overdue label for a reality check that may be due today or in the future. */
function realityDueLabel(check: RealityCheck, nowMs: number | null): string {
  if (check.kind === "follow_up") return daysAgoLabel(check.dueAt, nowMs);
  if (check.daysOpen <= 0) return "Due today";
  return check.daysOpen === 1 ? "1 day overdue" : `${check.daysOpen} days overdue`;
}

export default function HomeView({ entries, onNew, onSelect, onRealityCheck }: {
  entries: Entry[];
  onNew: (mode: "quick" | "full") => void;
  onSelect: (id: string) => void;
  onRealityCheck: (id: string) => void;
}) {
  const [nowMs, setNowMs] = useState<number | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setNowMs(Date.now()), 0);
    return () => window.clearTimeout(timer);
  }, []);

  // Due queue = things reality can answer NOW. This is the whole point of the
  // product, so it outranks everything else on this screen. Reads the same
  // canonical queue as the nav badge and the Check tab gate, so this screen can
  // never render a question the rest of the app considers due (or vice versa).
  const allDue = openRealityChecks(entries);
  const due = allDue.slice(0, 3);
  const dueCount = allDue.length;
  // Beyond the dated queue: reflections still sitting open with no check-in
  // (or an "unclear" verdict) — surfaced only when nothing dated is due.
  const openLoose = resurfacingQueue(entries)
    .filter(({ entry }) => !due.some((d) => d.entry.id === entry.id))
    .slice(0, 3);

  const inProgress = entries
    .filter((entry) => entry.status === "in_progress")
    .slice()
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 2);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-8 p-6 animate-fade-in sm:p-8">
      {/* Priority 1 — Reality Checks due. This is the highest-value thing a
          user can do, so it IS the home screen when any are waiting. */}
      {due.length > 0 && (
        <section aria-labelledby="home-due" data-testid="due-queue">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-amber-700">Reality check</p>
          <h1 id="home-due" className="mt-1 text-2xl font-semibold tracking-tight">
            {dueCount === 1 ? "1 thing to check" : `${dueCount} things to check`}
          </h1>
          {dueCount > due.length && (
            <p className="mt-1 text-xs text-muted">
              Showing the {due.length} most pressing — {dueCount - due.length} more{" "}
              {dueCount - due.length === 1 ? "is" : "are"} waiting in History.
            </p>
          )}
          <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted">
            These came due. Comparing what you assumed with what actually happened is where
            the learning happens — usually under a minute each.
          </p>
          <ul className="mt-4 flex flex-col gap-3">
            {due.map(({ entry, check }) => (
              <li key={check.id} className="rounded-2xl border-2 border-amber-500/40 bg-amber-500/5 p-4">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-amber-700">
                    {REALITY_CHECK_LABEL[check.kind]} · {realityDueLabel(check, nowMs)}
                  </p>
                  {check.blocksCalibration && (
                    <span className="text-[10px] uppercase tracking-wide text-amber-700">affects your calibration</span>
                  )}
                </div>
                <p className="mt-1.5 text-sm font-medium leading-relaxed">{check.question}</p>
                <p className="mt-1 text-sm italic leading-relaxed text-foreground/80">“{check.committed}”</p>
                <p className="mt-1 text-[11px] leading-relaxed text-muted">{check.reason}</p>
                <button
                  type="button"
                  onClick={() => onRealityCheck(entry.id)}
                  className="mt-3 w-full rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 sm:w-auto"
                >
                  {check.kind === "falsifier" ? "Check this →" : "Check what happened →"}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Priority 2 — unfinished reflections. */}
      {inProgress.length > 0 && (
        <section aria-labelledby="home-continue" data-testid="continue-reflection">
          <h2 id="home-continue" className="text-xs font-semibold uppercase tracking-[0.18em] text-muted">
            Continue where you left off
          </h2>
          <ul className="mt-3 flex flex-col gap-2">
            {inProgress.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card p-4">
                <button type="button" onClick={() => onSelect(entry.id)} className="min-w-0 flex-1 text-left">
                  <p className="truncate text-sm font-medium">{entry.title}</p>
                  <p className="mt-1 text-xs text-muted">
                    {entry.mode === "quick" ? "Quick" : "Full"} reflection · unfinished, saved locally
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => onSelect(entry.id)}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-card-hover"
                >
                  Continue →
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Priority 3 (and 4) — start a reflection. Quick is the default path. */}
      <section aria-labelledby="home-start">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Reflect</p>
        <h1 id="home-start" className="mt-1 text-2xl font-semibold tracking-tight">What happened?</h1>
        <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">
          Separate what happened from the story your mind added, make a prediction,
          then come back and check reality.
        </p>
        {handwrittenCount(entries) < HANDWRITTEN_THRESHOLD && (
          <p className="mt-2 max-w-md rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-700">
            Try the first one by hand ({handwrittenCount(entries)}/{HANDWRITTEN_THRESHOLD} done) — it takes a minute and shows you the loop. Guided AI is available after, and optional. Start below.
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onNew("quick")}
            className="rounded-xl bg-accent px-5 py-3 text-sm font-medium text-white shadow-sm hover:bg-accent-hover"
          >
            Quick reflection · about a minute
          </button>
          <button
            type="button"
            onClick={() => onNew("full")}
            className="rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium hover:bg-card-hover"
          >
            Full reflection →
          </button>
        </div>
      </section>

      {/* Priority 5 — a single small evidence-backed reminder, never a
          dashboard. Open questions surface only when nothing is due. */}
      {openLoose.length > 0 && due.length === 0 && (
        <section aria-labelledby="home-open" data-testid="open-checks">
          <h2 id="home-open" className="text-xs font-semibold uppercase tracking-[0.18em] text-muted">
            Still open
          </h2>
          <ul className="mt-3 flex flex-col gap-2">
            {openLoose.map(({ entry, reason }) => (
              <li key={entry.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card p-4">
                <button type="button" onClick={() => onRealityCheck(entry.id)} className="min-w-0 flex-1 text-left">
                  <p className="truncate text-sm font-medium">{entry.summary?.trace.assumptions[0] ?? entry.title}</p>
                  <p className="mt-1 text-xs text-muted">{reason}</p>
                </button>
                <button
                  type="button"
                  onClick={() => onRealityCheck(entry.id)}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-card-hover"
                >
                  Check what happened →
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-center text-[11px] leading-relaxed text-muted sm:text-left">
        predict → test → learn · journal stored privately in this browser · follow-up reminders are the only notification.
      </p>
    </div>
  );
}
