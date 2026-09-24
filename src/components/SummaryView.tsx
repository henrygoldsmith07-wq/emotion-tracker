import { useMemo, useState } from "react";
import type { BiasFlag, Entry, LongitudinalReview, PredictionDirection, PredictionOutcome, PredictionRating, PredictionRecord, ReflectionSummary } from "@/lib/types";
import { evidenceLinksFor } from "@/lib/longitudinal";
import { patternKey, type Correction } from "@/lib/corrections";
import { confidenceLanguage } from "@/lib/confidence";
import { dateAfterDays, FOLLOW_UP_DELAYS } from "@/lib/followUp";
import { vaguePredictionReason } from "@/lib/validation";
import { predictionFeedback } from "@/lib/predictionCalibration";
import { isFuturePredictionWindow, predictionWindowMatured } from "@/lib/predictionPolicy";

/** Follow-up closeness wording → write-once outcome resolution. */
export const RATING_TO_OUTCOME: Record<Exclude<PredictionRating, "not_testable">, PredictionOutcome> = {
  accurate: "happened",
  partial: "partial",
  inaccurate: "not_happened",
};

const RATING_LABELS: Record<PredictionRating, string> = {
  accurate: "Landed",
  partial: "Partly",
  inaccurate: "Missed",
  not_testable: "Couldn't test",
};

function ratingTone(r: PredictionRating): string {
  if (r === "accurate") return "bg-emerald-500/15 text-emerald-700 border-emerald-500/30";
  if (r === "partial") return "bg-sky-500/15 text-sky-700 border-sky-500/30";
  if (r === "inaccurate") return "bg-amber-500/15 text-amber-700 border-amber-500/30";
  return "bg-zinc-500/15 text-zinc-600 border-zinc-500/30";
}

const DIRECTION_LABELS: Record<PredictionDirection, string> = {
  improve: "Expected better",
  worsen: "Expected worse",
  no_change: "Expected no change",
};

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
        {title}
      </h3>
      <div className="mt-1.5 text-sm leading-relaxed">{children}</div>
    </div>
  );
}

function verdictLabel(v: LongitudinalReview["assumptionVerdict"]) {
  if (v === "supported") return "Assumption supported";
  if (v === "unsupported") return "Assumption unsupported";
  if (v === "partial") return "Partially supported";
  if (v === "unclear") return "Unclear";
  return v ?? "";
}

function verdictTone(v: LongitudinalReview["assumptionVerdict"]) {
  if (v === "supported") return "bg-amber-500/15 text-amber-700 border-amber-500/30";
  if (v === "unsupported") return "bg-emerald-500/15 text-emerald-700 border-emerald-500/30";
  if (v === "partial") return "bg-sky-500/15 text-sky-700 border-sky-500/30";
  return "bg-zinc-500/15 text-zinc-600 border-zinc-500/30";
}

function isDue(dateStr: string | null): boolean {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return d.getTime() <= today.getTime();
}

