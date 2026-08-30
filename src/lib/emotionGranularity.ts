// emotionGranularity.ts — how precisely the user names what they felt.
//
// Reflect records `namedEmotion` as free text and never looks at it again.
// That is a gap, because emotional granularity — whether someone reaches for
// "bad" or for "let down" — is one of the few things in this domain that is
// both well-evidenced and observable from what the user already wrote.
//
// What this module will and will not claim:
//
// - It measures VOCABULARY, not feeling. A person who writes "bad" may be
//   feeling something perfectly precise and typing quickly. The output is
//   phrased as a description of the words used, never of the person.
// - It is not a score and has no target. Reaching for a more specific word is
//   offered only where one would be MORE ACCURATE; the suggestion text says
//   so, and a vague label is never called wrong.
// - Below MIN_ENTRIES nothing is characterised at all. Distinct-word counts
//   over five entries are noise.
//
// Entirely local: a static lexicon and string matching, no model call.

import type { Entry } from "./types";

/** Entries with a named emotion needed before any characterisation. */
export const MIN_ENTRIES = 12;

/** Distinct terms at or below this share of entries reads as a narrow range. */
export const NARROW_RANGE_RATIO = 0.3;

export type EmotionFamily = "anger" | "sadness" | "fear" | "joy" | "shame" | "surprise";

/**
 * How much a word distinguishes.
 *   vague     carries valence and nothing else ("bad", "off")
 *   broad     names a family ("angry", "sad")
 *   specific  names a distinct state within one ("resentful", "let down")
 */
export type Precision = "vague" | "broad" | "specific";

export const FAMILY_LABEL: Record<EmotionFamily, string> = {
  anger: "anger",
  sadness: "sadness",
  fear: "fear",
  joy: "joy",
  shame: "shame",
  surprise: "surprise",
};

/** Valence-only words: real feelings, but they do not separate one from another. */
const VAGUE_TERMS = [
  "bad", "good", "fine", "ok", "okay", "off", "weird", "strange", "meh",
  "awful", "terrible", "great", "horrible", "rough", "low", "flat", "numb",
  "stressed", "upset", "emotional", "unsettled", "funny",
];

const LEXICON: Record<EmotionFamily, { broad: string[]; specific: string[] }> = {
  anger: {
    broad: ["angry", "mad", "annoyed", "irritated", "cross"],
    specific: [
      "resentful", "indignant", "exasperated", "affronted", "bitter",
      "frustrated", "contemptuous", "outraged", "aggrieved", "impatient",
    ],
  },
  sadness: {
    broad: ["sad", "unhappy", "down", "hurt", "blue"],
    specific: [
      "disappointed", "let down", "lonely", "grieving", "dejected",
      "despondent", "wistful", "homesick", "defeated", "discouraged", "rejected",
    ],
  },
  fear: {
    broad: ["scared", "afraid", "anxious", "nervous", "worried"],
    specific: [
      "apprehensive", "dread", "uneasy", "panicked", "on edge",
      "insecure", "vulnerable", "intimidated", "wary", "overwhelmed",
    ],
  },
  joy: {
    broad: ["happy", "glad", "pleased", "excited"],
    specific: [
      "relieved", "grateful", "proud", "content", "hopeful",
      "delighted", "touched", "energised", "energized", "satisfied", "amused",
    ],
  },
  shame: {
    broad: ["ashamed", "embarrassed", "guilty"],
    specific: [
      "humiliated", "mortified", "self-conscious", "exposed", "remorseful",
      "regretful", "inadequate", "foolish", "small",
    ],
  },
  surprise: {
    broad: ["surprised", "shocked"],
    specific: ["startled", "taken aback", "blindsided", "stunned", "bewildered", "confused"],
  },
};

export type TermMatch = {
  term: string;
  family: EmotionFamily | null;
  precision: Precision;
};

const FAMILIES = Object.keys(LEXICON) as EmotionFamily[];

const normalize = (text: string | null | undefined) =>
  String(text ?? "").toLowerCase().replace(/[^a-z\s-]/g, " ").replace(/\s+/g, " ").trim();

