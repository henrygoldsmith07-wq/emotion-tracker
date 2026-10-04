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
import { EVIDENCE_TIER_LABELS } from "@/lib/productContract";
import { Disclosure } from "./summaryUi";
import AskYourEvidence from "./AskYourEvidence";
import LearningTimelineCard from "./LearningTimelineCard";
import WeeklyReviewCard from "./WeeklyReviewCard";
import InsightsView from "./InsightsView";
import TrustPanel from "./TrustPanel";
import LongitudinalPanel from "./LongitudinalPanel";

// LearnView — the learning dashboard.
//
// Hierarchy, in order of value to the user:
//   1. This week's strongest learning (the verified weekly review)
//   2. Recurring assumption patterns + evidence-backed findings
//   3. Prediction calibration (inside the findings, when evidence exists)
//   4. Context patterns
//   5. Open questions / insufficient evidence
//   6. Learning timeline
//   7. Advanced evidence/research details (behind disclosures)
//
// No usage counts, no streaks, no mood distributions. Everything leads with
// what reality has actually taught, states its sample size, and stays quiet
// when the evidence is thin.

interface Props {
  entries: Entry[];
  corrections: Correction[];
  onSelect: (id: string) => void;
  onDismissInsight: (insight: LearningInsight) => void;
  onDismissPattern: (correction: Correction) => void;
  onUseTakeaway?: (insight: LearningInsight) => void;
  onNew: () => void;
}

function insightTone(category: LearningInsight["category"]): string {
  if (category === "assumption-contradicted" || category === "negative-expectation") return "border-emerald-500/30 bg-emerald-500/10";
  if (category === "prediction-bias" || category === "context-contrast") return "border-sky-500/30 bg-sky-500/10";
  if (category === "open-questions") return "border-amber-500/30 bg-amber-500/10";
  return "border-border bg-card";
}

function InsightCard({
  insight,
  onSelect,
  onDismiss,
  onUseTakeaway,
}: {
  insight: LearningInsight;
  onSelect: (id: string) => void;
  onDismiss: (insight: LearningInsight) => void;
  onUseTakeaway?: (insight: LearningInsight) => void;
}) {
  const [showSources, setShowSources] = useState(false);
  const [showGrouping, setShowGrouping] = useState(false);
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

      {/* Case breakdown: supported / contradicted / unresolved — the evidence
          behind the claim, not just a single n. */}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <span className="rounded-full border border-border bg-background px-2.5 py-0.5 text-[11px] text-muted">
          {insight.evidenceCount} case{insight.evidenceCount === 1 ? "" : "s"} behind this
        </span>
        {insight.cases.supported > 0 && (
          <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] text-amber-700">
            {insight.cases.supported} supported
          </span>
        )}
        {insight.cases.contradicted > 0 && (
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] text-emerald-700">
            {insight.cases.contradicted} contradicted
          </span>
        )}
        {insight.cases.unresolved > 0 && (
          <span className="rounded-full border border-border bg-background px-2.5 py-0.5 text-[11px] text-muted">
            {insight.cases.unresolved} unresolved
          </span>
        )}
        {insight.weakEvidence && (
          <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-700">
            {EVIDENCE_TIER_LABELS[insight.tier]}
          </span>
        )}
      </div>

      {insight.takeaway && (
        <div className="mt-2 rounded-lg border border-sky-500/25 bg-sky-500/5 px-3 py-2">
          <p className="text-xs leading-relaxed text-sky-800">
            <span className="font-semibold">Next time:</span> {insight.takeaway}
          </p>
          {onUseTakeaway && (
            <button
              type="button"
              onClick={() => onUseTakeaway(insight)}
              className="mt-1.5 text-xs font-medium text-sky-800 underline decoration-dotted underline-offset-2 hover:text-sky-900"
            >
              Use this in a new reflection
            </button>
          )}
        </div>
      )}

      {/* Grouping transparency: the user's own wording behind a grouped claim,
          with a separation control when the grouping is wrong. */}
      {insight.groupTexts.length > 1 && (
        <details
          className="mt-2"
          open={showGrouping}
          onToggle={(e) => setShowGrouping((e.target as HTMLDetailsElement).open)}
        >
          <summary className="cursor-pointer list-none text-xs font-medium text-accent underline decoration-dotted underline-offset-2">
            Why these were grouped
          </summary>
          <ul className="mt-1.5 flex flex-col gap-1 border-t border-border pt-1.5">
            {insight.groupTexts.map((text, i) => (
              <li key={`${insight.key}:${i}`} className="text-xs leading-relaxed text-muted">
                “{text}”
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => onDismiss({ ...insight, key: `${insight.key}:not-similar` })}
            className="mt-2 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted hover:bg-card-hover"
          >
            These aren’t actually similar — ungroup
          </button>
        </details>
      )}

      {insight.caveat && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted/80">{insight.caveat}</p>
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
  onUseTakeaway,
  onNew,
}: Props) {
  const synthesis = learnedInsights(entries, corrections);
  const counts = learningCounts(entries);
  const hasAnyReflections = entries.some((e) => e.status === "complete");

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 p-5 animate-fade-in sm:p-8">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Learn</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          What have I learned about how I interpret situations?
        </h1>
        <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-muted">
          Built from your Reality Checks — what you assumed, and what actually happened.
          Nothing here is a diagnosis, and nothing is claimed from too little evidence.
        </p>
      </header>

      {/* ── 1. This week's strongest learning ────────────────────────── */}
      <WeeklyReviewCard entries={entries} corrections={corrections} correctionsCount={corrections.length} onSelect={onSelect} />

      {/* ── 2-5. Evidence-backed findings, then open questions ──────── */}
      <section aria-labelledby="learned-heading" data-testid="learned-synthesis">
        <h2 id="learned-heading" className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">
          What Reflect has learned
        </h2>
        {synthesis.insights.length > 0 ? (
          <>
            <ul className="mt-3 flex flex-col gap-3">
              {synthesis.insights.map((insight) => (
                <InsightCard key={insight.key} insight={insight} onSelect={onSelect} onDismiss={onDismissInsight} onUseTakeaway={onUseTakeaway} />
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

      {/* ── 6. Ask your evidence ─────────────────────────────────────── */}
      <AskYourEvidence entries={entries} corrections={corrections} onSelect={onSelect} />

      {/* ── 6. Learning timeline ─────────────────────────────────────── */}
      <LearningTimelineCard entries={entries} onSelect={onSelect} />

      {/* ── Overflow + exploratory surfaces, kept but demoted ────────── */}
      {synthesis.all.length > synthesis.insights.length && (
        <Disclosure
          summary="More findings"
          hint={`${synthesis.all.length - synthesis.insights.length} beyond the ${synthesis.insights.length} shown above`}
        >
          <ul className="flex flex-col gap-3">
            {synthesis.all.slice(synthesis.insights.length).map((insight) => (
              <InsightCard key={insight.key} insight={insight} onSelect={onSelect} onDismiss={onDismissInsight} onUseTakeaway={onUseTakeaway} />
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

      {/* ── 7. Advanced evidence/research details ────────────────────── */}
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
