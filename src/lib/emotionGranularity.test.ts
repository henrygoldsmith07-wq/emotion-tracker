import { describe, expect, it } from "vitest";
import type { Entry } from "./types";
import {
  MIN_ENTRIES,
  NARROW_RANGE_RATIO,
  classifyEmotion,
  describeGranularity,
  findTerms,
  granularityProfile,
  moreSpecificThan,
} from "./emotionGranularity";

/** A minimal entry carrying only the field this module reads. */
const entry = (namedEmotion: string): Entry =>
  ({ summary: { trace: { namedEmotion }, coreEmotion: namedEmotion } } as unknown as Entry);

/** A legacy entry: no trace, only the back-compat mirror. */
const legacyEntry = (coreEmotion: string): Entry =>
  ({ summary: { coreEmotion } } as unknown as Entry);

const many = (word: string, n: number) => Array.from({ length: n }, () => entry(word));

describe("classifyEmotion", () => {
  it("separates vague, broad and specific words", () => {
    expect(classifyEmotion("bad")).toMatchObject({ precision: "vague", family: null });
    expect(classifyEmotion("angry")).toMatchObject({ precision: "broad", family: "anger" });
    expect(classifyEmotion("resentful")).toMatchObject({ precision: "specific", family: "anger" });
  });

  it("matches multi-word phrases", () => {
    expect(classifyEmotion("let down")).toMatchObject({ precision: "specific", family: "sadness" });
    expect(classifyEmotion("I felt taken aback")).toMatchObject({ family: "surprise" });
  });

  it("ignores case and punctuation", () => {
    expect(classifyEmotion("  Resentful! ")).toMatchObject({ term: "resentful" });
  });

  it("returns null when nothing matches", () => {
    expect(classifyEmotion("peckish")).toBeNull();
    expect(classifyEmotion("")).toBeNull();
    expect(classifyEmotion(null)).toBeNull();
    expect(classifyEmotion(undefined)).toBeNull();
  });

  it("does not match a word inside a longer one", () => {
    // "sadness" must not register as the broad word "sad".
    expect(classifyEmotion("sadness")).toBeNull();
    expect(classifyEmotion("madly")).toBeNull();
  });

  it("prefers the most precise reading of a phrase", () => {
    expect(classifyEmotion("angry and resentful")).toMatchObject({ term: "resentful" });
  });
});

describe("findTerms", () => {
  it("keeps genuinely distinct feelings in one phrase", () => {
    const terms = findTerms("angry and a bit ashamed");
    expect(terms.map((t) => t.term).sort()).toEqual(["angry", "ashamed"]);
  });

  it("drops a broad word already implied by a specific one in the same family", () => {
    const terms = findTerms("really frustrated, just angry");
    expect(terms.map((t) => t.term)).toEqual(["frustrated"]);
  });

  it("keeps a broad word from a different family than the specific one", () => {
    const terms = findTerms("resentful and scared");
    expect(terms.map((t) => t.term).sort()).toEqual(["resentful", "scared"]);
  });

  it("returns an empty list for nothing recognisable", () => {
    expect(findTerms("peckish")).toEqual([]);
  });
});

describe("moreSpecificThan", () => {
  it("offers words from the same family for a broad term", () => {
    const options = moreSpecificThan("angry");
    expect(options).toContain("resentful");
    expect(options).not.toContain("lonely");
  });

  it("offers a spread for a vague term, which names no family", () => {
    const options = moreSpecificThan("bad");
    expect(options.length).toBeGreaterThan(1);
    // One opener per family rather than a guess at which family was meant.
    expect(new Set(options).size).toBe(options.length);
  });

  it("offers nothing for a word that is already specific", () => {
    // Prompting anyway would imply the word they chose was inadequate.
    expect(moreSpecificThan("resentful")).toEqual([]);
  });

  it("offers nothing for an unrecognised word", () => {
    expect(moreSpecificThan("peckish")).toEqual([]);
  });

  it("honours the limit", () => {
    expect(moreSpecificThan("angry", 3)).toHaveLength(3);
  });
});

