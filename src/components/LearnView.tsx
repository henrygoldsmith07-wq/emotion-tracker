"use client";

import { useState } from "react";
import type { Correction } from "@/lib/corrections";
import type { Entry } from "@/lib/types";
import {
  learnedInsights,
  learningCounts,
  MIN_EVIDENCE_FOR_STRONG_CLAIM,
  type LearningInsight,
} from "@/lib/learningInsights";
import { Disclosure } from "./summaryUi";
import InsightsView from "./InsightsView";
import TrustPanel from "./TrustPanel";
import LongitudinalPanel from "./LongitudinalPanel";

// LearnView — the learning dashboard.
//
// The first screen answers "What have I learned?" with evidence-backed cards
// derived from the user's own Reality Checks. Each card states its sample size,
// links to the reflections behind it, and can be dismissed. Correlation is
// never dressed up as causation and weak evidence says so in its own line.
//
// The research layer — calibration methodology, reliability, provider
// details, evaluation metrics — is still all here, but behind
// "Evidence / Research details" rather than competing with the learning.

interface Props {
  entries: Entry[];
  corrections: Correction[];
  onSelect: (id: string) => void;
  onDismissInsight: (insight: LearningInsight) => void;
  onDismissPattern: (correction: Correction) => void;
  onNew: () => void;
}

function insightTone(category: LearningInsight["category"]): string {
  if (category === "assumption-contradicted") return "border-emerald-500/30 bg-emerald-500/10";
  if (category === "prediction-bias") return "border-sky-500/30 bg-sky-500/10";
  if (category === "open-questions") return "border-amber-500/30 bg-amber-500/10";
  return "border-border bg-card";
}

