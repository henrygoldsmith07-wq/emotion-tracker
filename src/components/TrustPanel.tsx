"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Entry } from "@/lib/types";
import type { Correction } from "@/lib/corrections";
import {
  buildCalibrationReport,
  calibrationSampleSizeWarning,
} from "@/lib/confidenceCalibration";
import {
  createReviewRecord,
  corpusLeakedEvidence,
  evidenceAttribution,
  groupByInterpretation,
  interpretationQuality,
  HUMAN_REVIEW_CORPUS_VERSION,
  loadCorpus,
  reviewedRecords,
  saveCorpus,
  upsertRecord,
  validateCorpus,
} from "@/lib/humanReview";
import type { HumanReviewCorpus, HumanReviewRecord } from "@/lib/humanReview";
import {
  correctionPersistence,
  longitudinalValidation,
} from "@/lib/validationMetrics";
import { interRaterReliability } from "@/lib/reviewAgreement";
import { buildPatternEvidences, type PatternEvidence } from "@/lib/patternEvidence";
import { downloadText } from "@/lib/download";
import { localIsoDate } from "@/lib/localDate";
import { selfCalibration } from "@/lib/selfCalibration";
import { buildPredictionCalibrationReport } from "@/lib/predictionCalibration";
import { buildDomainCalibration } from "@/lib/domainCalibration";
import { buildOutcomeMetrics, longitudinalEvidenceNote, CLINICAL_DISCLAIMER } from "@/lib/outcomeEvidence";
import { CalibrationChart } from "./CalibrationChart";
import { DomainCalibrationCard } from "./DomainCalibrationCard";

// TrustPanel — consumer-first: a four-line "How reliable is Reflect?" summary,
// with every research statistic behind a collapsed Research & validation panel.

// Plain words for the four evidence tiers. "Expired" and "insufficient" are
// kept distinct on purpose: stale means it may no longer be true, insufficient
// means there was never enough to say, and collapsing them would read as a
// verdict on a pattern that was simply never tested.
const PATTERN_STATUS_LABEL: Record<PatternEvidence["status"], string> = {
  established: "Established",
  emerging: "Emerging",
  expired: "Stale",
  insufficient: "Not enough evidence",
};

function Stat({ label, value, hint, tone = "default" }: { label: string; value: string; hint?: string; tone?: "default" | "warn" | "good" }) {
  const toneCls = tone === "warn" ? "text-amber-700" : tone === "good" ? "text-emerald-700" : "text-foreground";
  return (
    <div className="rounded-xl border border-border bg-background px-3 py-2">
      <p className="text-[11px] text-muted">{label}</p>
      <p className={`mt-0.5 text-lg font-semibold tabular-nums ${toneCls}`}>{value}</p>
      {hint && <p className="mt-0.5 text-[11px] leading-snug text-muted">{hint}</p>}
    </div>
  );
}

const pct = (v: number | null | undefined): string => (v == null ? "—" : `${Math.round(v * 100)}%`);

