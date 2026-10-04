"use client";

import type { PredictionRecord, StructuredTrace } from "@/lib/types";
import { isFuturePredictionWindow } from "@/lib/predictionPolicy";
import { isNoPredictionCaptured } from "@/lib/validation";
import { isDue } from "./summaryUi";

/**
 * The five boxes, in order: Event → Assumptions → Alternatives → Action →
 * Follow-up.
 *
 * This is deliberately the loudest thing on the completed-reflection screen.
 * Everything else Reflect knows — bias readings, falsification checks,
 * evidence links, confidence numbers — is real and worth keeping, but it is
 * scaffolding for calibration, not the reflection itself, and showing it
 * unprompted is what makes a five-box tool feel like a form.
 *
 * Two rules shape what lands in each box:
 *  - An empty box says so in one line instead of rendering a blank panel. The
 *    model said "this reading may involve mind-reading" is a guess; if the user
 *    named no assumptions, that is the honest answer, not an omission.
 *  - Nothing here is rewritten. Every string is the user's or the model's own.
 */
export default function FiveBoxSummary({
  trace,
  prediction,
  predictedOutcome,
}: {
  trace: StructuredTrace;
  /** Frozen commitment, when one exists — used only to show when to check back. */
  prediction?: PredictionRecord | null;
  /** Free-text prediction from the trace, used before anything is locked. */
  predictedOutcome?: string | null;
}) {
  const assumptions = trace.assumptions.filter((a) => a.trim());
  const alternatives = trace.alternativeInterpretations.filter((a) => a.trim());
  const observationCount = trace.observations.filter((o) => o.trim()).length;
  const followUp = prediction?.windowEndsAt ?? trace.followUpAt ?? null;
  const followUpDue = isDue(followUp);
  const awaitingForecast = !prediction && isFuturePredictionWindow(followUp);

  return (
    <section aria-labelledby="five-box-heading" className="rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
        <h2 id="five-box-heading" className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          Five boxes — structured trace
        </h2>
        <div>
          <p className="text-[11px] text-muted">event → assumptions → alternatives → action → follow-up</p>
          <p className="text-[11px] text-muted">
            {observationCount > 0 ? `${observationCount} observation${observationCount === 1 ? "" : "s"} recorded` : "No observations recorded"}
          </p>
        </div>
      </div>

      <ol className="flex flex-col gap-2.5 p-4">
        <FiveBoxStep index={1} label="Event" hint="what happened, before any interpretation">
          {trace.event?.trim() ? (
            <p>{trace.event}</p>
          ) : (
            <Empty>No event was written for this reflection.</Empty>
          )}
          <Labeled label="Observations (facts only)">
            <TextOrEmpty
              items={trace.observations.filter((o) => o.trim())}
              empty="No observations separated out for this reflection."
            />
          </Labeled>
        </FiveBoxStep>

        <FiveBoxStep index={2} label="Assumptions" hint="what you treated as fact but could not check yet">
          <Labeled label="Assumptions to check">
            <TextOrEmpty
              items={assumptions}
              empty="No assumptions named — either the reading was plain observation, or none were asked for."
            />
          </Labeled>
        </FiveBoxStep>

        <FiveBoxStep index={3} label="Alternatives" hint="other readings of the same situation">
          <TextOrEmpty
            items={alternatives}
            empty="No alternative readings were offered for this reflection."
          />
        </FiveBoxStep>

        <FiveBoxStep index={4} label="Action" hint="what you intend to do, and what you want out of it">
          <div className="flex flex-col gap-2">
            <div className="grid gap-2 sm:grid-cols-2">
              <Mini label="Next step" value={trace.intendedAction} />
              <Mini label="Wanting" value={trace.intendedOutcome} />
            </div>
            {predictedOutcome?.trim() && (
              <div className="rounded-lg border border-accent/20 bg-accent/5 px-3 py-2">
                <p className="text-[11px] font-medium uppercase tracking-wide text-accent">
                  What I expected to happen
                </p>
                {isNoPredictionCaptured(predictedOutcome) ? (
                  <p className="mt-0.5 text-sm leading-relaxed text-muted">
                    Nothing was captured here — there is no prediction to test against reality in this reflection.
                  </p>
                ) : (
                  <p className="mt-0.5 text-sm leading-relaxed">{predictedOutcome}</p>
                )}
              </div>
            )}
          </div>
        </FiveBoxStep>

        <FiveBoxStep index={5} label="Follow-up" hint="when to come back and check this against reality">
          {followUp ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm">
                Check back on <span className="font-medium">{followUp}</span>.
              </p>
              {followUpDue ? (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                  Due now
                </span>
              ) : (
                awaitingForecast && (
                  <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-muted">
                    No probability locked yet
                  </span>
                )
              )}
            </div>
          ) : (
            <Empty>No check-in date set — set one so this prediction can be tested.</Empty>
          )}
          {trace.followUpNote?.trim() && (
            <p className="mt-2 rounded-lg border border-border bg-background px-3 py-2 text-sm">
              <span className="text-xs font-medium text-muted">Note:</span> {trace.followUpNote}
            </p>
          )}
        </FiveBoxStep>
      </ol>
    </section>
  );
}

function FiveBoxStep({
  index,
  label,
  hint,
  children,
}: {
  index: number;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <li className="rounded-xl border border-border bg-background px-3.5 py-3">
      <div className="flex items-baseline gap-2">
        <span
          aria-hidden="true"
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/15 text-[11px] font-semibold tabular-nums text-accent"
        >
          {index}
        </span>
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          <span className="sr-only">Box {index} of 5: </span>
          {label}
        </h3>
        {hint && <span className="hidden text-[11px] text-muted/70 sm:inline">{hint}</span>}
      </div>
      <div className="mt-1.5 pl-7 text-sm leading-relaxed">{children}</div>
    </li>
  );
}

function Mini({ label, value }: { label: string; value?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-0.5 text-sm">{value?.trim() || <span className="text-muted">—</span>}</p>
    </div>
  );
}

/**
 * Names what a list contains, and — for the two lists that matter most here —
 * states the rule that separates them. The user's ability to tell an
 * observation from an inference is the single most useful thing this screen
 * does, so that rule is written next to the list rather than buried in a
 * tooltip or a settings page.
 */
function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mt-2">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted">{label}</p>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}

function TextOrEmpty({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <Empty>{empty}</Empty>;
  return (
    <ul className="list-disc space-y-1 pl-5">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted">{children}</p>;
}
