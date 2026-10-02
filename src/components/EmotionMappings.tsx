"use client";

import { useState } from "react";
import type { Entry } from "@/lib/types";
import {
  EMOTION_FAMILIES,
  emotionKey,
  matchEmotion,
  suggestMappings,
} from "@/lib/emotions";
import { useEmotionOverrides } from "@/lib/emotionOverrides";
import { inputClassShort } from "./summaryUi";

/**
 * "Your words, your grouping."
 *
 * Reflect counts "worried" and "nervous" as one feeling so a single experience
 * is not split in two, but that is a guess made by a fixed list. This panel is
 * where the user settles it: map a word they use onto a family Reflect knows,
 * onto a label only they use, or leave it standing alone entirely.
 *
 * The panel deliberately shows *why* something is being suggested — a word is
 * only offered once it has actually been used, and it says how often. An
 * unexplained list of the user's own feelings, presented for correction, reads
 * as a diagnosis, which is exactly what this app refuses to be.
 */
export default function EmotionMappings({ entries }: { entries: Entry[] }) {
  const { overrides, setOverride, removeOverride } = useEmotionOverrides();
  // Suggestions are recomputed against the current overrides, so mapping a word
  // drops it out of the list instead of lingering as a resolved item.
  const suggestions = suggestMappings(entries, overrides, 2);
  const [draft, setDraft] = useState<Record<string, string>>({});

  const families = EMOTION_FAMILIES.map((f) => f.canonical);

  return (
    <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="emotion-words-title">
      <h2 id="emotion-words-title" className="text-sm font-semibold">Your words for feelings</h2>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        Reflect keeps the exact word you wrote on every reflection. To stop the
        same feeling being counted twice, it groups some words together when
        summarising. That grouping is a guess — correct it here and the Patterns
        screen will use your version.
      </p>

      {suggestions.length === 0 && Object.keys(overrides).length === 0 ? (
        <p className="mt-3 rounded-lg border border-border bg-background px-3 py-2 text-sm text-muted">
          Nothing to map yet. Words appear here once you have used the same one at
          least twice and Reflect does not already recognise it.
        </p>
      ) : null}

      {suggestions.length > 0 && (
        <div className="mt-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Words you use that Reflect does not recognise
          </h3>
          <ul className="mt-2 space-y-2">
            {suggestions.map((s) => {
              const key = emotionKey(s.raw);
              const value = draft[key] ?? "";
              return (
                <li key={s.raw} className="rounded-lg border border-border bg-background px-3 py-2">
                  <p className="text-sm">
                    &ldquo;{s.raw}&rdquo;
                    <span className="ml-1.5 text-[11px] text-muted">
                      used {s.count} times
                    </span>
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <label className="flex flex-1 flex-col gap-1 min-w-[12rem]">
                      <span className="text-[11px] text-muted">Count it as</span>
                      <input
                        type="text"
                        list="emotion-family-options"
                        value={value}
                        placeholder="leave alone, or type your own label"
                        maxLength={60}
                        onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
                        className={inputClassShort + " w-full"}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        if (!value.trim()) return;
                        setOverride(s.raw, value);
                        setDraft((d) => {
                          const next = { ...d };
                          delete next[key];
                          return next;
                        });
                      }}
                      disabled={!value.trim()}
                      className="self-end rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Save
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          <datalist id="emotion-family-options">
            {families.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>
      )}

      {Object.keys(overrides).length > 0 && (
        <div className="mt-4">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Mappings you have set
          </h3>
          <ul className="mt-2 space-y-1.5">
            {Object.entries(overrides).map(([raw, canonical]) => (
              <li
                key={raw}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-1.5"
              >
                <span className="text-sm">
                  &ldquo;{raw}&rdquo; <span className="text-muted">counts as</span>{" "}
                  <strong className="font-medium">{canonical}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => removeOverride(raw)}
                  className="text-[11px] text-muted underline underline-offset-2 hover:text-foreground"
                >
                  remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {suggestions.length > 0 && (
        <p className="mt-3 text-[11px] leading-relaxed text-muted">
          You can also keep a word exactly as it is — clear the box and save nothing.
          Reflect will report it under your own wording rather than forcing it into
          a category.
        </p>
      )}
    </section>
  );
}

/** Exported for the Patterns screen: does this label currently match a family? */
export function isRecognised(raw: string, overrides: Parameters<typeof matchEmotion>[1]): boolean {
  return matchEmotion(raw, overrides).source !== "own";
}
