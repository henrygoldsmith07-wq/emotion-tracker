import { describe, it, expect, vi } from "vitest";
import {
  REFLECT_JOB_BOXES,
  REFLECT_JOB_PIPELINE_LABEL,
  REFLECT_JOB_TAGLINE,
  FIRST_RUN_COPY,
  HANDWRITTEN_THRESHOLD,
  handwrittenCount,
  aiUnlocked,
  remainingForUnlock,
  aiLockedCopy,
  toFiveBoxes,
  NOTIFICATION_POLICY,
  allowsNotification,
  requestPulseOptInWithConfirm,
} from "./reflectJob";
import type { Entry, StructuredTrace } from "./types";

function handEntry(id: string, content = "what happened by hand"): Entry {
  return {
    id,
    createdAt: new Date().toISOString(),
    title: content.slice(0, 30),
    messages: [{ role: "user", content }],
    status: "in_progress",
    summary: null,
  };
}

function trace(): StructuredTrace {
  return {
    event: "Manager gave brief feedback.",
    observations: ["Manager said 'needs more detail'"],
    assumptions: ["They think I'm incompetent"],
    namedEmotion: "shame",
    alternativeInterpretations: ["Manager wanted quicker handovers"],
    intendedOutcome: "Feel trusted",
    intendedAction: "Ask for one example",
    predictedOutcome: "They'll give one example.",
    followUpAt: "2026-01-20",
    followUpNote: null,
  };
}

describe("ReflectJob contract", () => {
  it("is five boxes only, in order", () => {
    expect([...REFLECT_JOB_BOXES]).toEqual(["event", "assumptions", "alternatives", "action", "follow-up"]);
    expect(REFLECT_JOB_PIPELINE_LABEL).toBe("event → assumptions → alternatives → action → follow-up");
  });

  it("states the job: facts vs guesses, one next action", () => {
    expect(REFLECT_JOB_TAGLINE).toMatch(/separate facts from guesses/i);
    expect(REFLECT_JOB_TAGLINE).toMatch(/one next action/i);
  });

  it("first-run copy frames a notebook, not a clinician", () => {
    expect(FIRST_RUN_COPY).toBe("this is a notebook, not a clinician.");
  });

  it("keeps AI off until three hand-written entries", () => {
    expect(HANDWRITTEN_THRESHOLD).toBe(3);
    expect(aiUnlocked([])).toBe(false);
    expect(aiUnlocked([handEntry("1"), handEntry("2")])).toBe(false);
    expect(aiUnlocked([handEntry("1"), handEntry("2"), handEntry("3")])).toBe(true);
    expect(remainingForUnlock([handEntry("1")])).toBe(2);
    expect(remainingForUnlock([handEntry("1"), handEntry("2"), handEntry("3"), handEntry("4")])).toBe(0);
  });

  it("counts only entries the user actually wrote", () => {
    expect(handwrittenCount([handEntry("1", "   "), { ...handEntry("2"), messages: [] }])).toBe(0);
    expect(handwrittenCount([handEntry("1"), handEntry("2", "second")])).toBe(2);
  });

  it("explains the lock with a remaining count", () => {
    expect(aiLockedCopy([handEntry("1")])).toMatch(/1.*to go|2 to go/);
    expect(aiLockedCopy([handEntry("1")])).toMatch(/five boxes/i);
  });

  it("maps the internal trace onto five boxes (facts stay with event)", () => {
    const five = toFiveBoxes(trace());
    expect(five.event).toBe("Manager gave brief feedback.");
    expect(five.eventFacts).toEqual(["Manager said 'needs more detail'"]);
    expect(five.assumptions).toEqual(["They think I'm incompetent"]);
    expect(five.alternatives).toEqual(["Manager wanted quicker handovers"]);
    expect(five.action).toBe("Ask for one example");
    expect(five.followUpAt).toBe("2026-01-20");
  });

  it("allows only the follow-up reminder as a notification", () => {
    expect(NOTIFICATION_POLICY).toBe("follow-up-only");
    expect(allowsNotification("follow-up")).toBe(true);
    expect(allowsNotification("marketing")).toBe(false);
    expect(allowsNotification("social")).toBe(false);
    expect(allowsNotification("product")).toBe(false);
    expect(allowsNotification("reminder-other")).toBe(false);
  });

  it("Pulse needs a second explicit yes — single yes is not enough", () => {
    const setOptIn = vi.fn();
    // Second dialog declined → no opt-in.
    expect(requestPulseOptInWithConfirm(false, () => false, setOptIn)).toBe(false);
    expect(setOptIn).not.toHaveBeenCalled();
    // Both yeses → opt-in.
    expect(requestPulseOptInWithConfirm(false, () => true, setOptIn)).toBe(true);
    expect(setOptIn).toHaveBeenCalledWith(true);
  });

  it("Pulse double-confirm never throws the caller's storage write on decline", () => {
    const setOptIn = vi.fn(() => { throw new Error("storage blocked"); });
    // Decline path must not touch storage at all.
    expect(requestPulseOptInWithConfirm(false, () => false, setOptIn)).toBe(false);
    expect(setOptIn).not.toHaveBeenCalled();
  });
});
