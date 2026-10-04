import { describe, it, expect } from "vitest";
import {
  auditFactSeparation,
  findInferenceMarkers,
  separateClaim,
  MARKER_LABEL,
  type InferenceMarkerKind,
} from "./factSeparation";

function kinds(text: string): InferenceMarkerKind[] {
  return findInferenceMarkers(text).map((m) => m.kind);
}

describe("findInferenceMarkers", () => {
  it("catches an inference frame wrapped around an observation", () => {
    expect(kinds("It felt like she was dismissing me")).toContain("inference_frame");
    expect(kinds("He seemed like he was testing me")).toContain("inference_frame");
    expect(kinds("It came across as fake")).toContain("inference_frame");
    expect(kinds("She sounded like she was annoyed")).toContain("inference_frame");
  });

  it("catches mind-reading that no longer needs the word 'think'", () => {
    // These are the sentences the old three-phrase regex let through.
    expect(kinds("She was being dismissive")).toContain("mind_reading");
    expect(kinds("He was trying to make a point")).toContain("mind_reading");
    expect(kinds("They were trying to get me to back down")).toContain("mind_reading");
    expect(kinds("She did not care either way")).toContain("mind_reading");
  });

  it("catches assumptions and predictions sitting in the fact box", () => {
    expect(kinds("I assumed the deadline was fixed")).toContain("assumption_marker");
    expect(kinds("They will definitely pull out")).toContain("prediction_in_fact");
    expect(kinds("Presumably they already knew")).toContain("assumption_marker");
  });

  it("catches overclaims and universals", () => {
    expect(kinds("Obviously they were lying")).toContain("overclaim");
    expect(kinds("She always interrupts me")).toContain("overclaim");
    expect(kinds("He never listens")).toContain("overclaim");
  });

  it("leaves genuinely observable statements alone", () => {
    // The regression that matters most: the detector must not eat real facts,
    // or the fact box becomes unusable.
    for (const clean of [
      "Manager said 'needs more detail in handover'",
      "Marta arrived late",
      "Marta skipped my agenda item",
      "He asked to move the deadline to Friday",
      "They replied on Tuesday",
      "The invoice was dated the 3rd",
      "Colleague presented the analysis",
    ]) {
      expect(findInferenceMarkers(clean)).toEqual([]);
    }
  });

  it("uses word boundaries so lookalike words do not trip it", () => {
    // "noted"/"another"/"classic" must not match not/always/clear.
    expect(findInferenceMarkers("I noted the amount on the receipt")).toEqual([]);
    expect(findInferenceMarkers("Another classic delay from them")).toEqual([]);
    expect(findInferenceMarkers("The clearer of the two options")).toEqual([]);
  });

  it("reports one marker per span, not overlapping duplicates", () => {
    const markers = findInferenceMarkers("It felt like she was being rude to me");
    const spans = markers.map((m) => [m.at, m.at + m.match.length]);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i][0]).toBeGreaterThanOrEqual(spans[i - 1][1]);
    }
  });

  it("labels every marker kind it can emit", () => {
    expect(MARKER_LABEL.mind_reading).toBeTruthy();
    expect(MARKER_LABEL.inference_frame).toBeTruthy();
  });
});

describe("separateClaim", () => {
  it("tiers a plain observation as observable", () => {
    const sep = separateClaim("Manager said 'needs more detail in handover'");
    expect(sep.tier).toBe("observable");
    expect(sep.markers).toEqual([]);
    expect(sep.observableCandidate).toBeNull();
  });

  it("tiers a mind-reading sentence as inference_risk", () => {
    const sep = separateClaim("She was being dismissive");
    expect(sep.tier).toBe("inference_risk");
    expect(sep.reason).toMatch(/interpretation/i);
  });

  it("offers a de-framed candidate only when the remainder re-validates clean", () => {
    // "felt like" frame + a clean remainder → a real, checkable candidate.
    const good = separateClaim("It felt like the meeting was cancelled at short notice");
    expect(good.tier).toBe("inference_risk");
    expect(good.observableCandidate).toBe("the meeting was cancelled at short notice");

    // Frame + mind-reading underneath → stripping would leave an inference, so
    // no candidate is offered. Never fabricate a rewrite we cannot verify.
    const bad = separateClaim("It felt like she was being dismissive");
    expect(bad.tier).toBe("inference_risk");
    expect(bad.observableCandidate).toBeNull();
  });

  it("treats a moderate-only sentence as mixed, not inference_risk", () => {
    const sep = separateClaim("They will probably call back tomorrow");
    expect(sep.markers.length).toBeGreaterThan(0);
    expect(sep.tier).toBe("mixed");
  });
});

describe("auditFactSeparation", () => {
  it("reports a clean trace", () => {
    const audit = auditFactSeparation({
      observations: ["Manager said 'needs more detail'"],
      assumptions: ["They think I'm incompetent"],
      assumptionChecks: [
        { assumption: "They think I'm incompetent", falsifier: "She asks for my input before the next review" },
      ],
    });
    expect(audit.clean).toBe(true);
    expect(audit.uncheckableAssumptions).toEqual([]);
    expect(audit.note).toMatch(/reads as an event/i);
  });

  it("flags observations that read as interpretations", () => {
    const audit = auditFactSeparation({
      observations: ["She was being dismissive", "He said the deadline was unrealistic"],
      assumptions: [],
    });
    expect(audit.clean).toBe(false);
    expect(audit.observations).toHaveLength(1);
    expect(audit.note).toMatch(/interpretation/i);
  });

  it("flags assumptions with no falsifier", () => {
    const audit = auditFactSeparation({
      observations: ["He said the deadline was unrealistic"],
      assumptions: ["He is testing me", "They do not respect my time"],
      assumptionChecks: [{ assumption: "He is testing me", falsifier: "He drops the deadline entirely" }],
    });
    expect(audit.uncheckableAssumptions).toEqual(["They do not respect my time"]);
    expect(audit.everyAssumptionHasAFalsifier).toBe(false);
  });

  it("flags an assumption that repeats an observation verbatim", () => {
    const audit = auditFactSeparation({
      observations: ["Manager said 'needs more detail'"],
      assumptions: ["Manager said 'needs more detail'"],
    });
    expect(audit.leakedAssumptions).toHaveLength(1);
    expect(audit.clean).toBe(false);
  });

  it("handles a trace with no assumptions at all", () => {
    const audit = auditFactSeparation({ observations: ["It rained all afternoon"], assumptions: [] });
    expect(audit.clean).toBe(true);
    expect(audit.everyAssumptionHasAFalsifier).toBe(false); // nothing to check
    expect(audit.note).toMatch(/nothing to separate/i);
  });
});