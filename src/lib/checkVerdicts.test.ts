import { describe, it, expect } from "vitest";
import { sanitizeReview } from "./entrySchema";

// checkVerdicts arrives from IndexedDB and from user-supplied import files, so
// it is attacker-shaped input like everything else in sanitizeReview.

describe("sanitizeReview · checkVerdicts", () => {
  const created = "2026-01-01T00:00:00.000Z";

  it("keeps well-formed index-keyed verdicts", () => {
    const r = sanitizeReview({ checkVerdicts: { "0": "supported", "1": "unsupported" } }, created);
    expect(r?.checkVerdicts).toEqual({ "0": "supported", "1": "unsupported" });
  });

  it("drops non-index keys and unknown verdicts", () => {
    const r = sanitizeReview(
      { actualOutcome: "waited", checkVerdicts: { "-1": "supported", "abc": "supported", "0": "excellent" } },
      created,
    );
    expect(r?.checkVerdicts).toBeNull();
  });

  it("rejects a non-object payload", () => {
    const r = sanitizeReview({ actualOutcome: "waited", checkVerdicts: ["supported"] }, created);
    expect(r?.checkVerdicts).toBeNull();
    expect(sanitizeReview({ actualOutcome: "waited", checkVerdicts: "supported" }, created)?.checkVerdicts).toBeNull();
  });

  it("drops the whole review when nothing else was filled in", () => {
    // An entirely malformed payload must not manufacture an empty check-in.
    expect(sanitizeReview({ checkVerdicts: { "0": "excellent" } }, created)).toBeUndefined();
  });

  it("keeps a review that consists only of per-check verdicts", () => {
    // Nothing else filled in — these alone are still a completed check-in, so
    // the reflection must not be dropped as empty.
    const r = sanitizeReview({ checkVerdicts: { "0": "partial" } }, created);
    expect(r).toBeDefined();
    expect(r?.checkVerdicts).toEqual({ "0": "partial" });
  });
});