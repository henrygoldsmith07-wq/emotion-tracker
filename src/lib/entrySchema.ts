// entrySchema.ts — ONE normaliser for untrusted reflection records.
//
// The same rows reach Reflect from two very different directions: a user-chosen
// backup file (importExport.ts) and the canonical IndexedDB store (db.ts).
// Both used to need their own notion of "what is a valid row", which is exactly
// how a record can be accepted on one path and quietly mangled on the other.
//
// Two modes, one implementation:
//   "import" — a row may be missing identity; we synthesise a fallback id/date
//              so a partial backup still restores something readable.
//   "local"   — the canonical store. Identity is NEVER invented: a row without
//              a usable id or createdAt cannot be addressed, diffed or deleted,
//              so it is reported as unrecoverable rather than quietly rewritten.
//
// Normalisation is NON-DESTRUCTIVE: it builds a new object and never mutates its
// input. Callers that need to persist the normalised form write it back
// explicitly; validation alone leaves the stored bytes untouched.

import type {
  AssumptionVerdict,
  Entry,
  GenerationMetadata,
  LongitudinalReview,
  Message,
  PredictionDirection,
  PredictionOutcome,
  PredictionRating,
  PredictionRecord,
  ReflectionContext,
  ReflectionMode,
  ReflectionSummary,
} from "./types";
import { PREDICTION_ENUMS, validatePredictionRating } from "./validation";
import { parseLocalDate } from "./localDate";

export const MAX_ENTRIES = 2000;
export const MAX_IMPORT_ENTRIES = MAX_ENTRIES;
export const MAX_MESSAGES_PER_ENTRY = 200;
export const MAX_MESSAGE_CHARS = 8000;
export const MAX_TITLE_CHARS = 200;
export const MAX_PREDICTION_HISTORY = 20;

export function validDate(s: unknown): s is string {
  return typeof s === "string" && s.trim() !== "" && !Number.isNaN(new Date(s).getTime());
}

export function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string").map((s) => s.slice(0, MAX_MESSAGE_CHARS));
}

export function asNonEmptyString(v: unknown): string {
  return typeof v === "string" ? v.slice(0, MAX_MESSAGE_CHARS) : "";
}

export type SanitizeMode = "import" | "local";

export interface SanitizeOptions {
  mode: SanitizeMode;
  /** Position in the source array — only used to build import fallback ids. */
  index?: number;
  /** Clock injection point, so fallback timestamps stay deterministic in tests. */
  now?: string;
}

/** Coerce one untrusted row into a valid Entry, or null when the row cannot be
 *  recovered without inventing data. */
