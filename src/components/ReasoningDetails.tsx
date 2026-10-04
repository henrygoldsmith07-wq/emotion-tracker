"use client";

import { useMemo } from "react";
import type { BiasFlag, Entry, ReflectionSummary } from "@/lib/types";
import { evidenceLinksFor } from "@/lib/longitudinal";
import { patternKey, type Correction } from "@/lib/corrections";
import { confidenceLanguage } from "@/lib/confidence";
import { Disclosure, BulletList } from "./summaryUi";

/**
 * Everything Reflect can reason about, behind one disclosure.
 *
 * Confidence scores, bias readings with evidence for/against, falsification
 * checks, evidence links, the other side's perspective, caution flags and next
 * steps are all genuinely useful — but none of them is the reflection. A user
 * opening a finished reflection wants to re-read what they wrote, not be handed
 * a confidence score before they have had a chance to form their own view.
 *
 * Nothing here is removed or degraded: the bias flags stay dismissable, the
 * evidence stays linked, the confidence number is still shown. It simply waits
 * to be asked for.
 */
export default function ReasoningDetails({
  summary,
  entry,
  corrections,
  dismissedBiasKeys,
  onDismissPattern,
}: {
  summary: ReflectionSummary;
  /** Needed by evidenceLinksFor, which reads the full entry. */
  entry: Entry;
  corrections: Correction[];
  /** Session-scoped dismissals, unioned with the persisted ones. */
  dismissedBiasKeys: string[];
  onDismissPattern?: (bias: BiasFlag) => void;
}) {
  const trace = summary.trace;
  const evidenceLinks = useMemo(() => evidenceLinksFor(entry), [entry]);

  const visibleBiases = summary.possibleBiases.filter((bias) => {
    const key = patternKey({ kind: "bias", label: bias.type });
    return !dismissedBiasKeys.includes(key) && !corrections.some((c) => c.key === key);
  });

  const linkedObservations = evidenceLinks.filter((l) => l.linkedAssumptions.length || l.linkedAlternatives.length);
  const assumptionChecks = trace.assumptionChecks ?? [];

  return (
    <div className="flex flex-col gap-3">
      <Disclosure summary="Evidence & reasoning" hint="how Reflect read this, and what backs it up">
        <div className="flex flex-col gap-5">
          <Subheading>Observations</Subheading>
          <BulletList items={trace.observations} />
          {trace.observations.length === 0 && <Muted>No observations were recorded.</Muted>}

          <Subheading>What actually triggered it</Subheading>
          <BulletList items={summary.underlyingTriggers} />
          {summary.underlyingTriggers.length === 0 && <Muted>No triggers recorded.</Muted>}

          {assumptionChecks.length > 0 && (
            <>
              <Subheading>How each reading could be proven wrong</Subheading>
              <ul className="flex flex-col gap-2">
                {assumptionChecks.map((check, i) => (
                  <li key={i} className="rounded-lg border border-border bg-background px-3 py-2 text-xs leading-relaxed">
                    <span className="font-medium text-foreground">If {check.falsifier}</span>
                    <span className="text-muted"> — then “{truncate(check.assumption, 80)}” weakens.</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {linkedObservations.length > 0 && (
            <>
              <Subheading>Evidence-linked observations</Subheading>
              <p className="-mt-2 text-xs text-muted">Which facts support which assumptions or alternatives.</p>
              <div className="flex flex-col gap-2">
                {linkedObservations.slice(0, 6).map((link, i) => (
                  <div key={i} className="rounded-lg border border-border bg-background px-3 py-2 text-xs">
                    <p className="text-sm font-medium">“{truncate(link.observation, 90)}”</p>
                    {link.linkedAssumptions.length > 0 && (
                      <p className="mt-1 text-muted">→ assumption: {truncate(link.linkedAssumptions[0], 80)}</p>
                    )}
                    {link.linkedAlternatives.length > 0 && (
                      <p className="text-muted">→ also fits: {truncate(link.linkedAlternatives[0], 80)}</p>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}

          {visibleBiases.length > 0 && (
            <>
              <Subheading>Patterns to consider (tentative, not diagnoses)</Subheading>
              <ul className="flex flex-col gap-3">
                {visibleBiases.map((bias, i) => {
                  const language = confidenceLanguage(bias.confidence);
                  return (
                    <li key={i} className="rounded-xl border border-review/30 bg-reviewsoft px-3.5 py-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="font-medium text-review">{bias.type}</span>
                        <span className="text-xs font-medium text-muted">{language.label}</span>
                      </div>
                      <p className="mt-1 text-sm text-foreground">{bias.description}</p>
                      <p className="mt-1 text-xs italic text-muted">{language.detail}</p>
                      <EvidenceList label="Evidence for this reading" items={bias.evidenceFor} />
                      <EvidenceList label="Evidence against" items={bias.evidenceAgainst} />
                      {onDismissPattern && (
                        <button
                          type="button"
                          onClick={() => onDismissPattern(bias)}
                          className="mt-3 text-xs text-muted underline decoration-dotted underline-offset-2 hover:text-foreground"
                        >
                          Stop showing this pattern
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {summary.hedgedDisclaimer && (
                <p className="rounded-lg border border-review/20 bg-reviewsoft/60 px-3 py-2 text-xs italic leading-relaxed text-muted">
                  {summary.hedgedDisclaimer}
                </p>
              )}
            </>
          )}

          <Subheading>How the other side might see it</Subheading>
          <p className="-mt-2 text-sm">{summary.otherPerspective}</p>

          <Subheading>Honest assessment</Subheading>
          <p className="-mt-2 text-sm">{summary.balancedAssessment}</p>

          {summary.cautionFlags.length > 0 && (
            <>
              <Subheading>Pause before you act on these</Subheading>
              <ul className="flex flex-col gap-2">
                {summary.cautionFlags.map((flag, i) => (
                  <li key={i} className="rounded-xl border border-danger/30 bg-dangersoft px-3.5 py-2.5 text-sm">
                    {flag}
                  </li>
                ))}
              </ul>
            </>
          )}

          <Subheading>Sensible next steps</Subheading>
          <BulletList items={summary.suggestedNextSteps} />
        </div>
      </Disclosure>

      <Disclosure summary="Calibration & confidence" hint="what Reflect claimed, and how that claim is measured">
        <div className="flex flex-col gap-4">
          <div className="grid gap-2 sm:grid-cols-2">
            <Stat
              label="Reflect's confidence in this reading"
              value={
                typeof summary.overallConfidence === "number"
                  ? `${confidenceLanguage(summary.overallConfidence).label} · ${Math.round(summary.overallConfidence * 100)}%`
                  : "Not recorded"
              }
              note={
                typeof summary.overallConfidence === "number"
                  ? "Measured against follow-up outcomes in Patterns. A number here is a claim, not a result."
                  : "This reflection predates confidence recording."
              }
            />
            <Stat
              label="Assumptions checked later"
              value={summary.trace.assumptions.length === 0 ? "None named" : String(summary.trace.assumptions.length)}
              note="Each one can be marked supported or unsupported at your Reality Check, which is what sharpens Reflect's picture over time."
            />
          </div>
          <p className="text-xs leading-relaxed text-muted">
            Confidence is never self-flattering: it is only ever compared against what you later record actually
            happening. If the numbers here look strong and your outcomes disagree, Patterns will say so.
          </p>
        </div>
      </Disclosure>
    </div>
  );
}

function Subheading({ children }: { children: React.ReactNode }) {
  return (
    <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted">{children}</h4>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <p className="-mt-3 text-sm text-muted">{children}</p>;
}

function EvidenceList({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-2">
      <p className="text-xs font-medium text-muted">{label}</p>
      <BulletList items={items} className="text-sm" />
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-lg border border-border bg-background px-3 py-2.5">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-0.5 text-sm font-medium">{value}</p>
      <p className="mt-0.5 text-[11px] leading-relaxed text-muted">{note}</p>
    </div>
  );
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
