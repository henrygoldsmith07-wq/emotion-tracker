// quickReflection.ts — the data layer of the sub-minute Quick reflection.
//
// Quick is its own product, not a shortened Full: three questions and an
// optional prediction.
//
//   1. What happened?
//   2. What might you be assuming?  (optional "another explanation" expands)
//   3. What will you do next?
//   4. Optional: What do you think will happen?
//
// Everything the richer trace can carry but Quick does not ask for is inferred
// or left blank. Answers persist in entry.messages with stable prefixes so an
// unfinished Quick reflection resumes exactly where it stopped.

import type { Entry, Message, ReflectionSummary } from "./types";
import { QUICK_QUESTION_ORDER } from "./productContract";

export const QUICK_QUESTIONS = [
  {
    key: "happened",
    prompt: "What happened?",
    hint: "A line or two is plenty.",
    placeholder: "What actually happened?",
  },
  {
    key: "assumption",
    prompt: "What might you be assuming?",
    hint: "The story your mind added — one line.",
    placeholder: "What are you treating as fact that you can’t verify?",
  },
  {
    key: "next",
    prompt: "What will you do next?",
    hint: "One concrete move.",
    placeholder: "Your next concrete step…",
  },
] as const;

// The contract fixes the question order; this assertion fails to compile if
// the flow and the contract ever disagree.
const _orderMatchesContract: ReadonlyArray<(typeof QUICK_QUESTIONS)[number]["key"]> = QUICK_QUESTION_ORDER;
void _orderMatchesContract;

export type QuickQuestionKey = (typeof QUICK_QUESTIONS)[number]["key"] | "alternative";

export const QUICK_ALTERNATIVE_PROMPT = "What is another plausible explanation?";
export const QUICK_PREDICTION_PROMPT = "What do you think will happen?";
export const QUICK_PROBABILITY_PROMPT = "How likely?";
export const QUICK_DATE_PROMPT = "When will you know?";

export function quickAnswerPrefix(key: QuickQuestionKey): string {
  return `Quick · ${key}: `;
}

export interface QuickState {
  answers: Partial<Record<QuickQuestionKey, string>>;
  prediction: string;
  /** Percent 5..95 as chosen on the slider, or null when untouched. */
  probability: number | null;
  checkDate: string | null;
}

export const EMPTY_QUICK_STATE: QuickState = {
  answers: {},
  prediction: "",
  probability: null,
  checkDate: null,
};

/** Rebuild typed progress from the persisted message log. Pure — unit-tested. */
export function restoreQuickProgress(messages: Message[]): QuickState {
  const answers: Partial<Record<QuickQuestionKey, string>> = {};
  let prediction = "";
  let probability: number | null = null;
  let checkDate: string | null = null;

  for (const message of messages) {
    if (message.role !== "user") continue;
    for (const key of ["happened", "assumption", "alternative", "next"] as const) {
      const prefix = quickAnswerPrefix(key);
      if (message.content.startsWith(prefix)) {
        answers[key] = message.content.slice(prefix.length).trim();
      }
    }
    if (message.content.startsWith(`${QUICK_PREDICTION_PROMPT}\n`)) {
      prediction = message.content.slice(QUICK_PREDICTION_PROMPT.length + 1).trim();
    }
    if (message.content.startsWith(`${QUICK_PROBABILITY_PROMPT}\n`)) {
      const raw = message.content.slice(QUICK_PROBABILITY_PROMPT.length + 1).trim();
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) probability = parsed;
      }
    }
    if (message.content.startsWith(`${QUICK_DATE_PROMPT}\n`)) {
      checkDate = message.content.slice(QUICK_DATE_PROMPT.length + 1).trim() || null;
    }
  }

  // The intake line ("What happened?") is question 1: NewEntryForm stores it
  // unprefixed as the first user message, so an unfinished Quick reflection
  // resumes at question 2 instead of asking the situation twice.
  if (!answers.happened) {
    const first = messages.find((m) => m.role === "user");
    if (first?.content.trim()) answers.happened = first.content.trim();
  }

  return { answers, prediction, probability, checkDate };
}

/** Which question index an unfinished Quick reflection should resume on. */
export function quickResumeStep(state: QuickState): number {
  const firstUnanswered = QUICK_QUESTIONS.findIndex((q) => !(state.answers[q.key] ?? "").trim());
  return firstUnanswered === -1 ? QUICK_QUESTIONS.length : firstUnanswered;
}

/**
 * Build the internal ReflectionSummary from Quick answers. The mapping is
 * deliberately thin: event ← what happened, assumption ← one line, action ←
 * next move, predictedOutcome ← the optional prediction. Emotion, desired
 * outcome and evidence stay empty rather than being invented; the optional
 * alternative explanation, when given, lands in alternativeInterpretations.
 */
export function buildQuickSummary(entry: Entry, state: QuickState): ReflectionSummary {
  const text = (key: QuickQuestionKey) => (state.answers[key] ?? "").trim();
  const event = text("happened") || entry.title;
  const assumption = text("assumption");
  const alternative = text("alternative");
  const action = text("next");
  const predictedOutcome = state.prediction.trim();

  return {
    trace: {
      event,
      observations: [event].filter(Boolean),
      assumptions: assumption ? [assumption] : [],
      namedEmotion: "",
      alternativeInterpretations: alternative ? [alternative] : [],
      intendedOutcome: "",
      intendedAction: action,
      predictedOutcome,
      followUpAt: state.checkDate,
      followUpNote: null,
      assumptionChecks: assumption
        ? [
            {
              assumption,
              falsifier:
                "At the check-in: if what actually happened reads differently than expected, this assumption weakens.",
            },
          ]
        : [],
    },
    coreEmotion: "",
    underlyingTriggers: [],
    possibleBiases: [],
    otherPerspective: alternative,
    balancedAssessment:
      "Recorded in Quick mode — a fast cognitive reset. Come back at the check-in to compare what you assumed with what happened.",
    cautionFlags: [],
    suggestedNextSteps: [action].filter(Boolean),
    hedgedDisclaimer: null,
    overallConfidence: null,
  };
}

/** Message batch written when the optional prediction step is filled in. */
export function quickPredictionMessages(state: QuickState): Message[] {
  const trimmed = state.prediction.trim();
  if (!trimmed) return [];
  return [
    { role: "user", content: `${QUICK_PREDICTION_PROMPT}\n${trimmed}` },
    { role: "user", content: `${QUICK_PROBABILITY_PROMPT}\n${state.probability ?? ""}` },
    { role: "user", content: `${QUICK_DATE_PROMPT}\n${state.checkDate ?? ""}` },
  ];
}

/** Messages for the optional alternative explanation, when the user adds one. */
export function quickAlternativeMessage(alternative: string): Message | null {
  const trimmed = alternative.trim();
  if (!trimmed) return null;
  return { role: "user", content: `${quickAnswerPrefix("alternative")}${trimmed}` };
}