export function sanitizeEntryRow(raw: unknown, options: SanitizeOptions): Entry | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const index = options.index ?? 0;
  const now = options.now ?? new Date().toISOString();
  const importMode = options.mode === "import";

  // ── identity ───────────────────────────────────────────────────────────
  const rawId = typeof r.id === "string" ? r.id.trim() : "";
  // The canonical store keys rows by id: an id we invent here would orphan the
  // record from the row actually on disk.
  const id = rawId ? rawId.slice(0, 120) : importMode ? `import-${index}-${now}` : "";
  if (!id) return null;
  if (!validDate(r.createdAt) && !importMode) return null;
  const createdAt = validDate(r.createdAt) ? r.createdAt : now;
  const title = typeof r.title === "string" && r.title.trim() ? r.title.slice(0, MAX_TITLE_CHARS) : "Imported reflection";
  const mode: ReflectionMode = r.mode === "quick" ? "quick" : "full";

  // ── messages: only well-formed {role, content} pairs with known roles ──
  const messages: Message[] = Array.isArray(r.messages)
    ? r.messages
        .slice(0, MAX_MESSAGES_PER_ENTRY)
        .filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null && (m.role === "user" || m.role === "assistant"))
        .map((m) => ({
          role: m.role === "assistant" ? ("assistant" as const) : ("user" as const),
          content: typeof m.content === "string" ? m.content.slice(0, MAX_MESSAGE_CHARS) : "",
        }))
        .filter((m) => m.content.trim() !== "")
    : [];

  const summary = sanitizeSummary(r.summary);

  // longitudinalReview: preserve only substantive review data. Never invent a
  // review timestamp — fabricated dates would corrupt trends.
  const longitudinalReview = sanitizeReview(r.longitudinalReview, createdAt);

  // structured prediction record + append-only history: kept only when
  // structurally sound, so a hostile or corrupt payload can't poison
  // calibration math.
  const prediction = sanitizePrediction(r.prediction, id, createdAt);
  const predictionHistory = Array.isArray(r.predictionHistory)
    ? (r.predictionHistory as unknown[]).slice(0, MAX_PREDICTION_HISTORY).flatMap((h) => {
        const clean = sanitizePrediction(h, id, createdAt);
        return clean ? [clean] : [];
      })
    : undefined;

  const status: Entry["status"] = r.status === "in_progress" ? "in_progress" : "complete";
  // An in_progress entry with no messages has nothing to resume. Import can
  // promote it (a partial backup); the canonical store must not rewrite a real
  // record's status during a read.
  const finalStatus: Entry["status"] =
    status === "in_progress" && messages.length === 0 && importMode ? "complete" : status;

  const explicitEngine = r.reflectionEngine === "local" || r.reflectionEngine === "ai" ? r.reflectionEngine : undefined;
  const generation = sanitizeGeneration(r.generation);
  // Detailed generation metadata is the stronger provenance signal. If legacy
  // top-level provenance disagrees, never let a stale "local" flag reclassify
  // an AI-produced reflection as hand-written.
  const reflectionEngine = generation?.engine ?? explicitEngine;
  const context = sanitizeContext(r.context);
  const durationMs =
    typeof r.durationMs === "number" && Number.isFinite(r.durationMs) && r.durationMs >= 0
      ? Math.floor(r.durationMs)
      : undefined;

  return {
    id,
    createdAt,
    title,
    messages,
    status: finalStatus,
    mode,
    summary,
    longitudinalReview,
    prediction,
    ...(predictionHistory ? { predictionHistory } : {}),
    ...(reflectionEngine ? { reflectionEngine } : {}),
    ...(context ? { context } : {}),
    ...(generation ? { generation } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

/** Normalise optional context chips: free-ish tags capped to short labels.
 *  Unknown dimensions are dropped rather than stored, so grouping evidence
 *  always matches the declared vocabulary. */
const CONTEXT_DIMENSIONS = ["situation", "interaction", "people", "state"] as const;
const CONTEXT_LIMITS: Record<(typeof CONTEXT_DIMENSIONS)[number], number> = {
  situation: 30,
  interaction: 30,
  people: 30,
  state: 30,
};

export function sanitizeContext(raw: unknown): ReflectionContext | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: ReflectionContext = {};
  let any = false;
  for (const dim of CONTEXT_DIMENSIONS) {
    const value = r[dim];
    if (typeof value !== "string" || !value.trim()) continue;
    out[dim] = value.trim().slice(0, CONTEXT_LIMITS[dim]);
    any = true;
  }
  return any ? out : null;
}

/** Normalise an untrusted summary into a structurally safe ReflectionSummary. */
export function sanitizeSummary(raw: unknown): ReflectionSummary | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  const traceRaw = s.trace;
  if (typeof traceRaw !== "object" || traceRaw === null || Array.isArray(traceRaw)) return null;
  const t = traceRaw as Record<string, unknown>;

  const biases: ReflectionSummary["possibleBiases"] = Array.isArray(s.possibleBiases)
    ? (s.possibleBiases as unknown[]).flatMap((b) => {
        if (typeof b !== "object" || b === null || Array.isArray(b)) return [];
        const bias = b as Record<string, unknown>;
        return [{
          type: asNonEmptyString(bias.type),
          description: asNonEmptyString(bias.description),
          evidenceFor: asStringArray(bias.evidenceFor),
          evidenceAgainst: asStringArray(bias.evidenceAgainst),
          confidence: typeof bias.confidence === "number" && Number.isFinite(bias.confidence) ? Math.min(Math.max(bias.confidence, 0), 1) : 0,
        }];
      })
    : [];

  // falsification checks: keep only well-formed pairs referencing text
  const assumptionTexts = asStringArray(t.assumptions).map((a) => a.trim().toLowerCase());
  const assumptionChecks: ReflectionSummary["trace"]["assumptionChecks"] = Array.isArray(t.assumptionChecks)
    ? (t.assumptionChecks as unknown[]).flatMap((c) => {
        if (typeof c !== "object" || c === null || Array.isArray(c)) return [];
        const check = c as Record<string, unknown>;
        const assumption = typeof check.assumption === "string" ? check.assumption.slice(0, MAX_MESSAGE_CHARS) : "";
        const falsifier = typeof check.falsifier === "string" ? check.falsifier.slice(0, MAX_MESSAGE_CHARS) : "";
        if (!assumption.trim() || falsifier.trim().length < 12) return [];
        return [{ assumption, falsifier }];
      }).filter((c) => assumptionTexts.some((t2) => t2.includes(c.assumption.toLowerCase().slice(0, 24))))
    : [];

  const rawOverall = s.overallConfidence;

  return {
    trace: {
      event: asNonEmptyString(t.event),
      observations: asStringArray(t.observations),
      assumptions: asStringArray(t.assumptions),
      namedEmotion: asNonEmptyString(t.namedEmotion),
      alternativeInterpretations: asStringArray(t.alternativeInterpretations),
      intendedOutcome: asNonEmptyString(t.intendedOutcome),
      intendedAction: asNonEmptyString(t.intendedAction),
      predictedOutcome: asNonEmptyString(t.predictedOutcome),
      followUpAt: validDate(t.followUpAt) ? (t.followUpAt as string) : null,
      followUpNote: t.followUpNote === null || t.followUpNote === undefined ? null : asNonEmptyString(t.followUpNote) || null,
      assumptionChecks,
    },
    coreEmotion: asNonEmptyString(s.coreEmotion),
    underlyingTriggers: asStringArray(s.underlyingTriggers),
    possibleBiases: biases,
    otherPerspective: asNonEmptyString(s.otherPerspective),
    balancedAssessment: asNonEmptyString(s.balancedAssessment),
    cautionFlags: asStringArray(s.cautionFlags),
    suggestedNextSteps: asStringArray(s.suggestedNextSteps),
    hedgedDisclaimer: s.hedgedDisclaimer === null || s.hedgedDisclaimer === undefined ? null : asNonEmptyString(s.hedgedDisclaimer) || null,
    overallConfidence:
      typeof rawOverall === "number" && Number.isFinite(rawOverall)
        ? Math.min(Math.max(rawOverall, 0), 1)
        : rawOverall === undefined
          ? undefined
          : null,
  };
}

