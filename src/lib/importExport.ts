// importExport.ts — safe restore/import for Reflect.
// Import is the riskiest data boundary in the app: a malformed or hostile JSON
// file must never silently wipe or corrupt the vault. Every check here is pure
// and unit-testable, so the UI handler stays a thin wrapper.

import type { Entry, GenerationMetadata, LongitudinalReview, Message, PredictionDirection, PredictionOutcome, PredictionRating, PredictionRecord, ReflectionMode, ReflectionSummary } from "./types";
import { PREDICTION_ENUMS, validatePredictionRating } from "./validation";

export const MAX_IMPORT_ENTRIES = 2000;
export const MAX_MESSAGES_PER_ENTRY = 200;
export const MAX_MESSAGE_CHARS = 8000;
export const MAX_TITLE_CHARS = 200;
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

export interface ImportOutcome {
  ok: boolean;
  entries: Entry[];
  warnings: string[];
  error?: string;
}

/** Encrypted vault blobs must be decrypted, not imported as plaintext.
 * v1 is the historical fixed-KDF format; v2 carries explicit KDF parameters. */
export function isEncryptedBlob(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const blob = raw as Record<string, unknown>;
  if ((blob.v !== 1 && blob.v !== 2) || typeof blob.ct !== "string" || typeof blob.salt !== "string" || typeof blob.iv !== "string") {
    return false;
  }
  if (blob.v === 2) {
    return blob.kdf === "PBKDF2-SHA256" && typeof blob.iterations === "number";
  }
  return true;
}

function validDate(s: unknown): s is string {
  return typeof s === "string" && s.trim() !== "" && !Number.isNaN(new Date(s).getTime());
}

