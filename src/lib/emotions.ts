// emotions.ts — a canonical emotion layer over the user's own wording.
//
// Reflect deliberately stores the emotion label the user actually typed
// ("anxious", "worried", "on edge"). That raw wording is never rewritten: it is
// the user's data, and softening or normalising it would be a small lie about
// what they felt.
//
// Aggregation, though, cannot use raw text. Someone who writes "worried" on
// Monday and "nervous" on Tuesday has one experience counted twice, and the
// "most common emotions" panel teaches them that anxious and nervous are
// different feelings. That is precisely the fragmentation this module removes.
//
// The layer is therefore READ-ONLY over history: it maps raw wording to a
// canonical family at read time and reports the raw variants it merged. Users
// can correct the mapping, and can explicitly keep two words apart when they
// genuinely mean different things.

import type { Entry } from "./types";

export interface EmotionFamily {
  /** Display label used in every aggregation. */
  canonical: string;
  /**
   * Words and short phrases that mean this family. Matched case-insensitively
   * against the whole phrase first, then per token.
   */
  synonyms: string[];
  /** Rough valence, used only for grouping insights — never for advice. */
  valence: "negative" | "neutral" | "positive";
}

/**
 * Families are deliberately broad: they exist to stop synonyms fragmenting
 * statistics, not to label the user. Anything outside this list keeps its own
 * wording, so the taxonomy can never quietly swallow a feeling Reflect has not
 * heard of.
 */
export const EMOTION_FAMILIES: readonly EmotionFamily[] = [
  { canonical: "anxious", valence: "negative", synonyms: ["anxious", "anxiety", "worried", "worry", "nervous", "uneasy", "on edge", "jittery", "tense", "apprehensive"] },
  { canonical: "afraid", valence: "negative", synonyms: ["afraid", "scared", "fear", "fearful", "dread", "dreading", "panicked", "panic", "terrified"] },
  { canonical: "sad", valence: "negative", synonyms: ["sad", "sadness", "down", "low", "unhappy", "blue", "gloomy", "hopeless", "miserable", "heartbroken"] },
  { canonical: "angry", valence: "negative", synonyms: ["angry", "anger", "mad", "furious", "frustrated", "frustration", "annoyed", "irritated", "resentful", "rage"] },
  { canonical: "hurt", valence: "negative", synonyms: ["hurt", "hurtful", "wounded", "rejected", "dismissed", "betrayed", "let down", "disrespected"] },
  { canonical: "shame", valence: "negative", synonyms: ["shame", "ashamed", "embarrassed", "humiliated", "exposed"] },
  { canonical: "guilty", valence: "negative", synonyms: ["guilty", "guilt", "self blame", "remorseful"] },
  { canonical: "worthless", valence: "negative", synonyms: ["worthless", "not good enough", "inadequate", "a failure", "unworthy"] },
  { canonical: "lonely", valence: "negative", synonyms: ["lonely", "loneliness", "isolated", "abandoned", "left out"] },
  { canonical: "disappointed", valence: "negative", synonyms: ["disappointed", "disappointment", "underwhelmed", "disillusioned"] },
  { canonical: "overwhelmed", valence: "negative", synonyms: ["overwhelmed", "swamped", "buried", "out of my depth", "stressed"] },
  { canonical: "exhausted", valence: "negative", synonyms: ["exhausted", "tired", "drained", "burnt out", "burned out", "wiped", "sleep deprived"] },
  { canonical: "envy", valence: "negative", synonyms: ["jealous", "jealousy", "envious", "envy"] },
  { canonical: "insecure", valence: "negative", synonyms: ["insecure", "insecurity", "uncertain", "unsteady", "doubtful"] },
  { canonical: "confused", valence: "neutral", synonyms: ["confused", "confusion", "puzzled", "bewildered"] },
  { canonical: "surprised", valence: "neutral", synonyms: ["surprised", "surprise", "taken aback", "caught off guard"] },
  { canonical: "calm", valence: "positive", synonyms: ["calm", "calmer", "peaceful", "settled", "relaxed", "steady", "grounded", "at ease"] },
  { canonical: "hopeful", valence: "positive", synonyms: ["hopeful", "hope", "optimistic", "encouraged", "looking forward"] },
  { canonical: "relieved", valence: "positive", synonyms: ["relieved", "relief", "unburdened", "weight off"] },
  { canonical: "grateful", valence: "positive", synonyms: ["grateful", "gratitude", "thankful", "appreciative"] },
  { canonical: "proud", valence: "positive", synonyms: ["proud", "pride", "accomplished", "validated", "seen"] },
  { canonical: "joy", valence: "positive", synonyms: ["happy", "joy", "joyful", "glad", "delighted", "content", "cheerful", "elated"] },
  { canonical: "supported", valence: "positive", synonyms: ["supported", "understood", "included", "accepted", "listened to"] },
  { canonical: "resilient", valence: "positive", synonyms: ["resilient", "stronger", "capable"] },
] as const;

