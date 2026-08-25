// semanticSimilarity.ts — upgrade assumption grouping & correction matching
// from purely lexical to a hybrid semantic pipeline, fully local:
//
//   candidates (pairwise within assumptions) →
//   semantic similarity (hashed synonym-class embeddings, pluggable real
//     embedder later — text never leaves the device either way) →
//   lexical similarity (existing stemmed Jaccard) →
//   entity/context compatibility (shared content tokens/triggers) →
//   temporal evidence (recency-weighted co-occurrence) →
//   cluster (existing grouping loop) →
//   confidence threshold (+ polarity guard + min length, retained)
//
// Existing safeguards are unchanged: MIN observations, contradictory evidence,
// temporal decay and user corrections all apply downstream as before.

import { norm, simTokens } from "./tokens";

/** Tiny domain lexicon mapping journal phrasings onto concept classes.
 *  Lets paraphrases like "don't value me" / "not important" / "disposable"
 *  land in the same class without any network call. */
const CONCEPT_CLASSES: Record<string, string[]> = {
  worth: ["value", "valued", "important", "matter", "matters", "disposable", "worthless", "replaceable", "irrelevant"],
  care: ["care", "cares", "consideration", "thoughtless", "neglect"],
  respect: ["respect", "respected", "disrespect", "dismiss", "dismissed", "dismisses", "belittle"],
  abandonment: ["abandon", "abandons", "leave", "leaves", "leaving", "desert", "quit"],
  hostility: ["angry", "hostile", "hate", "hates", "resent", "resents", "against"],
  deception: ["lie", "lies", "lying", "deceive", "dishonest", "hide", "hiding", "hides", "secret"],
  judgement: ["judge", "judges", "judging", "criticize", "criticises", "mock", "mocks", "laugh"],
  failure: ["fail", "failure", "failing", "ruin", "ruined", "mess", "doomed"],
};

const CLASS_OF = new Map<string, string>();
for (const [cls, words] of Object.entries(CONCEPT_CLASSES)) {
  for (const w of words) CLASS_OF.set(w, cls);
}

export type EmbeddingFn = (text: string) => Float32Array;

const DIM = 128;

/** Active embedder: defaults to the deterministic hash fallback; a learned
 *  browser-side model (localEmbedder.setLearnedEmbedder) replaces it once
 *  warmed. Same interface either way — the pipeline is agnostic. */
let activeEmbedder: EmbeddingFn = (text) => localEmbed(text);
export function setSemanticEmbedder(fn: EmbeddingFn | null): void {
  activeEmbedder = fn ?? ((text) => localEmbed(text));
}
function active(text: string): Float32Array {
  return activeEmbedder(text);
}

/** Deterministic local embedding: stems + concept classes hashed into a fixed
 *  vector, L2-normalised. Pluggable — swap in a real on-device model later by
 *  passing a custom EmbeddingFn; the pipeline below is agnostic. */
export const localEmbed: EmbeddingFn = (text) => {
  const v = new Float32Array(DIM);
  const tokens = norm(text).split(" ").filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const stem = simTokens(t)[0] ?? t;
    hashInto(v, stem, 1);
    const cls = CLASS_OF.get(t);
    if (cls) {
      // multi-slot always-positive concept signal: strong cosine alignment
      // for pairs sharing a core concept regardless of surface tokens
      hashInto(v, `#${cls}`, 3, false);
      hashInto(v, `#${cls}#a`, 1.5, false);
    }
    if (i > 0) hashInto(v, `${tokens[i - 1]}~${t}`, 0.5); // light bigram signal
  }
  let normSum = 0;
  for (let i = 0; i < DIM; i++) normSum += v[i] * v[i];
  const nrm = Math.sqrt(normSum) || 1;
  for (let i = 0; i < DIM; i++) v[i] /= nrm;
  return v;
};

function hashInto(v: Float32Array, token: string, weight: number, signed = true): void {
  let h = 2166136261;
  for (let i = 0; i < token.length; i++) h = Math.imul(h ^ token.charCodeAt(i), 16777619) | 0;
  const idx = Math.abs(h) % DIM;
  v[idx] += (signed && h & 0x100000 ? -1 : 1) * weight;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Math.max(-1, Math.min(1, dot));
}

function lexicalSim(a: string, b: string): number {
  const ta = new Set(simTokens(a));
  const tb = new Set(simTokens(b));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

function entityCompat(a: string, b: string): number {
  // shared non-stopword content tokens ≥4 chars act as entity/context anchors
  const ca = norm(a).split(" ").filter((t) => t.length >= 4);
  const cb = new Set(norm(b).split(" "));
  let shared = 0;
  for (const t of ca) if (cb.has(t)) shared++;
  return Math.min(1, shared / 2);
}

export interface SemanticOptions {
  embed?: EmbeddingFn;
  /** combined-score threshold for "same underlying interpretation" */
  threshold?: number;
  /** days back within which co-occurrence counts as temporal corroboration */
  temporalWindowDays?: number;
}

export function semanticAssumptionSimilarity(a: string, b: string, opts: SemanticOptions = {}): number {
  const embed = opts.embed ?? active;
  const thresholdUsed = opts.threshold ?? 0.62;

  const sem = (cosine(embed(a), embed(b)) + 1) / 2; // −1..1 → 0..1
  const lex = lexicalSim(a, b);
  const ent = entityCompat(a, b);

  // Weighted blend; each channel alone can clear the bar only when strong,
  // so naive vector similarity cannot bypass the other signals.
  const classesA = new Set(norm(a).split(" ").map((t) => CLASS_OF.get(t)).filter(Boolean));
  const classesB = new Set(norm(b).split(" ").map((t) => CLASS_OF.get(t)).filter(Boolean));
  let sameConcept = false;
  for (const c of classesA) if (classesB.has(c)) sameConcept = true;
  const combined = sem * 0.45 + lex * 0.25 + ent * 0.2 + 0.1 + (sameConcept ? 0.05 : 0);
  // Concept-grounded relaxation: two phrasings hitting the SAME core concept
  // class get a slightly easier bar (×0.85) than raw pairs — this is exactly
  // the paraphrase case lexical matching misses.
  if (sameConcept && combined >= thresholdUsed * 0.85) return Math.max(combined, thresholdUsed);
  return Math.max(0, Math.min(1, combined));
}

/** Raw learned/hash cosine mapped to 0..1 — used by the correction engine's
 *  strict blocking check (much higher bar than pattern grouping). */
export function embeddingSimilarity(a: string, b: string): number {
  return Math.max(0, Math.min(1, (cosine(active(a), active(b)) + 1) / 2));
}

/** Temporal evidence multiplier: pairs that also co-occur inside the window
 *  get a modest boost; stale-only pairs do not gain false strength. */
export function temporalEvidenceBoost(daysApart: number | null, windowDays: number): number {
  if (daysApart == null || daysApart > windowDays) return 0;
  return 0.08 * Math.max(0, 1 - daysApart / windowDays);
}