function InsightCard({
  insight,
  onSelect,
  onDismiss,
}: {
  insight: LearningInsight;
  onSelect: (id: string) => void;
  onDismiss: (insight: LearningInsight) => void;
}) {
  const [showSources, setShowSources] = useState(false);
  return (
    <li className={`rounded-2xl border p-4 ${insightTone(insight.category)}`}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium leading-relaxed">{insight.headline}</p>
        <button
          type="button"
          onClick={() => onDismiss(insight)}
          aria-label="Hide this insight"
          className="shrink-0 rounded-lg px-2 py-1 text-xs text-muted hover:bg-card-hover hover:text-foreground"
        >
          Hide
        </button>
      </div>
      {insight.detail && <p className="mt-1.5 text-xs leading-relaxed text-muted">{insight.detail}</p>}
      <p className="mt-2 text-[11px] text-muted">
        Based on {insight.evidenceCount} check-in{insight.evidenceCount === 1 ? "" : "s"}
        {insight.weakEvidence && ` · below the ${MIN_EVIDENCE_FOR_STRONG_CLAIM}-check-in threshold for a firm pattern`}
      </p>
      {insight.caveat && (
        <p className="mt-1 text-[11px] leading-relaxed text-muted/80">{insight.caveat}</p>
      )}
      {insight.entryIds.length > 0 && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowSources((v) => !v)}
            aria-expanded={showSources}
            className="text-xs font-medium text-accent underline decoration-dotted underline-offset-2 hover:text-accent-hover"
          >
            {showSources ? "Hide reflections" : `Show the ${insight.entryIds.length} reflection${insight.entryIds.length === 1 ? "" : "s"} behind this`}
          </button>
          {showSources && (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {insight.entryIds.slice(0, 8).map((id) => (
                <li key={id}>
                  <button
                    type="button"
                    onClick={() => onSelect(id)}
                    className="rounded-full border border-border bg-background px-2.5 py-1 text-xs hover:bg-card-hover"
                  >
                    Open reflection
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

export default function LearnView({
  entries,
  corrections,
  onSelect,
  onDismissInsight,
  onDismissPattern,
  onNew,
}: Props) {
  const synthesis = learnedInsights(entries, corrections);
  const counts = learningCounts(entries);
  const hasAnyReflections = entries.some((e) => e.status === "complete");

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 p-5 animate-fade-in sm:p-8">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Learn</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">What have I learned?</h1>
        <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-muted">
          Everything below comes from your own Reality Checks — what you assumed, and what actually happened.
          Nothing here is a diagnosis, and nothing is claimed from too little evidence.
        </p>
      </header>

      {/* ── What Reflect has learned ─────────────────────────────────── */}
      <section aria-labelledby="learned-heading" data-testid="learned-synthesis">
        <h2 id="learned-heading" className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">
          What Reflect has learned
        </h2>
        {synthesis.insights.length > 0 ? (
          <>
            <ul className="mt-3 flex flex-col gap-3">
              {synthesis.insights.map((insight) => (
                <InsightCard key={insight.key} insight={insight} onSelect={onSelect} onDismiss={onDismissInsight} />
              ))}
            </ul>
            {synthesis.all.length > synthesis.insights.length && (
              <p className="mt-2 text-[11px] text-muted">
                {synthesis.all.length - synthesis.insights.length} more finding
                {synthesis.all.length - synthesis.insights.length === 1 ? "" : "s"} available below.
              </p>
            )}
          </>
        ) : synthesis.honestEmpty ? (
          <div className="mt-3 rounded-2xl border border-dashed border-border bg-card/50 p-5">
            <p className="text-sm leading-relaxed text-muted">
              You have recorded Reality Checks, but none of them supports a claim yet.
              Reflect would rather say nothing than fill this space.
            </p>
          </div>
        ) : (
          <div className="mt-3 rounded-2xl border border-dashed border-border bg-card/50 p-5">
            <p className="text-sm leading-relaxed text-muted">
              No learning yet — and that is the honest answer. Insights appear only after you
              make predictions, come back, and record what actually happened.
            </p>
            <button
              type="button"
              onClick={onNew}
              className="mt-3 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
            >
              Start a reflection →
            </button>
          </div>
        )}
      </section>

      {/* ── Plain counts — facts, not interpretation ─────────────────── */}
      {counts.checkIns > 0 && (
        <section aria-labelledby="learned-counts" className="rounded-2xl border border-border bg-card p-4">
          <h2 id="learned-counts" className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">
            Your record so far
          </h2>
          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {[
              { label: "Check-ins done", value: counts.checkIns },
              { label: "Still open", value: counts.stillOpen },
              { label: "Assumption held", value: counts.supported },
              { label: "Didn't hold", value: counts.unsupported },
            ].map((stat) => (
              <div key={stat.label} className="rounded-xl border border-border bg-background px-3 py-2.5">
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted">{stat.label}</p>
                <p className="mt-0.5 text-xl font-semibold tabular-nums">{stat.value}</p>
              </div>
            ))}
          </div>
          {(counts.partial > 0 || counts.unclear > 0) && (
            <p className="mt-2 text-[11px] text-muted">
              Also on record: {counts.partial} partly supported, {counts.unclear} unclear.
              Descriptive counts only — never a score or a grade.
            </p>
          )}
        </section>
      )}

      {/* ── Overflow + older surfaces, kept but demoted ──────────────── */}
      {synthesis.all.length > synthesis.insights.length && (
        <Disclosure
          summary="More findings"
          hint={`${synthesis.all.length - synthesis.insights.length} beyond the ${synthesis.insights.length} shown above`}
        >
          <ul className="flex flex-col gap-3">
            {synthesis.all.slice(synthesis.insights.length).map((insight) => (
              <InsightCard key={insight.key} insight={insight} onSelect={onSelect} onDismiss={onDismissInsight} />
            ))}
          </ul>
        </Disclosure>
      )}

      {!hasAnyReflections && (
        <p className="text-center text-xs text-muted">
          Complete a reflection and follow up on it — that loop is where every insight here comes from.
        </p>
      )}

      <Disclosure
        summary="More detail"
        hint="pattern history, emotions over time, everything exploratory"
      >
        <InsightsView
          entries={entries}
          embedded
          corrections={corrections}
          onDismissPattern={(key, label) =>
            onDismissPattern({
              key,
              kind: "pattern",
              rejectedAt: new Date().toISOString(),
              reason: `User asked to stop showing ${label}.`,
            })
          }
        />
      </Disclosure>

      <Disclosure
        summary="Evidence & research details"
        hint="calibration statistics, methodology, evaluation — everything technical"
      >
        <div className="flex flex-col gap-8">
          <TrustPanel entries={entries} corrections={corrections} />
          <LongitudinalPanel
            entries={entries}
            onSelect={onSelect}
            corrections={corrections}
            onDismissPattern={onDismissPattern}
            embedded
          />
        </div>
      </Disclosure>
    </div>
  );
}