/** User corrections: normalised raw word → canonical label. */
export type EmotionOverrides = Record<string, string>;

export type EmotionMatchSource = "override" | "family" | "own";

export interface EmotionMatch {
  /** Label to aggregate under. */
  canonical: string;
  /** Exactly what the user wrote, untouched. */
  raw: string;
  source: EmotionMatchSource;
  valence: EmotionFamily["valence"] | null;
}

/** Lower-case, strip surrounding punctuation, collapse whitespace. The raw
 *  string itself is never modified — this is only ever a lookup key. */
export function emotionKey(raw: string): string {
  return String(raw ?? "")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .replace(/[^\p{L}\p{N}'\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    // Apostrophes and hyphens survive normalisation because "can't cope" and
    // "self-blame" are real family synonyms. But a quote AROUND a label is
    // punctuation the user typed, not part of the feeling, and it has to go:
    // without this, a written "not good enough" keys as "'not good enough'",
    // misses the phrase match, and falls through to the token pass — silently
    // splitting one experience across two families. Stripping only the edges
    // keeps internal apostrophes intact.
    .replace(/^['\s-]+/, "")
    .replace(/['\s-]+$/, "");
}

/** Trim a suffix to recover a base word ("anxiousness" → "anxious").
 *  Conservative on purpose: it only ever produces a *candidate* lookup, never
 *  a rewrite of stored text. */
function stemCandidates(key: string): string[] {
  const out: string[] = [];
  const words = key.split(" ").map((word) => {
    for (const [suffix, replacement] of [["ness", ""], ["iness", "y"], ["ing", ""], ["ly", ""], ["ed", ""], ["y", ""], ["s", ""]] as const) {
      if (word.length > suffix.length + 2 && word.endsWith(suffix)) {
        out.push(word.slice(0, word.length - suffix.length) + replacement);
        break;
      }
    }
    return word;
  });
  const joined = words.join(" ").trim();
  if (joined && joined !== key) out.push(joined);
  return [...new Set(out)];
}

const FAMILY_BY_PHRASE: Map<string, EmotionFamily> = (() => {
  const map = new Map<string, EmotionFamily>();
  for (const family of EMOTION_FAMILIES) {
    for (const synonym of family.synonyms) map.set(emotionKey(synonym), family);
  }
  return map;
})();

function valenceOf(canonical: string): EmotionFamily["valence"] | null {
  return FAMILY_BY_PHRASE.get(emotionKey(canonical))?.valence ?? null;
}

/** Resolve one raw emotion label to its canonical family.
 *
 *  Order matters and is deliberate: an explicit user override beats everything,
 *  then a whole-phrase synonym match, then a stemmed match, then a single-token
 *  match. Failing all of that, the user's own wording is preserved as-is —
 *  unknown feelings are never folded into a category Reflect invented. */
export function matchEmotion(raw: string, overrides: EmotionOverrides = {}): EmotionMatch {
  const original = String(raw ?? "");
  const key = emotionKey(original);
  if (!key) {
    return { canonical: "", raw: original, source: "own", valence: null };
  }

  const override = overrides[key];
  if (typeof override === "string" && override.trim()) {
    return { canonical: override.trim(), raw: original, source: "override", valence: valenceOf(override.trim()) };
  }

  const phrase = FAMILY_BY_PHRASE.get(key);
  if (phrase) return { canonical: phrase.canonical, raw: original, source: "family", valence: phrase.valence };

  for (const candidate of stemCandidates(key)) {
    const family = FAMILY_BY_PHRASE.get(candidate);
    if (family) return { canonical: family.canonical, raw: original, source: "family", valence: family.valence };
  }

  // Single-token fallback: "really anxious about the deadline" still counts as
  // anxious, but the user's full wording is what gets reported back to them.
  for (const word of key.split(" ")) {
    if (word.length < 4) continue;
    const family = FAMILY_BY_PHRASE.get(word);
    if (family) return { canonical: family.canonical, raw: original, source: "family", valence: family.valence };
  }

  return { canonical: String(original).trim(), raw: original, source: "own", valence: null };
}

/** Canonical label only — the common case in aggregation. */
export function canonicalEmotion(raw: string, overrides: EmotionOverrides = {}): string {
  return matchEmotion(raw, overrides).canonical;
}

export interface EmotionStat {
  canonical: string;
  count: number;
  /** The user's own words that were merged into this family, with counts. */
  variants: { raw: string; count: number }[];
  /** True when at least one variant was folded in from a different wording. */
  merged: boolean;
  valence: EmotionFamily["valence"] | null;
}

export interface EmotionStats {
  stats: EmotionStat[];
  /** Raw labels that matched nothing and so stand alone. */
  unmapped: string[];
}

/** The emotion label Reflect should read for an entry: the summary's core
 *  emotion, falling back to the trace's named emotion. */
export function entryEmotion(entry: Entry): string {
  return entry.summary?.coreEmotion?.trim() || entry.summary?.trace.namedEmotion?.trim() || "";
}

/** Aggregate emotions across entries WITHOUT losing the user's wording. */
export function emotionStats(entries: readonly Entry[], overrides: EmotionOverrides = {}): EmotionStats {
  const byCanonical = new Map<string, Map<string, number>>();
  for (const entry of entries) {
    const raw = entryEmotion(entry);
    if (!raw) continue;
    const match = matchEmotion(raw, overrides);
    if (!match.canonical) continue;
    const variants = byCanonical.get(match.canonical) ?? new Map<string, number>();
    variants.set(raw, (variants.get(raw) ?? 0) + 1);
    byCanonical.set(match.canonical, variants);
  }

  const stats: EmotionStat[] = [];
  const unmapped = new Set<string>();
  for (const [canonical, variants] of byCanonical) {
    const variantList = [...variants.entries()]
      .map(([raw, count]) => ({ raw, count }))
      .sort((a, b) => b.count - a.count || a.raw.localeCompare(b.raw));
    const match = matchEmotion(variantList[0].raw, overrides);
    if (match.source === "own") unmapped.add(canonical);
    stats.push({
      canonical,
      count: variantList.reduce((sum, v) => sum + v.count, 0),
      variants: variantList,
      merged: variantList.length > 1,
      valence: valenceOf(canonical),
    });
  }

  stats.sort((a, b) => b.count - a.count || a.canonical.localeCompare(b.canonical));
  return { stats, unmapped: [...unmapped].sort() };
}

/** Raw labels a user might want to map explicitly: standalone words that
 *  appear often enough to matter. */
export function suggestMappings(entries: readonly Entry[], overrides: EmotionOverrides = {}, minCount = 2): { raw: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const raw = entryEmotion(entry);
    if (!raw) continue;
    const match = matchEmotion(raw, overrides);
    if (match.source !== "own") continue;
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= minCount)
    .map(([raw, count]) => ({ raw, count }))
    .sort((a, b) => b.count - a.count || a.raw.localeCompare(b.raw));
}

/** Keep an override table usable and safe to store: keys are normalised, values
 *  are non-empty labels, and anything malformed is dropped rather than passed
 *  on to aggregation. */
export function sanitizeOverrides(raw: unknown): EmotionOverrides {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: EmotionOverrides = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const normalisedKey = emotionKey(key);
    if (!normalisedKey) continue;
    if (typeof value !== "string") continue;
    const label = value.trim().slice(0, 60);
    if (!label) continue;
    out[normalisedKey] = label;
  }
  return out;
}

/** Wording for the UI: "anxious — you wrote: nervous, worried". */
export function describeVariants(stat: EmotionStat): string {
  if (!stat.merged) return "";
  return stat.variants.map((v) => v.raw).join(", ");
}
