// localDate.ts — the one place that decides what a stored date string means.
//
// WHY THIS EXISTS
// Reflect stores a check-in date as a LOCAL calendar day — "2026-03-05" —
// because that is what the user picked in a <input type="date">, and it is
// what they mean when they say "come back on the 5th". `localIsoDate` writes
// that form.
//
// JavaScript parses a date-only string as UTC midnight (ES spec), so
// `new Date("2026-03-05")` is 2026-03-05T00:00:00Z. Read back through local
// getters that is 2026-03-04 for every user west of UTC, and 2026-03-05 for
// users east of it. Snapping to local midnight afterwards does not repair it —
// it only moves the instant to the start of whichever day the parser landed
// on.
//
// The consequence is not cosmetic, and it is not a rounding detail:
//
//   - the user picks the 5th and the app says "Due 4 Mar";
//   - the follow-up fires a day early, and on the day it was actually set
//     for, the app says it was "set 1 day ago";
//   - the reminder goes out before the question can be answered;
//   - the closed-loop rate — the product's headline metric — counts a
//     reflection as eligible before its check-in is even due;
//   - a forecast's evaluation window closes the evening before, so a
//     prediction can be scored before the window the user set actually ended.
//
// Every one of those lands on the entire Americas, and none of them are
// visible on a machine whose clock is at or east of UTC.
//
// So the rule is: a date-only string is a LOCAL calendar date and is read as
// one. A string carrying a time — with or without an offset — is an INSTANT
// and is read as one. This module is the only place that distinction is made,
// so "what day did the user mean" has exactly one answer in the codebase.

/** Write a Date as the local calendar day, "YYYY-MM-DD". */
export function localIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * The local calendar day `days` after `from`, as "YYYY-MM-DD".
 *
 * Anchored at noon: adding a day across a daylight-saving boundary has to
 * land on the same wall-clock time the next day, not 23 or 25 hours later.
 */
export function dateAfterDays(days: number, from = new Date()): string {
  const date = new Date(from);
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return localIsoDate(date);
}

/**
 * Read a stored date the way the user meant it.
 *
 * - "2026-03-05"        → local midnight on 5 March 2026
 * - "2026-03-05T18:00Z" → that instant
 * - "2026-03-05T18:00"  → that local instant
 * - anything unparseable → null
 */
export function parseLocalDate(value: string | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value);
  }
  const raw = String(value).trim();
  if (!raw) return null;

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const local = new Date(year, month - 1, day);
    // Reject impossible dates ("2026-02-31") that the Date constructor would
    // silently roll over into the next month. A follow-up for the 31st of
    // February is a mistake to surface, not to quietly schedule.
    if (
      local.getFullYear() !== year ||
      local.getMonth() !== month - 1 ||
      local.getDate() !== day
    ) {
      return null;
    }
    return local;
  }

  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Local midnight of the day a stored date names, or null if it cannot be read.
 *
 * This is the "day-granular" comparison the product wants everywhere: a
 * check-in is due for the whole of the day it was scheduled, not from one
 * instant, and not from the day before.
 */
export function localDayStartMs(value: string | Date | null | undefined): number | null {
  const date = parseLocalDate(value);
  if (!date) return null;
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** True when a stored date is today or earlier, in the user's own calendar. */
export function isLocalDayDue(value: string | Date | null | undefined, now = new Date()): boolean {
  const due = localDayStartMs(value);
  if (due === null) return false;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return due <= today.getTime();
}

/**
 * Whole local days between two stored dates, rounded to the nearest day.
 *
 * Rounding rather than flooring is deliberate: across a daylight-saving
 * boundary two local midnights can be 23 or 25 hours apart, and a whole-day
 * count that lost an hour would understate a 7-day gap as 6.
 */
export function localDaysBetween(
  from: string | Date | null | undefined,
  to: string | Date | null | undefined,
): number | null {
  const fromDate = from instanceof Date ? from : parseLocalDate(from);
  const toDate = to instanceof Date ? to : parseLocalDate(to);
  if (!fromDate || !toDate) return null;
  const a = new Date(fromDate);
  a.setHours(0, 0, 0, 0);
  const b = new Date(toDate);
  b.setHours(0, 0, 0, 0);
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}
