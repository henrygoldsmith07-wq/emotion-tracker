import { describe, expect, it } from "vitest";
import { canResolvePrediction, canSupersedePrediction, isFuturePredictionWindow, predictionWindowMatured } from "./predictionPolicy";

const NOW = new Date("2026-09-22T12:00:00.000Z").getTime();

describe("prediction lifecycle policy", () => {
  it("does not mature a prediction before its window closes", () => {
    expect(predictionWindowMatured({ windowEndsAt: "2026-09-23T00:00:00.000Z" }, NOW)).toBe(false);
    expect(canResolvePrediction({ windowEndsAt: "2026-09-23T00:00:00.000Z", resolvedAt: null }, NOW)).toBe(false);
    expect(canSupersedePrediction({ windowEndsAt: "2026-09-23T00:00:00.000Z", resolvedAt: null }, NOW)).toBe(true);
  });

  it("allows resolution at or after maturity and blocks late changes", () => {
    expect(predictionWindowMatured({ windowEndsAt: "2026-09-22T12:00:00.000Z" }, NOW)).toBe(true);
    expect(canResolvePrediction({ windowEndsAt: "2026-09-22T12:00:00.000Z", resolvedAt: null }, NOW)).toBe(true);
    expect(canSupersedePrediction({ windowEndsAt: "2026-09-22T12:00:00.000Z", resolvedAt: null }, NOW)).toBe(false);
  });

  it("requires an explicit valid window before an outcome can be resolved", () => {
    expect(canResolvePrediction({ windowEndsAt: null, resolvedAt: null }, NOW)).toBe(false);
    expect(canResolvePrediction({ windowEndsAt: "not-a-date", resolvedAt: null }, NOW)).toBe(false);
    expect(canSupersedePrediction({ windowEndsAt: null, resolvedAt: null }, NOW)).toBe(true);
  });

  it("never re-resolves or supersedes an already resolved forecast", () => {
    const resolvedAt = "2026-09-22T12:01:00.000Z";
    expect(canResolvePrediction({ windowEndsAt: "2026-09-21", resolvedAt }, NOW)).toBe(false);
    expect(canSupersedePrediction({ windowEndsAt: "2026-09-23", resolvedAt }, NOW)).toBe(false);
  });
});


describe("prediction lock window", () => {
  it("requires a valid future horizon at lock time", () => {
    expect(isFuturePredictionWindow("2026-09-23T00:00:00.000Z", NOW)).toBe(true);
    expect(isFuturePredictionWindow("2026-09-22T12:00:00.000Z", NOW)).toBe(false);
    expect(isFuturePredictionWindow("2026-09-21", NOW)).toBe(false);
    expect(isFuturePredictionWindow("not-a-date", NOW)).toBe(false);
    expect(isFuturePredictionWindow(null, NOW)).toBe(false);
  });
});
