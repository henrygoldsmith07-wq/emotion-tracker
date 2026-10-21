import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  dateAfterDays,
  isLocalDayDue,
  localDayStartMs,
  localDaysBetween,
  localIsoDate,
  parseLocalDate,
} from "./localDate";

// localDate.ts owns one decision: what a stored date string MEANS.
//
// A stored check-in date is a LOCAL calendar day — "2026-03-05" — because that
// is what the user picked in a date input. JavaScript parses a date-only
// string as UTC midnight, so reading it back as an instant put every user
// west of UTC a day ahead of the date they chose.
//
// These tests pin the reading, and they pin it under a WESTERN timezone
// specifically: the bug is invisible at or east of UTC, which is why a suite
// running on a European machine never caught it.

const ORIGINAL_TZ = process.env.TZ;

describe("local calendar dates", () => {
  it("formats local dates without a UTC rollover", () => {
    expect(localIsoDate(new Date(2026, 0, 9, 12))).toBe("2026-01-09");
  });

  it("offers a predictable delayed date", () => {
    expect(dateAfterDays(3, new Date(2026, 0, 9, 12))).toBe("2026-01-12");
  });

  it("reads a date-only string as the LOCAL day the user picked", () => {
    const parsed = parseLocalDate("2026-03-05");
    expect(parsed).not.toBeNull();
    expect(parsed!.getFullYear()).toBe(2026);
    expect(parsed!.getMonth()).toBe(2);
    expect(parsed!.getDate()).toBe(5);
  });

  it("keeps a full timestamp as the instant it names", () => {
    const parsed = parseLocalDate("2026-03-05T18:00:00.000Z");
    expect(parsed).not.toBeNull();
    expect(parsed!.toISOString()).toBe("2026-03-05T18:00:00.000Z");
  });

  it("rejects an impossible date instead of rolling it over", () => {
    // `new Date(2026, 1, 31)` silently becomes 3 March. A follow-up for the
    // 31st of February is a mistake to surface, not to quietly reschedule.
    expect(parseLocalDate("2026-02-31")).toBeNull();
    expect(parseLocalDate("2026-13-01")).toBeNull();
  });

  it("treats free text as unreadable rather than as the epoch", () => {
    expect(parseLocalDate("tomorrow")).toBeNull();
    expect(parseLocalDate("")).toBeNull();
    expect(parseLocalDate(null)).toBeNull();
    expect(parseLocalDate(undefined)).toBeNull();
  });

  it("counts whole days between two local days", () => {
    expect(localDaysBetween("2026-03-01", "2026-03-08")).toBe(7);
    expect(localDaysBetween("2026-03-08", "2026-03-01")).toBe(-7);
    expect(localDaysBetween("2026-03-01", "not-a-date")).toBeNull();
  });
});

describe("local dates in a timezone west of UTC", () => {
  beforeAll(() => {
    // Node re-reads TZ on change, so the whole file runs in New York time.
    process.env.TZ = "America/New_York";
  });

  afterAll(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
  });

  it("is actually running west of UTC", () => {
    // If this ever fails, the assertions below are not testing what they
    // claim to test.
    expect(new Date().getTimezoneOffset()).toBeGreaterThan(0);
  });

  it("reads a date-only string as the same calendar day everywhere", () => {
    const parsed = parseLocalDate("2026-03-05")!;
    expect(parsed.getDate()).toBe(5);
    expect(parsed.getMonth()).toBe(2);
  });

  it("does NOT roll a date-only string back a day", () => {
    // The bug: `new Date("2026-03-05")` is 2026-03-05T00:00:00Z, which in
    // New York is 4 March at 19:00. Snapping to local midnight then lands on
    // the 4th — the day before the user picked.
    const raw = new Date("2026-03-05");
    raw.setHours(0, 0, 0, 0);
    expect(raw.getDate()).toBe(4); // the old behaviour, still true of `new Date`
    expect(localDayStartMs("2026-03-05")!).toBe(new Date(2026, 2, 5).getTime());
  });

  it("rounds a whole-day count across a daylight-saving boundary", () => {
    // 8 March 2026 is the US spring-forward. Two local midnights are 23 hours
    // apart there, and a floored division reports a 7-day gap as 6.
    expect(localDaysBetween("2026-03-01", "2026-03-08")).toBe(7);
    expect(localDaysBetween("2026-11-01", "2026-11-08")).toBe(7);
  });

  it("keeps a future day in the future and a past day in the past", () => {
    const now = new Date(2026, 2, 4, 9, 0, 0);
    expect(isLocalDayDue("2026-03-05", now)).toBe(false);
    expect(isLocalDayDue("2026-03-04", now)).toBe(true);
    expect(isLocalDayDue("2026-03-03", now)).toBe(true);
  });
});
