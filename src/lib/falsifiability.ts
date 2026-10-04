// falsifiability.ts — will this prediction actually tell you anything later?
//
// WHY THIS EXISTS
// Reflect's calibration story rests on one number: the Brier score over
// forecasts the user locked BEFORE knowing the outcome. That number is only
// as honest as the forecasts fed into it, and three kinds of forecast poison
// it silently — none of them flagged anywhere except one UI banner that
// disappears the moment the prediction is locked:
//
//   1. UNFALSIFIABLE — "things will be fine", "it'll work out". True under
//      every outcome, so Brier rewards the user for saying nothing.
//   2. SELF-DETERMINED — "I will send the email", "I'm going to ask her".
//      True by construction; it measures follow-through, not judgement, and
//      it inflates the hit rate in a way that reads as predictive skill.
//   3. UNBOUNDED — "someday", "eventually", "one day". Never falsifiable in
//      practice because no window ever closes.
//
// The discipline here is the one predictionScoring.ts already uses for
// withdrawn commitments: EXCLUDE from scoring, NEVER from the count. These
// stay in the resolution funnel under `uninformative`, so dropping them can
// never quietly shrink the denominator — the failure mode that makes a
// calibration report self-serving.
//
// Nothing here is a score of the user. `testability` describes the sentence.

import { vaguePredictionReason, vaguePredictionKind } from "./validation";

export type PredictionIssueKind = "vague" | "self_determined" | "unbounded_time";

export interface PredictionIssue {
  kind: PredictionIssueKind;
  /** The phrase that triggered it, or the existing vague-prediction reason. */
  detail: string;
  /** What to change so the commitment can be tested. */
  fix: string;
  /**
   * "structural" — the sentence cannot discriminate between outcomes no matter
   * what happens, so it must never enter calibration math.
   * "advisory"  — worth improving, but the user still made a real commitment
   * (e.g. it is merely terse), so it stays scorable.
   */
  weight: "structural" | "advisory";
}

export interface PredictionFalsifiability {
  /** The commitment, normalised for analysis. */
  text: string;
  /**
   * 0..1 — how testable the sentence is. This is a property of the WORDING,
   * never of the person, and it is not shown as a judgement.
   */
  testability: number;
  issues: PredictionIssue[];
  /**
   * True when the commitment cannot discriminate between outcomes at all —
   * unfalsifiable, or so self-determined that landing it measures nothing but
   * follow-through. These are never scored; they are always counted.
   */
  uninformative: boolean;
  /** One line, plain, actionable. Null when there is nothing to say. */
  guidance: string | null;
}