describe("granularityProfile", () => {
  it("withholds characterisation below the evidence floor", () => {
    const profile = granularityProfile(many("bad", 4));
    expect(profile.ready).toBe(false);
    expect(profile.needed).toBe(MIN_ENTRIES - 4);
    expect(profile.narrowRange).toBe(false);
    // Counts are still returned — a count is a count.
    expect(profile.byPrecision.vague).toBe(4);
  });

  it("skips entries with no named emotion rather than counting them as vague", () => {
    const entries = [entry("angry"), entry(""), entry("   "), { summary: null } as unknown as Entry];
    const profile = granularityProfile(entries, { minEntries: 1 });
    expect(profile.entries).toBe(1);
    expect(profile.byPrecision.vague).toBe(0);
  });

  it("counts an unrecognised word as unmatched, not as a precision level", () => {
    const profile = granularityProfile([entry("peckish"), entry("angry")], { minEntries: 1 });
    expect(profile.unmatched).toBe(1);
    expect(profile.entries).toBe(2);
    expect(profile.byPrecision.broad).toBe(1);
  });

  it("counts one term per entry, so a long phrase cannot outvote a short one", () => {
    const profile = granularityProfile(
      [entry("angry and ashamed and scared"), entry("sad")],
      { minEntries: 1 },
    );
    expect(profile.distinctTerms).toBe(2);
    // Three broad words tie on precision, so the phrase contributes exactly
    // one of them — not three votes.
    expect(profile.topTerms.map((t) => t.term).sort()).toEqual(["angry", "sad"]);
  });

  it("flags a narrow range when the same few words keep coming up", () => {
    const entries = [...many("bad", 10), ...many("angry", 8)];
    const profile = granularityProfile(entries);
    expect(profile.ready).toBe(true);
    expect(profile.distinctTerms).toBe(2);
    expect(profile.rangeRatio).toBeLessThanOrEqual(NARROW_RANGE_RATIO);
    expect(profile.narrowRange).toBe(true);
  });

  it("does not flag a narrow range when the vocabulary is varied", () => {
    const words = [
      "resentful", "disappointed", "apprehensive", "relieved", "mortified", "startled",
      "lonely", "proud", "uneasy", "bitter", "grateful", "discouraged",
    ];
    const profile = granularityProfile(words.map(entry));
    expect(profile.narrowRange).toBe(false);
    expect(profile.specificShare).toBe(1);
    expect(profile.familiesUsed.length).toBeGreaterThan(3);
  });

  it("reports the commonest terms first", () => {
    const profile = granularityProfile([...many("bad", 5), ...many("angry", 2)], { minEntries: 1 });
    expect(profile.topTerms[0]).toEqual({ term: "bad", count: 5 });
  });

  it("reads a legacy entry through its back-compat mirror", () => {
    const profile = granularityProfile([legacyEntry("resentful")], { minEntries: 1 });
    expect(profile.entries).toBe(1);
    expect(profile.byPrecision.specific).toBe(1);
  });

  it("is empty-safe", () => {
    for (const input of [[], null, undefined]) {
      const profile = granularityProfile(input);
      expect(profile.ready).toBe(false);
      expect(profile.entries).toBe(0);
      expect(profile.rangeRatio).toBe(0);
      expect(profile.specificShare).toBe(0);
      expect(profile.topTerms).toEqual([]);
    }
  });
});

describe("describeGranularity", () => {
  it("says nothing below the evidence floor", () => {
    expect(describeGranularity(granularityProfile(many("bad", 3)))).toBeNull();
  });

  it("describes a narrow range without calling any word wrong", () => {
    const text = describeGranularity(granularityProfile([...many("bad", 10), ...many("angry", 8)]))!;
    expect(text).toMatch(/2 different words/);
    expect(text).toMatch(/may be exactly right/);
    // Never a judgement of the person or of what they felt.
    expect(text).not.toMatch(/should|need to|poor|limited|failing/i);
  });

  it("describes a varied vocabulary as what it is", () => {
    const words = [
      "resentful", "disappointed", "apprehensive", "relieved", "mortified", "startled",
      "lonely", "proud", "uneasy", "bitter", "grateful", "discouraged",
    ];
    const text = describeGranularity(granularityProfile(words.map(entry)))!;
    expect(text).toMatch(/100%/);
    expect(text).toMatch(/kinds of emotion/);
  });

  it("pluralises a single emotion family correctly", () => {
    // Varied enough not to read as a narrow range, but all within anger.
    const anger = [
      "resentful", "indignant", "exasperated", "affronted", "bitter",
      "frustrated", "contemptuous", "outraged", "aggrieved", "impatient",
    ];
    const profile = granularityProfile([...anger, "resentful", "bitter"].map(entry));
    expect(profile.narrowRange).toBe(false);
    expect(profile.familiesUsed).toEqual(["anger"]);
    expect(describeGranularity(profile)).toMatch(/1 kind of emotion/);
  });
});
