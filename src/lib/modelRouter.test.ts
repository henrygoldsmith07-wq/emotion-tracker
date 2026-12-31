import { describe, expect, it } from "vitest";
import { dimensionsFor, emptyStats, orderPassing, selectChain } from "./modelRouter";

// Regression for "quality-gated but not quality-routed": selectChain used to
// preserve candidate order after floor-filtering. It must now sort by score.

describe("selectChain quality routing", () => {
  it("orders passing models best → worst (B → C → A)", () => {
    const scored = [
      { model: "A", score: 0.7 },
      { model: "B", score: 0.91 },
      { model: "C", score: 0.78 },
    ];
    expect(orderPassing(scored, 0.6)).toEqual(["B", "C", "A"]);
  });

  it("still drops models under the quality floor", () => {
    const scored = [
      { model: "A", score: 0.4 },
      { model: "B", score: 0.91 },
      { model: "C", score: 0.78 },
    ];
    const chain = orderPassing(scored, 0.6);
    expect(chain).toEqual(["B", "C"]); // descending by score
    expect(chain).not.toContain("A");
  });

  it("keeps ties stable and handles an empty passing set", () => {
    expect(orderPassing([{ model: "X", score: 0.8 }, { model: "Y", score: 0.8 }], 0.6)).toEqual(["X", "Y"]);
    expect(orderPassing([{ model: "Z", score: 0.1 }], 0.6)).toEqual([]);
  });

  it("selectChain routes through the same ordering with a cold store", () => {
    // cold store → every candidate scores equally (below the nuanced floor),
    // so all are blocked with reasons rather than silently reordered
    const { chain, blocked } = selectChain("nvidia", ["m/a", "m/b"], "nuanced", {
      getItem: () => null,
      setItem: () => {},
    });
    expect(chain).toEqual([]);
    expect(blocked.map((b) => b.model)).toEqual(["m/a", "m/b"]);
  });
});

describe("latency dimension uses the median", () => {
  it("averages the two middle samples when the count is even", () => {
    const stats = { ...emptyStats(), attempts: 2, successes: 2, structuredOk: 2, latenciesMs: [2000, 8000] };
    expect(dimensionsFor("test-model", stats).latency).toBeCloseTo(1 - 5000 / 15000, 3);
  });

  it("takes the middle sample when the count is odd", () => {
    const stats = { ...emptyStats(), attempts: 3, successes: 3, structuredOk: 3, latenciesMs: [9000, 3000, 6000] };
    expect(dimensionsFor("test-model", stats).latency).toBeCloseTo(1 - 6000 / 15000, 3);
  });
});
