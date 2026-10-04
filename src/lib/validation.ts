// validation.ts — pure validators shared by the API route and the UI — and exercised directly by regression tests.
// They enforce the structured pipeline and the hedged-language contract.

import type { BiasFlag, LongitudinalReview, PredictionRecord, PredictionRating, ReflectionSummary, StructuredTrace } from "./types";
import { separateClaim } from "./factSeparation";

const FORBIDDEN_CERTAINTY_RE = /\b(you have|you are suffering from|diagnosis|you suffer from)\b/i;
const MIN_CONFIDENCE_THRESHOLD = 0.45;
// A "strongly supported" reading must be grounded: this much evidence, minimum.
const HIGH_CONFIDENCE = 0.9;
const HIGH_CONFIDENCE_MIN_EVIDENCE = 2;

export function containsFalseCertainty(text: string): boolean {
  return FORBIDDEN_CERTAINTY_RE.test(text);
}

export function isHedgedDescription(text: string): boolean {
  // Hedged bias descriptions should contain a hedge and avoid forbidden certainty phrases
  if (containsFalseCertainty(text)) return false;
  return /\b(may|might|could|appears|seems|possibly|perhaps)\b/i.test(text);
}

export function validateBiasFlag(b: BiasFlag): string[] {
  const errors: string[] = [];
  if (!b.type || !b.type.trim()) errors.push("bias type is required");
  if (!b.description || !b.description.trim()) errors.push("bias description is required");
  else {
    if (containsFalseCertainty(b.description)) {
      errors.push(`bias description must not assert false certainty [${b.type}]`);
    }
    if (!isHedgedDescription(b.description)) {
      errors.push(`bias description should be hedged (may/might/could…) [${b.type}]`);
    }
  }
  if (!Array.isArray(b.evidenceFor)) errors.push("evidenceFor must be an array");
  if (!Array.isArray(b.evidenceAgainst)) errors.push("evidenceAgainst must be an array");
  if (typeof b.confidence !== "number" || b.confidence < 0 || b.confidence > 1) {
    errors.push("confidence must be a number in [0,1]");
  } else if (b.confidence > 0 && b.confidence < MIN_CONFIDENCE_THRESHOLD) {
    // Below threshold, the flag should have been omitted entirely rather than hedged — warn
    errors.push(`confidence ${b.confidence} below hedged threshold; omit the flag instead`);
  }
  return errors;
}

export function validateTrace(t: StructuredTrace): string[] {
  const errors: string[] = [];
  if (!t.event || !t.event.trim()) errors.push("trace.event is required");
  if (!Array.isArray(t.observations) || t.observations.length === 0) errors.push("trace.observations (at least 1) required");
  if (!Array.isArray(t.alternativeInterpretations) || t.alternativeInterpretations.length === 0)
    errors.push("trace.alternativeInterpretations (at least 1) required");
  if (!t.namedEmotion || !t.namedEmotion.trim()) errors.push("trace.namedEmotion is required");
  if (!t.intendedOutcome || !t.intendedOutcome.trim()) errors.push("trace.intendedOutcome is required");
  if (!t.intendedAction || !t.intendedAction.trim()) errors.push("trace.intendedAction is required");
  if (!t.predictedOutcome || !String(t.predictedOutcome).trim()) errors.push("trace.predictedOutcome is required (what did I think would happen?)");
  // Observation vs assumption leakage. This used to be a three-phrase regex
  // ("they think|they believe|they want to make me"), which caught the rarest
  // form and missed the dominant one: an inference frame ("she was being
  // dismissive", "it felt like a test", "they'll definitely pull out"). Those
  // pass every other gate, get rendered with observation styling, and then get
  // counted as evidence for the very assumption they were smuggled in to
  // support. The full detector is in lib/factSeparation.ts.
  for (const obs of Array.isArray(t.observations) ? t.observations : []) {
    const sep = separateClaim(obs);
    if (sep.tier === "inference_risk") {
      errors.push(`observations should be factual, not mind-reading — “${String(obs).trim().slice(0, 48)}” reads as an interpretation (${sep.markers[0].kind.replace(/_/g, " ")}); ${sep.markers[0].fix}`);
    }
  }
  return errors;
}

/** Falsification checks must reference real assumptions and name an
 *  observable — a vague falsifier is not falsifiability. */