export default function TrustPanel({ entries, corrections }: { entries: Entry[]; corrections: Correction[] }) {
  const [corpusRecords, setCorpusRecords] = useState<HumanReviewRecord[]>([]);
  const [expanded, setExpanded] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadCorpus().then((c) => setCorpusRecords(c.records)); }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const reviewed = reviewedRecords({ version: 2, createdAt: "", records: corpusRecords });
  const quality = interpretationQuality(reviewed);
  const attribution = evidenceAttribution(reviewed);
  const reliability = interRaterReliability(reviewed);
  const calibration = buildCalibrationReport(reviewed);
  const calibrationWarning = calibrationSampleSizeWarning(calibration);
  const persistence = correctionPersistence(entries, corrections);
  const validation = longitudinalValidation(entries, corrections);
  // System 1 of 3 — INTERPRETATION CALIBRATION: Reflect's confidence in a
  // reading vs the user's later follow-up verdict. NOT prediction scoring.
  const self = selfCalibration(entries);
  // System 2 of 3 — PERSONAL PREDICTION CALIBRATION: the user's own frozen
  // forecasts vs what actually happened (Brier / bands / coverage).
  const predictions = buildPredictionCalibrationReport(entries);
  const domains = useMemo(() => buildDomainCalibration(entries), [entries]);
  const evidences = buildPatternEvidences(entries, undefined, { corrections });
  const staleCount = evidences.filter((e) => e.status === "expired").length;
  const thinCount = evidences.filter((e) => e.status === "insufficient").length;
  const contradictedCount = evidences.filter((e) => e.contradictoryInstances.length > 0).length;
  // Outcome evidence (supported/rejected rates, pattern stability across time
  // halves) is computed by outcomeEvidence.ts but had never been surfaced — so
  // its honesty caveats (patterns may have shifted; nothing clinical claimed)
  // were tested and then discarded. Compute once for the longitudinal section.
  const outcome = useMemo(() => buildOutcomeMetrics(entries, corrections), [entries, corrections]);
  const outcomeNote = useMemo(
    () => (outcome.reviewed >= 4 ? longitudinalEvidenceNote(outcome) : null),
    [outcome],
  );

  // Per-confidence-band interpretation insight. Wording matters: this scores
  // how often follow-ups SUPPORTED a reading — it says nothing about whether
  // the user's later predictions came true.
  const highBand = self.bands.find((b) => b.band === "high");
  const lowBand = self.bands.find((b) => b.band === "low");
  const contrastInsight =
    highBand && lowBand && highBand.n >= 3 && lowBand.n >= 3 && highBand.supportedRate != null && lowBand.supportedRate != null
      // "how much certainty actually earns" turns an association between
      // confidence and support into a claim about what confidence is worth —
      // a causal/valuation statement the two rates cannot support.
      ? `Low-confidence readings were supported ${Math.round(lowBand.supportedRate * 100)}% of the time, against ${Math.round(highBand.supportedRate * 100)}% for high-confidence ones. Higher confidence went with more support here, but these are two rates, not a measure of what certainty is worth.`
      : null;

  const corpusGroups = useMemo(() => groupByInterpretation(corpusRecords), [corpusRecords]);
  const adjudicationQueue = reliability.needsAdjudication
    .map((id) => ({ id, reviews: (corpusGroups.get(id) ?? []).filter((r) => r.role !== "adjudicator") }))
    .filter((g) => g.reviews.length >= 2);

  async function adjudicateAs(interpretationId: string, source: HumanReviewRecord): Promise<void> {
    const saved = await upsertRecord(
      createReviewRecord({
        interpretationId,
        anonymizedInterpretation: source.anonymizedInterpretation,
        confidence: source.confidence,
        labels: [...source.labels],
        reviewer: "in-app-adjudicator",
        reviewedAt: new Date().toISOString(),
        notes: `Adopted ${(source.reviewer ?? "reviewer")}'s labelling.`,
        role: "adjudicator",
      }),
    );
    if (!saved) {
      alert("Could not save the adjudication — storage is unavailable.");
      return;
    }
    setCorpusRecords((await loadCorpus()).records);
  }

  function exportCorpus(): void {
    void loadCorpus().then((corpus) => {
    if (corpus.records.length === 0) {
      alert("The review corpus is empty. Records appear here once interpretations are submitted for external review.");
      return;
    }
    downloadText(`reflect-review-corpus-${localIsoDate(new Date())}.json`, JSON.stringify({ ...corpus, version: HUMAN_REVIEW_CORPUS_VERSION }, null, 2));
    });
  }

  async function importReviewed(file: File): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      alert("That file is not valid JSON — nothing was imported.");
      return;
    }
    const errors = validateCorpus(parsed);
    if (errors.length > 0) {
      alert(`Import rejected — not a valid review corpus:\n${errors.slice(0, 4).join("\n")}`);
      return;
    }
    // The corpus is anonymised by whoever produced it, and validateCorpus can
    // only check its shape — not whether entry text was pasted into a notes
    // field. Scan it against this device's own verbatim evidence before it is
    // accepted, so the "anonymised records only" promise is enforced, not just
    // asserted in the UI copy.
    const leaked = corpusLeakedEvidence(parsed as HumanReviewCorpus, entries);
    if (leaked.length > 0) {
      alert(
        `Import rejected — the file contains verbatim reflection text, so it is not anonymised:\n` +
        leaked.map((s) => `· “${s}…”`).join("\n") +
        `\n\nNothing was imported. Ask the reviewer to re-export without entry text.`,
      );
      return;
    }
    const incoming = (parsed as { records: HumanReviewRecord[] }).records;
    const current = await loadCorpus();
    const byId = new Map(current.records.map((r) => [r.id, r]));
    let updated = 0;
    let added = 0;
    for (const record of incoming) {
      if (byId.has(record.id)) updated++;
      else added++;
      byId.set(record.id, record);
    }
    const saved = await saveCorpus({
      version: HUMAN_REVIEW_CORPUS_VERSION,
      createdAt: current.createdAt || new Date().toISOString(),
      records: [...byId.values()],
    });
    if (!saved) {
      alert("Could not save the imported reviews locally — storage unavailable.");
      return;
    }
    setCorpusRecords((await loadCorpus()).records);
    alert(`Review corpus merged: ${added} new, ${updated} updated.`);
  }

  // ── consumer summary ────────────────────────────────────────────────
  const reviewedCases = Math.max(quality.reviewed, self.totalReviewed);
  // Interpretation-support rate: of interpretations with a follow-up verdict,
  // how many were supported. Deliberately NOT called "prediction accuracy".
  const accuracy = self.ordering !== "insufficient data" && self.bands.length
    ? self.bands.reduce((s, b) => s + (b.supportedRate ?? 0) * b.n, 0) / (self.bands.reduce((s, b) => s + b.n, 0) || 1)
    : calibration.bands.reduce((s, b) => s + (b.supportedRate ?? 0) * b.n, 0) / (calibration.bands.reduce((s, b) => s + b.n, 0) || 1);
  const accuracyLabel = reviewedCases >= 10 ? pct(Number.isFinite(accuracy) ? accuracy : null) : "Not yet";

  const thinEvidence = thinCount > 0 || staleCount > evidences.length / 2 || quality.falseInferenceRate != null && quality.falseInferenceRate > 0.3;
  const evidenceQuality = reviewedCases === 0 ? "Not yet measured" : thinEvidence ? "Fair" : reviewedCases >= 15 ? "Good" : "Building";
  const correctionsRemembered = persistence.tracked === 0 ? "None yet" : (persistence.persistenceRate ?? 0) >= 0.85 ? "Yes" : "Mostly";

  return (
    <section className="rounded-xl border border-border bg-card p-4" aria-labelledby="trust-title">
      <h3 id="trust-title" className="text-xs font-semibold uppercase tracking-wider text-muted">How reliable is Reflect?</h3>

      <dl className="mt-3 divide-y divide-border">
        <div className="flex items-center justify-between py-2"><dt className="text-sm">Evidence quality</dt><dd className={`text-sm font-semibold ${evidenceQuality === "Fair" ? "text-amber-700" : ""}`}>{evidenceQuality}</dd></div>
        <div className="flex items-center justify-between py-2">
          <dt className="text-sm">Past interpretation calibration</dt>
          <dd className="text-sm font-semibold tabular-nums">{accuracyLabel}</dd>
        </div>
        <div className="flex items-center justify-between py-2">
          <dt className="text-sm">Your forecasts · Brier</dt>
          <dd className="text-sm font-semibold tabular-nums">{predictions.scored >= 5 && predictions.brier != null ? predictions.brier.toFixed(2) : "Not yet"}</dd>
        </div>
        <div className="flex items-center justify-between py-2"><dt className="text-sm">Corrections remembered</dt><dd className="text-sm font-semibold">{correctionsRemembered}</dd></div>
        <div className="flex items-center justify-between py-2"><dt className="text-sm">Evidence available</dt><dd className="text-sm font-semibold tabular-nums">{reviewedCases} reviewed case{reviewedCases === 1 ? "" : "s"}</dd></div>
      </dl>
      <p className="mt-2 text-[11px] leading-relaxed text-muted">Two separate questions, never merged: how often follow-ups supported Reflect&apos;s interpretations, and how well your own frozen predictions matched outcomes. Measured on this device. Not clinical evidence.</p>
      {(() => {
        const high = self.bands.find((b) => b.band === "high");
        if (!high || high.n < 3 || high.supportedRate == null) return null;
        return (
          <div className="mt-2 rounded-lg border border-accent/20 bg-accent/5 px-3 py-2 text-xs leading-relaxed">
            <p>
              When Reflect was <span className="font-medium">very confident</span> in an interpretation, later follow-ups supported it{" "}
              <span className="font-semibold tabular-nums">{Math.round(high.supportedRate * 100)}%</span> of the time
              <span className="text-muted"> ({high.n} case{high.n === 1 ? "" : "s"})</span>.
            </p>
            {contrastInsight && <p className="mt-1 text-muted">{contrastInsight}</p>}
            <p className="mt-1 text-[11px] text-muted">About interpretation quality — your own predictions are scored separately below. This teaches more careful reading, not a judgment of you.</p>
          </div>
        );
      })()}

      <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded} className="mt-3 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover">
        {expanded ? "Hide research details" : "See research details"}
      </button>

      {expanded && (
        <div className="mt-4 flex flex-col gap-5 border-t border-border pt-4">
          <p id="trust-desc" className="text-[11px] leading-relaxed text-muted">
            Full measurement suite — precision, false-inference rate, confident misreads, evidence attribution,
            reviewer agreement, correction persistence, pattern lifespan and retirement. Descriptive only.
          </p>

          {/* Independent review */}
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Independent review corpus</p>
            {quality.reviewed === 0 ? (
              <p className="mt-1.5 text-xs text-muted">No externally reviewed interpretations yet.</p>
            ) : (
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat label="Precision (grounded)" value={pct(quality.strictPrecision)} hint={`${quality.reviewed} reviewed`} />
                <Stat label="False-inference rate" value={pct(quality.falseInferenceRate)} tone={quality.falseInferenceRate != null && quality.falseInferenceRate > 0.3 ? "warn" : "default"} />
                <Stat label="Evidence attribution" value={pct(attribution.rate)} hint={`${attribution.attributed}/${attribution.attributed + attribution.unattributed} traceable`} />
                <Stat label="Confident misreads" value={String(quality.harmfulConfidentMisreads.length)} hint={quality.harmfulConfidentRate != null ? `${pct(quality.harmfulConfidentRate)} of high-confidence` : undefined} tone={quality.harmfulConfidentMisreads.length > 0 ? "warn" : "good"} />
              </div>
            )}
            {quality.note && quality.reviewed > 0 && <p className="mt-2 text-[11px] text-muted">{quality.note}</p>}

            {/* Reviewer agreement */}
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label="Inter-rater agreement" value={reliability.reliabilityTier === "insufficient data" ? "—" : pct(reliability.meanLabelJaccard)} hint={reliability.doubleReviewed > 0 ? `${reliability.doubleReviewed} double-reviewed · tier ${reliability.reliabilityTier}` : "double-review to measure"} />
              <Stat label="Reviewer conflicts" value={String(quality.unadjudicatedConflicts || reliability.conflicts)} tone={reliability.needsAdjudication.length > 0 ? "warn" : "default"} hint={reliability.needsAdjudication.length > 0 ? "await adjudication — excluded from rates" : "no unresolved disagreements"} />
              <Stat label="Support-pole agreement" value={pct(reliability.supportAgreementRate)} hint={`${reliability.pairsCompared} reviewer pairs compared`} />
            </div>

            {adjudicationQueue.length > 0 && (
              <div className="mt-3 rounded-xl border border-danger/30 bg-dangersoft p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-danger">Adjudication queue</p>
                <ul className="mt-2 flex flex-col gap-2">
                  {adjudicationQueue.map(({ id, reviews }) => (
                    <li key={id} className="rounded-lg border border-border bg-background px-3 py-2">
                      <p className="text-[11px] text-muted">{reviews[0].anonymizedInterpretation.coreEmotion ?? "interpretation"} · fingerprint {reviews[0].anonymizedInterpretation.fingerprint}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        {reviews.slice(0, 3).map((r) => (
                          <button key={r.id} type="button" onClick={() => adjudicateAs(id, r)} title={`Adopt ${r.reviewer ?? "anonymous"}'s labels`} className="rounded-lg border border-border bg-card px-2.5 py-1 text-xs font-medium hover:bg-card-hover">
                            {(r.reviewer ?? "anon")}: {r.labels.join(", ")}
                          </button>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Reviewer round-trip */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" onClick={exportCorpus} className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover">Export corpus for review</button>
              <button type="button" onClick={() => fileRef.current?.click()} className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover">Import reviewed labels</button>
              <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importReviewed(file); event.target.value = ""; }} />
              <span className="text-[11px] text-muted">Anonymised records only.</span>
            </div>
          </div>

          {/* System 3 — model/human review calibration (independent corpus) */}
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Model–reviewer calibration · independent review corpus</p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">Model confidence vs independent human reviewers. Answers a different question than your follow-ups do.</p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label="Reviewer-calibrated n" value={String(calibration.totalReviewed)} />
              <Stat label="Ordering check" value={calibration.ordering} tone={calibration.ordering === "inverted" ? "warn" : calibration.ordering === "correct" ? "good" : "default"} hint={calibration.weightedCalibrationError != null ? `absolute error ${Math.round(calibration.weightedCalibrationError * 100)}%` : undefined} />
              {calibration.absoluteErrorNote && <Stat label="Ordered ≠ calibrated" value="see note" tone="warn" />}
              <Stat label="Pattern contradiction rate" value={pct(validation.contradictionRate)} hint={`${contradictedCount} pattern${contradictedCount === 1 ? "" : "s"} carry contradictory evidence`} />
            </div>
            {calibration.absoluteErrorNote && <p className="mt-2 text-[11px] text-amber-700">{calibration.absoluteErrorNote}</p>}
            {calibrationWarning && <p className="mt-2 text-[11px] text-amber-700">{calibrationWarning}</p>}
          </div>

          {/* System 1 — interpretation calibration (system vs user follow-ups) */}
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Interpretation calibration · system confidence vs your follow-ups</p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label="Self-calibration ordering" value={self.ordering} tone={self.ordering === "inverted" ? "warn" : self.ordering === "correct" ? "good" : "default"} hint={`${self.totalReviewed} user-verdicted · absolute error ${self.weightedCalibrationError != null ? Math.round(self.weightedCalibrationError * 100) + "%" : "—"}`} />
              <Stat label="Skipped (no confidence signal)" value={String(self.skippedNoConfidence)} hint="legacy summaries without overallConfidence" />
              <Stat label="Independent review" value={quality.reviewed > 0 ? `${quality.reviewed} reviewed` : "none yet"} hint="personal follow-ups never substitute for external review" />
            </div>
            {self.note && <p className="mt-2 text-[11px] text-muted">{self.note}</p>}
          </div>

          {/* System 2 — personal prediction calibration (frozen forecasts vs outcomes).
              Six metrics reported separately; never collapsed into one verdict. */}
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Your prediction calibration · frozen forecasts vs outcomes</p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label="Brier score (headline)" value={predictions.brier != null ? predictions.brier.toFixed(2) : "—"} tone={predictions.brier != null && predictions.brier < 0.25 ? "good" : predictions.brier != null && predictions.brier > 0.25 ? "warn" : "default"} hint={`lower is better · chance = 0.25 · ${predictions.scored} scored`} />
              <Stat label="Average confidence bias" value={predictions.averageConfidenceBias != null ? `${predictions.averageConfidenceBias > 0 ? "+" : ""}${Math.round(predictions.averageConfidenceBias * 100)}%` : "—"} hint={predictions.averageConfidenceBias == null ? undefined : predictions.averageConfidenceBias > 0 ? "overconfident on average — drift only, not quality" : predictions.averageConfidenceBias < 0 ? "underconfident on average — drift only, not quality" : "balanced on average — says nothing about quality"} />
              <Stat label="Discrimination" value={predictions.discriminationValue != null ? `${Math.round(predictions.discriminationValue * 100)}%` : "—"} hint="higher probabilities separating hits from misses · needs ≥5 each side" />
              <Stat
                label="Landed"
                value={predictions.happenedRate != null ? pct(predictions.happenedRate) : "—"}
                hint={
                  predictions.happenedCi && predictions.stage === "descriptive"
                    ? `95% plausible range ${Math.round(predictions.happenedCi[0] * 100)}–${Math.round(predictions.happenedCi[1] * 100)}%`
                    : `${predictions.happenedRate != null ? "n=" + predictions.scored : "not enough history yet"}`
                }
              />
              <Stat label="Brier trajectory" value={predictions.trajectory.improvement != null ? `${predictions.trajectory.improvement > 0 ? "−" : "+"}${Math.abs(Math.round(predictions.trajectory.improvement * 100))} pts` : "—"} tone={predictions.trajectory.improvement != null && predictions.trajectory.improvement > 0 ? "good" : "default"} hint={predictions.trajectory.n >= 6 ? "early vs later predictions · early sign, not proof" : `needs 6+ scored (${predictions.trajectory.n} so far)`} />
              <Stat label="Resolution coverage" value={predictions.funnel.coverage != null ? pct(predictions.funnel.coverage) : "—"} tone={predictions.funnel.coverage != null && predictions.funnel.coverage < 0.5 ? "warn" : "default"} hint="resolved ÷ matured — low coverage means rates lean on what got resolved" />
            </div>
            {/* Probability-band reliability stays visible as its own table */}
            {predictions.stage === "descriptive" && (
              <div className="mt-3 grid grid-cols-4 gap-2">
                {predictions.bands.map((b) => (
                  <div key={b.key} className="rounded-lg border border-border bg-background px-2 py-1.5 text-center">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-muted">{b.label}</p>
                    <p className="mt-0.5 text-xs tabular-nums">{b.n > 0 && b.happenedRate != null ? pct(b.happenedRate) : "—"}</p>
                    <p className="text-[10px] text-muted tabular-nums">n={b.n}</p>
                  </div>
                ))}
              </div>
            )}
            <CalibrationChart bands={predictions.bands} />
            <DomainCalibrationCard calibration={domains} />
            <p className="mt-2 text-[11px] leading-relaxed text-muted">{predictions.headline}</p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              {predictions.funnel.made} made ({predictions.funnel.withdrawn} withdrawn before maturity, counted never scored) · {predictions.funnel.matured} matured · {predictions.funnel.resolved} resolved{predictions.funnel.partial ? ` · ${predictions.funnel.partial} partial` : ""} · {predictions.funnel.unresolved} unresolved · {predictions.funnel.couldNotTest} could not be tested
              {/* The v2 contract promises the uninformative count is visible
                  exactly like withdrawn: these are predictions that look like
                  commitments but cannot be scored, and leaving them out lets
                  the denominator quietly improve. */}
              {predictions.funnel.uninformative > 0 && ` · ${predictions.funnel.uninformative} too vague to score`}
            </p>
            {predictions.uninformative.note && (
              <p className="mt-1 text-[11px] leading-relaxed text-muted">{predictions.uninformative.note}</p>
            )}
            {predictions.notes.map((n, i) => <p key={i} className="mt-1 text-[11px] text-muted">{n}</p>)}
          </div>

          {/* Longitudinal loop */}
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Correction &amp; retirement loop</p>
            {outcomeNote && (
              <p className="mt-1 text-[11px] leading-relaxed text-muted">
                {outcomeNote}
              </p>
            )}
            {outcome.reviewed >= 4 && outcome.supportedRate != null && (
              <p className="mt-1 text-[11px] leading-relaxed text-muted">
                {outcome.reviewed} reviewed reflections · supported-rate{" "}
                <span className="font-medium tabular-nums">{Math.round(outcome.supportedRate * 100)}%</span>
                {outcome.rejectedRate != null && (
                  <span> · rejected-rate <span className="font-medium tabular-nums">{Math.round(outcome.rejectedRate * 100)}%</span></span>
                )}
                {outcome.patternStability != null && (
                  <span> · pattern stability <span className="font-medium tabular-nums">{outcome.patternStability.toFixed(2)}</span> (Jaccard across time halves)</span>
                )}
              </p>
            )}
            <p className="mt-2 text-[11px] leading-relaxed text-muted">{CLINICAL_DISCLAIMER}</p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label="Corrections that stuck" value={persistence.tracked ? pct(persistence.persistenceRate) : "—"} hint={persistence.tracked ? `${persistence.fullyStopped}/${persistence.tracked} permanently stopped` : "reject an interpretation to track this"} />
              <Stat label="Patterns stayed supported" value={validation.remainedSupported ? String(validation.remainedSupported) : "—"} hint={validation.unreviewed ? `${validation.unreviewed} awaiting follow-up` : undefined} />
              <Stat label="Retired (rejected / stale)" value={`${validation.retiredByUser} / ${staleCount}`} hint={`${validation.active} active patterns`} />
              <Stat label="Median pattern lifespan" value={validation.medianLifespanDays != null ? `${validation.medianLifespanDays}d` : "—"} hint="first → last supporting evidence" />
              <Stat label="User-confirmed patterns" value={pct(validation.userConfirmedShare)} tone={validation.userConfirmedShare != null && validation.userConfirmedShare < 0.25 && validation.patternsTracked > 0 ? "warn" : "default"} hint={`${validation.userConfirmedBacked} verified · ${validation.systemInferredOnly} inferred only`} />
              <Stat label="Insufficient-evidence flags" value={String(thinCount)} tone={thinCount > 0 ? "warn" : "default"} hint={thinCount > 0 ? "shown as tentative, never settled" : "all patterns clear the floor"} />
            </div>

            {/* The individual patterns behind those counts. buildPatternEvidences
                already ranks by effectiveStrength (frequency × decay), so a
                pattern seen often but not for months sorts below a fresher one —
                a distinction the aggregate counts above cannot show. */}
            {evidences.length > 0 && (
              <details className="mt-4">
                <summary className="cursor-pointer text-[11px] font-medium uppercase tracking-wide text-muted">
                  What Reflect treats as established ({evidences.length})
                </summary>
                <p className="mt-2 text-[11px] leading-relaxed text-muted">
                  Ranked by how much weight each currently carries. Frequency alone does not
                  decide it — evidence fades, so a pattern that has not recurred recently counts
                  for less however often it appeared.
                </p>
                <ul className="mt-2 flex flex-col gap-2">
                  {evidences.map((ev) => (
                    <li key={ev.key} className="rounded-lg border border-border bg-background/40 p-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 text-xs font-medium leading-snug">{ev.label}</p>
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] ${
                            ev.status === "established"
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700"
                              : ev.status === "expired"
                                ? "border-border bg-border/50 text-muted"
                                : "border-amber-500/30 bg-amber-500/10 text-amber-700"
                          }`}
                        >
                          {PATTERN_STATUS_LABEL[ev.status]}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-muted">
                        {ev.observations} reading{ev.observations === 1 ? "" : "s"}
                        {ev.recencyDays != null && ` · last seen ${ev.recencyDays}d ago`}
                        {ev.timespanDays != null && ` · across ${ev.timespanDays}d`}
                        {ev.contradictoryInstances.length > 0 && ` · ${ev.contradictoryInstances.length} contradicted it`}
                      </p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                        Weight now {(ev.effectiveStrength * 100).toFixed(0)}%
                        {ev.decay < 0.99 && ` — down from ${(ev.strength * 100).toFixed(0)}% before evidence aged`}
                        {ev.confidence < ev.strength && ` · ${(ev.strength * 100 - ev.confidence * 100).toFixed(0)} points lost to contradiction`}
                      </p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