/** Coerce one imported row into a valid Entry. Returns null if hopeless. */
export function sanitizeEntry(raw: unknown, index: number): Entry | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;

  const id = typeof r.id === "string" && r.id.trim() ? r.id.slice(0, 120) : `import-${index}-${Date.now().toString(36)}`;
  const createdAt = validDate(r.createdAt) ? r.createdAt : new Date().toISOString();
  const title = typeof r.title === "string" && r.title.trim() ? r.title.slice(0, MAX_TITLE_CHARS) : "Imported reflection";
  const status: Entry["status"] = r.status === "in_progress" ? "in_progress" : "complete";
  const mode: ReflectionMode = r.mode === "quick" ? "quick" : "full";

  // messages: only well-formed {role, content} pairs with known roles, capped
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

  // summary: keep only if it has a structured trace; normalise every field so
  // downstream analyzers never iterate undefined (imported rows are untrusted)
  const summary = sanitizeSummary(r.summary);

  // longitudinalReview: preserve only substantive review data. Never invent a
  // review timestamp during import — fabricated dates would corrupt trends.
  const lrRaw = r.longitudinalReview;
  const actionTaken = (lrRaw as Record<string, unknown> | null)?.actualActionTaken;
  const outcome = (lrRaw as Record<string, unknown> | null)?.actualOutcome;
  const verdict = (lrRaw as Record<string, unknown> | null)?.assumptionVerdict;
  const calNote = (lrRaw as Record<string, unknown> | null)?.calibrationNote;
  const reviewedAt = (lrRaw as Record<string, unknown> | null)?.reviewedAt;
  const predictionRating = (lrRaw as Record<string, unknown> | null)?.predictionRating;
  const nextTimePrediction = (lrRaw as Record<string, unknown> | null)?.nextTimePrediction;
  const cleanReview: LongitudinalReview | undefined =
    typeof lrRaw === "object" && lrRaw !== null && !Array.isArray(lrRaw)
      ? {
          actualActionTaken: typeof actionTaken === "string" && actionTaken.trim() ? actionTaken.slice(0, MAX_MESSAGE_CHARS) : null,
          actualOutcome: typeof outcome === "string" && outcome.trim() ? outcome.slice(0, MAX_MESSAGE_CHARS) : null,
          assumptionVerdict: (["supported", "unsupported", "partial", "unclear"] as const).includes(verdict as never) ? (verdict as LongitudinalReview["assumptionVerdict"]) : null,
          calibrationNote: typeof calNote === "string" && calNote.trim() ? calNote.slice(0, MAX_MESSAGE_CHARS) : null,
          reviewedAt:
            validDate(reviewedAt) && new Date(reviewedAt).getTime() >= new Date(createdAt).getTime()
              ? reviewedAt
              : null,
          predictionRating: validatePredictionRating(predictionRating as PredictionRating) ? ((predictionRating ?? null) as PredictionRating | null) : null,
          nextTimePrediction: typeof nextTimePrediction === "string" && nextTimePrediction.trim() ? nextTimePrediction.slice(0, MAX_MESSAGE_CHARS) : null,
        }
      : undefined;
  const longitudinalReview =
    cleanReview &&
    (cleanReview.actualActionTaken ||
      cleanReview.actualOutcome ||
      cleanReview.assumptionVerdict ||
      cleanReview.calibrationNote ||
      cleanReview.predictionRating ||
      cleanReview.nextTimePrediction ||
      cleanReview.reviewedAt)
      ? cleanReview
      : undefined;

  // structured prediction record + append-only history: kept only when
  // structurally sound, so a hostile or corrupt payload can't poison calibration math
  const prediction = sanitizePrediction(r.prediction, id, createdAt);
  const predictionHistory = Array.isArray(r.predictionHistory)
    ? (r.predictionHistory as unknown[]).slice(0, 20).flatMap((h) => {
        const clean = sanitizePrediction(h, id, createdAt);
        return clean ? [clean] : [];
      })
    : undefined;

  // in_progress entries must have messages to be useful; otherwise mark complete
  const finalStatus: Entry["status"] = status === "in_progress" && messages.length === 0 ? "complete" : status;

  const explicitEngine = r.reflectionEngine === "local" || r.reflectionEngine === "ai" ? r.reflectionEngine : undefined;
  const generation = sanitizeGeneration(r.generation);
  // Detailed generation metadata is the stronger provenance signal. If legacy
  // top-level provenance disagrees, never let a stale "local" flag reclassify
  // an AI-produced reflection as hand-written.
  const reflectionEngine = generation?.engine ?? explicitEngine;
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
    ...(generation ? { generation } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

/** Normalise an untrusted prediction row into a structurally safe PredictionRecord.
 *  v1 shapes (statement/confidence/horizonAt/recordedAt) are upgraded in memory;
 *  resolution fields are kept only when well-formed so a hostile payload can't
 *  fake a resolved outcome. */
function sanitizePrediction(raw: unknown, entryId: string, fallbackDate: string): PredictionRecord | null {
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
  const createdAtMs = new Date(createdAt).getTime();
  const rawWindowEndMs = rawWindowEndsAt ? new Date(rawWindowEndsAt).getTime() : NaN;
  // A forecast window must close AFTER the commitment was made. Imported
  // records that claim an already-ended window are not prospective evidence.
  const windowEndsAt =
    rawWindowEndsAt && Number.isFinite(rawWindowEndMs) && rawWindowEndMs > createdAtMs
      ? rawWindowEndsAt
      : null;
  const contextTag = typeof p.contextTag === "string" && p.contextTag.trim() ? p.contextTag.slice(0, 60) : null;
  const rawOutcome: PredictionOutcome | null = PREDICTION_ENUMS.outcomes.includes(p.outcome as never) ? (p.outcome as PredictionOutcome) : null;
  const rawResolvedAt = typeof p.resolvedAt === "string" && validDate(p.resolvedAt) ? p.resolvedAt : null;
  const windowEndMs = windowEndsAt ? new Date(windowEndsAt).getTime() : NaN;
  const resolvedMs = rawResolvedAt ? new Date(rawResolvedAt).getTime() : NaN;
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
  const withdrawnMs = rawWithdrawnAt ? new Date(rawWithdrawnAt).getTime() : NaN;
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

function sanitizeGeneration(raw: unknown): GenerationMetadata | undefined {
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

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string").map((s) => s.slice(0, MAX_MESSAGE_CHARS));
}

function asNonEmptyString(v: unknown): string {
  return typeof v === "string" ? v.slice(0, MAX_MESSAGE_CHARS) : "";
}

/** Normalise an untrusted summary into a structurally safe ReflectionSummary. */
function sanitizeSummary(raw: unknown): ReflectionSummary | null {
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

export interface MergeImportOutcome {
  entries: Entry[];
  added: number;
  keptExisting: number;
}

/** Merge a restore/import without overwriting reflections already on-device.
 * Existing IDs win deliberately: importing a stale backup must never silently
 * roll back a reflection that has since been edited or reviewed. */
export function mergeImportedEntries(current: Entry[], incoming: Entry[]): MergeImportOutcome {
  const seen = new Set(current.map((entry) => entry.id));
  const additions = incoming.filter((entry) => {
    if (seen.has(entry.id)) return false;
    seen.add(entry.id);
    return true;
  });
  return {
    entries: [...current, ...additions],
    added: additions.length,
    keptExisting: incoming.length - additions.length,
  };
}

/**
 * Parse an import payload: JSON text → validated Entry[].
 * Never throws. Rejects encrypted blobs and non-array payloads, sanitises each
 * row, dedupes ids (first wins) and caps the total.
 */
export function parseImport(text: string): ImportOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, entries: [], warnings: [], error: "Not valid JSON — nothing was imported." };
  }
  if (isEncryptedBlob(parsed)) {
    return { ok: false, entries: [], warnings: [], error: "That looks like an encrypted Reflect backup. Use Settings → Import backup with its passphrase instead of treating it as plaintext reflections." };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, entries: [], warnings: [], error: "Expected a JSON array of reflections." };
  }

  const entries: Entry[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  let skipped = 0;

  for (let i = 0; i < parsed.length; i++) {
    if (entries.length >= MAX_IMPORT_ENTRIES) {
      warnings.push(`Import capped at ${MAX_IMPORT_ENTRIES} reflections — ${parsed.length - i} skipped.`);
      break;
    }
    const clean = sanitizeEntry(parsed[i], i);
    if (!clean) { skipped++; continue; }
    if (seen.has(clean.id)) { skipped++; continue; }
    seen.add(clean.id);
    entries.push(clean);
  }

  if (skipped > 0) {
    warnings.push(`Skipped ${skipped} invalid or duplicate entr${skipped === 1 ? "y" : "ies"}.`);
  }
  return { ok: true, entries, warnings };
}