/** Whole-word (or whole-phrase) containment, so "sadness" does not match "sad". */
function contains(haystack: string, needle: string): boolean {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|\\s)${escaped}(\\s|$)`).test(haystack);
}

/**
 * Every emotion word found in a phrase, most precise first.
 *
 * A phrase can legitimately carry several ("angry and a bit ashamed") — all
 * are returned, because collapsing to one would throw away the differentiation
 * this module exists to measure.
 */
export function findTerms(text: string | null | undefined): TermMatch[] {
  const value = normalize(text);
  if (!value) return [];
  const found: TermMatch[] = [];

  for (const family of FAMILIES) {
    for (const term of LEXICON[family].specific) {
      if (contains(value, term)) found.push({ term, family, precision: "specific" });
    }
    for (const term of LEXICON[family].broad) {
      if (contains(value, term)) found.push({ term, family, precision: "broad" });
    }
  }
  for (const term of VAGUE_TERMS) {
    if (contains(value, term)) found.push({ term, family: null, precision: "vague" });
  }

  // A specific word already implies its family, so drop a broad word from the
  // same family: "really frustrated, just angry" is one reading, not two.
  const specificFamilies = new Set(found.filter((f) => f.precision === "specific").map((f) => f.family));
  const kept = found.filter((f) => !(f.precision === "broad" && specificFamilies.has(f.family)));

  const rank: Record<Precision, number> = { specific: 0, broad: 1, vague: 2 };
  return kept.sort((a, b) => rank[a.precision] - rank[b.precision] || a.term.localeCompare(b.term));
}

/** The single most precise reading of a phrase, or null when nothing matched. */
export function classifyEmotion(text: string | null | undefined): TermMatch | null {
  return findTerms(text)[0] ?? null;
}

/**
 * More specific words in the same family.
 *
 * Returns nothing for an already-specific term — there is nothing to offer,
 * and prompting anyway would imply the word chosen was inadequate.
 */
export function moreSpecificThan(text: string | null | undefined, limit = 6): string[] {
  const match = classifyEmotion(text);
  if (!match || match.precision === "specific") return [];
  if (match.family) return LEXICON[match.family].specific.slice(0, limit);
  // A vague word names no family, so offer a spread rather than guessing one.
  return FAMILIES.map((family) => LEXICON[family].specific[0]).slice(0, limit);
}

export type GranularityProfile = {
  ready: boolean;
  entries: number;
  needed: number;
  /** Entries whose emotion word matched nothing in the lexicon. */
  unmatched: number;
  distinctTerms: number;
  /** distinctTerms / entries — 1.0 means a different word every time. */
  rangeRatio: number;
  narrowRange: boolean;
  byPrecision: Record<Precision, number>;
  specificShare: number;
  familiesUsed: EmotionFamily[];
  /** Most-used terms, commonest first. */
  topTerms: { term: string; count: number }[];
};

/**
 * Profile the emotion words across a set of entries.
 *
 * Counts one term per entry — the most precise one — so a long phrase cannot
 * outvote a short one. Entries with no named emotion are skipped entirely
 * rather than counted as vague; not answering is not the same as answering
 * imprecisely.
 */
export function granularityProfile(
  entries: Entry[] | null | undefined,
  options: { minEntries?: number } = {},
): GranularityProfile {
  const minEntries = options.minEntries ?? MIN_ENTRIES;
  const counts = new Map<string, number>();
  const byPrecision: Record<Precision, number> = { vague: 0, broad: 0, specific: 0 };
  const families = new Set<EmotionFamily>();
  let named = 0;
  let unmatched = 0;

  for (const entry of entries ?? []) {
    // The trace is canonical; `coreEmotion` is its back-compat mirror and is
    // the only thing legacy entries carry.
    const raw = entry?.summary?.trace?.namedEmotion || entry?.summary?.coreEmotion;
    if (!raw || !String(raw).trim()) continue;
    named += 1;
    const match = classifyEmotion(raw);
    if (!match) { unmatched += 1; continue; }
    byPrecision[match.precision] += 1;
    if (match.family) families.add(match.family);
    counts.set(match.term, (counts.get(match.term) ?? 0) + 1);
  }

  const classified = byPrecision.vague + byPrecision.broad + byPrecision.specific;
  const distinctTerms = counts.size;
  const rangeRatio = named ? distinctTerms / named : 0;

  return {
    ready: named >= minEntries,
    entries: named,
    needed: Math.max(0, minEntries - named),
    unmatched,
    distinctTerms,
    rangeRatio,
    // A narrow range is only meaningful once there is enough history for it.
    narrowRange: named >= minEntries && rangeRatio <= NARROW_RANGE_RATIO,
    byPrecision,
    specificShare: classified ? byPrecision.specific / classified : 0,
    familiesUsed: FAMILIES.filter((family) => families.has(family)),
    topTerms: [...counts.entries()]
      .map(([term, count]) => ({ term, count }))
      .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term)),
  };
}

/**
 * One sentence describing the vocabulary, or null when there is not enough.
 *
 * Never says the user should feel differently, and never calls a word wrong.
 * The strongest claim available is that the same few words keep coming up —
 * which is an observation about writing, and is offered as one.
 */
export function describeGranularity(profile: GranularityProfile): string | null {
  if (!profile.ready) return null;

  const top = profile.topTerms.slice(0, 3).map((t) => `“${t.term}”`).join(", ");
  const pct = Math.round(profile.specificShare * 100);

  if (profile.narrowRange && top) {
    return `Across ${profile.entries} entries you used ${profile.distinctTerms} different words for what you felt, mostly ${top}. `
      + `That may be exactly right — or a more specific word might fit some of them better.`;
  }
  if (profile.specificShare >= 0.5) {
    return `Across ${profile.entries} entries, ${pct}% of the words you reached for named a distinct feeling `
      + `rather than a general one, spread over ${profile.familiesUsed.length} kind${profile.familiesUsed.length === 1 ? "" : "s"} of emotion.`;
  }
  return `Across ${profile.entries} entries you used ${profile.distinctTerms} different words, `
    + `${pct}% of them naming a distinct feeling rather than a general one.`;
}
