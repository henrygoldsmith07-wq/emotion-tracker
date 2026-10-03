import { describe, expect, it } from "vitest";
import type { Entry, Message } from "./types";
import {
  buildQuickSummary,
  quickAnswerPrefix,
  QUICK_QUESTIONS,
  quickPredictionMessages,
  quickResumeStep,
  restoreQuickProgress,
  type QuickState,
} from "./quickReflection";

function entryWith(messages: Message[]): Entry {
  return {
    id: "e1",
    createdAt: "2026-10-01T10:00:00.000Z",
    title: "A friend replied late",
    messages,
    summary: null,
    status: "in_progress",
    mode: "quick",
    reflectionEngine: "local",
  };
}

const answered: QuickState = {
  answers: {
    happened: "They replied the next day.",
    assumption: "They are avoiding me.",
    next: "Ask them directly.",
  },
  prediction: "They will reply tomorrow.",
  probability: 70,
  checkDate: "2026-10-05",
};

function answeredMessages(): Message[] {
  return QUICK_QUESTIONS.map((q) => ({
    role: "user" as const,
    content: `${quickAnswerPrefix(q.key)}${answered.answers[q.key]}`,
  }));
}

describe("quickReflection progress persistence", () => {
  it("is a three-question flow", () => {
    expect(QUICK_QUESTIONS.map((q) => q.key)).toEqual(["happened", "assumption", "next"]);
  });

  it("restores typed answers from the message log", () => {
    const state = restoreQuickProgress(answeredMessages());
    expect(state.answers).toEqual(answered.answers);
  });

  it("restores the optional prediction step, including probability and date", () => {
    const messages = [
      ...answeredMessages(),
      ...quickPredictionMessages(answered),
    ];
    const state = restoreQuickProgress(messages);
    expect(state.prediction).toBe("They will reply tomorrow.");
    expect(state.probability).toBe(70);
    expect(state.checkDate).toBe("2026-10-05");
  });

  it("resumes an unfinished Quick reflection at the first unanswered question", () => {
    const partial = answeredMessages().slice(0, 1);
    const state = restoreQuickProgress(partial);
    expect(quickResumeStep(state)).toBe(1);
  });

  it("resumes at the prediction step when all three questions are answered", () => {
    const state = restoreQuickProgress(answeredMessages());
    expect(quickResumeStep(state)).toBe(QUICK_QUESTIONS.length);
  });

  it("ignores an empty probability marker instead of treating it as zero", () => {
    const messages: Message[] = [
      ...answeredMessages(),
      { role: "user", content: `What do you think will happen?\nTomorrow.` },
      { role: "user", content: "How likely?\n" },
    ];
    const state = restoreQuickProgress(messages);
    expect(state.probability).toBeNull();
  });

  it("emits no prediction messages when the step is skipped", () => {
    expect(quickPredictionMessages({ ...answered, prediction: "" })).toEqual([]);
  });

  it("restores an optional alternative explanation without requiring it", () => {
    const messages: Message[] = [
      ...answeredMessages(),
      { role: "user", content: `${quickAnswerPrefix("alternative")}They were travelling.` },
    ];
    const state = restoreQuickProgress(messages);
    expect(state.answers.alternative).toBe("They were travelling.");
  });
});

describe("quick vs full remain distinct products", () => {
  it("maps exactly the three core questions into the trace", () => {
    const summary = buildQuickSummary(entryWith([]), answered);
    expect(summary.trace.event).toBe("They replied the next day.");
    expect(summary.trace.assumptions).toEqual(["They are avoiding me."]);
    expect(summary.trace.intendedAction).toBe("Ask them directly.");
  });

  it("does not require or invent secondary fields", () => {
    const summary = buildQuickSummary(entryWith([]), answered);
    expect(summary.coreEmotion).toBe("");
    expect(summary.trace.namedEmotion).toBe("");
    expect(summary.trace.intendedOutcome).toBe("");
    expect(summary.trace.alternativeInterpretations).toEqual([]);
    expect(summary.possibleBiases).toEqual([]);
  });

  it("carries the optional alternative explanation when given", () => {
    const summary = buildQuickSummary(entryWith([]), {
      ...answered,
      answers: { ...answered.answers, alternative: "They were travelling." },
    });
    expect(summary.trace.alternativeInterpretations).toEqual(["They were travelling."]);
    expect(summary.otherPerspective).toBe("They were travelling.");
  });

  it("carries the optional prediction and check-in date", () => {
    const summary = buildQuickSummary(entryWith([]), answered);
    expect(summary.trace.predictedOutcome).toBe("They will reply tomorrow.");
    expect(summary.trace.followUpAt).toBe("2026-10-05");
  });

  it("works with no prediction at all", () => {
    const state: QuickState = { ...answered, prediction: "", probability: null, checkDate: null };
    const summary = buildQuickSummary(entryWith([]), state);
    expect(summary.trace.predictedOutcome).toBe("");
    expect(summary.trace.followUpAt).toBeNull();
    expect(summary.trace.assumptions.length).toBe(1);
  });

  it("falls back to the entry title when the situation answer is missing", () => {
    const summary = buildQuickSummary(entryWith([]), {
      ...answered,
      answers: { ...answered.answers, happened: "" },
    });
    expect(summary.trace.event).toBe("A friend replied late");
  });
});
