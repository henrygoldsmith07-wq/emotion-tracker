"use client";

import { useMemo } from "react";
import type { Entry } from "@/lib/types";
import { openRealityChecks } from "@/lib/realityChecks";
import { RealityCheckCard } from "./RealityCheckCard";

// CheckView — the worklist of everything reality can answer right now.
//
// This screen used to be a copy of Home: when any check was due, the Check tab
// rendered <HomeView> with the same props, so two of the five navigation
// destinations were byte-identical in exactly the state a user spends most of
// their time in. It was also capped at three items, with the remainder
// deferred to History — a worklist that hides work.
//
// Check is now its own screen and shows every open check, oldest deadline
// first, with the reflection each one came from. Home keeps its three most
// pressing because Home has a different job: it is a front door, not a queue.

export default function CheckView({ entries, onRealityCheck, onNew }: {
  entries: Entry[];
  onRealityCheck: (id: string) => void;
  onNew: () => void;
}) {
  // One queue pass per entries change; parent re-renders (which fire on every
  // keystroke anywhere in the app shell) must not re-run the whole
  // reality-check pipeline just to re-render the same worklist.
  const due = useMemo(() => openRealityChecks(entries), [entries]);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-8 p-6 animate-fade-in sm:p-8" data-testid="check-view">
      <section aria-labelledby="check-title">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-amber-700">Reality check</p>
        <h1 id="check-title" className="mt-1 text-2xl font-semibold tracking-tight">
          {due.length === 1 ? "1 thing to check" : `${due.length} things to check`}
        </h1>
        <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted">
          Each one is a question you wrote before you knew the answer. Comparing what you
          assumed with what actually happened is where the learning happens — usually
          under a minute each.
        </p>
      </section>

      <ul className="flex flex-col gap-3">
        {due.map((item) => (
          <RealityCheckCard
            key={item.check.id}
            item={item}
            onRealityCheck={onRealityCheck}
            entryTitle={item.entry.title}
          />
        ))}
      </ul>

      <button
        type="button"
        onClick={onNew}
        className="self-start rounded-xl border border-border px-4 py-2 text-sm text-muted hover:bg-card-hover hover:text-foreground"
      >
        Write a new reflection instead →
      </button>
    </div>
  );
}