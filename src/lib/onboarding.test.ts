import { describe, expect, it } from "vitest";
import { shouldShowOnboarding } from "./onboarding";
import {
  FIRST_RUN_COPY,
  ONBOARDING_DISMISSED_KEY,
  ONBOARDING_LIMITS,
  ONBOARDING_REQUIREMENTS,
  ONBOARDING_STEPS,
} from "./productContract";

describe("shouldShowOnboarding", () => {
  it("shows on a genuinely empty first run", () => {
    expect(shouldShowOnboarding({ dismissed: false, storageReady: true, entryCount: 0 })).toBe(true);
  });

  it("stays hidden once dismissed", () => {
    expect(shouldShowOnboarding({ dismissed: true, storageReady: true, entryCount: 0 })).toBe(false);
  });

  it("never returns once there is a reflection", () => {
    expect(shouldShowOnboarding({ dismissed: false, storageReady: true, entryCount: 40 })).toBe(false);
  });

  it("waits for storage rather than flashing at a returning user", () => {
    // An empty list that has not finished loading is indistinguishable from
    // "no entries yet" until it reports — showing onboarding to someone with
    // a full history on every reload is the worse failure.
    expect(shouldShowOnboarding({ dismissed: false, storageReady: false, entryCount: 0 })).toBe(false);
  });
});

describe("onboarding copy", () => {
  it("carries the not-a-clinician framing on the panel", () => {
    expect(FIRST_RUN_COPY).toBe("this is a notebook, not a clinician.");
  });

  it("states what must happen before Reflect can claim anything", () => {
    expect(ONBOARDING_REQUIREMENTS).toHaveLength(3);
    expect(ONBOARDING_REQUIREMENTS.join(" ")).toMatch(/falsifier/i);
    expect(ONBOARDING_REQUIREMENTS.join(" ")).toMatch(/probability/i);
    expect(ONBOARDING_REQUIREMENTS.join(" ")).toMatch(/answer when it comes due/i);
  });

  it("says plainly what the product will not do", () => {
    const limits = ONBOARDING_LIMITS.join(" ");
    // No streak, no score, no diagnosis — the three things this product is not.
    expect(limits).toMatch(/no streak/i);
    expect(limits).toMatch(/no diagnosis/i);
    // And that one reflection establishes nothing, rather than implying the
    // first result is a result.
    expect(limits).toMatch(/one reflection proves nothing/i);
  });

  it("describes the loop as steps the code actually performs", () => {
    expect(ONBOARDING_STEPS.length).toBeGreaterThanOrEqual(4);
    const titles = ONBOARDING_STEPS.map((s) => s.title).join(" | ");
    expect(titles).toMatch(/what happened/i);
    expect(titles).toMatch(/wrong/i);
    expect(titles).toMatch(/prediction/i);
    expect(titles).toMatch(/due/i);
    // Answering is the step that produces evidence; it must not be implied.
    expect(ONBOARDING_STEPS.some((s) => /evidence/i.test(s.detail))).toBe(true);
  });

  it("uses a stable localStorage key", () => {
    expect(ONBOARDING_DISMISSED_KEY).toBe("reflectOnboardingDismissed");
  });
});