export function validateAssumptionChecks(trace: StructuredTrace): string[] {
  const errors: string[] = [];
  const checks = trace.assumptionChecks ?? [];
  if (checks.length === 0) return errors;
  const assumptionTexts = trace.assumptions.map((a) => normText(a));
  for (let i = 0; i < checks.length; i++) {
    const c = checks[i];
    if (!c || typeof c !== "object") {
      errors.push(`assumptionChecks[${i}] must be an object`);
      continue;
    }
    if (!c.assumption || !normText(c.assumption)) errors.push(`assumptionChecks[${i}].assumption is required`);
    else if (!assumptionTexts.some((t) => t.includes(normText(c.assumption).slice(0, 24)) || normText(c.assumption).includes(t.slice(0, 24)))) {
      errors.push(`assumptionChecks[${i}].assumption does not match any trace assumption`);
    }
    if (!c.falsifier || c.falsifier.trim().length < 12) {
      errors.push(`assumptionChecks[${i}].falsifier must name a concrete observable (min 12 chars)`);
    }
    if (c.falsifier && containsFalseCertainty(c.falsifier)) {
      errors.push(`assumptionChecks[${i}].falsifier must not assert false certainty`);
    }
  }
  return errors;
}

function normText(s: string): string {
  return String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function validateSummary(s: ReflectionSummary): string[] {
  const errors: string[] = [];
  if (!s.trace) errors.push("summary.trace is required");
  else {
    errors.push(...validateTrace(s.trace));
    errors.push(...validateAssumptionChecks(s.trace));
  }
  if (!s.coreEmotion || !s.coreEmotion.trim()) errors.push("coreEmotion is required");
  if (!Array.isArray(s.possibleBiases)) {
    errors.push("possibleBiases must be an array");
  } else {
    for (const b of s.possibleBiases) errors.push(...validateBiasFlag(b));
    if (s.possibleBiases.length > 0) {
      if (!s.hedgedDisclaimer || !s.hedgedDisclaimer.trim()) {
        errors.push("hedgedDisclaimer is required when biases are flagged");
      } else if (containsFalseCertainty(s.hedgedDisclaimer)) {
        errors.push("hedgedDisclaimer must not assert false certainty");
      }
    }
  }
  if (!s.balancedAssessment || !s.balancedAssessment.trim()) errors.push("balancedAssessment is required");
  // Calibration grounding: a "strongly supported" reading must cite real
  // evidence — at least two substantive observations, or bias-level evidence
  // totalling two. Confidence without evidence is exactly what calibration
  // measurement punishes later.
  if (typeof s.overallConfidence === "number") {
    if (!Number.isFinite(s.overallConfidence) || s.overallConfidence < 0 || s.overallConfidence > 1) {
      errors.push("overallConfidence must be a number in [0,1]");
    } else if (s.overallConfidence >= HIGH_CONFIDENCE) {
      const obsCount = (Array.isArray(s.trace?.observations) ? s.trace!.observations : []).filter((o) => normText(o).length >= 8).length;
      const evidenceCount = (Array.isArray(s.possibleBiases) ? s.possibleBiases : []).reduce(
        (sum, b) => sum + (Array.isArray(b.evidenceFor) ? b.evidenceFor.filter((x) => normText(x).length >= 8).length : 0),
        0,
      );
      if (obsCount < HIGH_CONFIDENCE_MIN_EVIDENCE && evidenceCount < HIGH_CONFIDENCE_MIN_EVIDENCE) {
        errors.push(`overallConfidence ${s.overallConfidence} claims strong support but cites < ${HIGH_CONFIDENCE_MIN_EVIDENCE} substantive observations or evidence items`);
      }
      if (Array.isArray(s.trace?.assumptions) && s.trace.assumptions.length > 0 && !(s.trace.assumptionChecks?.length)) {
        errors.push("overallConfidence ≥ 0.9 requires at least one falsification check (assumptionChecks) — an unfalsifiable reading cannot be strongly supported");
      }
    }
    // TIGHTENING (was: only enforced at confidence ≥ 0.9). Any reading that
    // opts into a scored confidence and names an assumption must also name a
    // way to disprove it. Below 0.9 the claim is weak, but it is still a claim
    // that self-calibration will later score against a real outcome — and a
    // reading with no falsifier can never be scored either way, so the
    // confidence number would be unfalsifiable measurement. Legacy summaries
    // that never set overallConfidence are untouched.
    else if (
      Array.isArray(s.trace?.assumptions) &&
      s.trace.assumptions.length > 0 &&
      !(s.trace.assumptionChecks?.length)
    ) {
      errors.push("a scored reading (overallConfidence set) that names an assumption must include at least one falsification check — an unfalsifiable reading cannot be calibrated");
    }
  }
  return errors;
}

const VALID_VERDICTS: LongitudinalReview["assumptionVerdict"][] = ["supported", "unsupported", "partial", "unclear"];

export function validateLongitudinalReview(r: LongitudinalReview | null | undefined): string[] {
  if (!r) return [];
  const hasAny = Boolean(r.actualActionTaken || r.actualOutcome || r.assumptionVerdict || r.calibrationNote);
  if (!hasAny) return [];
  const errors: string[] = [];
  if (r.assumptionVerdict !== null && !VALID_VERDICTS.includes(r.assumptionVerdict)) {
    errors.push("assumptionVerdict must be supported|unsupported|partial|unclear");
  }
  // If a review is started, actualOutcome is the core field
  if (r.assumptionVerdict !== null && (!r.actualOutcome || !r.actualOutcome.trim())) {
    errors.push("actualOutcome is required when recording a verdict");
  }
  if (r.actualOutcome && r.actualOutcome.trim().length > 2000) errors.push("actualOutcome too long");
  if (r.calibrationNote && r.calibrationNote.trim().length > 2000) errors.push("calibrationNote too long");
  return errors;
}

export const VALIDATION = { MIN_CONFIDENCE_THRESHOLD, HIGH_CONFIDENCE, HIGH_CONFIDENCE_MIN_EVIDENCE, VALID_VERDICTS } as const;

const VALID_PREDICTION_DIRECTIONS = ["improve", "worsen", "no_change"] as const;
const VALID_PREDICTION_RATINGS = ["accurate", "partial", "inaccurate", "not_testable"] as const;
const VALID_PREDICTION_OUTCOMES = ["happened", "partial", "not_happened"] as const;
export const PREDICTION_ENUMS = { directions: VALID_PREDICTION_DIRECTIONS, ratings: VALID_PREDICTION_RATINGS, outcomes: VALID_PREDICTION_OUTCOMES } as const;

/** Structural validation for the frozen PredictionRecord (v2). Soft on
 *  optionality (probability/window are progressive disclosure) but strict on
 *  shape — a malformed record must never enter forecast-scoring math. */
export function validatePrediction(p: PredictionRecord | null | undefined): string[] {
  if (!p) return [];
  const errors: string[] = [];
  if (p.schemaVersion !== 2) errors.push("prediction.schemaVersion must be 2");
  if (!p.id || typeof p.id !== "string") errors.push("prediction.id is required");
  if (!p.entryId || typeof p.entryId !== "string") errors.push("prediction.entryId is required");
  if (!p.createdAt || typeof p.createdAt !== "string" || Number.isNaN(new Date(p.createdAt).getTime())) {
    errors.push("prediction.createdAt must be a valid ISO timestamp");
  }
  if (!p.statement || !String(p.statement).trim()) errors.push("prediction.statement is required");
  else if (String(p.statement).length > 2000) errors.push("prediction.statement too long (max 2000)");
  if (p.confidence != null && (typeof p.confidence !== "number" || !Number.isFinite(p.confidence) || p.confidence < 0 || p.confidence > 1)) {
    errors.push("prediction.confidence must be a number in [0,1] or null");
  }
  if (p.direction != null && !VALID_PREDICTION_DIRECTIONS.includes(p.direction)) {
    errors.push(`prediction.direction must be one of ${VALID_PREDICTION_DIRECTIONS.join("|")}`);
  }
  if (p.windowEndsAt != null && typeof p.windowEndsAt !== "string") errors.push("prediction.windowEndsAt must be a string or null");
  if (p.outcome != null && !VALID_PREDICTION_OUTCOMES.includes(p.outcome)) {
    errors.push(`prediction.outcome must be one of ${VALID_PREDICTION_OUTCOMES.join("|")} or null`);
  }
  // A resolved outcome must carry its resolution timestamp — an outcome
  // without resolvedAt would let scores appear without a real follow-up.
  if (p.outcome != null && (!p.resolvedAt || typeof p.resolvedAt !== "string" || Number.isNaN(new Date(p.resolvedAt).getTime()))) {
    errors.push("prediction.resolvedAt must be a valid ISO timestamp when outcome is set");
  }
  return errors;
}

/**
 * The single, shared sentinel for "the reflection captured no prediction".
 *
 * This used to be a sentence duplicated in two places — the provider
 * post-processor wrote it into `trace.predictedOutcome`, and the vagueness
 * detector matched it with `/^no specific prediction/i`. Two copies of the same
 * string in two files is exactly how they drift, and they had: the backfill ran
 * BEFORE validation, so `validateTrace`'s "predictedOutcome is required" error
 * could never fire, while the fake sentence was rendered in the summary as
 * though the user had actually predicted something.
 *
 * One constant, one matcher. The UI uses `isNoPredictionCaptured` to say
 * "nothing was captured to test" instead of displaying a non-prediction as one.
 */
export const NO_PREDICTION_CAPTURED =
  "No specific prediction was captured — compare your intended outcome vs what actually happened at follow-up." as const;

/** True when `text` is the no-prediction sentinel (case-insensitive). */
export function isNoPredictionCaptured(text: string | null | undefined): boolean {
  return /^no specific prediction/i.test(String(text ?? "").trim());
}

/**
 * Returns WHY a prediction text is too vague to test, or null when it names
 * something checkable. Deliberately conservative: this guards against the two
 * failure modes that make calibration fake — predictions so vague they can be
 * declared correct afterwards ("things will be fine"), and the legacy
 * no-prediction backfill. It is a soft warning, not a hard reject: the user
 * always decides what their prediction means.
 */
export function vaguePredictionReason(text: string): string | null {
  const t = String(text ?? "").trim();
  if (!t) return null; // absence is handled elsewhere; vagueness needs content
  if (isNoPredictionCaptured(t)) {
    return "This is a placeholder, not a prediction — it can't be right or wrong later.";
  }
  if (t.length < 12) {
    return "Too short to test — name what you expect to observe.";
  }
  // Generic single-clause optimism/pessimism with no concrete subject or event:
  // "it'll be fine" is compatible with almost any outcome.
  if (/^(i (think|reckon|bet) )?(it'?ll|it will|it should|things will|everything will|they'?ll|he'?ll|she'?ll|i'?ll) (be |go |work out |end up |turn out )?(fine|ok|okay|good|great|well|bad|badly|terrible|terribly|awful|awfully|better|worse|different)\.?$/i.test(t)) {
    return "This could fit almost any outcome — name who does what, and what you'd see if it went differently.";
  }
  return null;
}

/**
 * How UNTESTABLE a prediction is, as a severity rather than a yes/no.
 *
 * `vaguePredictionReason` is a soft authoring-time warning and deliberately
 * fires on thin sentences ("too short"). That is the right signal when you are
 * still writing, but it is the WRONG signal for deciding what enters
 * calibration math: a user who explicitly locks a 70% probability on a
 * four-word commitment has made a real commitment, and the short-ness of the
 * text is not evidence that the score should be discarded.
 *
 * So the two are separated:
 *   "placeholder"    — the literal no-prediction backfill string. Carries no
 *                      commitment at all; never scorable.
 *   "unfalsifiable"  — compatible with essentially any outcome ("it'll be
 *                      fine"). True under every possible world, so it cannot
 *                      discriminate and would flatter Brier by saying nothing.
 *   "thin"           — merely terse. An authoring hint only. Still scorable,
 *                      because the user chose it deliberately.
 *
 * Only the first two are structural. See lib/falsifiability.ts.
 */
export type VaguenessKind = "placeholder" | "unfalsifiable" | "thin";

export function vaguePredictionKind(text: string): VaguenessKind | null {
  const t = String(text ?? "").trim();
  if (!t) return null;
  if (isNoPredictionCaptured(t)) return "placeholder";
  if (t.length < 12) return "thin";
  if (/^(i (think|reckon|bet) )?(it'?ll|it will|it should|things will|everything will|they'?ll|he'?ll|she'?ll|i'?ll) (be |go |work out |end up |turn out )?(fine|ok|okay|good|great|well|bad|badly|terrible|terribly|awful|awfully|better|worse|different)\.?$/i.test(t)) {
    return "unfalsifiable";
  }
  return null;
}

export function validatePredictionRating(r: PredictionRating | null | undefined): boolean {
  return r == null || VALID_PREDICTION_RATINGS.includes(r);
}
