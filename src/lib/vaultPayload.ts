import type { Correction, CorrectionKind } from "./corrections";
import type { Entry } from "./types";
import { mergeImportedEntries, parseImport } from "./importExport";

export const VAULT_PAYLOAD_VERSION = 2 as const;
export const VAULT_PAYLOAD_KIND = "reflect-vault" as const;
const MAX_CORRECTIONS = 2000;
const MAX_CORRECTION_TEXT = 8000;
const MAX_CORRECTION_LIST = 20;

export interface ReflectVaultPayloadV2 {
  kind: typeof VAULT_PAYLOAD_KIND;
  version: typeof VAULT_PAYLOAD_VERSION;
  entries: Entry[];
  corrections: Correction[];
}

export interface ParsedVaultPayload {
  ok: boolean;
  entries: Entry[];
  corrections: Correction[];
  warnings: string[];
  legacy: boolean;
  error?: string;
}

const VALID_KINDS: CorrectionKind[] = ["pattern", "assumption", "contradiction", "calibration", "unresolved"];

function validDate(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && !Number.isNaN(new Date(value).getTime());
}

function cleanText(value: unknown, max = MAX_CORRECTION_TEXT): string | undefined {
  return typeof value === "string" && value.trim() ? value.slice(0, max) : undefined;
}

function cleanList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value
    .filter((item): item is string => typeof item === "string" && item.trim() !== "")
    .slice(0, MAX_CORRECTION_LIST)
    .map((item) => item.slice(0, 500));
  return list.length ? list : undefined;
}

export function sanitizeCorrection(raw: unknown): Correction | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const key = cleanText(row.key, 180);
  const kind = VALID_KINDS.includes(row.kind as CorrectionKind) ? (row.kind as CorrectionKind) : null;
  const rejectedAt = validDate(row.rejectedAt) ? row.rejectedAt : null;
  if (!key || !kind || !rejectedAt) return null;

  const timestamp = validDate(row.timestamp) ? row.timestamp : rejectedAt;
  return {
    key,
    kind,
    rejectedAt,
    timestamp,
    reason: cleanText(row.reason, 500),
    rejectedInterpretation: cleanText(row.rejectedInterpretation),
    affectedFacts: cleanList(row.affectedFacts),
    affectedPatterns: cleanList(row.affectedPatterns),
    replacementUnderstanding: cleanText(row.replacementUnderstanding) ?? null,
  };
}

export function buildVaultPayload(entries: Entry[], corrections: Correction[]): ReflectVaultPayloadV2 {
  return {
    kind: VAULT_PAYLOAD_KIND,
    version: VAULT_PAYLOAD_VERSION,
    entries,
    corrections,
  };
}

export function parseVaultPayload(raw: unknown): ParsedVaultPayload {
  // Backward compatibility: v1 vault contents were just Entry[].
  if (Array.isArray(raw)) {
    const parsed = parseImport(JSON.stringify(raw));
    return parsed.ok
      ? { ok: true, entries: parsed.entries, corrections: [], warnings: parsed.warnings, legacy: true }
      : { ok: false, entries: [], corrections: [], warnings: [], legacy: true, error: parsed.error };
  }

  if (typeof raw !== "object" || raw === null) {
    return { ok: false, entries: [], corrections: [], warnings: [], legacy: false, error: "Vault payload is not a recognised Reflect backup." };
  }
  const value = raw as Record<string, unknown>;
  if (value.kind !== VAULT_PAYLOAD_KIND || value.version !== VAULT_PAYLOAD_VERSION) {
    return { ok: false, entries: [], corrections: [], warnings: [], legacy: false, error: "Unsupported vault payload version." };
  }

  const parsedEntries = parseImport(JSON.stringify(value.entries ?? []));
  if (!parsedEntries.ok) {
    return { ok: false, entries: [], corrections: [], warnings: [], legacy: false, error: parsedEntries.error };
  }

  const corrections: Correction[] = [];
  const seen = new Set<string>();
  let skippedCorrections = 0;
  const rawCorrections = Array.isArray(value.corrections) ? value.corrections : [];
  for (const rawCorrection of rawCorrections.slice(0, MAX_CORRECTIONS)) {
    const correction = sanitizeCorrection(rawCorrection);
    if (!correction || seen.has(correction.key)) {
      skippedCorrections++;
      continue;
    }
    seen.add(correction.key);
    corrections.push(correction);
  }

  const warnings = [...parsedEntries.warnings];
  if (rawCorrections.length > MAX_CORRECTIONS) {
    warnings.push(`Correction restore capped at ${MAX_CORRECTIONS} records.`);
  }
  if (skippedCorrections > 0) {
    warnings.push(`Skipped ${skippedCorrections} invalid or duplicate correction${skippedCorrections === 1 ? "" : "s"}.`);
  }

  return {
    ok: true,
    entries: parsedEntries.entries,
    corrections,
    warnings,
    legacy: false,
  };
}

export function mergeVaultData(
  currentEntries: Entry[],
  currentCorrections: Correction[],
  incomingEntries: Entry[],
  incomingCorrections: Correction[],
): {
  entries: Entry[];
  corrections: Correction[];
  entriesAdded: number;
  entriesKept: number;
  correctionsAdded: number;
  correctionsKept: number;
} {
  const entryMerge = mergeImportedEntries(currentEntries, incomingEntries);
  const correctionKeys = new Set(currentCorrections.map((item) => item.key));
  const correctionAdditions = incomingCorrections.filter((item) => {
    if (correctionKeys.has(item.key)) return false;
    correctionKeys.add(item.key);
    return true;
  });

  return {
    entries: entryMerge.entries,
    corrections: [...currentCorrections, ...correctionAdditions],
    entriesAdded: entryMerge.added,
    entriesKept: entryMerge.keptExisting,
    correctionsAdded: correctionAdditions.length,
    correctionsKept: incomingCorrections.length - correctionAdditions.length,
  };
}
