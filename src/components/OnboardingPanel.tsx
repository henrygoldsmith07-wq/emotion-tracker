"use client";

import {
  FIRST_RUN_COPY,
  ONBOARDING_CAPABILITIES,
  ONBOARDING_LIMITS,
  ONBOARDING_REQUIREMENTS,
  ONBOARDING_STEPS,
} from "@/lib/productContract";

// OnboardingPanel — what Reflect needs before it can say anything about your
// own reading.
//
// Deliberately NOT a feature tour, and deliberately not a gate: the primary
// "start a reflection" action stays on screen and stays usable while this is
// open (the same rule the entry form already follows). The value here is
// setting the contract — a user who never learns that a falsifier and an
// answer are what make evidence possible will write careful reflections and
// conclude Reflect is broken, because nothing will ever come back.
//
// It appears until dismissed, and never returns once there is a reflection to
// work with: by then the loop has demonstrated itself better than copy can.

interface Props {
  onDismiss: () => void;
}

export default function OnboardingPanel({ onDismiss }: Props) {
  return (
    <section
      aria-labelledby="onboarding-title"
      data-testid="onboarding-panel"
      className="rounded-2xl border border-border bg-card p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          {/* h1, not h2: this panel is the topmost content on a first run and
              sits directly above HomeView's own h1. An h2 here would make the
              page start at level 2 and skip straight to level 1 below it —
              a broken outline for anyone navigating by heading. */}
          <h1 id="onboarding-title" className="text-base font-semibold tracking-tight">
            How Reflect earns its answers
          </h1>
          <p className="mt-1 text-sm italic leading-relaxed text-muted">{FIRST_RUN_COPY}</p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-muted hover:bg-card-hover hover:text-foreground"
        >
          Got it
        </button>
      </div>

      <ol className="mt-4 flex flex-col gap-3">
        {ONBOARDING_STEPS.map((step, i) => (
          <li key={step.title} className="flex gap-3">
            <span
              aria-hidden="true"
              className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/10 text-[11px] font-semibold text-accent"
            >
              {i + 1}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium leading-snug">{step.title}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">{step.detail}</p>
            </div>
          </li>
        ))}
      </ol>

      {/* Sub-sections step down to h2 directly under the panel's h1. h3 here
          would skip a level and fail the document's heading order. */}
      <div className="mt-5 grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
            Before Reflect can say anything
          </h2>
          <ul className="mt-2 flex flex-col gap-1.5">
            {ONBOARDING_REQUIREMENTS.map((item) => (
              <li key={item} className="text-xs leading-relaxed text-muted">
                · {item}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
            What it will not do
          </h2>
          <ul className="mt-2 flex flex-col gap-1.5">
            {ONBOARDING_LIMITS.map((item) => (
              <li key={item} className="text-xs leading-relaxed text-muted">
                · {item}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* The one thing Reflect can do for you beyond the loop. Stated once,
          here, where the contract is set — rather than pushed at the user
          from the home screen, which leads with the loop on purpose. */}
      {ONBOARDING_CAPABILITIES.length > 0 && (
        <div className="mt-4 border-t border-border pt-4">
          <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
            And one thing it can
          </h2>
          <ul className="mt-2 flex flex-col gap-1.5">
            {ONBOARDING_CAPABILITIES.map((item) => (
              <li key={item} className="text-xs leading-relaxed text-muted">
                · {item}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}