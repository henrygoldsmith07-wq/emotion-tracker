export type Role = "user" | "assistant";

/** Provenance of how this reflection's interpretation was produced —
 *  the join key for model-segmented evaluation. */
export interface GenerationMetadata {
  engine: "ai" | "local";
  provider: "nvidia" | "openrouter" | null;
  model: string | null;
  promptVersion: string | null;
  schemaVersion: number;
  startedAt: string;
  completedAt: string;
  attempts: number;
  latencyMs: number | null;
}

export type ReflectionMode = "quick" | "full";

/**
 * Optional structured context — four fast chip-picked dimensions that tell
 * Reflect WHERE and HOW a situation happened, so learning can compare
 * "assumptions over text" with "assumptions in person" instead of guessing
 * from journal text. Optional on every entry; never required.
 */
export interface ReflectionContext {
  /** Where: school | social | family | work | sport | online | other */
  situation?: string | null;
  /** How: in-person | text | call | group | alone */
  interaction?: string | null;
  /** Who: friend | family | teacher | colleague | stranger | other */
  people?: string | null;
  /** State: tired | rushed | stressed | calm | hungry | other */
  state?: string | null;
}

export interface Message {
  role: Role;
  content: string;
}

// Hedged bias flag: avoids false certainty ("you have X") in favour of
// "This interpretation may involve X; here's the evidence for and against".
export interface BiasFlag {
  type: string;
  // Hedged description, e.g. "This reading may involve catastrophizing…"
  description: string;
  // Evidence that the flagged pattern is present
  evidenceFor: string[];
  // Evidence or context that counts against that reading
  evidenceAgainst: string[];
  // 0..1 — how confident the model is that the label applies
  confidence: number;
}

// Structured reflection pipeline:
// event → observations → assumptions → emotion → alternative interpretations → intended outcome → action → predicted outcome → follow-up
export interface StructuredTrace {
  event: string;
  // Observable facts only, no mind-reading ("they said X", not "they think Y")
  observations: string[];
  // Unchecked assumptions / inferences the user treated as fact
  assumptions: string[];
  namedEmotion: string;
  // Other plausible readings of the same situation
  alternativeInterpretations: string[];
  // What the user actually wants to happen
  intendedOutcome: string;
  // Chosen next step the user intends to take
  intendedAction: string;
  // What did I think would happen if I take that action? (prediction to calibrate later)
  predictedOutcome: string;
  // When to check back in (ISO date or free-text like "tomorrow")
  followUpAt: string | null;
  // Free-text outcome recorded later (legacy — prefer Entry.longitudinalReview)
  followUpNote: string | null;
  // One falsification check per assumption, when available: the observable
  // that would count against this reading. Absent on legacy traces.
  assumptionChecks?: AssumptionCheck[];
}

export type AssumptionVerdict = "supported" | "unsupported" | "partial" | "unclear";

/** Which way the user expected the outcome to move relative to the situation. */
export type PredictionDirection = "improve" | "worsen" | "no_change";

/** How close the original prediction landed, recorded at follow-up.
 *  Deliberately separate from assumptionVerdict: an assumption can hold while
 *  the concrete prediction misses (and vice versa). */
export type PredictionRating = "accurate" | "partial" | "inaccurate" | "not_testable";

/** Outcome of resolving a real prediction. Binary core for calibration math:
 *  "happened" → 1, "not_happened" → 0; "partial" is scored separately. */
export type PredictionOutcome = "happened" | "partial" | "not_happened";

/**
 * A precommitted personal forecast — a REAL prediction record.
 *
 * Everything above the freeze line is written ONCE when the user locks the
 * prediction, before the outcome could be known. `confidence` is the
 * probability the user chose at that moment; it is never edited retroactively
 * (a change of mind before resolution creates a new version in
 * Entry.predictionHistory instead). `outcome`/`resolvedAt`/`notes` are written
 * exactly once by resolvePrediction() and only after the window passes —
 * scoring always compares the FROZEN confidence against what actually
 * happened. v1 entries (statement/confidence/horizonAt only) are normalised
 * by predictionScoring.normalizePredictionRecord().
 */
