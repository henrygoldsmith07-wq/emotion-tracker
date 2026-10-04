import { describe, it, expect } from "vitest";
import {
  assessPrediction,
  isUninformativePrediction,
  uninformativeShare,
  issueBreakdown,
} from "./falsifiability";
import { NO_PREDICTION_CAPTURED } from "./validation";

describe("assessPrediction", () => {
  it("passes a specific, observable prediction about the world", () => {
    const a = assessPrediction("She will agree to move the deadline to Friday after the review");
    expect(a.uninformative).toBe(false);
    expect(a.issues).toEqual([]);
    expect(a.testability).toBe(1);
  });

  it("flags a self-determined action as uninformative", () => {
    // Landing this proves follow-through, not judgement about the situation.
    const a = assessPrediction("I will send the email on Monday morning");
    expect(a.uninformative).toBe(true);
    expect(a.issues.map((i) => i.kind)).toContain("self_determined");
  });

  it("does not flag a first-person forecast about a feeling", () => {
    // "I will feel calmer" is a legitimate personal forecast, testable later.
    const a = assessPrediction("I will feel calmer by the end of the week");
    expect(a.uninformative).toBe(false);
  });

  it("does not flag 'I think X will happen' as self-determined", () => {
    // Hedged prediction ABOUT the world, not a claim about the user's own act.
    const a = assessPrediction("I think they will cancel the meeting tomorrow");
    expect(a.uninformative).toBe(false);
  });

  it("flags generic optimism that fits any outcome", () => {
    const a = assessPrediction("Things will be fine");
    expect(a.uninformative).toBe(true);
    expect(a.issues.map((i) => i.kind)).toContain("vague");
  });

  it("treats the no-prediction sentinel as structural, not advisory", () => {
    const a = assessPrediction(NO_PREDICTION_CAPTURED);
    expect(a.uninformative).toBe(true);
    const vague = a.issues.find((i) => i.kind === "vague");
    expect(vague?.weight).toBe("structural");
  });

  it("treats a merely terse prediction as advisory, still scorable", () => {
    // Short is not the same as unfalsifiable. The user locked this deliberately.
    const a = assessPrediction("She replies");
    expect(a.uninformative).toBe(false);
    const vague = a.issues.find((i) => i.kind === "vague");
    expect(vague?.weight).toBe("advisory");
  });

  it("flags a missing window as advisory only", () => {
    const a = assessPrediction("She eventually explains why the deadline moved");
    const time = a.issues.find((i) => i.kind === "unbounded_time");
    expect(time).toBeDefined();
    expect(time?.weight).toBe("advisory");
    expect(a.uninformative).toBe(false);
  });

  it("has no guidance when nothing is wrong", () => {
    expect(assessPrediction("She will agree to move the deadline after the review").guidance).toBeNull();
  });

  it("gives actionable guidance for a structural issue", () => {
    const a = assessPrediction("I will send the email");
    expect(a.guidance).toMatch(/other side|other/i);
  });
});

describe("isUninformativePrediction", () => {
  it("is true only for structural failures", () => {
    expect(isUninformativePrediction("I will call her tomorrow")).toBe(true);
    expect(isUninformativePrediction("Things will be fine")).toBe(true);
    expect(isUninformativePrediction("She will reply by Friday")).toBe(false);
  });
});

describe("uninformativeShare", () => {
  it("counts structural commitments and explains why they are not scored", () => {
    const items = [
      { statement: "She will reply by Friday" },
      { statement: "I will send the email" },
      { statement: "They will push the deadline" },
      { statement: "Everything will be fine" },
    ];
    const s = uninformativeShare(items);
    expect(s.total).toBe(4);
    expect(s.uninformative).toBe(2);
    expect(s.share).toBe(0.5);
    expect(s.note).toMatch(/never scored/i);
  });

  it("returns no note when everything is informative or there is nothing", () => {
    expect(uninformativeShare([{ statement: "She will reply by Friday" }]).note).toBeNull();
    expect(uninformativeShare([]).note).toBeNull();
    expect(uninformativeShare([]).share).toBeNull();
  });
});

describe("issueBreakdown", () => {
  it("tallies each weakness independently", () => {
    const b = issueBreakdown([
      { statement: "Things will be fine" }, // vague
      { statement: "I will call her tomorrow" }, // self-determined
      { statement: "She will reply by Friday" }, // none
    ]);
    expect(b.vague).toBe(1);
    expect(b.self_determined).toBe(1);
    expect(b.unbounded_time).toBe(0);
  });
});