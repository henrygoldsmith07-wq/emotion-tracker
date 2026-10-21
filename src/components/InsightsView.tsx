"use client";

import { useState } from "react";
import type { Entry } from "@/lib/types";
import type { Correction } from "@/lib/corrections";
import { patternKey } from "@/lib/corrections";
import { buildPredictionCalibrationReport } from "@/lib/predictionCalibration";
import { calibrationFeedbackEnabled } from "@/lib/experiment";
import { learningSnapshot, MIN_INSTANCES_FOR_CLAIM } from "@/lib/learningSignals";
import { emotionStats, describeVariants } from "@/lib/emotions";
import { useEmotionOverrides } from "@/lib/emotionOverrides";
import { parseLocalDate } from "@/lib/localDate";

/** Null-aware percentage for the small stat tiles. */
function pct(value: number | null): string {
  return value == null ? "\u2014" : `${Math.round(value * 100)}%`;
}

function displayDate(iso: string): string {
  // A stored date is a LOCAL calendar day and is shown as one. Reading
  // "2026-03-05" as UTC midnight displayed the 4th to every user west of UTC.
  const d = parseLocalDate(iso);
  if (!d) return iso;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

interface Props {
  entries: Entry[];
  onBack?: () => void;
  corrections?: Correction[];
  onDismissPattern?: (key: string, label: string) => void;
  onSelect?: (id: string) => void;
  embedded?: boolean;
}

function dedupe(values: string[]): string[] {
  return Array.from(new Set(values));
}

export default function InsightsView({ entries, onBack, corrections = [], onDismissPattern, onSelect, embedded = false }: Props) {
  const completed = entries.filter((e) => e.status === "complete" && e.summary);

  // Raw wording is preserved on every entry; aggregation folds synonyms into a
  // canonical family at read time and reports which words it merged, so the
  // user can see (and correct) what happened to their own vocabulary.
  const { overrides } = useEmotionOverrides();
  const emotions = emotionStats(completed, overrides).stats.slice(0, 8);
  const maxEmotion = emotions[0]?.count || 1;

  // The learning signals are the point of this screen. Streak counting and the
  // frequency chart are demoted below them (see `showFrequency`) because they
  // measure app usage rather than anything about the user's thinking.
  const signals = learningSnapshot(entries);
  const [showFrequency, setShowFrequency] = useState(false);

  // A BiasFlag is a *label the reflection suggested*, carrying the evidence it
// cited at the time. This aggregation used to keep only `type` and throw the
// evidence away, then render the result under "Pattern signals seen
// repeatedly" — a heading that reads as if Reflect observed the pattern
// itself. It collects the evidence so each label can be shown with what is
// (or isn't) behind it.
interface BiasSignal {
  type: string;
  count: number;
  entryIds: string[];
  evidenceFor: string[];
  evidenceAgainst: string[];
  confidences: number[];
}

const biasMap = new Map<string, BiasSignal>();
  for (const e of completed) {
    for (const b of e.summary!.possibleBiases) {
      const t = b.type.trim();
      if (!t) continue;
      const signal = biasMap.get(t) ?? {
        type: t,
        count: 0,
        entryIds: [],
        evidenceFor: [],
        evidenceAgainst: [],
        confidences: [],
      };
      signal.count += 1;
      signal.entryIds.push(e.id);
      for (const x of b.evidenceFor ?? []) if (x.trim()) signal.evidenceFor.push(x.trim());
      for (const x of b.evidenceAgainst ?? []) if (x.trim()) signal.evidenceAgainst.push(x.trim());
      if (typeof b.confidence === "number") signal.confidences.push(b.confidence);
      biasMap.set(t, signal);
    }
  }
  const biases = Array.from(biasMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);
  const visibleBiases = biases.filter(
    (b) => !corrections.some((correction) => correction.key === patternKey({ kind: "bias", label: b.type })),
  );
  // A label that cited nothing is a guess, however many times it appeared.
  const unsourcedBiases = visibleBiases.filter((b) => b.evidenceFor.length === 0).length;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dayCounts: { date: Date; count: number; label: string }[] = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const count = completed.filter((e) => {
      const ed = new Date(e.createdAt);
      ed.setHours(0, 0, 0, 0);
      return ed.getTime() === d.getTime();
    }).length;
    dayCounts.push({
      date: d,
      count,
      label: d.toLocaleDateString(undefined, { weekday: "short" }),
    });
  }
  const maxDay = Math.max(...dayCounts.map((d) => d.count), 1);

  return (
    <div className={`flex flex-col overflow-y-auto animate-fade-in ${embedded ? "" : "h-full p-6"}`}>
      {!embedded && <div className="mb-8 flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Exploration</h2>
          <p className="mt-0.5 text-xs text-muted">
            Deeper pattern history behind the Learn summary
          </p>
        </div>
        {onBack && <button
          onClick={onBack}
          className="rounded-xl border border-border bg-card px-4 py-1.5 text-sm transition-colors hover:bg-card-hover"
        >
          ← Back
        </button>}
      </div>}

      {completed.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
          <p className="text-3xl opacity-70">📊</p>
          <p className="text-sm text-muted">
            Complete a few reflections to see patterns in your emotions and
            thinking.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-8">
          <div className="grid grid-cols-3 gap-3">
            {[
              { label: "Reflections", value: completed.length },
              { label: "Followed up", value: signals.reviewed },
              { label: "Still open", value: signals.awaitingReview },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-2xl border border-border bg-card p-4"
              >
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  {stat.label}
                </p>
                <p className="mt-1.5 text-3xl font-semibold tabular-nums">
                  {stat.value}
                </p>
              </div>
            ))}
          </div>

          {signals.awaitingReview > 0 && (
            <p className="rounded-xl border border-accent/20 bg-accent/5 px-3 py-2 text-xs leading-relaxed text-muted">
              {signals.awaitingReview} reflection{signals.awaitingReview === 1 ? "" : "s"}
              {signals.awaitingReview === 1 ? " has" : " have"} no outcome recorded yet.
              Until that happens there is nothing to learn from {signals.awaitingReview === 1 ? "it" : "them"} —
              {" "}the loop is only closed on the other side.
            </p>
          )}

          {/* ── 1. assumptions shown to be unsupported ───────────────────── */}
          <section className="rounded-xl border border-review/30 bg-reviewsoft p-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
              Assumptions that did not hold
            </h3>
            {signals.unsupported.length === 0 ? (
              <p className="mt-1.5 text-sm text-muted">
                Nothing marked unsupported yet. This section fills in only from outcomes
                you record yourself — it is never inferred.
              </p>
            ) : (
              <>
                <p className="mt-1 text-xs text-muted">
                  {signals.unsupported.length} of your own statements, recorded as unsupported
                  or only partly supported at follow-up.
                </p>
                <ul className="mt-2.5 space-y-2">
                  {signals.unsupported.slice(0, 6).map((item) => (
                    <li key={item.entryId + item.assumption} className="rounded-lg border border-border bg-card px-3 py-2">
                      <p className="text-sm leading-relaxed">&ldquo;{item.assumption}&rdquo;</p>
                      <p className="mt-0.5 text-[11px] text-muted">{displayDate(item.createdAt)}</p>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          {/* ── 2. predictions still waiting on an answer ────────────────── */}
          {signals.awaitingOutcome.length > 0 && (
            <section className="rounded-xl border border-border bg-card p-4">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Predictions waiting on an outcome
              </h3>
              <p className="mt-1 text-xs text-muted">
                Locked forecasts with no answer recorded. These stay visible so they cannot
                quietly leave the denominator.
              </p>
              <ul className="mt-2.5 space-y-2">
                {signals.awaitingOutcome.slice(0, 6).map((item) => (
                  <li key={item.entryId} className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2">
                    <span className="text-sm">{item.statement}</span>
                    <span className="text-[11px] text-muted">
                      {item.daysOverdue > 0
                        ? `${item.daysOverdue}d overdue`
                        : `due ${item.windowEndsAt ? displayDate(item.windowEndsAt) : "—"}`}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* ── 3. confidence vs reality ─────────────────────────────────── */}
          <section className="rounded-xl border border-border bg-card p-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
              Confidence versus reality
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed">{signals.confidence.reading}</p>
            {signals.confidence.scored > 0 && (
              <div className="mt-2.5 grid grid-cols-3 gap-2">
                <div className="rounded-lg border border-border bg-background px-2.5 py-2 text-center">
                  <p className="text-[10px] font-medium uppercase tracking-wide text-muted">You said</p>
                  <p className="mt-0.5 text-sm tabular-nums">{pct(signals.confidence.said)}</p>
                </div>
                <div className="rounded-lg border border-border bg-background px-2.5 py-2 text-center">
                  <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Landed</p>
                  <p className="mt-0.5 text-sm tabular-nums">{pct(signals.confidence.reality)}</p>
                </div>
                <div className="rounded-lg border border-border bg-background px-2.5 py-2 text-center">
                  <p className="text-[10px] font-medium uppercase tracking-wide text-muted">n</p>
                  <p className="mt-0.5 text-sm tabular-nums">{signals.confidence.scored}</p>
                </div>
              </div>
            )}
            {signals.confidence.scored > 0 && signals.confidence.scored < MIN_INSTANCES_FOR_CLAIM && (
              <p className="mt-2 text-[11px] text-muted">
                Fewer than {MIN_INSTANCES_FOR_CLAIM} resolved predictions — treat this as raw data,
                not a finding.
              </p>
            )}
          </section>

          {/* ── 4. actions and what followed ─────────────────────────────── */}
          {(signals.actions.associatedWithBetter.length > 0 || signals.actions.associatedWithWorse.length > 0) && (
            <section className="rounded-xl border border-border bg-card p-4">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Actions and what followed
              </h3>
              <p className="mt-1 text-xs text-muted">
                Association only, from your own records — not a recommendation.
              </p>
              <div className="mt-2.5 grid gap-3 sm:grid-cols-2">
                {signals.actions.associatedWithBetter.length > 0 && (
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700">
                      Assumption held
                    </p>
                    <ul className="mt-1.5 space-y-1">
                      {signals.actions.associatedWithBetter.slice(0, 5).map((a) => (
                        <li key={a.action} className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="truncate">{a.action}</span>
                          <span className="text-[11px] text-muted tabular-nums">×{a.count}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {signals.actions.associatedWithWorse.length > 0 && (
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                      Assumption did not hold
                    </p>
                    <ul className="mt-1.5 space-y-1">
                      {signals.actions.associatedWithWorse.slice(0, 5).map((a) => (
                        <li key={a.action} className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="truncate">{a.action}</span>
                          <span className="text-[11px] text-muted tabular-nums">×{a.count}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Frequency is app usage, not evidence about thinking, so it sits
              behind a toggle rather than leading the screen. */}
          <div>
            <button
              type="button"
              onClick={() => setShowFrequency((v) => !v)}
              aria-expanded={showFrequency}
              className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-left hover:bg-card-hover"
            >
              <span>
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted">
                  How often you wrote things down
                </span>
                <span className="mt-0.5 block text-[11px] text-muted">
                  How often you used the app — not a measure of anything else.
                </span>
              </span>
              <span aria-hidden="true" className="text-xs text-muted">{showFrequency ? "\u2212" : "+"}</span>
            </button>
            {showFrequency && (
              <div className="mt-2.5 rounded-xl border border-border bg-card p-4">
                <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Last 14 days
                </h3>
                {/* Bars are decorative for screen readers — the sr-only summary
                    below carries the actual counts. */}
                <div aria-hidden="true" className="flex h-24 items-end gap-1.5">
                  {dayCounts.map((d, i) => (
                    <div key={i} className="flex flex-1 flex-col items-center gap-1">
                      <div
                        className="w-full rounded-t-md bg-accent transition-all"
                        style={{
                          height: `${(d.count / maxDay) * 100}%`,
                          minHeight: d.count > 0 ? "4px" : "0",
                        }}
                        title={`${d.count} reflection${d.count !== 1 ? "s" : ""}`}
                      />
                      <span className="text-[10px] text-muted">{d.label}</span>
                    </div>
                  ))}
                </div>
                <p className="sr-only">
                  Reflections over the last 14 days:{" "}
                  {dayCounts.map((d) => `${d.label} ${d.count}`).join(", ")}.
                </p>
              </div>
            )}
          </div>

          <div>
            <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-muted">
              Most common core emotions
            </h3>
            <p className="mb-2.5 text-[11px] leading-relaxed text-muted">
              Your own wording is kept on every reflection. Words that mean the same thing are
              counted together here, and the exact words are listed beside each bar.
            </p>
            <div className="flex flex-col gap-2.5">
              {emotions.map((stat) => (
                <div key={stat.canonical} className="flex items-center gap-3">
                  <div className="w-32 shrink-0">
                    <div className="truncate text-sm font-medium" title={stat.canonical}>
                      {stat.canonical}
                    </div>
                    {stat.merged && (
                      <p className="truncate text-[10px] text-muted" title={describeVariants(stat)}>
                        {describeVariants(stat)}
                      </p>
                    )}
                  </div>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-border">
                    <div
                      className="h-full rounded-full bg-accent transition-all"
                      style={{ width: `${(stat.count / maxEmotion) * 100}%` }}
                    />
                  </div>
                  <span className="w-6 text-right text-xs text-muted tabular-nums">
                    {stat.count}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {visibleBiases.length > 0 && (
            <div>
              <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">
                Patterns your reflections named
              </h3>
              {/* These labels were written by a reflection, not observed by
                  Reflect across your history. Repetition means the same label
                  recurred — not that the pattern is established. Say so, and
                  say when a label was cited with nothing behind it. */}
              <p className="mb-3 max-w-xl text-xs leading-relaxed text-muted">
                Each reflection can name a pattern and say why. A count means the label
                recurred across that many reflections — it is not a score, and a label
                repeated is not a label confirmed.
                {unsourcedBiases > 0 && (
                  <>
                    {" "}
                    <span className="text-amber-700">
                      {unsourcedBiases === 1 ? "One label here" : `${unsourcedBiases} labels here`} cited no
                      evidence at all
                      {unsourcedBiases === 1 ? " — treat it" : " — treat them"} as a guess.
                    </span>
                  </>
                )}
              </p>
              <ul className="flex flex-col gap-1.5">
                {visibleBiases.map((b) => (
                  <li
                    key={b.type}
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-review/30 bg-reviewsoft px-3 py-1.5"
                  >
                    <span className="text-sm">{b.type}</span>
                    <span className="text-muted">×{b.count}</span>
                    <details className="min-w-0 basis-full">
                      <summary className="cursor-pointer list-none text-[11px] text-muted underline decoration-dotted underline-offset-2 hover:text-foreground">
                        {b.evidenceFor.length > 0 ? `Cited in ${b.evidenceFor.length} passage${b.evidenceFor.length === 1 ? "" : "s"}` : "No evidence cited"}
                      </summary>
                      <div className="mt-1.5 border-t border-review/20 pt-1.5 text-[11px] leading-relaxed">
                        {b.evidenceFor.length > 0 && (
                          <p className="text-muted">
                            <span className="font-medium text-foreground/80">Cited for:</span>{" "}
                            {dedupe(b.evidenceFor).slice(0, 3).map((x) => `“${x}”`).join(" · ")}
                          </p>
                        )}
                        {b.evidenceAgainst.length > 0 && (
                          <p className="mt-1 text-muted">
                            <span className="font-medium text-foreground/80">Cited against:</span>{" "}
                            {dedupe(b.evidenceAgainst).slice(0, 3).map((x) => `“${x}”`).join(" · ")}
                          </p>
                        )}
                        <button
                          type="button"
                          onClick={() => onSelect?.(b.entryIds[0])}
                          className="mt-1 text-[11px] text-accent underline decoration-dotted underline-offset-2"
                        >
                          Open the reflection that named it →
                        </button>
                      </div>
                    </details>
                    {onDismissPattern && (
                      <button
                        type="button"
                        onClick={() => onDismissPattern(patternKey({ kind: "bias", label: b.type }), b.type)}
                        className="ml-auto text-[11px] text-muted hover:text-foreground"
                        aria-label={`Stop showing ${b.type}`}
                      >
                        hide
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Longitudinal calibration */}
          {(() => {
            const withPrediction = completed.filter((e) => Boolean((e.summary?.trace as unknown as { predictedOutcome?: string })?.predictedOutcome));
            const reviewed = completed.filter((e) => Boolean(e.longitudinalReview?.assumptionVerdict));
            if (withPrediction.length === 0 && reviewed.length === 0) return null;
            const counts: Record<string, number> = { supported: 0, unsupported: 0, partial: 0, unclear: 0 };
            for (const e of reviewed) if (e.longitudinalReview?.assumptionVerdict) counts[e.longitudinalReview.assumptionVerdict]++;
            return (
              <div className="rounded-xl border border-border bg-card p-4">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">Calibration — was the assumption supported?</h3>
                <p className="mt-1 text-xs text-muted">{withPrediction.length} with a prediction · {reviewed.length} reviewed · {completed.length - reviewed.length} still open</p>
                {reviewed.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {(["unsupported", "supported", "partial", "unclear"] as const).map((k) => (
                      <span key={k} className="rounded-full border border-border bg-background px-3 py-1 text-xs font-medium">
                        {k}: <span className="tabular-nums">{counts[k]}</span> {k !== "unclear" && reviewed.length > 0 ? <span className="text-muted">({Math.round((counts[k] / reviewed.length) * 100)}%)</span> : null}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 rounded-lg border border-accent/20 bg-accent/5 px-3 py-2 text-sm text-muted">Complete the loop at follow-up — record what actually happened and whether your original assumption held. Those verdicts sharpen Reflect’s picture of your reasoning over time.</p>
                )}
              </div>
            );
          })()}

          {/* Personal prediction calibration — frozen forecasts vs outcomes.
              Brier leads; average confidence bias is drift only; no positive
              "well calibrated" claim exists. Hidden for enrolled arm-B
              participants (outcomes still recorded and scored). */}
          {calibrationFeedbackEnabled() && (() => {
            const report = buildPredictionCalibrationReport(entries);
            if (report.funnel.made === 0) return null;
            const pctText = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
            return (
              <div className="rounded-xl border border-border bg-card p-4">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">How your predictions have held up</h3>
                <p className="mt-1 text-xs text-muted">Your own precommitted forecasts vs what actually happened — scored separately from Reflect&apos;s interpretation quality.</p>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg border border-border bg-background px-2.5 py-2 text-center">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Brier</p>
                    <p className="mt-0.5 text-sm tabular-nums">{report.brier != null ? report.brier.toFixed(2) : "—"}</p>
                  </div>
                  <div className="rounded-lg border border-border bg-background px-2.5 py-2 text-center">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Confidence bias</p>
                    <p className="mt-0.5 text-sm tabular-nums">{report.averageConfidenceBias != null ? `${report.averageConfidenceBias > 0 ? "+" : ""}${Math.round(report.averageConfidenceBias * 100)}%` : "—"}</p>
                  </div>
                  <div className="rounded-lg border border-border bg-background px-2.5 py-2 text-center">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Landed</p>
                    <p className="mt-0.5 text-sm tabular-nums">{report.happenedRate != null ? pctText(report.happenedRate) : "—"}</p>
                  </div>
                  <div className="rounded-lg border border-border bg-background px-2.5 py-2 text-center">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Coverage</p>
                    <p className="mt-0.5 text-sm tabular-nums">{report.funnel.coverage != null ? pctText(report.funnel.coverage) : "—"}</p>
                  </div>
                </div>
                <p className="mt-2 text-sm leading-relaxed">{report.headline}</p>
                {report.stage === "descriptive" && report.happenedCi && (
                  <p className="mt-1 text-xs text-muted">
                    Landed {pctText(report.happenedRate)} — 95% plausible range {Math.round(report.happenedCi[0] * 100)}–{Math.round(report.happenedCi[1] * 100)}%.
                  </p>
                )}
                {(report.funnel.made > report.scored || report.funnel.unresolved > 0 || report.funnel.open > 0 || report.funnel.withdrawn > 0 || report.funnel.uninformative > 0) && (
                  <p className="mt-1 text-[11px] text-muted">
                    {report.funnel.made} made · {report.funnel.open} open · {report.funnel.resolved} resolved · {report.funnel.unresolved} matured unresolved
                    {report.funnel.withdrawn ? ` · ${report.funnel.withdrawn} withdrawn before maturity` : ""}
                    {report.funnel.couldNotTest ? ` · ${report.funnel.couldNotTest} couldn't be tested` : ""}
                    {/* Counted exactly like withdrawn: leaving these out would
                        let the scored denominator quietly improve. */}
                    {report.funnel.uninformative ? ` · ${report.funnel.uninformative} couldn't be scored` : ""}
                  </p>
                )}
                {report.uninformative.note && (
                  <p className="mt-1 text-[11px] leading-relaxed text-muted">{report.uninformative.note}</p>
                )}
                {report.negativeExpectation.note && (
                  <p className="mt-2 rounded-lg border border-review/30 bg-reviewsoft px-3 py-2 text-sm">{report.negativeExpectation.note}</p>
                )}
                {report.stage === "descriptive" && (
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4" role="list" aria-label="Probability bands">
                    {report.bands.map((b) => (
                      <div key={b.key} role="listitem" className="rounded-lg border border-border bg-background px-2.5 py-2 text-center">
                        <p className="text-[10px] font-medium uppercase tracking-wide text-muted">{b.label}</p>
                        <p className="mt-0.5 text-sm tabular-nums">{b.n > 0 ? pctText(b.happenedRate) : "—"}</p>
                        <p className="text-[10px] text-muted tabular-nums">n={b.n}</p>
                      </div>
                    ))}
                  </div>
                )}
                {report.trajectory.n >= 6 && (
                  <p className="mt-3 rounded-lg border border-accent/20 bg-accent/5 px-3 py-2 text-xs leading-relaxed text-muted">{report.trajectory.note}</p>
                )}
                {report.notes.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {report.notes.map((n, i) => <li key={i} className="text-[11px] leading-relaxed text-muted">{n}</li>)}
                  </ul>
                )}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
