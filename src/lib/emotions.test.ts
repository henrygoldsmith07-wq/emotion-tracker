import { describe, it, expect } from "vitest";
import type { Entry } from "./types";
import {
  EMOTION_FAMILIES,
  canonicalEmotion,
  describeVariants,
  emotionKey,
  emotionStats,
  matchEmotion,
  sanitizeOverrides,
  suggestMappings,
} from "./emotions";

let seq = 0;

/** Minimal completed entry carrying only an emotion label. */
function withEmotion(coreEmotion: string): Entry {
  return {
    id: `e${++seq}`,
    createdAt: "2020-08-20T09:00:00.000Z",
    title: "t",
    messages: [],
    status: "complete",
    summary: {
      trace: {
        event: "E",
        observations: [],
        assumptions: [],
        namedEmotion: "",
        alternativeInterpretations: [],
        intendedOutcome: "",
        intendedAction: "",
        predictedOutcome: "",
        followUpAt: null,
        followUpNote: null,
      },
      coreEmotion,
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    longitudinalReview: null,
  } as Entry;
}

describe("emotionKey", () => {
  it("normalises case, punctuation and smart quotes for lookup only", () => {
    expect(emotionKey("Anxious!")).toBe("anxious");
    expect(emotionKey("\u201cNot good enough\u201d")).toBe("not good enough");
    expect(emotionKey("  on   edge ")).toBe("on edge");
    expect(emotionKey("!!!")).toBe("");
  });

  it("does not mangle words containing an apostrophe or hyphen", () => {
    expect(emotionKey("can't cope")).toBe("can't cope");
    expect(emotionKey("self-blame")).toBe("self-blame");
  });
});

describe("matchEmotion", () => {
  it("folds plain synonyms into one family", () => {
    expect(canonicalEmotion("worried")).toBe("anxious");
    expect(canonicalEmotion("nervous")).toBe("anxious");
    expect(canonicalEmotion("anxiety")).toBe("anxious");
  });

  it("recovers a base word from a suffix", () => {
    expect(canonicalEmotion("anxiousness")).toBe("anxious");
    expect(canonicalEmotion("frustration")).toBe("angry");
  });

  it("folds a long phrase by the token that carries the feeling", () => {
    expect(canonicalEmotion("really anxious about the deadline")).toBe("anxious");
  });

  it("preserves an unknown feeling verbatim instead of inventing a category", () => {
    const m = matchEmotion("gribbly");
    expect(m.canonical).toBe("gribbly");
    expect(m.source).toBe("own");
    expect(m.valence).toBeNull();
  });

  it("never returns the canonical label as the user's raw text", () => {
    const m = matchEmotion("Worried!!");
    expect(m.raw).toBe("Worried!!"); // untouched…
    expect(m.canonical).toBe("anxious"); // …folded only for aggregation
  });

  it("lets an explicit user override beat the built-in taxonomy", () => {
    const m = matchEmotion("nervous", { nervous: "my own word" });
    expect(m.canonical).toBe("my own word");
    expect(m.source).toBe("override");
  });

  it("matches an override through the same normalisation as the raw label", () => {
    // User wrote "Nervous!" but the mapping is stored under the clean key.
    expect(canonicalEmotion("Nervous!", { nervous: "restless" })).toBe("restless");
  });

  it("keeps two words apart when the user asks for that", () => {
    // "disappointed" is its own family; forcing it into "sad" is the user's call.
    const overrides = { disappointed: "sad" };
    expect(canonicalEmotion("disappointed", overrides)).toBe("sad");
    expect(canonicalEmotion("disappointed")).toBe("disappointed");
  });

  it("treats an empty or blank override as no override at all", () => {
    expect(matchEmotion("nervous", { nervous: "   " }).canonical).toBe("anxious");
  });

  it("handles empty input without throwing", () => {
    expect(matchEmotion("").canonical).toBe("");
    expect(matchEmotion("   ").source).toBe("own");
  });
});

describe("emotionStats", () => {
  it("counts two different wordings as one experience", () => {
    const { stats } = emotionStats([withEmotion("worried"), withEmotion("nervous"), withEmotion("anxious")]);
    const anxious = stats.find((s) => s.canonical === "anxious");
    expect(anxious?.count).toBe(3);
    expect(anxious?.merged).toBe(true);
  });

  it("reports the user's own wording beside every merged family", () => {
    const { stats } = emotionStats([withEmotion("worried"), withEmotion("worried"), withEmotion("nervous")]);
    const anxious = stats.find((s) => s.canonical === "anxious")!;
    expect(describeVariants(anxious)).toBe("worried, nervous");
    expect(anxious.variants).toEqual([
      { raw: "worried", count: 2 },
      { raw: "nervous", count: 1 },
    ]);
  });

  it("keeps genuinely different feelings in separate families", () => {
    const { stats } = emotionStats([withEmotion("afraid"), withEmotion("ashamed"), withEmotion("lonely")]);
    expect(stats.map((s) => s.canonical).sort()).toEqual(["afraid", "lonely", "shame"]);
  });

  it("sorts by count, then alphabetically so ties are deterministic", () => {
    const { stats } = emotionStats([
      withEmotion("lonely"),
      withEmotion("afraid"),
      withEmotion("grateful"),
      withEmotion("proud"),
      withEmotion("calm"),
    ]);
    expect(stats[0].count).toBe(1); // all tied at 1…
    expect(stats.map((s) => s.canonical)).toEqual(["afraid", "calm", "grateful", "lonely", "proud"]); // …so alphabetical
  });

  it("lists labels that matched nothing as unmapped instead of forcing them in", () => {
    const { stats, unmapped } = emotionStats([withEmotion("gribbly"), withEmotion("gribbly")]);
    expect(stats).toHaveLength(1);
    expect(stats[0].canonical).toBe("gribbly");
    expect(unmapped).toEqual(["gribbly"]);
  });

  it("skips entries with no emotion label at all", () => {
    expect(emotionStats([withEmotion("   ")]).stats).toHaveLength(0);
  });

  it("applies user overrides during aggregation", () => {
    const { stats } = emotionStats([withEmotion("nervous"), withEmotion("worried")], { nervous: "jumpy" });
    expect(stats.map((s) => s.canonical).sort()).toEqual(["anxious", "jumpy"]);
  });

  it("carries valence through for grouping, without inventing it for unknowns", () => {
    const { stats } = emotionStats([withEmotion("worried"), withEmotion("gribbly")]);
    expect(stats.find((s) => s.canonical === "anxious")?.valence).toBe("negative");
    expect(stats.find((s) => s.canonical === "gribbly")?.valence).toBeNull();
  });
});

describe("suggestMappings", () => {
  it("only suggests labels that matched nothing, often enough to matter", () => {
    const suggestions = suggestMappings(
      [withEmotion("gribbly"), withEmotion("gribbly"), withEmotion("lumpy"), withEmotion("nervous")],
      {},
      2,
    );
    expect(suggestions).toEqual([{ raw: "gribbly", count: 2 }]);
  });

  it("never suggests a word the taxonomy already understands", () => {
    expect(suggestMappings([withEmotion("nervous"), withEmotion("nervous")])).toEqual([]);
  });

  it("respects a custom minimum count", () => {
    const entries = [withEmotion("gribbly"), withEmotion("gribbly"), withEmotion("gribbly")];
    expect(suggestMappings(entries, {}, 2)).toHaveLength(1);
    expect(suggestMappings(entries, {}, 4)).toHaveLength(0);
  });
});

describe("sanitizeOverrides", () => {
  it("normalises keys and trims labels", () => {
    expect(sanitizeOverrides({ "Nervous!": "  jumpy  " })).toEqual({ nervous: "jumpy" });
  });

  it("drops malformed entries rather than passing them on", () => {
    expect(sanitizeOverrides({ nervous: "", "  ": "x", other: 42, ok: "yes" })).toEqual({ ok: "yes" });
  });

  it("returns an empty table for anything that is not a plain object", () => {
    expect(sanitizeOverrides(null)).toEqual({});
    expect(sanitizeOverrides([])).toEqual({});
    expect(sanitizeOverrides("nope")).toEqual({});
  });

  it("caps an absurdly long label so it cannot dominate the UI", () => {
    const out = sanitizeOverrides({ big: "x".repeat(500) });
    expect(out.big).toHaveLength(60);
  });
});

describe("the taxonomy itself", () => {
  it("assigns each synonym to exactly one family", () => {
    const seen = new Map<string, string>();
    for (const family of EMOTION_FAMILIES) {
      for (const synonym of family.synonyms) {
        const key = emotionKey(synonym);
        const prior = seen.get(key);
        expect(`${key}: ${prior ?? "new"} -> ${family.canonical}`).toBe(`${key}: ${prior ?? "new"} -> ${family.canonical}`);
        seen.set(key, family.canonical);
      }
    }
    // A duplicate would make aggregation depend on declaration order.
    const all = EMOTION_FAMILIES.flatMap((f) => f.synonyms.map(emotionKey));
    expect(new Set(all).size).toBe(all.length);
  });

  it("includes each family's own canonical label as a synonym of itself", () => {
    for (const family of EMOTION_FAMILIES) {
      expect(family.synonyms.map(emotionKey)).toContain(emotionKey(family.canonical));
    }
  });
});
