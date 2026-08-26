"use client";

import type { Entry, PredictionOutcome } from "@/lib/types";

// OverduePredictions — surfaces forecasts whose test window has passed but
// whose outcome was never recorded. The loop "predict → test → learn" only
// pays off if the test step actually happens; these are predictions waiting
// to be scored. Purely presentational: the parent owns entries state and the
// resolve handler.

export interface OverduePredictionItem {
  entryId: string;
  title: string;
  statement: string;
  confidence: number | null;
  daysOverdue: number;
}

/** Entries with an unresolved prediction whose window has already closed. */
export function selectOverduePredictions(entries: Entry[], nowMs: number | null): OverduePredictionItem[] {
  if (nowMs == null) return [];
  const out: OverduePredictionItem[] = [];
  for (const entry of entries) {
    const p = entry.prediction;
    if (!p || p.resolvedAt || p.outcome) continue;
    if (!p.windowEndsAt) continue; // never scheduled — not time-testable
    const endMs = new Date(p.windowEndsAt).getTime();
    if (!Number.isFinite(endMs) || endMs >= nowMs) continue;
    out.push({
      entryId: entry.id,
      title: entry.title,
      statement: p.statement,
      confidence: typeof p.confidence === "number" ? p.confidence : null,
      daysOverdue: Math.max(1, Math.floor((nowMs - endMs) / 86400000)),
    });
  }
  return out.sort((a, b) => b.daysOverdue - a.daysOverdue).slice(0, 5);
}

const RESOLUTIONS: { outcome: PredictionOutcome; label: string }[] = [
  { outcome: "happened", label: "Happened" },
  { outcome: "partial", label: "Partly" },
  { outcome: "not_happened", label: "Didn't happen" },
];

export default function OverduePredictions({ items, onResolve, onOpen }: {
  items: OverduePredictionItem[];
  onResolve: (entryId: string, outcome: PredictionOutcome) => void;
  onOpen: (entryId: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="home-overdue" data-testid="overdue-predictions">
      <h2 id="home-overdue" className="text-xs font-semibold uppercase tracking-[0.18em] text-muted">
        Predictions past their window
      </h2>
      <ul className="mt-3 flex flex-col gap-3">
        {items.map((item) => (
          <li key={item.entryId} className="rounded-2xl border border-sky-500/30 bg-sky-500/5 p-4">
            <p className="text-[11px] font-medium uppercase tracking-wide text-sky-700">
              {item.daysOverdue === 1 ? "1 day overdue" : `${item.daysOverdue} days overdue`}
              {item.confidence != null && <> · you stated {Math.round(item.confidence * 100)}%</>}
            </p>
            <p className="mt-1 line-clamp-2 text-sm leading-relaxed">
              &ldquo;{item.statement}&rdquo;
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {RESOLUTIONS.map(({ outcome, label }) => (
                <button
                  key={outcome}
                  type="button"
                  onClick={() => onResolve(item.entryId, outcome)}
                  className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => onOpen(item.entryId)}
                className="ml-auto rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-card-hover"
              >
                Open reflection →
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