/** Normalise an untrusted longitudinal review. */
export function sanitizeReview(raw: unknown, createdAt: string): LongitudinalReview | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const lr = raw as Record<string, unknown>;
  const verdict = lr.assumptionVerdict;
  const clean: LongitudinalReview = {
    actualActionTaken: typeof lr.actualActionTaken === "string" && lr.actualActionTaken.trim() ? lr.actualActionTaken.slice(0, MAX_MESSAGE_CHARS) : null,
    actualOutcome: typeof lr.actualOutcome === "string" && lr.actualOutcome.trim() ? lr.actualOutcome.slice(0, MAX_MESSAGE_CHARS) : null,
    assumptionVerdict: (["supported", "unsupported", "partial", "unclear"] as const).includes(verdict as never) ? (verdict as LongitudinalReview["assumptionVerdict"]) : null,
    calibrationNote: typeof lr.calibrationNote === "string" && lr.calibrationNote.trim() ? lr.calibrationNote.slice(0, MAX_MESSAGE_CHARS) : null,
    reviewedAt:
      validDate(lr.reviewedAt) && new Date(lr.reviewedAt).getTime() >= new Date(createdAt).getTime()
        ? lr.reviewedAt
        : null,
    predictionRating: validatePredictionRating(lr.predictionRating as PredictionRating) ? ((lr.predictionRating ?? null) as PredictionRating | null) : null,
    nextTimePrediction: typeof lr.nextTimePrediction === "string" && lr.nextTimePrediction.trim() ? lr.nextTimePrediction.slice(0, MAX_MESSAGE_CHARS) : null,
    durationMs:
      typeof lr.durationMs === "number" && Number.isFinite(lr.durationMs) && lr.durationMs >= 0 && lr.durationMs <= 2 * 60 * 60 * 1000
        ? Math.floor(lr.durationMs)
        : null,
    checkVerdicts: sanitizeCheckVerdicts(lr.checkVerdicts),
  };
  return (
    clean.actualActionTaken ||
    clean.actualOutcome ||
    clean.assumptionVerdict ||
    clean.calibrationNote ||
    clean.predictionRating ||
    clean.nextTimePrediction ||
    (clean.checkVerdicts && Object.keys(clean.checkVerdicts).length > 0) ||
    clean.reviewedAt
  )
    ? clean
    : undefined;
}

