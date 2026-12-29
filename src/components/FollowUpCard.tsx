"use client";

import { useState } from "react";
import type { StructuredTrace } from "@/lib/types";
import { dateAfterDays } from "@/lib/localDate";
import { FOLLOW_UP_DELAYS } from "@/lib/followUp";
import { displayDate, inputClassShort } from "./summaryUi";

/**
 * Scheduling the check-in — the one thing Reflect is allowed to remind you
 * about. Setting a date is what turns a prediction from a feeling into
 * something that can be marked right or wrong later.
 *
 * The date defaults to empty rather than a preset: silently booking the user
 * into "three days from now" invents a commitment they did not make.
 */
export default function FollowUpCard({
  trace,
  onFollowUp,
}: {
  trace: StructuredTrace;
  onFollowUp?: (at: string | null, note: string | null) => void;
}) {
  const current = trace.followUpAt ?? "";
  // A stored value can be free text ("tomorrow"). Only offer it as a date input
  // value when it really is one, or the field silently rewrites the user's words.
  const asDate = /^\d{4}-\d{2}-\d{2}/.test(current) ? current.slice(0, 10) : "";
  const [date, setDate] = useState(asDate);
  const [note, setNote] = useState(trace.followUpNote ?? "");

  if (!onFollowUp) return null;
  const dirty = date !== asDate || note !== (trace.followUpNote ?? "");

  return (
    <section aria-label="Schedule your check-in" className="rounded-xl border border-border bg-card px-4 py-3">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">Check in on this</h3>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Date</span>
          <input
            type="date"
            value={date}
            min={dateAfterDays(0)}
            onChange={(e) => setDate(e.target.value)}
            aria-describedby="follow-up-due"
            className={inputClassShort}
          />
        </label>
        <span id="follow-up-due" className="pb-2 text-[11px] text-muted">
          {date ? `Due ${displayDate(date)}` : "No date set"}
        </span>
        <div className="flex flex-wrap gap-1.5 pb-0.5">
          {FOLLOW_UP_DELAYS.map((delay) => (
            <button
              key={delay.days}
              type="button"
              onClick={() => setDate(dateAfterDays(delay.days))}
              className="rounded-full border border-border bg-background px-2.5 py-1 text-[11px] text-muted hover:bg-card-hover"
            >
              {delay.label}
            </button>
          ))}
          {asDate && (
            <button
              type="button"
              onClick={() => setDate("")}
              className="rounded-full border border-border bg-background px-2.5 py-1 text-[11px] text-muted hover:bg-card-hover"
            >
              Clear
            </button>
          )}
        </div>
      </div>
      <label className="mt-2 flex flex-col gap-1">
        <span className="text-xs font-medium text-muted">Note to your future self (optional)</span>
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What to look for when you come back"
          maxLength={500}
          className={inputClassShort + " w-full"}
        />
      </label>
      <div className="mt-2.5 flex items-center gap-2">
        <button
          type="button"
          disabled={!dirty}
          onClick={() => onFollowUp(date || null, note.trim() || null)}
          className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-onaccent hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Save check-in
        </button>
        {dirty && <span className="text-[11px] text-muted">Unsaved</span>}
      </div>
    </section>
  );
}
