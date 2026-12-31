"use client";

import { useState } from "react";
import type { Entry } from "@/lib/types";
import { ASK_SUGGESTIONS, askEvidence, type EvidenceAnswer } from "@/lib/askEvidence";

// AskYourEvidence — ask your own journal a question and get grounded answers.
//
// Retrieval + counts + examples + explicit uncertainty. Never advice, never
// invented patterns: when the data cannot answer, the response says so. All
// local — the question never leaves this browser.

export default function AskYourEvidence({
  entries,
  corrections = [],
  onSelect,
}: {
  entries: Entry[];
  /** User-rejected interpretations — never resurface in answers. */
  corrections?: import("@/lib/corrections").Correction[];
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState<EvidenceAnswer | null>(null);

  function ask(q: string): void {
    setQuery(q);
    setAnswer(askEvidence(entries, q, corrections));
  }

  return (
    <section aria-labelledby="ask-heading" className="rounded-2xl border border-border bg-card p-4" data-testid="ask-evidence">
      <h2 id="ask-heading" className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">
        Ask your evidence
      </h2>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        Ask a question about your own record. Answers are grounded in your reflections and
        Reality Checks — counts and examples, not advice. Everything stays on this device.
      </p>

      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) ask(query.trim());
        }}
      >
        <label htmlFor="ask-input" className="sr-only">Ask a question about your evidence</label>
        <input
          id="ask-input"
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="e.g. When have I assumed people were annoyed with me?"
          className="min-w-0 flex-1 rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none placeholder:text-muted/60 focus:border-accent focus:ring-2 focus:ring-accent/20"
        />
        <button
          type="submit"
          disabled={!query.trim()}
          className="rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-onaccent hover:bg-accent-hover disabled:opacity-40"
        >
          Ask
        </button>
      </form>

      {!answer && (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {ASK_SUGGESTIONS.map((suggestion) => (
            <li key={suggestion}>
              <button
                type="button"
                onClick={() => ask(suggestion)}
                className="rounded-full border border-border bg-background px-2.5 py-1 text-xs text-muted hover:bg-card-hover hover:text-foreground"
              >
                {suggestion}
              </button>
            </li>
          ))}
        </ul>
      )}

      {answer && (
        <div className="mt-4 flex flex-col gap-3" role="status" data-testid="ask-answer">
          <p className={`text-sm leading-relaxed ${answer.insufficient ? "text-muted" : ""}`}>
            {answer.answer}
          </p>

          {(answer.counts.checked > 0 || answer.counts.unresolved > 0) && (
            <div className="flex flex-wrap gap-2">
              {answer.counts.checked > 0 && (
                <span className="rounded-full border border-border bg-background px-2.5 py-1 text-[11px] text-muted">
                  {answer.counts.checked} checked
                </span>
              )}
              {answer.counts.contradicted > 0 && (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-700">
                  {answer.counts.contradicted} contradicted
                </span>
              )}
              {answer.counts.supported > 0 && (
                <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-700">
                  {answer.counts.supported} supported
                </span>
              )}
              {answer.counts.unresolved > 0 && (
                <span className="rounded-full border border-border bg-background px-2.5 py-1 text-[11px] text-muted">
                  {answer.counts.unresolved} unresolved
                </span>
              )}
            </div>
          )}

          {answer.examples.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {answer.examples.map((example) => (
                <li key={example.entryId}>
                  <button
                    type="button"
                    onClick={() => onSelect(example.entryId)}
                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-left hover:bg-card-hover"
                  >
                    <p className="text-xs leading-relaxed">{example.label}</p>
                    {example.outcome && (
                      <p className="mt-0.5 text-[11px] text-muted">
                        {new Date(example.date).toLocaleDateString(undefined, { month: "short", day: "numeric" })} · {example.outcome}
                      </p>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <p className="text-[11px] leading-relaxed text-muted">{answer.uncertainty}</p>
        </div>
      )}
    </section>
  );
}
