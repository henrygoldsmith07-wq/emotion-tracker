"use client";

import { useEffect, useMemo, useState } from "react";
import type { Entry } from "@/lib/types";
import { openRealityChecks } from "@/lib/realityChecks";
import {
  deliverDueReminder,
  isRemindersOptIn,
  notificationsSupported,
  requestRemindersOptIn,
  setRemindersOptIn,
} from "@/lib/reminders";

// ReminderSettings — the control for the only notification this product sends.
//
// The policy ("follow-up only") and the due queue both existed and were tested,
// but nothing delivered a reminder, so the setting could not be offered
// honestly. Now that reminders.ts implements the delivery, this exposes it.
//
// The copy is deliberately specific about what will and will not be sent,
// because "notifications" is the one permission users are right to be wary of
// in a product holding a private journal.

export default function ReminderSettings({ entries }: { entries: Entry[] }) {
  const [supported, setSupported] = useState(true);
  const [optedIn, setOptedIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSupported(notificationsSupported());
      setOptedIn(isRemindersOptIn());
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  // One queue pass per entries change; the Settings screen re-renders on every
  // keystroke in its other controls, and each of those used to re-run the whole
  // reality-check pipeline just to keep this count.
  const dueCount = useMemo(() => openRealityChecks(entries).length, [entries]);

  async function toggle(next: boolean): Promise<void> {
    setBusy(true);
    try {
      if (next) {
        const { ok, permission } = await requestRemindersOptIn();
        setOptedIn(ok);
        setNote(
          ok
            ? null
            : permission === "denied"
              ? "Your browser blocked notifications, so the reminder stays off. You can re-allow them in the browser's site settings."
              : "Notifications were not enabled, so the reminder stays off.",
        );
      } else {
        setRemindersOptIn(false);
        setOptedIn(false);
        setNote(null);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="reminders-title" data-testid="reminder-settings">
      <h2 id="reminders-title" className="text-sm font-semibold">Follow-up reminder</h2>
      <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">
        The only notification Reflect is allowed to send. It fires once a day at most, and only when a
        prediction or check-in you already wrote has come due — never to encourage you to write more.
        It shows a count and nothing else: no reflection text, no situation, no emotion.
      </p>

      {!supported ? (
        <p className="mt-3 rounded-lg border border-border bg-background px-3 py-2 text-xs text-muted">
          This browser does not support notifications, so the reminder is unavailable here. The due
          questions still appear at the top of the app whenever you open it.
        </p>
      ) : (
        <>
          <label className="mt-3 flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              checked={optedIn}
              disabled={busy}
              onChange={(e) => void toggle(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              Remind me when something I wrote has come due
              <span className="mt-0.5 block text-[11px] leading-relaxed text-muted">
                {optedIn
                  ? "On. The reminder is delivered by this browser while the app is open — nothing is sent to a server and no push service is used."
                  : "Off by default. Turning this on asks your browser for notification permission."}
              </span>
            </span>
          </label>

          {note && (
            <p role="status" className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700">
              {note}
            </p>
          )}

          {optedIn && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const decision = deliverDueReminder(entries);
                  setNote(
                    decision.shouldNotify
                      ? "Sent — check your notifications."
                      : decision.reason === "nothing-due"
                        ? "Nothing is due, so nothing was sent. That is the only reason this fires."
                        : decision.reason === "already-sent-today"
                          ? "Already sent today. It will not repeat until tomorrow."
                          : "Nothing was sent — the browser is not currently allowing notifications.",
                  );
                }}
                className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover"
              >
                Send a test reminder
              </button>
              <span className="text-[11px] text-muted">
                {dueCount === 0
                  ? "Nothing is due right now."
                  : `${dueCount} question${dueCount === 1 ? "" : "s"} due now.`}
              </span>
            </div>
          )}
        </>
      )}
    </section>
  );
}
