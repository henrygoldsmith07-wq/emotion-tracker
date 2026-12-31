"use client";

import { useState } from "react";
import type { ReflectionContext } from "@/lib/types";
import { CONTEXT_DIMENSIONS, type ContextDimension } from "@/lib/contextTags";

// ContextPicker — four rows of chips, one tap each, all optional.
//
// The fastest possible structured context: tap a chip to set it, tap again to
// clear, or type a short custom value on dimensions that allow it. Never a
// required step, never more than one interaction per dimension.

export default function ContextPicker({
  context,
  onChange,
  compact = false,
}: {
  context: ReflectionContext;
  onChange: (next: ReflectionContext) => void;
  compact?: boolean;
}) {
  const [customDraft, setCustomDraft] = useState<Partial<Record<ContextDimension, string>>>({});

  function setDimension(key: ContextDimension, value: string | null): void {
    onChange({ ...context, [key]: value });
  }

  return (
    <section aria-label="Context tags (optional)" className={`rounded-2xl border border-border bg-card ${compact ? "p-3.5" : "p-4"}`}>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
          Context <span className="font-normal normal-case tracking-normal">(optional — helps Reflect learn where things happen)</span>
        </h3>
      </div>
      <div className={`mt-3 flex flex-col ${compact ? "gap-2.5" : "gap-3.5"}`}>
        {CONTEXT_DIMENSIONS.map((dim) => {
          const current = context[dim.key] ?? null;
          const isCustom = current != null && !dim.chips.some((c) => c.value === current);
          return (
            <fieldset key={dim.key} data-testid={`context-${dim.key}`}>
              <legend className="text-xs font-medium text-muted">{dim.label}</legend>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {dim.chips.map((chip) => {
                  const active = current === chip.value;
                  return (
                    <button
                      key={chip.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setDimension(dim.key, active ? null : chip.value)}
                      className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                        active
                          ? "border-accent bg-accent text-onaccent"
                          : "border-border bg-background text-muted hover:bg-card-hover hover:text-foreground"
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
                {dim.allowCustom && (
                  isCustom ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-accent bg-accent px-2.5 py-1 text-xs font-medium text-onaccent">
                      {current}
                      <button
                        type="button"
                        aria-label={`Clear ${dim.label.toLowerCase()} tag`}
                        onClick={() => {
                          setCustomDraft((d) => ({ ...d, [dim.key]: "" }));
                          setDimension(dim.key, null);
                        }}
                        className="rounded-full px-1 text-white/80 hover:text-white"
                      >
                        ×
                      </button>
                    </span>
                  ) : (
                    <input
                      type="text"
                      aria-label={`Custom ${dim.label.toLowerCase()} tag`}
                      placeholder="+ custom"
                      maxLength={30}
                      value={customDraft[dim.key] ?? ""}
                      onChange={(e) => setCustomDraft((d) => ({ ...d, [dim.key]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const value = (customDraft[dim.key] ?? "").trim();
                          if (value) {
                            setDimension(dim.key, value);
                            setCustomDraft((d) => ({ ...d, [dim.key]: "" }));
                          }
                        }
                      }}
                      className="w-24 rounded-full border border-dashed border-border bg-background px-2.5 py-1 text-xs outline-none placeholder:text-muted/60 focus:border-accent"
                    />
                  )
                )}
              </div>
            </fieldset>
          );
        })}
      </div>
    </section>
  );
}
