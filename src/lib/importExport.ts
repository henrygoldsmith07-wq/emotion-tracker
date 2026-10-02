// importExport.ts — safe restore/import for Reflect.
// Import is the riskiest data boundary in the app: a malformed or hostile JSON
// file must never silently wipe or corrupt the vault. Every check here is pure
// and unit-testable, so the UI handler stays a thin wrapper.
//
// Row normalisation itself lives in entrySchema.ts, shared with the canonical
// IndexedDB store so "valid" cannot mean two different things.

import type { Entry } from "./types";
import { MAX_IMPORT_ENTRIES, sanitizeEntryRow } from "./entrySchema";

export {
  MAX_ENTRIES,
  MAX_IMPORT_ENTRIES,
  MAX_MESSAGE_CHARS,
  MAX_MESSAGES_PER_ENTRY,
  MAX_TITLE_CHARS,
  sanitizeEntryRow,
} from "./entrySchema";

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

/** Coerce one imported row into a valid Entry. Returns null if hopeless.
 *  Import mode is allowed to synthesise missing identity so a partial backup
 *  still restores something readable. */
export function sanitizeEntry(raw: unknown, index: number): Entry | null {
  return sanitizeEntryRow(raw, { mode: "import", index });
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
