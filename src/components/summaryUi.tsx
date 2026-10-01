"use client";

import type { LongitudinalReview, PredictionDirection, PredictionRating, PredictionOutcome } from "@/lib/types";

/** Follow-up closeness wording → write-once outcome resolution. */
export const RATING_TO_OUTCOME: Record<Exclude<PredictionRating, "not_testable">, PredictionOutcome> = {
  accurate: "happened",
  partial: "partial",
  inaccurate: "not_happened",
};

export const RATING_LABELS: Record<PredictionRating, string> = {
  accurate: "Landed",
  partial: "Partly",
  inaccurate: "Missed",
  not_testable: "Couldn't test",
};

export const DIRECTION_LABELS: Record<PredictionDirection, string> = {
  improve: "Expected better",
  worsen: "Expected worse",
  no_change: "Expected no change",
};

export function ratingTone(r: PredictionRating): string {
  if (r === "accurate") return "bg-emerald-500/15 text-emerald-700 border-emerald-500/30";
  if (r === "partial") return "bg-sky-500/15 text-sky-700 border-sky-500/30";
  if (r === "inaccurate") return "bg-amber-500/15 text-amber-700 border-amber-500/30";
  return "bg-zinc-500/15 text-zinc-600 border-zinc-500/30";
}

export function verdictLabel(v: LongitudinalReview["assumptionVerdict"]): string {
  if (v === "supported") return "Assumption supported";
  if (v === "unsupported") return "Assumption unsupported";
  if (v === "partial") return "Partially supported";
  if (v === "unclear") return "Unclear";
  return v ?? "";
}

export function verdictTone(v: LongitudinalReview["assumptionVerdict"]): string {
  if (v === "supported") return "bg-amber-500/15 text-amber-700 border-amber-500/30";
  if (v === "unsupported") return "bg-emerald-500/15 text-emerald-700 border-emerald-500/30";
  if (v === "partial") return "bg-sky-500/15 text-sky-700 border-sky-500/30";
  return "bg-zinc-500/15 text-zinc-600 border-zinc-500/30";
}

/** True when a follow-up date is today or earlier. Day-granular on purpose:
 *  a check-in is due for the whole day it was scheduled, not from one instant. */
export function isDue(dateStr: string | null): boolean {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return d.getTime() <= today.getTime();
}

/** Human date, falling back to the raw string when it is free text like
 *  "tomorrow" rather than an ISO date. */
export function displayDate(value: string | null): string {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export const inputClass =
  "w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted/50 focus:border-accent focus:ring-2 focus:ring-accent/20";

export const inputClassShort =
  "rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted/50 focus:border-accent focus:ring-2 focus:ring-accent/20";

/** One of the five boxes. Numbers are rendered so the model is readable at a
 *  glance rather than being five unlabelled paragraphs. */
export function FiveBox({
  index,
  label,
  hint,
  children,
  muted = false,
}: {
  index: number;
  label: string;
  hint?: string;
  children: React.ReactNode;
  muted?: boolean;
}) {
  return (
    <li className={`rounded-xl border px-3.5 py-3 ${muted ? "border-border bg-background" : "border-border bg-card"}`}>
      <div className="flex items-baseline gap-2">
        <span
          aria-hidden="true"
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/15 text-[11px] font-semibold tabular-nums text-accent"
        >
          {index}
        </span>
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          <span className="sr-only">Step {index}: </span>
          {label}
        </h4>
      </div>
      {hint && <p className="mt-0.5 pl-7 text-[11px] text-muted">{hint}</p>}
      <div className="mt-1.5 pl-7 text-sm leading-relaxed">{children}</div>
    </li>
  );
}

/** Progressive-disclosure container. Everything Reflect can reason about —
 *  evidence, bias readings, calibration numbers — lives inside one of these,
 *  so the everyday screen stays five boxes. */
export function Disclosure({
  summary,
  defaultOpen = false,
  children,
  hint,
}: {
  summary: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <details open={defaultOpen} className="rounded-xl border border-border bg-card">
      <summary className="cursor-pointer list-none px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
        {summary}
        {hint && <span className="ml-2 font-normal normal-case tracking-normal text-muted/80">{hint}</span>}
      </summary>
      <div className="border-t border-border px-4 py-4">{children}</div>
    </details>
  );
}

export function BulletList({ items, className = "" }: { items: readonly string[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <ul className={`list-disc space-y-1 pl-5 ${className}`}>
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}
