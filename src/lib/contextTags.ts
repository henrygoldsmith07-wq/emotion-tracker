// contextTags.ts — the four optional chip dimensions.
//
// Extremely fast, entirely optional structured context. The point is NOT an
// activity tracker; it is what makes evidence-backed learning possible:
// "assumptions over text were contradicted more often than face-to-face ones"
// is only answerable when situations carry a how/where/who/state label.
//
// All values are user-picked chips (plus a small free-text "other"), reusable
// and editable, stored on Entry.context.

export type ContextDimension = "situation" | "interaction" | "people" | "state";

export interface ContextChip {
  value: string;
  label: string;
}

export interface ContextDimensionDef {
  key: ContextDimension;
  label: string;
  question: string;
  chips: ContextChip[];
  /** Allow a short custom value beyond the chips. */
  allowCustom: boolean;
}

export const CONTEXT_DIMENSIONS: ContextDimensionDef[] = [
  {
    key: "situation",
    label: "Where",
    question: "Where did this happen?",
    chips: [
      { value: "school", label: "school" },
      { value: "social", label: "social" },
      { value: "family", label: "family" },
      { value: "work", label: "work" },
      { value: "sport", label: "sport" },
      { value: "online", label: "online" },
      { value: "other", label: "other" },
    ],
    allowCustom: true,
  },
  {
    key: "interaction",
    label: "How",
    question: "How did it happen?",
    chips: [
      { value: "in-person", label: "in person" },
      { value: "text", label: "text / message" },
      { value: "call", label: "call" },
      { value: "group", label: "group" },
      { value: "alone", label: "alone" },
    ],
    allowCustom: true,
  },
  {
    key: "people",
    label: "Who",
    question: "Who was involved?",
    chips: [
      { value: "friend", label: "friend" },
      { value: "family", label: "family" },
      { value: "teacher", label: "teacher" },
      { value: "colleague", label: "colleague" },
      { value: "stranger", label: "stranger" },
      { value: "other", label: "other" },
    ],
    allowCustom: true,
  },
  {
    key: "state",
    label: "State",
    question: "What state were you in?",
    chips: [
      { value: "tired", label: "tired" },
      { value: "rushed", label: "rushed" },
      { value: "stressed", label: "stressed" },
      { value: "calm", label: "calm" },
      { value: "hungry", label: "hungry" },
      { value: "other", label: "other" },
    ],
    allowCustom: true,
  },
];

export function dimensionByKey(key: ContextDimension): ContextDimensionDef {
  return CONTEXT_DIMENSIONS.find((d) => d.key === key)!;
}

/** Display label for a stored value (falls back to the raw text). */
export function contextValueLabel(key: ContextDimension, value: string | null | undefined): string | null {
  if (!value) return null;
  const chip = dimensionByKey(key).chips.find((c) => c.value === value);
  return chip ? chip.label : value;
}

/** One-line human summary of an entry's context, or null when untagged. */
export function contextSummary(context: {
  situation?: string | null;
  interaction?: string | null;
  people?: string | null;
  state?: string | null;
} | null | undefined): string | null {
  if (!context) return null;
  const parts: string[] = [];
  for (const dim of CONTEXT_DIMENSIONS) {
    const label = contextValueLabel(dim.key, context[dim.key]);
    if (label) parts.push(label);
  }
  return parts.length ? parts.join(" · ") : null;
}