export default function SummaryView({
  summary,
  longitudinalReview,
  prediction = null,
  corrections = [],
  allEntries = [],
  withdrawnCount = 0,
  calibrationFeedbackDisabled = false,
  onFollowUp,
  onSaveReview,
  onSavePrediction,
  onResolvePrediction,
  onClearReview,
  onDismissPattern,
}: {
  summary: ReflectionSummary;
  longitudinalReview?: LongitudinalReview | null;
  /** Frozen prediction record — absent on legacy entries. */
  prediction?: PredictionRecord | null;
  // persisted dismissals — hidden patterns must survive remounts
  corrections?: Correction[];
  /** All entries — powers aggregate band feedback after resolution. */
  allEntries?: Entry[];
  /** Superseded commitments kept in this entry's history — shown, never scored. */
  withdrawnCount?: number;
  /** Arm-B study participants see outcomes but not personal calibration feedback. */
  calibrationFeedbackDisabled?: boolean;
  onFollowUp?: (at: string | null, note: string | null) => void;
  onSaveReview?: (patch: Partial<LongitudinalReview>) => void;
  onSavePrediction?: (patch: Partial<Pick<PredictionRecord, "statement" | "confidence" | "direction" | "contextTag" | "targetOutcome" | "windowEndsAt" | "resolutionRule" | "studyArm">>) => void;
  onResolvePrediction?: (outcome: PredictionOutcome, notes?: string | null) => void;
  onClearReview?: () => void;
  onDismissPattern?: (bias: BiasFlag) => void;
}) {
  // A maturing forecast cannot be changed or withdrawn once its window ends.
  const windowMatured = prediction ? predictionWindowMatured(prediction) : false;
  const canChangeMind = Boolean(prediction) && !prediction!.resolvedAt && !windowMatured;
  const trace = summary.trace;
  const hasFollowUp = Boolean(trace?.followUpAt || trace?.followUpNote);
  const review = longitudinalReview ?? null;
  const predicted = (trace as unknown as { predictedOutcome?: string })?.predictedOutcome ?? null;
  const evidenceLinks = useMemo(() => evidenceLinksFor({ id: "tmp", createdAt: new Date().toISOString(), title: "", messages: [], status: "complete", summary } as unknown as import("@/lib/types").Entry), [summary]);

  // form state for the full loop
  const [draftAction, setDraftAction] = useState(review?.actualActionTaken ?? "");
  const [draftOutcome, setDraftOutcome] = useState(review?.actualOutcome ?? "");
  const [draftVerdict, setDraftVerdict] = useState<LongitudinalReview["assumptionVerdict"]>(review?.assumptionVerdict ?? null);
  const [draftRating, setDraftRating] = useState<PredictionRating | null>(review?.predictionRating ?? null);
  const [draftNextTime, setDraftNextTime] = useState(review?.nextTimePrediction ?? "");
  const [draftNote, setDraftNote] = useState(review?.calibrationNote ?? "");
  const [editingReview, setEditingReview] = useState(false);
  const [showReviewForm, setShowReviewForm] = useState(Boolean(review));
  const [showFollowUpOptions, setShowFollowUpOptions] = useState(false);
  const [customFollowUpDate, setCustomFollowUpDate] = useState("");
  const [dismissedPatterns, setDismissedPatterns] = useState<string[]>([]);
  // progressive disclosure: confidence/timing capture stays collapsed until asked for
  const [showPredictionForm, setShowPredictionForm] = useState(false);
  const [draftConfidence, setDraftConfidence] = useState<number>(prediction?.confidence != null ? Math.round(prediction.confidence * 100) : 70);
  const [draftDirection, setDraftDirection] = useState<PredictionDirection | null>(prediction?.direction ?? null);
  const [draftContextTag, setDraftContextTag] = useState(prediction?.contextTag ?? "");
  const [draftTargetOutcome, setDraftTargetOutcome] = useState(prediction?.targetOutcome ?? "");
  const [draftResolutionRule, setDraftResolutionRule] = useState(prediction?.resolutionRule ?? "");
  const initialWindowDate = (() => {
    const candidate = prediction?.windowEndsAt ?? trace.followUpAt;
    if (candidate && /^\d{4}-\d{2}-\d{2}/.test(candidate) && isFuturePredictionWindow(candidate)) {
      return candidate.slice(0, 10);
    }
    return dateAfterDays(3);
  })();
  const [draftWindowEndsAt, setDraftWindowEndsAt] = useState(initialWindowDate);

  // keep drafts in sync when the review changes externally (saved or cleared)
  // — no remount-key hack, so local UI state survives the update. Adjusting
  // state during render (React's recommended "derive from prop change" pattern)
  // avoids a cascading-render effect.
  const reviewKey = review ? `${review.reviewedAt ?? ""}:${review.assumptionVerdict ?? ""}` : "none";
  const [syncedReviewKey, setSyncedReviewKey] = useState(reviewKey);
  if (syncedReviewKey !== reviewKey) {
    setSyncedReviewKey(reviewKey);
    setDraftAction(review?.actualActionTaken ?? "");
    setDraftOutcome(review?.actualOutcome ?? "");
    setDraftVerdict(review?.assumptionVerdict ?? null);
    setDraftRating(review?.predictionRating ?? null);
    setDraftNextTime(review?.nextTimePrediction ?? "");
    setDraftNote(review?.calibrationNote ?? "");
    setShowFollowUpOptions(false);
  }

  const canSave = Boolean(draftOutcome.trim()) && Boolean(draftVerdict);
  // A bias is hidden if dismissed this session OR previously rejected and persisted.
  const visibleBiases = summary.possibleBiases.filter((bias) => {
    const key = patternKey({ kind: "bias", label: bias.type });
    return !dismissedPatterns.includes(key) && !corrections.some((c) => c.key === key);
  });

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-xl bg-accent/8 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-accent">
            What&apos;s actually underneath it
          </h3>
          {typeof summary.overallConfidence === "number" && (
            <span
              className="rounded-full border border-border bg-background px-2.5 py-0.5 text-[10px] font-medium text-muted"
              title={`System confidence ${Math.round(summary.overallConfidence * 100)}% — measured against follow-up outcomes in Patterns`}
            >
              {confidenceLanguage(summary.overallConfidence).label} · {Math.round(summary.overallConfidence * 100)}%
            </span>
          )}
        </div>
        <p className="mt-1 text-xl font-semibold tracking-tight text-foreground">
          {summary.coreEmotion}
        </p>
      </div>

      {trace && (
        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Five boxes — structured trace
          </h3>
          <p className="mt-1 text-xs text-muted">event → assumptions → alternatives → action → follow-up</p>
          <div className="mt-3 grid gap-3">
            <div>
              <p className="text-xs font-medium text-muted">Event</p>
              <p className="mt-1 text-sm">{trace.event}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-muted">Observations (facts only)</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                {trace.observations.map((o, i) => (
                  <li key={i}>{o}</li>
                ))}
              </ul>
            </div>
            {trace.assumptions.length > 0 && (
              <div>
                <p className="text-xs font-medium text-muted">Assumptions to check</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                  {trace.assumptions.map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ul>
                {(trace.assumptionChecks?.length ?? 0) > 0 && (
                  <div className="mt-2 rounded-lg border border-border bg-background px-3 py-2">
                    <p className="text-[11px] font-medium uppercase tracking-wide text-muted">How each reading could be proven wrong</p>
                    <ul className="mt-1 space-y-1 text-xs leading-relaxed">
                      {trace.assumptionChecks!.map((c, i) => (
                        <li key={i}>
                          <span className="font-medium">If {c.falsifier}</span>
                          <span className="text-muted"> — then “{c.assumption.slice(0, 80)}” weakens.</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
            <div>
              <p className="text-xs font-medium text-muted">Emotion → alternative readings</p>
              <p className="mt-1 text-sm">
                <span className="font-medium">{trace.namedEmotion}</span>
                {trace.alternativeInterpretations.length > 0 && (
                  <span className="text-muted"> — other ways to read it:</span>
                )}
              </p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                {trace.alternativeInterpretations.map((alt, i) => (
                  <li key={i}>{alt}</li>
                ))}
              </ul>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-lg border border-border bg-background px-3 py-2">
                <p className="text-xs font-medium text-muted">Intended outcome</p>
                <p className="mt-1 text-sm">{trace.intendedOutcome}</p>
              </div>
              <div className="rounded-lg border border-border bg-background px-3 py-2">
                <p className="text-xs font-medium text-muted">Intended action</p>
                <p className="mt-1 text-sm">{trace.intendedAction}</p>
              </div>
            </div>
            {predicted && (
              <div className="rounded-lg border border-accent/20 bg-accent/5 px-3 py-2.5">
                <p className="text-xs font-medium text-accent">What did I think would happen?</p>
                <p className="mt-1 text-sm leading-relaxed text-foreground/90">{predicted}</p>
                <p className="mt-1 text-[11px] text-muted">This is your prediction — you&apos;ll calibrate it at follow-up.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {summary.underlyingTriggers.length > 0 && (
        <Section title="What actually triggered it">
          <ul className="list-inside list-disc space-y-1">
            {summary.underlyingTriggers.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </Section>
      )}

      {visibleBiases.length > 0 && (
        <div>
          <Section title="Patterns to consider (tentative, not diagnoses)">
            <ul className="flex flex-col gap-3">
              {visibleBiases.map((b, i) => (
                <li
                  key={i}
                  className="rounded-xl border border-review/30 bg-reviewsoft px-3.5 py-3"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium text-review">{b.type}</span>
                    <span className="text-xs font-medium text-muted">{confidenceLanguage(b.confidence).label}</span>
                  </div>
                  <p className="mt-1 text-sm text-foreground">{b.description}</p>
                  <p className="mt-1 text-xs italic text-muted">{confidenceLanguage(b.confidence).detail}</p>
                  {b.evidenceFor.length > 0 && (
                    <div className="mt-2">
                      <p className="text-xs font-medium text-muted">Evidence for this reading</p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
                        {b.evidenceFor.map((e, j) => (
                          <li key={j}>{e}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {b.evidenceAgainst.length > 0 && (
                    <div className="mt-2">
                      <p className="text-xs font-medium text-muted">Evidence against</p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
                        {b.evidenceAgainst.map((e, j) => (
                          <li key={j}>{e}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {onDismissPattern && <button type="button" onClick={() => { setDismissedPatterns((current) => [...current, patternKey({ kind: "bias", label: b.type })]); onDismissPattern(b); }} className="mt-3 text-xs text-muted underline decoration-dotted underline-offset-2 hover:text-foreground">Stop showing this pattern</button>}
                </li>
              ))}
            </ul>
          </Section>
          {summary.hedgedDisclaimer && (
            <p className="mt-2 rounded-lg border border-review/20 bg-reviewsoft/60 px-3 py-2 text-xs italic leading-relaxed text-muted">
              {summary.hedgedDisclaimer}
            </p>
          )}
        </div>
      )}
      {evidenceLinks.length > 0 && evidenceLinks.some((l) => l.linkedAssumptions.length > 0 || l.linkedAlternatives.length > 0) && (
        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">Evidence-linked observations</h3>
          <p className="mt-1 text-xs text-muted">Which facts support which assumptions or alternatives.</p>
          <div className="mt-2 flex flex-col gap-2">
            {evidenceLinks.filter((l) => l.linkedAssumptions.length || l.linkedAlternatives.length).slice(0, 4).map((l, i) => (
              <div key={i} className="rounded-lg border border-border bg-background px-3 py-2 text-xs">
                <p className="text-sm font-medium">“{l.observation.slice(0, 90)}”</p>
                {l.linkedAssumptions.length > 0 && <p className="mt-1 text-muted">→ assumption: {l.linkedAssumptions[0].slice(0, 80)}</p>}
                {l.linkedAlternatives.length > 0 && <p className="text-muted">→ also fits: {l.linkedAlternatives[0].slice(0, 80)}</p>}
              </div>
            ))}
          </div>
        </div>
      )}

      <Section title="How the other side might see it">
        <p>{summary.otherPerspective}</p>
      </Section>

      <Section title="Honest assessment">
        <p>{summary.balancedAssessment}</p>
      </Section>

      {summary.cautionFlags.length > 0 && (
        <Section title="Pause before you act on these">
          <ul className="flex flex-col gap-2">
            {summary.cautionFlags.map((c, i) => (
              <li
                key={i}
                className="rounded-xl border border-danger/30 bg-dangersoft px-3.5 py-2.5"
              >
                {c}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Sensible next steps">
        <ul className="list-inside list-disc space-y-1">
          {summary.suggestedNextSteps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      </Section>

      {/* Prediction commitment — a precommitted forecast, frozen before the outcome */}
      {predicted && (
        <div className="rounded-xl border-2 border-accent/30 bg-accent/5 px-4 py-3" role="region" aria-label="Your testable prediction">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-accent">
              {prediction?.resolvedAt ? "Prediction — resolved" : "Prediction locked"}
            </p>
            {prediction?.outcome && (
              <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted">
                outcome: {prediction.outcome.replace("_", " ")}
              </span>
            )}
          </div>
          <p className="mt-1 text-sm font-medium leading-relaxed">{prediction?.statement ?? predicted}</p>
          {!prediction && vaguePredictionReason(predicted) && (
            <p className="mt-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800">
              Heads-up: {vaguePredictionReason(predicted)}
            </p>
          )}
          {prediction ? (
            <>
              <p className="mt-1 text-xs text-muted">
                {typeof prediction.confidence === "number"
                  ? `You predicted this with ${Math.round(prediction.confidence * 100)}% confidence`
                  : "No probability was recorded"}
                {prediction.direction ? ` · ${DIRECTION_LABELS[prediction.direction].toLowerCase()}` : ""}
                {prediction.contextTag ? ` · ${prediction.contextTag}` : ""}
              </p>
              {(prediction.targetOutcome || prediction.resolutionRule) && (
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                  {prediction.targetOutcome !== prediction.statement && <>Counts as landed: {prediction.targetOutcome}. </>}
                  {prediction.resolutionRule && <>Rule: {prediction.resolutionRule}</>}
                </p>
              )}
              <p className="mt-0.5 text-[11px] text-muted">Frozen on {new Date(prediction.createdAt).toLocaleDateString()} — this exact probability is what gets scored.</p>
            </>
          ) : (
            typeof summary.overallConfidence === "number" && (
              <p className="mt-0.5 text-xs text-muted">
                Reflect&apos;s reading: {confidenceLanguage(summary.overallConfidence).label.toLowerCase()} ({Math.round(summary.overallConfidence * 100)}%) — add your own probability below.
              </p>
            )
          )}
          {withdrawnCount > 0 && (
            <p className="mt-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px] leading-relaxed text-muted">
              {withdrawnCount} earlier commitment{withdrawnCount === 1 ? "" : "s"} withdrawn before the window closed — kept in the entry history, counted as made, never scored.
            </p>
          )}
          {prediction?.windowEndsAt && !trace.followUpAt && <p className="mt-0.5 text-[11px] text-muted">Check back by {prediction.windowEndsAt}.</p>}
          {trace.followUpAt && <p className="mt-0.5 text-[11px] text-muted">Check back on {trace.followUpAt} to compare with reality.</p>}

          {/* Post-resolution product feedback — informative, never judgmental.
              Suppressed for enrolled no-feedback study participants (arm B);
              their outcomes are still recorded and scored. */}
          {!calibrationFeedbackDisabled && prediction?.resolvedAt && typeof prediction.confidence === "number" && (() => {
            const fb = predictionFeedback(allEntries.length ? allEntries : [], prediction.confidence);
            return (
              <div className="mt-2 rounded-lg border border-accent/20 bg-background px-3 py-2 text-sm">
                <p>{fb.personal}{prediction.outcome === "happened" ? " It happened." : prediction.outcome === "not_happened" ? " It did not happen." : " It partly happened."}</p>
                {fb.aggregate && <p className="mt-1 text-xs text-muted">{fb.aggregate}</p>}
              </div>
            );
          })()}

          {onSavePrediction && !prediction?.resolvedAt && showPredictionForm && (
            <div className="mt-3 rounded-lg border border-border bg-background p-3">
              {!prediction && (
                <label className="mb-2 flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted">What would count as it happening? (so &ldquo;landed&rdquo; means the same thing later)</span>
                  <textarea value={draftTargetOutcome} onChange={(e) => setDraftTargetOutcome(e.target.value)} rows={2} placeholder="e.g. A reply about the deadline arrives by Friday evening." className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20" />
                </label>
              )}
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted">Your probability that it happens: <span className="tabular-nums text-foreground">{draftConfidence}%</span></span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={draftConfidence}
                  onChange={(e) => setDraftConfidence(Number(e.target.value))}
                  className="accent-[var(--accent,#6366f1)]"
                  aria-valuetext={`${draftConfidence} percent`}
                />
              </label>
              <fieldset className="mt-2">
                <legend className="text-xs font-medium text-muted">Which way do you expect it to go?</legend>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {(Object.keys(DIRECTION_LABELS) as PredictionDirection[]).map((d) => (
                    <button key={d} type="button" aria-pressed={draftDirection === d} onClick={() => setDraftDirection(draftDirection === d ? null : d)} className={`rounded-full border px-3 py-1 text-xs font-medium ${draftDirection === d ? "border-accent bg-accent/10 text-accent" : "border-border bg-card text-muted hover:bg-card-hover"}`}>
                      {DIRECTION_LABELS[d]}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="mt-2 flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted">Area of life (optional)</span>
                <input type="text" value={draftContextTag} onChange={(e) => setDraftContextTag(e.target.value)} placeholder="work, family…" maxLength={60} className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20" />
              </label>
              <label className="mt-2 flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted">Evaluate this prediction on</span>
                <input
                  type="date"
                  value={draftWindowEndsAt}
                  min={dateAfterDays(1)}
                  onChange={(e) => setDraftWindowEndsAt(e.target.value)}
                  className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                />
                <span className="text-[11px] text-muted">The forecast cannot be resolved or scored until this date.</span>
              </label>
              {!prediction && (
                <label className="mt-2 flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted">Edge-case rule (optional)</span>
                  <input type="text" value={draftResolutionRule} onChange={(e) => setDraftResolutionRule(e.target.value)} placeholder="A late reply still counts · silence counts as no" maxLength={200} className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20" />
                </label>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={(!prediction && !draftTargetOutcome.trim()) || !isFuturePredictionWindow(draftWindowEndsAt)}
                  title={!prediction && !draftTargetOutcome.trim() ? "Name what would count as it happening" : !isFuturePredictionWindow(draftWindowEndsAt) ? "Choose a future evaluation date" : undefined}
                  onClick={() => {
                    onSavePrediction({
                      statement: prediction?.statement ?? predicted,
                      confidence: draftConfidence / 100,
                      direction: draftDirection,
                      contextTag: draftContextTag.trim() || null,
                      targetOutcome: draftTargetOutcome.trim() || undefined,
                      resolutionRule: draftResolutionRule.trim() || null,
                      windowEndsAt: draftWindowEndsAt,
                    });
                    setShowPredictionForm(false);
                  }}
                  className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {prediction ? "Lock new prediction" : "Lock prediction"}
                </button>
                <button type="button" onClick={() => setShowPredictionForm(false)} className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted hover:bg-card-hover">Cancel</button>
                <span className="self-center text-[11px] text-muted">{prediction ? "Creates a NEW record — the earlier commitment stays frozen in history (counted, never scored)." : "Once locked, this exact forecast is immutable."}</span>
              </div>
            </div>
          )}

          {onSavePrediction && !showPredictionForm && canChangeMind && (
            <button type="button" onClick={() => setShowPredictionForm(true)} aria-expanded={showPredictionForm} className="mt-2 text-xs font-medium text-accent underline decoration-dotted underline-offset-2 hover:text-accent-hover">
              {prediction ? "Changed your mind? Lock a new prediction" : "Add your probability & lock the prediction"}
            </button>
          )}
        </div>
      )}

      {trace && (
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Follow-up · close the loop
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                What did you <span className="font-medium text-foreground">think would happen</span> → what <span className="font-medium text-foreground">actually happened</span>?
              </p>
            </div>
            {trace.followUpAt && isDue(trace.followUpAt) && !review && (
              <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-1 text-[11px] font-medium text-amber-700">Due</span>
            )}
            {review?.assumptionVerdict && (
              <span className={`shrink-0 rounded-full border px-2 py-1 text-[11px] font-medium ${verdictTone(review.assumptionVerdict)}`}>
                {verdictLabel(review.assumptionVerdict)}
              </span>
            )}
          </div>

          <p className="mt-3 text-sm text-muted">
            {trace.followUpAt ? (
              <>Check back on <span className="font-medium text-foreground">{trace.followUpAt}</span> to calibrate your prediction against reality.</>
            ) : (
              <>No follow-up date set yet — pick one so you can test the prediction.</>
            )}
          </p>
          {trace.followUpNote && !review && (
            <p className="mt-2 rounded-lg border border-border bg-background px-3 py-2 text-sm">
              <span className="text-xs font-medium text-muted">Legacy outcome note:</span> {trace.followUpNote}
            </p>
          )}
          {onFollowUp && (
            <div className="mt-3 flex flex-wrap gap-2">
              {!trace.followUpAt && <button type="button" onClick={() => setShowFollowUpOptions((value) => !value)} className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover">{showFollowUpOptions ? "Hide check-in options" : "Choose a delayed check-in"}</button>}
              {trace.followUpAt && (
                <button
                  type="button"
                  onClick={() => setShowReviewForm((v) => !v)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${showReviewForm ? "border border-border bg-background text-foreground" : "bg-accent text-white hover:bg-accent-hover"}`}
                >
                  {review ? (showReviewForm ? "Hide review" : "View review") : isDue(trace.followUpAt) ? "Record what actually happened →" : "Prepare follow-up review"}
                </button>
              )}
              {!trace.followUpAt && (
                <button
                  type="button"
                  onClick={() => setShowReviewForm((v) => !v)}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted hover:bg-card-hover"
                >
                  {showReviewForm ? "Hide review" : "Add review without date"}
                </button>
              )}
              {hasFollowUp && (
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm("Clear this follow-up schedule? The check-in date and note will be removed.")) {
                      onFollowUp(null, null);
                    }
                  }}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted hover:bg-card-hover"
                >
                  Clear follow-up
                </button>
              )}
            </div>
          )}

          {onFollowUp && !trace.followUpAt && showFollowUpOptions && (
            <div className="mt-3 rounded-xl border border-border bg-background p-3">
              <p className="text-xs font-medium text-muted">Choose when to compare the prediction with reality.</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {FOLLOW_UP_DELAYS.map((option) => (
                  <button key={option.days} type="button" onClick={() => { onFollowUp(dateAfterDays(option.days), trace.followUpNote); setShowFollowUpOptions(false); }} className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-card-hover">{option.label}</button>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                  Pick a date
                  <input type="date" value={customFollowUpDate} min={dateAfterDays(1)} onChange={(event) => setCustomFollowUpDate(event.target.value)} className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm font-normal text-foreground outline-none focus:border-accent focus:ring-2 focus:ring-accent/20" />
                </label>
                <button type="button" disabled={!customFollowUpDate} onClick={() => { onFollowUp(customFollowUpDate, trace.followUpNote); setShowFollowUpOptions(false); }} className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-40">Set date</button>
              </div>
            </div>
          )}

          {/* Full longitudinal loop */}
          {(showReviewForm || review) && onSaveReview && (
            <div className="mt-4 rounded-xl border border-border bg-background p-4">
              {!review || editingReview ? (
                <div className="flex flex-col gap-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted">What actually happened? Was the assumption supported?</p>
                  <div className="grid gap-3">
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-muted">What action did I actually take?</span>
                      <textarea
                        value={draftAction}
                        onChange={(e) => setDraftAction(e.target.value)}
                        placeholder={trace.intendedAction}
                        rows={2}
                        className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                      />
                      <span className="text-[11px] text-muted">Defaults to your intended action — edit if you did something different.</span>
                    </label>
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-muted">What actually happened? <span className="text-danger">*</span></span>
                      <textarea
                        value={draftOutcome}
                        onChange={(e) => setDraftOutcome(e.target.value)}
                        placeholder="What happened after you acted? Be factual — what was said/done, not just how it felt."
                        rows={3}
                        className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                      />
                    </label>
                    <div>
                      <p className="text-xs font-medium text-muted">Was my original assumption supported? <span className="text-danger">*</span></p>
                      <p className="mt-0.5 text-[11px] text-muted">Test &ldquo;{trace.assumptions[0] ?? "my key assumption"}&rdquo; against what actually happened.</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {(["supported", "unsupported", "partial", "unclear"] as const).map((v) => (
                          <button
                            key={v}
                            type="button"
                            aria-pressed={draftVerdict === v}
                            onClick={() => setDraftVerdict(v)}
                            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${draftVerdict === v ? verdictTone(v) + " ring-2 ring-offset-1 ring-accent/20" : "border-border bg-card text-muted hover:bg-card-hover"}`}
                          >
                            {verdictLabel(v)}
                          </button>
                        ))}
                      </div>
                    </div>
                    {predicted && (
                      <div>
                        <p className="text-xs font-medium text-muted">How close was your prediction?</p>
                        <p className="mt-0.5 text-[11px] text-muted">
                          You predicted: &ldquo;{(prediction?.statement ?? predicted).slice(0, 120)}&rdquo;
                          {typeof prediction?.confidence === "number" ? <> at {Math.round(prediction.confidence * 100)}% confidence</> : null} — the original stays as written.
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {(["accurate", "partial", "inaccurate", "not_testable"] as const).map((r) => (
                            <button
                              key={r}
                              type="button"
                              aria-pressed={draftRating === r}
                              onClick={() => setDraftRating(draftRating === r ? null : r)}
                              className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${draftRating === r ? ratingTone(r) + " ring-2 ring-offset-1 ring-accent/20" : "border-border bg-card text-muted hover:bg-card-hover"}`}
                            >
                              {RATING_LABELS[r]}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-muted">What would you predict next time? (optional)</span>
                      <textarea
                        value={draftNextTime}
                        onChange={(e) => setDraftNextTime(e.target.value)}
                        placeholder="e.g. Next time I'll predict a smaller win — and give it two weeks, not three days."
                        rows={2}
                        className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                      />
                    </label>
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-muted">What did I learn? (calibration)</span>
                      <textarea
                        value={draftNote}
                        onChange={(e) => setDraftNote(e.target.value)}
                        placeholder="e.g. I predicted they'd be dismissive — they were actually curious. My mind-reading was unsupported this time."
                        rows={2}
                        className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={!canSave}
                      onClick={() => {
                        onSaveReview({
                          actualActionTaken: draftAction.trim() || trace.intendedAction,
                          actualOutcome: draftOutcome.trim(),
                          assumptionVerdict: draftVerdict,
                          calibrationNote: draftNote.trim() || null,
                          predictionRating: draftRating,
                          nextTimePrediction: draftNextTime.trim() || null,
                        });
                        // A closeness rating resolves the frozen prediction
                        // exactly once; "couldn't test" stays honestly unresolved.
                        if (draftRating && draftRating !== "not_testable" && onResolvePrediction && prediction && !prediction.resolvedAt) {
                          onResolvePrediction(RATING_TO_OUTCOME[draftRating]);
                        }
                        setEditingReview(false);
                      }}
                      className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Save review
                    </button>
                    {review && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftAction(review.actualActionTaken ?? "");
                        setDraftOutcome(review.actualOutcome ?? "");
                        setDraftVerdict(review.assumptionVerdict);
                        setDraftRating(review.predictionRating ?? null);
                        setDraftNextTime(review.nextTimePrediction ?? "");
                        setDraftNote(review.calibrationNote ?? "");
                        setEditingReview(false);
                      }}
                      className="rounded-lg border border-border px-4 py-2 text-sm hover:bg-card-hover"
                    >
                      Cancel
                    </button>
                    )}
                  </div>
                  {!canSave && <p className="text-xs text-muted">Add what actually happened and pick a verdict to save.</p>}
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted">Review — {review.reviewedAt ? new Date(review.reviewedAt).toLocaleDateString() : ""}</p>
                    <span className="flex flex-wrap justify-end gap-1.5">
                      {review.predictionRating && (
                        <span className={`rounded-full border px-2 py-1 text-xs font-medium ${ratingTone(review.predictionRating)}`}>
                          Prediction: {RATING_LABELS[review.predictionRating]}
                        </span>
                      )}
                      <span className={`rounded-full border px-2 py-1 text-xs font-medium ${verdictTone(review.assumptionVerdict)}`}>{verdictLabel(review.assumptionVerdict)}</span>
                    </span>
                  </div>
                  {(predicted || prediction) && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="rounded-lg border border-border bg-card px-3 py-2">
                        <p className="text-[11px] font-medium uppercase tracking-wide text-muted">
                          You predicted{typeof prediction?.confidence === "number" ? ` (${Math.round(prediction.confidence * 100)}%)` : ""}
                        </p>
                        <p className="mt-1 text-sm">{prediction?.statement ?? predicted}</p>
                      </div>
                      <div className="rounded-lg border border-border bg-card px-3 py-2">
                        <p className="text-[11px] font-medium uppercase tracking-wide text-muted">What actually happened</p>
                        <p className="mt-1 text-sm">{review.actualOutcome ?? "—"}</p>
                      </div>
                    </div>
                  )}
                  {!predicted && !prediction && review.actualOutcome && (
                    <p className="text-sm"><span className="font-medium">Outcome:</span> {review.actualOutcome}</p>
                  )}
                  {review.actualActionTaken && review.actualActionTaken !== trace.intendedAction && (
                    <p className="text-sm text-muted">Action taken: <span className="text-foreground">{review.actualActionTaken}</span> <span className="text-xs">(intended: {trace.intendedAction})</span></p>
                  )}
                  {review.calibrationNote && (
                    <p className="rounded-lg border border-accent/20 bg-accent/5 px-3 py-2 text-sm">
                      <span className="text-xs font-medium text-accent">Calibration:</span> {review.calibrationNote}
                    </p>
                  )}
                  {review.nextTimePrediction && (
                    <p className="text-sm text-muted"><span className="font-medium text-foreground">Next time:</span> {review.nextTimePrediction}</p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setEditingReview(true)} className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-card-hover">Edit review</button>
                    {onClearReview && (
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm("Clear this review? The recorded outcome and verdict will be removed.")) {
                            onClearReview();
                          }
                        }}
                        className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted hover:bg-card-hover"
                      >
                        Clear review
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
