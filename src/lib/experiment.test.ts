import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Entry, PredictionRecord } from "./types";
import {
  assignStudyArmIfEnrolled,
  calibrationFeedbackEnabled,
  forecastExperimentReport,
  getStudyArm,
  type StudyArm,
} from "./experiment";

// Minimal window/localStorage stub (functions read `window` dynamically).
let store: Map<string, string>;
function stubWindow() {
  store = new Map();
  (globalThis as Record<string, unknown>).window = {
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  };
}
function unstubWindow() {
  delete (globalThis as Record<string, unknown>).window;
}

function entryWithArm(id: string, arm: StudyArm | null, p: number, y: 0 | 1): Entry {
  const record: PredictionRecord = {
    schemaVersion: 2,
    id: `rec-${id}`,
    entryId: id,
    createdAt: "2020-08-01T00:00:00.000Z",
    statement: "s",
    targetOutcome: "s",
    windowEndsAt: "2020-09-01",
    confidence: p,
    resolutionRule: null,
    direction: null,
    contextTag: null,
    outcome: y === 1 ? "happened" : "not_happened",
    resolvedAt: "2020-09-02T00:00:00.000Z",
    notes: null,
    withdrawnAt: null,
    scoringVersion: 1,
    studyArm: arm,
  };
  return {
    id,
    createdAt: "2020-08-01T00:00:00.000Z",
    title: id,
    messages: [{ role: "user", content: "s" }],
    status: "complete",
    summary: null,
    longitudinalReview: null,
    prediction: record,
  };
}

beforeEach(stubWindow);
afterEach(unstubWindow);

describe("arm assignment", () => {
  it("never assigns without explicit opt-in", () => {
    expect(assignStudyArmIfEnrolled(false)).toBeNull();
    expect(getStudyArm()).toBeNull();
    // default experience keeps feedback on
    expect(calibrationFeedbackEnabled()).toBe(true);
  });

  it("assigns once for opt-in participants and stays deterministic", () => {
    const first = assignStudyArmIfEnrolled(true);
    expect(first === "A_feedback" || first === "B_no_feedback").toBe(true);
    expect(getStudyArm()).toBe(first);
    // re-invocation returns the persisted arm rather than re-randomising
    expect(assignStudyArmIfEnrolled(true)).toBe(first);
  });

  it("feedback is suppressed only for enrolled arm-B participants", () => {
    store.set("reflectCalibrationStudyArm", "B_no_feedback");
    expect(calibrationFeedbackEnabled()).toBe(false);
    store.set("reflectCalibrationStudyArm", "A_feedback");
    expect(calibrationFeedbackEnabled()).toBe(true);
    store.clear();
    expect(calibrationFeedbackEnabled()).toBe(true);
  });
});

describe("forecastExperimentReport", () => {
  it("is not readable before both arms clear the minimum sample", () => {
    store.set("reflectCalibrationStudyArm", "A_feedback");
    const entries = [
      ...Array.from({ length: 6 }, (_, i) => entryWithArm(`a${i}`, "A_feedback", 0.7, i % 2 === 0 ? 1 : 0)),
      ...Array.from({ length: 3 }, (_, i) => entryWithArm(`b${i}`, "B_no_feedback", 0.5, i % 2 === 0 ? 1 : 0)),
    ];
    const r = forecastExperimentReport(entries);
    expect(r.enrolled).toBe(true);
    expect(r.readable).toBe(false);
    expect(r.note).toContain("per arm");
  });

  it("compares post-enrollment Brier across arms once samples exist", () => {
    store.set("reflectCalibrationStudyArm", "A_feedback");
    // Arm B forecasts well (p near truth); arm A overconfident misses
    const entries = [
      ...Array.from({ length: 6 }, (_, i) => entryWithArm(`a${i}`, "A_feedback", 0.9, 0)),
      ...Array.from({ length: 6 }, (_, i) => entryWithArm(`b${i}`, "B_no_feedback", 0.6, 1)),
    ];
    const r = forecastExperimentReport(entries);
    expect(r.readable).toBe(true);
    const a = r.arms.find((x) => x.arm === "A_feedback")!;
    const b = r.arms.find((x) => x.arm === "B_no_feedback")!;
    expect(a.brier!).toBeCloseTo(0.81, 5);
    expect(b.brier!).toBeCloseTo(0.16, 5);
    expect(r.note).toContain("no-feedback");
  });

  it("derives analysis enrollment from stamped records, not this browser", () => {
    store.clear();
    const entries = Array.from({ length: 6 }, (_, i) => entryWithArm(`a${i}`, "A_feedback", 0.7, 1));
    const r = forecastExperimentReport(entries);
    expect(r.enrolled).toBe(true);
    expect(r.readable).toBe(false);
    expect(r.note).toContain("per arm");
  });

  it("reports not enrolled only when the journal contains no stamped predictions", () => {
    store.set("reflectCalibrationStudyArm", "A_feedback");
    const entries = Array.from({ length: 6 }, (_, i) => entryWithArm(`none${i}`, null, 0.7, 1));
    const r = forecastExperimentReport(entries);
    expect(r.enrolled).toBe(false);
    expect(r.note).toContain("Not enrolled");
  });
});
