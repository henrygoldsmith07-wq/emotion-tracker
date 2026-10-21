// reminders.ts — the follow-up reminder, which is the only notification this
// product is allowed to send.
//
// WHY THIS EXISTS
// `allowsNotification("follow-up") === true` has been in reflectJob.ts since
// the start, and productContract.ts declares NOTIFICATION_POLICY =
// "follow-up-only". Both are tested. Neither was ever wired to anything that
// delivers a notification, so the product advertised the one nudge it is
// permitted to send and sent none.
//
// That matters more here than it would elsewhere. The headline metric is the
// closed-loop rate — completed Reality Checks ÷ eligible reflections — and
// docs/product-validation.md says a user who writes one reflection and closes
// it beats one who writes daily and never returns. The loop only closes if
// the user comes back, and the app cannot remind them while it is closed.
// Everything else in this codebase is downstream of that return.
//
// DESIGN CONSTRAINTS (deliberate, and enforced by the functions below)
// - Opt-in, default off. Never inferred, never bundled with another consent.
// - The only trigger is a due Reality Check. Not "you haven't written today",
//   not a streak, not re-engagement — a question the user wrote and reality
//   can now answer.
// - One notification per day at most, keyed on the local date, so a due item
//   cannot nag on every page load.
// - Counts only. The body names how many questions are waiting and never
//   quotes reflection text — a notification is rendered on a lock screen.
// - Nothing leaves the device: this uses the Notification API, not a push
//   service, so there is no server, no subscription and no payload.

import type { Entry } from "./types";
import { openRealityChecks } from "./realityChecks";
import { allowsNotification } from "./reflectJob";
import { localIsoDate } from "./localDate";

/** Opt-in flag. Absent or anything other than "1" means off. */
export const REMINDERS_OPT_IN_KEY = "reflectRemindersOptIn";
/** Local date (YYYY-MM-DD) of the last delivered reminder — the anti-nag key. */
export const REMINDERS_LAST_SENT_KEY = "reflectRemindersLastSent";

export interface ReminderDecision {
  shouldNotify: boolean;
  /** Machine-readable reason, so the UI can explain why nothing was sent. */
  reason: "no-permission" | "not-opted-in" | "nothing-due" | "already-sent-today" | "send";
  title: string | null;
  body: string | null;
  /** Notification tag — replaces rather than stacks. */
  tag: string | null;
  /** How many questions are waiting. */
  dueCount: number;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function isRemindersOptIn(): boolean {
  const s = storage();
  if (!s) return false;
  try {
    return s.getItem(REMINDERS_OPT_IN_KEY) === "1";
  } catch {
    return false;
  }
}

export function setRemindersOptIn(on: boolean): void {
  const s = storage();
  if (!s) return;
  try {
    if (on) s.setItem(REMINDERS_OPT_IN_KEY, "1");
    else {
      s.removeItem(REMINDERS_OPT_IN_KEY);
      // Turning reminders off also clears the anti-nag key, so re-enabling
      // later is not silently suppressed by a date recorded before the choice
      // was reversed.
      s.removeItem(REMINDERS_LAST_SENT_KEY);
    }
  } catch {
    /* blocked storage — reminders simply stay off */
  }
}

export function lastReminderDate(): string | null {
  const s = storage();
  if (!s) return null;
  try {
    return s.getItem(REMINDERS_LAST_SENT_KEY);
  } catch {
    return null;
  }
}

export function markReminderSent(on: Date = new Date()): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(REMINDERS_LAST_SENT_KEY, localIsoDate(on));
  } catch {
    /* blocked storage — worst case it may repeat once */
  }
}

/**
 * Whether to send a follow-up reminder right now, and what it would say.
 *
 * Pure apart from the injected `now` / `lastSent` / `permission`, so the whole
 * policy is unit-testable without a browser.
 */
export function reminderForDue(
  entries: readonly Entry[],
  opts: {
    now?: Date;
    lastSent?: string | null;
    permission?: NotificationPermission;
    optedIn?: boolean;
  } = {},
): ReminderDecision {
  const now = opts.now ?? new Date();
  const due = openRealityChecks([...entries], now);
  const base = { title: null, body: null, tag: null, dueCount: due.length };

  if (due.length === 0) return { ...base, shouldNotify: false, reason: "nothing-due" };
  // The product contract decides what may be sent; this module never
  // second-guesses it.
  if (!allowsNotification("follow-up")) return { ...base, shouldNotify: false, reason: "not-opted-in" };
  if (!opts.optedIn) return { ...base, shouldNotify: false, reason: "not-opted-in" };
  if (opts.permission !== "granted") return { ...base, shouldNotify: false, reason: "no-permission" };
  if (opts.lastSent === localIsoDate(now)) return { ...base, shouldNotify: false, reason: "already-sent-today" };

  const n = due.length;
  return {
    shouldNotify: true,
    reason: "send",
    title: n === 1 ? "One question is ready" : `${n} questions are ready`,
    // Names the kind of question, never its content: this renders on a lock
    // screen, and the whole point of the product is that the reflection stays
    // on the device.
    body: n === 1
      ? "A prediction or check-in came due. Answering it is what makes the reflection worth having written."
      : "Predictions and check-ins came due. Answering them is where the learning happens.",
    tag: "reflect-reality-check",
    dueCount: n,
  };
}

/**
 * Deliver the reminder if the policy says to. Returns the decision so callers
 * can log or explain, rather than swallowing the outcome.
 */
export function deliverDueReminder(
  entries: readonly Entry[],
  opts: { now?: Date } = {},
): ReminderDecision {
  const permission: NotificationPermission =
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "denied";
  const decision = reminderForDue(entries, {
    now: opts.now,
    lastSent: lastReminderDate(),
    permission,
    optedIn: isRemindersOptIn(),
  });

  if (!decision.shouldNotify || !decision.title) return decision;

  try {
    new Notification(decision.title, {
      body: decision.body ?? undefined,
      tag: decision.tag ?? undefined,
      icon: "/logo.svg",
    });
    markReminderSent(opts.now ?? new Date());
  } catch {
    // Constructor throws in some environments even with permission granted
    // (e.g. Android requires a service worker registration). Failing quietly
    // is correct here: a missed reminder must never break the reflection flow.
    return { ...decision, shouldNotify: false, reason: "no-permission" };
  }
  return decision;
}

/** Whether this environment can show notifications at all. */
export function notificationsSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

/**
 * Ask for permission, then record the opt-in only if it was granted.
 *
 * Opting in without permission would leave a setting that reads "on" while
 * nothing can ever be delivered — the exact kind of UI that appears to work
 * and does not.
 */
export async function requestRemindersOptIn(): Promise<{ ok: boolean; permission: NotificationPermission }> {
  if (!notificationsSupported()) return { ok: false, permission: "denied" };
  let permission = Notification.permission;
  if (permission === "default") {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = "denied";
    }
  }
  const ok = permission === "granted";
  setRemindersOptIn(ok);
  return { ok, permission };
}
