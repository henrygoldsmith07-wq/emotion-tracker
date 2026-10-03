"use client";

import { useState } from "react";
import type { Entry } from "@/lib/types";
import { learningTimeline, type TimelineItem } from "@/lib/learningTimeline";

// LearningTimelineCard — development over time, told as completed loops:
//   initial assumption → prediction → what happened → lesson
// Ordering is by when reality was recorded; there are no streaks, no
// consecutive-day counters, nothing that measures app usage.

function verdictChip(item: TimelineItem): string {
  if (item.verdict === "unsupported") return "bg-emerald-500/15 text-emerald-700 border-emerald-500/30";
  if (item.verdict === "supported") return "bg-amber-500/15 text-amber-700 border-amber-500/30";
  if (item.verdict === "partial") return "bg-sky-500/15 text-sky-700 border-sky-500/30";
  return "bg-zinc-500/15 text-zinc-600 border-zinc-500/30";
}

function verdictText(item: TimelineItem): string {
  if (item.verdict === "unsupported") return "didn’t hold";
  if (item.verdict === "supported") return "held";
  if (item.verdict === "partial") return "partly held";
  return "unclear";
}

export default function LearningTimelineCard({
  entries,
  onSelect,
  limit = 6,
}: {
  entries: Entry[];
  onSelect: (id: string) => void;
  limit?: number;
}) {
  const items = learningTimeline(entries);
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? items.slice(0, 20) : items.slice(0, limit);

  if (items.length === 0) {
    return (
      <section aria-labelledby="timeline-heading" className="rounded-2xl border border-border bg-card p-4" data-testid="learning-timeline">
        <h2 id="timeline-heading" className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">
          Learning timeline
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Completed check-ins will appear here as assumption → prediction → what happened → lesson.
          This is where progress becomes tangible — one loop at a time, never a streak.
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="timeline-heading" className="rounded-2xl border border-border bg-card p-4" data-testid="learning-timeline">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="timeline-heading" className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">
          Learning timeline
        </h2>
        <p className="text-[11px] text-muted">assumption → prediction → what happened → lesson</p>
      </div>

      <ol className="mt-3 flex flex-col gap-3">
        {visible.map((item) => (
          <li key={item.entryId} className="relative border-l-2 border-border pl-4">
            <span
              aria-hidden="true"
              className="absolute -left-[5px] top-1.5 h-2 w-2 rounded-full bg-accent"
            />
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-muted">
                {new Date(item.date).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
              </span>
              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${verdictChip(item)}`}>
                {verdictText(item)}
              </span>
              {item.context && <span className="text-[10px] text-muted">{item.context}</span>}
            </div>
            <p className="mt-1 text-sm leading-relaxed">{item.summary}</p>
            {item.lesson && (
              <p className="mt-1 text-xs italic leading-relaxed text-muted">“{item.lesson}”</p>
            )}
            {item.confidence != null && (
              <p className="mt-0.5 text-[11px] text-muted">
                Predicted at {Math.round(item.confidence * 100)}% confidence
              </p>
            )}
            <button
              type="button"
              onClick={() => onSelect(item.entryId)}
              className="mt-1 text-xs font-medium text-accent underline decoration-dotted underline-offset-2"
            >
              Open reflection
            </button>
          </li>
        ))}
      </ol>

      {items.length > limit && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="mt-3 text-xs font-medium text-accent underline decoration-dotted underline-offset-2"
        >
          {expanded ? "Show fewer" : `Show ${Math.min(items.length - limit, 14)} more`}
        </button>
      )}
    </section>
  );
}
