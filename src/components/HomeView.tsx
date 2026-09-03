"use client";

import { useEffect, useState } from "react";
import type { Entry } from "@/lib/types";
import { resurfacingQueue } from "@/lib/longitudinal";
import {
  FIRST_RUN_COPY,
  HANDWRITTEN_THRESHOLD,
  REFLECT_JOB_PIPELINE_LABEL,
  handwrittenCount,
} from "@/lib/reflectJob";

// HomeView — the opening screen leads with the loop: predict → test → learn.
// Start-reflection stays primary, but due follow-ups and this week's verdicts
// are first-class citizens instead of buried behind History/Patterns.

interface FollowUpRow {
  id: string;
  whenLabel: string;
  assumption: string;
}

function daysAgoLabel(iso: string | null, nowMs: number | null): string {
  if (!iso) return "Scheduled";
  if (nowMs == null) return "";
  const days = Math.floor((nowMs - new Date(iso).getTime()) / 86400000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${days} days ago`;
}

export default function HomeView({ entries, onNew, onSelect }: {
  entries: Entry[];
  onNew: (mode: "quick" | "full") => void;
  onSelect: (id: string) => void;
}) {
  const queue = resurfacingQueue(entries).slice(0, 3);
  // Capture "now" in an effect (purity-safe); labels fill in after mount.
  const [nowMs, setNowMs] = useState<number | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setNowMs(Date.now()), 0);
    return () => window.clearTimeout(timer);
  }, []);
  const followUps: FollowUpRow[] = queue.map(({ entry }) => ({
    id: entry.id,
    whenLabel: daysAgoLabel(entry.summary?.trace.followUpAt ?? null, nowMs),
    assumption: entry.summary?.trace.assumptions[0] ?? entry.title,
  }));

  // "This week" reuses the effect-captured clock snapshot (purity-safe).
  const weekAgo = nowMs == null ? Number.POSITIVE_INFINITY : nowMs - 7 * 86400000;
  const reviewedThisWeek = entries.filter((e) => {
    const t = e.longitudinalReview?.reviewedAt ? new Date(e.longitudinalReview.reviewedAt).getTime() : NaN;
    return Number.isFinite(t) && t >= weekAgo;
  });
  const verdictCount = (v: string) => reviewedThisWeek.filter((e) => e.longitudinalReview!.assumptionVerdict === v).length;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-8 p-6 animate-fade-in sm:p-8">
      {/* Start */}
      <section aria-labelledby="home-start">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Reflect</p>
        <h1 id="home-start" className="mt-1 text-2xl font-semibold tracking-tight">What happened?</h1>
        <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">Separate what happened from the story your mind added, make a prediction, then check reality.</p>
        <p className="mt-1 max-w-md text-xs text-muted">{REFLECT_JOB_PIPELINE_LABEL}</p>
        <p className="mt-1 max-w-md text-xs italic text-muted">{FIRST_RUN_COPY}</p>
        {handwrittenCount(entries) < HANDWRITTEN_THRESHOLD && (
          <p className="mt-2 max-w-md rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-700">
            Write {HANDWRITTEN_THRESHOLD} entries by hand first ({handwrittenCount(entries)}/{HANDWRITTEN_THRESHOLD} so far) — guided AI unlocks after that. Start below.
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => onNew("quick")} className="rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-medium hover:bg-card-hover">Quick reflection</button>
          <button type="button" onClick={() => onNew("full")} className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-accent-hover">Start full reflection →</button>
        </div>
      </section>

      {/* Needs follow-up */}
      {followUps.length > 0 && (
        <section aria-labelledby="home-followup" data-testid="needs-follow-up">
          <h2 id="home-followup" className="text-xs font-semibold uppercase tracking-[0.18em] text-muted">Needs follow-up</h2>
          <ul className="mt-3 flex flex-col gap-3">
            {followUps.map((row) => (
              <li key={row.id} className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4">
                <p className="text-[11px] font-medium uppercase tracking-wide text-amber-700">{row.whenLabel}</p>
                <p className="mt-1 line-clamp-2 text-sm italic leading-relaxed">&ldquo;{row.assumption}&rdquo;</p>
                <button type="button" onClick={() => onSelect(row.id)} className="mt-3 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700">
                  What actually happened? · Review outcome →
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* This week */}
      {reviewedThisWeek.length > 0 && (
        <section aria-labelledby="home-week" data-testid="this-week">
          <h2 id="home-week" className="text-xs font-semibold uppercase tracking-[0.18em] text-muted">This week</h2>
          <div className="mt-3 rounded-2xl border border-border bg-card p-4">
            <p className="text-sm"><span className="text-lg font-semibold tabular-nums">{reviewedThisWeek.length}</span> prediction{reviewedThisWeek.length === 1 ? "" : "s"} reviewed</p>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              {verdictCount("unsupported") > 0 && <li><span className="font-semibold text-emerald-700">{verdictCount("unsupported")}</span> unsupported — where you learned the most</li>}
              {verdictCount("partial") > 0 && <li><span className="font-semibold">{verdictCount("partial")}</span> partially supported</li>}
              {verdictCount("supported") > 0 && <li><span className="font-semibold">{verdictCount("supported")}</span> supported</li>}
              {verdictCount("unclear") > 0 && <li><span className="font-semibold">{verdictCount("unclear")}</span> unclear</li>}
            </ul>
          </div>
        </section>
      )}

      <p className="text-center text-[11px] leading-relaxed text-muted sm:text-left">
        predict → test → learn · stored privately in this browser · {FIRST_RUN_COPY} Follow-up reminders are the only notification.
      </p>
    </div>
  );
}
