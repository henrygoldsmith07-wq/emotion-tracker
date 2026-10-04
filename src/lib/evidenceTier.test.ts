import { describe, expect, it } from "vitest";
import {
  evidenceTier,
  ESTABLISHED_PATTERN_MIN,
  EVIDENCE_TIER_LABELS,
  MIN_EVIDENCE_FOR_STRONG_CLAIM,
} from "./productContract";
import { tierFraming } from "./learningInsights";

// Evidence tiers are the contract that keeps tiny samples from sounding like
// settled findings. The grammar a claim is allowed to use is a function of its
// checked-case count, and these tests pin that mapping.

describe("evidenceTier", () => {
  it("classifies tiny samples as too little evidence", () => {
    expect(evidenceTier(0)).toBe("too-little");
    expect(evidenceTier(1)).toBe("too-little");
    expect(evidenceTier(MIN_EVIDENCE_FOR_STRONG_CLAIM - 1)).toBe("too-little");
  });

  it("classifies the middle band as an early signal", () => {
    expect(evidenceTier(MIN_EVIDENCE_FOR_STRONG_CLAIM)).toBe("early");
    expect(evidenceTier(ESTABLISHED_PATTERN_MIN - 1)).toBe("early");
  });

  it("classifies enough checks as an established pattern", () => {
    expect(evidenceTier(ESTABLISHED_PATTERN_MIN)).toBe("established");
    expect(evidenceTier(20)).toBe("established");
  });

  it("labels every tier in plain language", () => {
    for (const tier of ["too-little", "early", "established"] as const) {
      expect(EVIDENCE_TIER_LABELS[tier].length).toBeGreaterThan(0);
    }
    expect(EVIDENCE_TIER_LABELS["too-little"]).toContain("too little");
    expect(EVIDENCE_TIER_LABELS.early).toContain("early");
  });
});

describe("tierFraming — claim grammar matches the evidence", () => {
  it("frames two-case observations as something to watch, not a pattern", () => {
    const framed = tierFraming(2, "this assumption has been contradicted twice.");
    expect(framed.startsWith("Something to watch")).toBe(true);
    expect(framed.toLowerCase()).not.toContain("pattern");
  });

  it("frames the early band with explicit tentativeness", () => {
    const framed = tierFraming(3, "you have been more likely to misread situations over text.");
    expect(framed.startsWith("An early pattern may be forming")).toBe(true);
    expect(framed).toContain("may");
    expect(framed).toContain("so far");
    expect(framed).toContain("3 checked cases");
  });

  it("lets established findings speak plainly with their sample size", () => {
    const framed = tierFraming(11, "Assumptions made over text have been contradicted more often than face-to-face ones.");
    expect(framed).toBe("Assumptions made over text have been contradicted more often than face-to-face ones.");
    expect(framed).not.toContain("may be forming");
    expect(framed).not.toContain("Something to watch");
  });
});