/** First-person future marking — the subject is the user, not the world. */
const FIRST_PERSON_FUTURE =
  /\b(?:i|we)\s*(?:will|wo'?ll|shall|am going to|'m going to|are going to|'re going to|plan to|intend to|decided to|will be|will have)\b/i;

/**
 * Deliberately a closed list of ACT-TOWARD-SOMEONE verbs, not an open POS
 * guess. "I will feel calmer by Friday" is a legitimate personal forecast and
 * must NOT be flagged; "I will send the email" tests nothing about a reading.
 * Keeping the list closed means we only ever flag the clear cases.
 */
const CONTROLLABLE_ACT =
  /\b(?:send|email|e-mail|text|message|call|reply|respond|answer|ask|tell|say|show|go|leave|book|cancel|pay|file|submit|speak|talk|meet|see|write|apply|resign|hand ?in|follow up|chase|raise it|bring it up|push back|set it in stone)\b/i;

/** Vague time anchors with no closing window. */
const UNBOUNDED_TIME =
  /\b(?:someday|one day|eventually|at some point|in the future|at some stage|down the line|when it(?:'s| is) ready|when things settle|soon)\b/i;

function wordCount(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

export function assessPrediction(text: string): PredictionFalsifiability {
  const raw = String(text ?? "").trim();
  const issues: PredictionIssue[] = [];

  // 1. Unfalsifiable wording — reuse the existing, already-shipped detector so
  //    the UI banner and the scoring gate can never disagree. Severity is
  //    resolved via vaguePredictionKind: a merely THIN sentence is advisory
  //    (the user locked it deliberately) and stays scorable; a placeholder or
  //    a compatible-with-anything sentence is structural and never is.
  const vagueReason = vaguePredictionReason(raw);
  if (vagueReason) {
    const kind = vaguePredictionKind(raw);
    const structural = kind === "placeholder" || kind === "unfalsifiable";
    issues.push({
      kind: "vague",
      detail: vagueReason,
      fix:
        kind === "thin"
          ? "Name who does what and what you would see — a short sentence can still be specific."
          : "Name who does what, by when, and what you would see if it went the other way.",
      weight: structural ? "structural" : "advisory",
    });
  }

  // 2. Self-determined: the user is the only agent and the act is one they
  //    fully control. Excluded from "I think"/"I expect" phrasings, which are
  //    predictions ABOUT the world even though they start with "I".
  const isPredictionAboutWorld = /\b(?:i think|i expect|i believe|i guess|i reckon|i bet|i predict|i imagine)\b/i.test(raw);
  if (FIRST_PERSON_FUTURE.test(raw) && !isPredictionAboutWorld && CONTROLLABLE_ACT.test(raw)) {
    const act = CONTROLLABLE_ACT.exec(raw)?.[1] ?? raw.split(/\s+/).slice(-1)[0];
    issues.push({
      kind: "self_determined",
      detail: `This depends on what you do, not on what happens (“${act}”)`,
      fix: "Predict what the OTHER side does, or how the situation changes — something you do not fully control.",
      weight: "structural",
    });
  }

  // 3. No closing window. Advisory: it is a real gap, but the user may still
  //    resolve it manually, so it does not by itself disqualify the score.
  if (UNBOUNDED_TIME.test(raw)) {
    issues.push({
      kind: "unbounded_time",
      detail: "No point at which this could be settled",
      fix: "Give it a date. Without one it can never be scored.",
      weight: "advisory",
    });
  }

  // Testability starts neutral and is marked down per issue. Length matters
  // only slightly: a short sentence can be perfectly specific.
  let testability = 1;
  for (const issue of issues) {
    testability -= issue.kind === "vague" ? 0.6 : issue.kind === "self_determined" ? 0.7 : 0.3;
  }
  if (wordCount(raw) < 4) testability -= 0.2;
  testability = Math.max(0, Math.min(1, testability));

  const uninformative = issues.some((i) => i.weight === "structural");

  const guidance = issues.length === 0
    ? null
    : issues.map((i) => i.fix).join(" ");

  return { text: raw, testability, issues, uninformative, guidance };
}

/** Convenience for call sites that only need the verdict. */
export function isUninformativePrediction(text: string): boolean {
  return assessPrediction(text).uninformative;
}

/** The share of commitments that carry no information about a reading. */
export function uninformativeShare(items: { statement: string }[]): {
  uninformative: number;
  total: number;
  share: number | null;
  note: string | null;
} {
  const total = items.length;
  const uninformative = items.filter((i) => assessPrediction(i.statement).uninformative).length;
  const share = total > 0 ? uninformative / total : null;
  const note =
    total === 0
      ? null
      : uninformative === 0
        ? null
        : `${uninformative} of ${total} commitments could not be tested either way (${Math.round((uninformative / total) * 100)}%). They are counted but never scored — a high hit rate among them reflects follow-through, not judgement.`;
  return { uninformative, total, share, note };
}

/** Per-issue counts, for surfacing WHICH weakness dominates. */
export function issueBreakdown(items: { statement: string }[]): Record<PredictionIssueKind, number> {
  const out: Record<PredictionIssueKind, number> = { vague: 0, self_determined: 0, unbounded_time: 0 };
  for (const item of items) {
    for (const issue of assessPrediction(item.statement).issues) out[issue.kind]++;
  }
  return out;
}