export interface PredictionRecord {
  schemaVersion: 2;
  id: string;
  entryId: string;
  // Frozen at creation (ISO) — never back-dated or edited.
  createdAt: string;
  // What I expect to happen (observable).
  statement: string;
  // What would count as this prediction "happening" — the resolution target.
  targetOutcome: string;
  // When the window closes and reality should be checked (ISO date).
  windowEndsAt: string | null;
  // Probability AT PREDICTION TIME, chosen by the user, 0..1. Null only on
  // legacy/unstated cases — such records are counted but never scored.
  confidence: number | null;
  // Optional free-text rule clarifying edge cases ("reply counts even if late").
  resolutionRule: string | null;
  // Which way the outcome was expected to move (supports expectation-drift insight).
  direction: PredictionDirection | null;
  // Optional domain tag ("work", "family") for grouped trends.
  contextTag: string | null;
  // ── frozen above · resolution below (write-once) ──
  outcome: PredictionOutcome | null;
  resolvedAt: string | null;
  notes: string | null;
  // ── immutability & provenance (additive, v2-compatible) ──
  // Set when this commitment was REPLACED by a newer forecast before its
  // window closed. Withdrawn records are never scored and never deleted —
  // changing your mind cannot erase a commitment, only supersede it, and it
  // becomes impossible once windowEndsAt has passed.
  withdrawnAt?: string | null;
  // Scoring/calibration mechanics version frozen at lock time
  // (lib/predictionScoring.ts SCORING_VERSION). Later metric changes must
  // branch on this instead of silently re-scoring old commitments.
  scoringVersion?: number | null;
  // Prospective experiment arm at lock time ("A_feedback" | "B_no_feedback"),
  // assigned only for opt-in participants — see lib/experiment.ts.
  studyArm?: string | null;
}

export interface LongitudinalReview {
  // What action did I actually take? (may differ from intendedAction)
  actualActionTaken: string | null;
  // What actually happened?
  actualOutcome: string | null;
  // Was my original assumption supported?
  assumptionVerdict: AssumptionVerdict | null;
  // Brief calibration note: what did I learn?
  calibrationNote: string | null;
  // When the review was completed (ISO)
  reviewedAt: string | null;
  // How close the ORIGINAL prediction landed (absent/null on legacy reviews).
  predictionRating?: PredictionRating | null;
  // What I would predict next time (optional; absent on legacy reviews).
  nextTimePrediction?: string | null;
  /** Wall-clock ms for the Reality Check session (absent on legacy reviews).
   *  Product friction measurement only — never engagement scoring. */
  durationMs?: number | null;
  /**
   * Verdict per falsifier, keyed by the falsifier's index in
   * trace.assumptionChecks ("0", "1", …).
   *
   * `assumptionVerdict` is one answer for the whole reflection, but a
   * reflection usually carries several assumptions and therefore several
   * falsifiers. Without this, recording one verdict silences every falsifier
   * on that reflection — including the ones nobody actually checked, which is
   * how a question gets silently dropped from the learning record.
   *
   * Keyed by index rather than text to match how falsifiers are paired to
   * assumptions when the reflection is written. Legacy reviews have none:
   * those fall back to the entry-level verdict (see realityChecks.ts).
   */
  checkVerdicts?: Record<string, AssumptionVerdict> | null;
}

// A concrete, observable check that could prove an assumption wrong —
// what makes an interpretation falsifiable rather than just plausible.
export interface AssumptionCheck {
  // which assumption this belongs to (matches trace.assumptions text)
  assumption: string;
  // the observable that, if true, would count against this reading
  falsifier: string;
}

export interface ReflectionSummary {
  // What the structured pipeline produced
  trace: StructuredTrace;
  // Back-compat / display convenience — derived from trace
  coreEmotion: string;
  underlyingTriggers: string[];
  possibleBiases: BiasFlag[];
  otherPerspective: string;
  balancedAssessment: string;
  cautionFlags: string[];
  suggestedNextSteps: string[];
  // Short hedged disclaimer when biases were flagged
  hedgedDisclaimer: string | null;
  // The system's overall confidence in THIS interpretation, 0..1 — the anchor
  // self-calibration is measured against. Absent on legacy summaries.
  overallConfidence?: number | null;
}

export interface Entry {
  id: string;
  createdAt: string;
  title: string;
  messages: Message[];
  summary: ReflectionSummary | null;
  status: "in_progress" | "complete";
  // Existing entries default to full mode when this field is absent.
  mode?: ReflectionMode;
  // Wall-clock time for a continuous reflection session. Long abandoned/resumed
  // sessions are deliberately left undefined so idle time is not reported as
  // "time per reflection". Absent on legacy entries too.
  durationMs?: number;
  // Full longitudinal loop — filled after followUpAt, separate from the original trace
  longitudinalReview?: LongitudinalReview | null;
  /** How the interpretation was produced (absent on legacy entries). */
  generation?: GenerationMetadata;
  /** Which guided flow this entry belongs to — persisted so reloads and
   *  selection switches can't cross wires between AI and offline sessions. */
  reflectionEngine?: "local" | "ai";
  /** Optional structured context chips (where/how/who/state) — additive and
   *  absent on legacy entries. Used only as grouping evidence in Learn. */
  context?: ReflectionContext;
  /** Current prediction record (v2, frozen at lock time). Absent on legacy
   *  entries, where only trace.predictedOutcome free text exists. */
  prediction?: PredictionRecord | null;
  /** Previous versions of the prediction — append-only audit trail (newest
   *  last). The original is never rewritten; edits archive the prior version
   *  here first. Absent on legacy entries. */
  predictionHistory?: PredictionRecord[];
}

export interface ToastState {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}