/** Index-keyed per-falsifier verdicts. Anything malformed is dropped rather
 *  than passed through — this comes off disk and out of import files. */
function sanitizeCheckVerdicts(raw: unknown): Record<string, AssumptionVerdict> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const allowed = ["supported", "unsupported", "partial", "unclear"] as const;
  const out: Record<string, AssumptionVerdict> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{1,3}$/.test(key)) continue;
    if ((allowed as readonly unknown[]).includes(value)) out[key] = value as AssumptionVerdict;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Normalise an untrusted prediction row into a structurally safe PredictionRecord.
 *  v1 shapes (statement/confidence/horizonAt/recordedAt) are upgraded in memory;
 *  resolution fields are kept only when well-formed so a hostile payload can't
 *  fake a resolved outcome. */
export function sanitizePrediction(raw: unknown, entryId: string, fallbackDate: string): PredictionRecord | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const statement = typeof p.statement === "string" && p.statement.trim() ? p.statement.slice(0, MAX_MESSAGE_CHARS) : null;
  if (!statement) return null;
  const createdAt =
    typeof p.createdAt === "string" && validDate(p.createdAt)
      ? p.createdAt
      : typeof p.recordedAt === "string" && validDate(p.recordedAt)
        ? (p.recordedAt as string)
        : fallbackDate;
  const confidence =
    typeof p.confidence === "number" && Number.isFinite(p.confidence) ? Math.min(Math.max(p.confidence, 0), 1) : null;
  const direction: PredictionDirection | null = PREDICTION_ENUMS.directions.includes(p.direction as never)
    ? (p.direction as PredictionDirection)
    : null;
  const rawWindowEndsAt =
    typeof p.windowEndsAt === "string" && validDate(p.windowEndsAt)
      ? p.windowEndsAt
      : typeof p.horizonAt === "string" && validDate(p.horizonAt)
        ? (p.horizonAt as string)
        : null;
  const createdAtMs = parseLocalDate(createdAt)?.getTime() ?? NaN;
  // A window the user set is a LOCAL calendar day, so it is read as one.
  // Reading it as UTC midnight made the window close on the evening of the
  // PREVIOUS day, which silently failed this "must close after the
  // commitment" check for any forecast locked in the evening — the user's
  // prediction was then dropped from the record entirely.
  const rawWindowEndMs = rawWindowEndsAt ? (parseLocalDate(rawWindowEndsAt)?.getTime() ?? NaN) : NaN;
  // A forecast window must close AFTER the commitment was made. Records that
  // claim an already-ended window are not prospective evidence.
  const windowEndsAt =
    rawWindowEndsAt && Number.isFinite(rawWindowEndMs) && rawWindowEndMs > createdAtMs
      ? rawWindowEndsAt
      : null;
  const contextTag = typeof p.contextTag === "string" && p.contextTag.trim() ? p.contextTag.slice(0, 60) : null;
  const rawOutcome: PredictionOutcome | null = PREDICTION_ENUMS.outcomes.includes(p.outcome as never) ? (p.outcome as PredictionOutcome) : null;
  const rawResolvedAt = typeof p.resolvedAt === "string" && validDate(p.resolvedAt) ? p.resolvedAt : null;
  const windowEndMs = windowEndsAt ? (parseLocalDate(windowEndsAt)?.getTime() ?? NaN) : NaN;
  const resolvedMs = rawResolvedAt ? (parseLocalDate(rawResolvedAt)?.getTime() ?? NaN) : NaN;
  // Resolution is accepted only when the record has a real window and the
  // claimed resolution occurred at/after maturity. Otherwise it stays open.
  const resolutionChronologyValid =
    rawOutcome !== null &&
    rawResolvedAt !== null &&
    Number.isFinite(windowEndMs) &&
    Number.isFinite(resolvedMs) &&
    resolvedMs >= windowEndMs;
  const outcome: PredictionOutcome | null = resolutionChronologyValid ? rawOutcome : null;
  const resolvedAt = outcome ? rawResolvedAt : null;

  const rawWithdrawnAt = typeof p.withdrawnAt === "string" && validDate(p.withdrawnAt) ? p.withdrawnAt : null;
  const withdrawnMs = rawWithdrawnAt ? (parseLocalDate(rawWithdrawnAt)?.getTime() ?? NaN) : NaN;
  // A superseded forecast must have been withdrawn strictly before maturity.
  const withdrawnAt =
    rawWithdrawnAt &&
    Number.isFinite(withdrawnMs) &&
    withdrawnMs >= createdAtMs &&
    (!Number.isFinite(windowEndMs) || withdrawnMs < windowEndMs)
      ? rawWithdrawnAt
      : null;
  return {
    schemaVersion: 2,
    id: typeof p.id === "string" && p.id.trim() ? p.id.slice(0, 120) : `${entryId}-pred`,
    entryId,
    createdAt,
    statement,
    targetOutcome: typeof p.targetOutcome === "string" && p.targetOutcome.trim() ? p.targetOutcome.slice(0, MAX_MESSAGE_CHARS) : statement,
    windowEndsAt,
    confidence,
    resolutionRule: typeof p.resolutionRule === "string" && p.resolutionRule.trim() ? p.resolutionRule.slice(0, 200) : null,
    direction,
    contextTag,
    outcome,
    resolvedAt,
    notes: typeof p.notes === "string" ? p.notes.slice(0, MAX_MESSAGE_CHARS) : null,
    withdrawnAt: outcome ? null : withdrawnAt, // a record cannot be both resolved and withdrawn
    scoringVersion:
      typeof p.scoringVersion === "number" && Number.isFinite(p.scoringVersion) && p.scoringVersion >= 1
        ? Math.floor(p.scoringVersion)
        : null,
    studyArm: p.studyArm === "A_feedback" || p.studyArm === "B_no_feedback" ? p.studyArm : null,
  };
}

