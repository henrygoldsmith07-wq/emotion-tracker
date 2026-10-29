"use client";

import { useMemo, useState } from "react";
import type { Entry } from "@/lib/types";
import { isNoPredictionCaptured } from "@/lib/validation";
import { automaticSearch } from "@/lib/search";
import {
  DEFAULT_HISTORY_FILTERS,
  emotionOptions,
  filterHistory,
  filtersActive,
  type HistoryFilterState,
} from "@/lib/historyFilters";
import { openRealityChecks, REALITY_CHECK_LABEL } from "@/lib/realityChecks";

// HistoryView — retrieval without becoming a database UI.
//
// Search stays local and instant; the filters are one compact row covering the
// recurring lookups (when, which mode, did it get checked, how the prediction
// landed, follow-up state, emotion). Filtering is read-only over the entry
// list — stored rows are never mutated — and everything runs in this browser.

interface Props {
  entries: Entry[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onNew: (mode: "quick" | "full") => void;
  onRealityCheck: (id: string) => void;
}

function monthLabel(value: string): string {
  return new Date(value).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

const selectClass =
  "rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground outline-none focus:border-accent focus:ring-2 focus:ring-accent/20";

export default function HistoryView({ entries, selectedId, onSelect, onDelete, onNew, onRealityCheck }: Props) {
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<HistoryFilterState>(DEFAULT_HISTORY_FILTERS);
  const emotions = useMemo(() => emotionOptions(entries), [entries]);

  // Search first (relevance-ranked, local), then the structured filters.
  // Both operate on copies — the stored list is never touched.
  //
  // automaticSearch tokenises and scores the whole corpus, so running it on
  // every render meant every keystroke — and every unrelated state change —
  // re-scored every entry. This is the screen people open daily; the work only
  // depends on the query and the entries.
  const searched = useMemo(
    () => (query.trim() ? automaticSearch(entries, query, 100) : entries),
    [entries, query],
  );
  // History used to decide "due" with a date test on trace.followUpAt alone,
  // while the nav badge, Home and Check all read the canonical queue — which
  // also catches a prediction window that closed with no outcome and a falsifier
  // that was written but never checked. So an entry the app insisted was due
  // showed no chip here and offered no button. One rule now, everywhere.
  // One queue pass per entries change serves BOTH the due set and the per-entry
  // kind labels. The two memos used to call openRealityChecks independently, so
  // every entries change ran the whole reality-check pipeline (prediction
  // normalisation, local-day math, per-falsifier scans) twice for the same
  // result — twice the work for the same chips on the screen people open daily.
  const dueChecks = useMemo(() => openRealityChecks(entries), [entries]);
  const dueEntryIds = useMemo(() => new Set(dueChecks.map((c) => c.entry.id)), [dueChecks]);
  const dueKindByEntry = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of dueChecks) map.set(c.entry.id, REALITY_CHECK_LABEL[c.check.kind]);
    return map;
  }, [dueChecks]);

  const filtered = filterHistory(searched, filters, { dueEntryIds });

  const sorted = filtered.slice().sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const groups: { label: string; entries: Entry[] }[] = [];
  for (const entry of sorted) {
    const label = monthLabel(entry.createdAt);
    const group = groups.find((item) => item.label === label);
    if (group) group.entries.push(entry);
    else groups.push({ label, entries: [entry] });
  }

  const active = filtersActive(filters) || Boolean(query.trim());

  return (
    <div className="mx-auto max-w-4xl p-5 sm:p-8 animate-fade-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Your record</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">History</h1>
          <p className="mt-1 text-sm text-muted">Every reflection, prediction and check-in in one place.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => onNew("quick")} className="rounded-xl border border-border bg-card px-3 py-2 text-xs font-medium hover:bg-card-hover">+ Quick reflection</button>
          <button type="button" onClick={() => onNew("full")} className="rounded-xl bg-accent px-3 py-2 text-xs font-medium text-white hover:bg-accent-hover">+ Full reflection</button>
        </div>
      </div>

      {sorted.length === 0 && !active ? (
        <div className="mt-12 rounded-2xl border border-dashed border-border bg-card/50 p-8 text-center">
          <p className="text-sm font-medium">No history yet</p>
          <p className="mt-1 text-xs text-muted">Start a reflection and your record will build here.</p>
        </div>
      ) : (
        <>
          {/* ── Search + filters ─────────────────────────────────────── */}
          <div className="mt-6 flex flex-col gap-2.5">
            <label htmlFor="history-search" className="sr-only">Search history</label>
            <input
              id="history-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search your history…"
              className="w-full rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm outline-none placeholder:text-muted/60 focus:border-accent focus:ring-2 focus:ring-accent/20"
            />
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter history">
              <select
                aria-label="Filter by mode"
                value={filters.mode}
                onChange={(e) => setFilters((f) => ({ ...f, mode: e.target.value as HistoryFilterState["mode"] }))}
                className={selectClass}
              >
                <option value="any">Quick & full</option>
                <option value="quick">Quick only</option>
                <option value="full">Full only</option>
              </select>

              <select
                aria-label="Filter by review status"
                value={filters.reviewed}
                onChange={(e) => setFilters((f) => ({ ...f, reviewed: e.target.value as HistoryFilterState["reviewed"] }))}
                className={selectClass}
              >
                <option value="any">Checked & unchecked</option>
                <option value="reviewed">Checked</option>
                <option value="not-reviewed">Not checked</option>
              </select>

              <select
                aria-label="Filter by prediction outcome"
                value={filters.outcome}
                onChange={(e) => setFilters((f) => ({ ...f, outcome: e.target.value as HistoryFilterState["outcome"] }))}
                className={selectClass}
              >
                <option value="any">Any outcome</option>
                <option value="happened">Prediction happened</option>
                <option value="partial">Prediction partly happened</option>
                <option value="not_happened">Prediction didn’t happen</option>
                <option value="waiting">Prediction waiting</option>
                <option value="no-prediction">No prediction</option>
              </select>

              <select
                aria-label="Filter by follow-up"
                value={filters.followUp}
                onChange={(e) => setFilters((f) => ({ ...f, followUp: e.target.value as HistoryFilterState["followUp"] }))}
                className={selectClass}
              >
                <option value="any">Any follow-up</option>
                <option value="due">Check-in due</option>
                <option value="scheduled">Check-in scheduled</option>
                <option value="none">No check-in</option>
              </select>

              <label className="flex items-center gap-1.5 text-xs text-muted">
                <span>From</span>
                <input
                  type="date"
                  aria-label="From date"
                  value={filters.from}
                  onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))}
                  className={selectClass}
                />
              </label>
              <label className="flex items-center gap-1.5 text-xs text-muted">
                <span>To</span>
                <input
                  type="date"
                  aria-label="To date"
                  value={filters.to}
                  onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))}
                  className={selectClass}
                />
              </label>

              <label className="flex items-center gap-1.5 text-xs text-muted">
                <span>Emotion</span>
                <input
                  type="text"
                  aria-label="Filter by emotion"
                  list="history-emotion-options"
                  value={filters.emotion}
                  onChange={(e) => setFilters((f) => ({ ...f, emotion: e.target.value }))}
                  placeholder="any"
                  className={selectClass + " w-28"}
                />
              </label>
              <datalist id="history-emotion-options">
                {emotions.map((label) => (
                  <option key={label.toLowerCase()} value={label} />
                ))}
              </datalist>

              {active && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setFilters(DEFAULT_HISTORY_FILTERS);
                  }}
                  className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-muted hover:bg-card-hover"
                >
                  Clear
                </button>
              )}
            </div>
            <p className="text-xs text-muted" role="status">
              {sorted.length} of {entries.length} reflection{entries.length === 1 ? "" : "s"}
              {query.trim() && " after local search"} · filters never change what is stored
            </p>
          </div>

          {sorted.length === 0 ? (
            <div className="mt-10 rounded-2xl border border-dashed border-border bg-card/50 p-8 text-center">
              <p className="text-sm font-medium">Nothing matches</p>
              <p className="mt-1 text-xs text-muted">Try loosening a filter or clearing the search.</p>
            </div>
          ) : (
            <div className="mt-8 flex flex-col gap-8">
              {groups.map((group) => (
                <section key={group.label} aria-labelledby={`history-${group.label}`}>
                  <h2 id={`history-${group.label}`} className="mb-3 text-xs font-semibold uppercase tracking-[0.16em] text-muted">{group.label}</h2>
                  {/* cv-list applies `content-visibility: auto` with a reserved
                      intrinsic size, so off-screen rows skip layout and paint.
                      Without it every row of a months-deep journal is laid out
                      on every render, and History — the screen the product asks
                      people to come back to — is the slowest one in the app. */}
                  <div className="cv-list flex flex-col gap-2">
                    {group.entries.map((entry) => {
                      const selected = selectedId === entry.id;
                      const verdict = entry.longitudinalReview?.assumptionVerdict;
                      const due = dueEntryIds.has(entry.id);
                      return (
                        <div key={entry.id} className={`group flex items-start gap-3 rounded-2xl border p-4 transition-colors ${selected ? "border-accent/40 bg-accent/5" : "border-border bg-card hover:bg-card-hover"}`}>
                          <button type="button" onClick={() => onSelect(entry.id)} className="min-w-0 flex-1 text-left">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="truncate text-sm font-medium">{entry.title}</p>
                              <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted">{entry.mode === "quick" ? "quick" : "full"}</span>
                              {entry.status === "in_progress" && <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-700">in progress</span>}
                              {due && <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-700">{dueKindByEntry.get(entry.id)?.toLowerCase() ?? "check"} due</span>}
                              {verdict && <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-700">{verdict === "partial" ? "partly supported" : verdict}</span>}
                            </div>
                            <p className="mt-1 text-xs text-muted">{new Date(entry.createdAt).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}{entry.summary?.coreEmotion ? ` · ${entry.summary.coreEmotion}` : ""}</p>
                            {entry.summary?.trace.predictedOutcome && !isNoPredictionCaptured(entry.summary.trace.predictedOutcome) && <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-foreground/80"><span className="font-medium">Prediction:</span> {entry.summary.trace.predictedOutcome}</p>}
                            {entry.longitudinalReview?.actualOutcome && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted"><span className="font-medium text-foreground/80">Actual:</span> {entry.longitudinalReview.actualOutcome}</p>}
                          </button>
                          {due && (
                            <button
                              type="button"
                              onClick={() => onRealityCheck(entry.id)}
                              className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-700 hover:bg-amber-500/20"
                            >
                              Check what happened →
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onDelete(entry.id)}
                            className="shrink-0 rounded-lg px-2 py-1 text-xs text-muted opacity-60 focus-visible:opacity-100 hover:bg-dangersoft hover:text-danger sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
                            aria-label={`Delete ${entry.title || "Untitled reflection"}`}
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
