"use client";

import type { Entry } from "@/lib/types";
import { buildWeeklyReview, type WeeklyReview } from "@/lib/weeklyReview";

// WeeklyReviewCard — the compact, verified weekly summary.
//
// Every line is derived from Reality Checks, resolved predictions, recorded
// actions and corrections — never generated prose. Sections with no evidence
// this week stay out rather than padding the card.

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-background px-3.5 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{title}</p>
      <div className="mt-1 text-sm leading-relaxed">{children}</div>
    </div>
  );
}

export default function WeeklyReviewCard({
  entries,
  corrections = [],
  correctionsCount = 0,
  onSelect,
}: {
  entries: Entry[];
  /** User-rejected interpretations — excluded from lesson/watch claims. */
  corrections?: import("@/lib/corrections").Correction[];
  correctionsCount?: number;
  onSelect: (id: string) => void;
}) {
  const review: WeeklyReview = buildWeeklyReview(entries, correctionsCount, new Date(), corrections);

  return (
    <section aria-labelledby="weekly-heading" className="rounded-2xl border border-border bg-card p-4" data-testid="weekly-review">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="weekly-heading" className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">
          This week
        </h2>
        <p className="text-[11px] text-muted">
          {review.window.start.toLocaleDateString(undefined, { day: "numeric", month: "short" })} –{" "}
          {review.window.end.toLocaleDateString(undefined, { day: "numeric", month: "short" })}
          {review.checkIns > 0 && ` · ${review.checkIns} check-in${review.checkIns === 1 ? "" : "s"}`}
        </p>
      </div>

      {review.emptyWeek ? (
        <p className="mt-2 text-sm leading-relaxed text-muted">
          No Reality Checks or predictions this week. The review fills in when the loop closes — outcomes,
          not journal volume, are what it reads.
        </p>
      ) : (
        <div className="mt-3 flex flex-col gap-2.5">
          {review.topLesson && (
            <Section title="What reality taught you">
              <p className="font-medium">{review.topLesson.text}</p>
              <p className="mt-1 text-xs text-muted">{review.topLesson.evidence}</p>
              <button
                type="button"
                onClick={() => review.topLesson && onSelect(review.topLesson.entryIds[0])}
                className="mt-1.5 text-xs font-medium text-accent underline decoration-dotted underline-offset-2"
              >
                Open the reflection{review.topLesson.entryIds.length === 1 ? "" : "s"}
              </button>
            </Section>
          )}

          {review.watchAssumption && (
            <Section title="One assumption worth watching">
              <p className="font-medium">{review.watchAssumption.text}</p>
              <p className="mt-1 text-xs text-muted">{review.watchAssumption.evidence}</p>
              <button
                type="button"
                onClick={() => review.watchAssumption && onSelect(review.watchAssumption.entryIds[0])}
                className="mt-1.5 text-xs font-medium text-accent underline decoration-dotted underline-offset-2"
              >
                See where it appeared
              </button>
            </Section>
          )}

          <Section title="Predictions">
            <p>
              {review.predictions.made} made{review.predictions.resolved > 0 && (
                <> · {review.predictions.correct} landed · {review.predictions.partial} partly · {review.predictions.incorrect} missed</>
              )}
              {review.predictions.open > 0 && <> · {review.predictions.open} still open</>}
            </p>
          </Section>

          {review.whatWorked && (
            <Section title="What worked">
              <p>{review.whatWorked.text}</p>
              <p className="mt-1 text-xs text-muted">
                {review.whatWorked.evidence} {review.whatWorked.caveat}
              </p>
            </Section>
          )}

          {review.openQuestions.length > 0 && (
            <Section title="Open questions">
              <ul className="list-disc space-y-1 pl-5">
                {review.openQuestions.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
            </Section>
          )}

          {review.nextExperiment && (
            <Section title="Next experiment">
              <p>{review.nextExperiment}</p>
            </Section>
          )}
        </div>
      )}
    </section>
  );
}