/** Normalise untrusted provenance. Dropped entirely when it cannot describe a
 *  completed, chronologically sane generation — a partial provenance record is
 *  worse than none, because it would look like evidence of how a reflection
 *  was produced. */
export function sanitizeGeneration(raw: unknown): GenerationMetadata | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const g = raw as Record<string, unknown>;
  const engine = g.engine === "local" || g.engine === "ai" ? g.engine : null;
  if (!engine) return undefined;
  const startedAt = validDate(g.startedAt) ? g.startedAt : null;
  const completedAt = validDate(g.completedAt) ? g.completedAt : null;
  if (!startedAt || !completedAt) return undefined;
  if (new Date(completedAt).getTime() < new Date(startedAt).getTime()) return undefined;
  const provider = engine === "ai" && (g.provider === "nvidia" || g.provider === "openrouter") ? g.provider : null;
  const model = engine === "ai" && typeof g.model === "string" && g.model.trim() ? g.model.slice(0, 120) : null;
  const promptVersion = engine === "ai" && typeof g.promptVersion === "string" && g.promptVersion.trim() ? g.promptVersion.slice(0, 120) : null;
  const schemaVersion =
    typeof g.schemaVersion === "number" && Number.isFinite(g.schemaVersion) && g.schemaVersion >= 1
      ? Math.floor(g.schemaVersion)
      : 1;
  const attempts =
    typeof g.attempts === "number" && Number.isFinite(g.attempts) && g.attempts >= 0
      ? Math.floor(g.attempts)
      : 1;
  const latencyMs =
    typeof g.latencyMs === "number" && Number.isFinite(g.latencyMs) && g.latencyMs >= 0
      ? Math.floor(g.latencyMs)
      : null;
  return { engine, provider, model, promptVersion, schemaVersion, startedAt, completedAt, attempts, latencyMs };
}
