import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  reminderForDue,
  isRemindersOptIn,
  setRemindersOptIn,
  lastReminderDate,
  markReminderSent,
  notificationsSupported,
  REMINDERS_LAST_SENT_KEY,
} from "./reminders";
import type { Entry, PredictionRecord } from "./types";

// Noon on 20 March, LOCAL. The reminder's anti-nag key is a local calendar
// day, so the instant it is derived from has to be a local one too — 12:00Z
// is exactly midnight in Auckland, where "today" is then the 21st.
const NOW = new Date(2026, 2, 20, 12, 0, 0);

function entry(id: string, over: Partial<Entry> = {}): Entry {
  return {
    id,
    createdAt: "2026-03-01T09:00:00.000Z",
    title: id,
    messages: [{ role: "user", content: "x" }],
    status: "complete",
    summary: null,
    ...over,
  };
}

/** A locked prediction whose window closed before NOW, with no outcome — the
 *  canonical "came due and was never checked" state. */
function dueEntry(id: string): Entry {
  const prediction: PredictionRecord = {
    schemaVersion: 2,
    id: `p-${id}`,
    entryId: id,
    createdAt: "2026-03-01T09:00:00.000Z",
    statement: "She will move the deadline",
    targetOutcome: "She moves the deadline to Friday",
    windowEndsAt: "2026-03-10",
    confidence: 0.7,
    resolutionRule: null,
    direction: null,
    contextTag: null,
    outcome: null,
    resolvedAt: null,
    notes: null,
    withdrawnAt: null,
    scoringVersion: 2,
  };
  return entry(id, {
    summary: {
      trace: {
        event: "Standup feedback",
        observations: [],
        assumptions: ["They think I'm incompetent"],
        namedEmotion: "shame",
        alternativeInterpretations: [],
        intendedOutcome: "",
        intendedAction: "",
        predictedOutcome: "",
        followUpAt: null,
        followUpNote: null,
      },
      coreEmotion: "shame",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    prediction,
  });
}

const send = (entries: Entry[], over: Partial<Parameters<typeof reminderForDue>[1]> = {}) =>
  reminderForDue(entries, { now: NOW, permission: "granted", optedIn: true, lastSent: null, ...over });

describe("follow-up reminder policy", () => {
  it("sends when something is due, opted in, and permitted", () => {
    const decision = send([dueEntry("a")]);
    expect(decision.shouldNotify).toBe(true);
    expect(decision.reason).toBe("send");
    expect(decision.dueCount).toBe(1);
    expect(decision.title).toMatch(/one question/i);
  });

  it("counts multiple due questions", () => {
    const decision = send([dueEntry("a"), dueEntry("b")]);
    expect(decision.dueCount).toBe(2);
    expect(decision.title).toContain("2");
  });

  // The whole point of a reminder is that it is the ONLY notification allowed.
  it("never fires for a reflection that is merely unfinished", () => {
    const unfinished = entry("u", { status: "in_progress" });
    expect(send([unfinished]).reason).toBe("nothing-due");
    expect(send([unfinished]).shouldNotify).toBe(false);
  });

  it("never fires with nothing due, even when opted in and permitted", () => {
    expect(send([entry("plain")]).reason).toBe("nothing-due");
  });

  it("stays silent unless the user opted in", () => {
    const decision = send([dueEntry("a")], { optedIn: false });
    expect(decision.shouldNotify).toBe(false);
    expect(decision.reason).toBe("not-opted-in");
  });

  it("stays silent without permission, and says so distinctly from opting out", () => {
    const decision = send([dueEntry("a")], { permission: "denied" });
    expect(decision.shouldNotify).toBe(false);
    expect(decision.reason).toBe("no-permission");
  });

  it("will not nag twice on the same local day", () => {
    const decision = send([dueEntry("a")], { lastSent: "2026-03-20" });
    expect(decision.shouldNotify).toBe(false);
    expect(decision.reason).toBe("already-sent-today");
  });

  it("sends again the next day while the question is still open", () => {
    const decision = send([dueEntry("a")], { lastSent: "2026-03-19" });
    expect(decision.shouldNotify).toBe(true);
  });

  // A lock-screen body must not quote the journal.
  it("names the count without quoting any reflection text", () => {
    const decision = send([dueEntry("a")]);
    const body = decision.body ?? "";
    expect(body).not.toContain("incompetent");
    expect(body).not.toContain("deadline");
    expect(decision.title).not.toContain("incompetent");
  });

  it("uses a stable tag so notifications replace rather than stack", () => {
    expect(send([dueEntry("a")]).tag).toBe(send([dueEntry("a"), dueEntry("b")]).tag);
  });
});

describe("reminder opt-in storage", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to off", () => {
    expect(isRemindersOptIn()).toBe(false);
  });

  it("round-trips the opt-in", () => {
    setRemindersOptIn(true);
    expect(isRemindersOptIn()).toBe(true);
    setRemindersOptIn(false);
    expect(isRemindersOptIn()).toBe(false);
  });

  // Turning reminders off then on must not be silently suppressed by a date
  // recorded before the user changed their mind.
  it("clears the anti-nag date when reminders are turned off", () => {
    setRemindersOptIn(true);
    markReminderSent(NOW);
    expect(lastReminderDate()).toBe("2026-03-20");
    setRemindersOptIn(false);
    expect(lastReminderDate()).toBeNull();
    expect(window.localStorage.getItem(REMINDERS_LAST_SENT_KEY)).toBeNull();
  });

  it("treats a blocked-storage environment as off rather than throwing", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("blocked");
      },
    });
    expect(isRemindersOptIn()).toBe(false);
    expect(() => setRemindersOptIn(true)).not.toThrow();
  });
});

describe("notification support detection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports unsupported when the API is absent", () => {
    vi.stubGlobal("window", {});
    expect(notificationsSupported()).toBe(false);
  });

  it("reports supported when the API is present", () => {
    vi.stubGlobal("window", { Notification: function () {} });
    expect(notificationsSupported()).toBe(true);
  });
});
