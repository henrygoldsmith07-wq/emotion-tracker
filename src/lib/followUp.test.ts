import { describe, expect, it } from "vitest";
import { FOLLOW_UP_DELAYS } from "./followUp";

// The calendar-date contract itself is tested in localDate.test.ts. What
// matters here is that the follow-up delays are one list: the UI used to
// hardcode its own [1, 3, 7, 14] while this constant said [1, 3, 7], so the
// two silently drifted and the constant was dead.

describe("follow-up delays", () => {
  it("is a non-empty list of positive day counts", () => {
    expect(FOLLOW_UP_DELAYS.length).toBeGreaterThan(0);
    for (const delay of FOLLOW_UP_DELAYS) {
      expect(delay.days).toBeGreaterThan(0);
      expect(delay.label.trim().length).toBeGreaterThan(0);
    }
  });

  it("is strictly increasing, so the options read in order", () => {
    const days = FOLLOW_UP_DELAYS.map((d) => d.days);
    expect([...days].sort((a, b) => a - b)).toEqual(days);
  });

  it("offers tomorrow", () => {
    expect(FOLLOW_UP_DELAYS[0].days).toBe(1);
  });
});
