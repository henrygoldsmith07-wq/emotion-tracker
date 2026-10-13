// privacy.ts — explicit privacy boundaries for Reflect.
// Answers two questions in code (and tests), not just prose:
//   1. What runs locally, and what (if anything) leaves the device?
//   2. Does a given payload leak verbatim entry text? (Pulse snapshots and the
//      API's lightweight entry hints must never contain it.)

import type { Entry } from "./types";
import type { EncryptedBlob } from "./crypto";
import type { Correction } from "./corrections";

export interface NetworkCall {
  what: string;
  when: string;
}

export interface PrivacyAudit {
  localOnly: string[];
  network: NetworkCall[];
}

/** Declarative inventory of the privacy surface. */
export function localOnlyAudit(): PrivacyAudit {
  return {
    localOnly: [
      "reflection pipeline completion (client-side)",
      "pattern detection (recurring assumptions, emotions, triggers)",
      "contradiction detection",
      "calibration & interpretation-outcome measurement",
      "decision-improvement measurement",
      "longitudinal evidence report generation and export (summary fields only)",
      "automatic local relevance search",
      "vault encryption (WebCrypto AES-GCM, client-side)",
      "import / export / restore",
      "Pulse snapshot aggregation (opt-in only, counts not content)",
    ],
    network: [
      { what: "Reflect API conversation — the current reflection's messages only (when a key is present and the user sends a message)", when: "per user message" },
      { what: "Lightweight entry hints — id + short sanitized emotion/trigger labels only, max 5; no event, assumption or note text (optional)", when: "per user message" },
      { what: "Correction hints — the interpretations you told Reflect to stop making, with the reason you gave, max 6 and length-capped, so guided AI does not reintroduce them (only when such corrections exist)", when: "per user message" },
      { what: "BYOK API key — sent to the Reflect server with every provider request, whether it was typed for this tab or saved to the device, used only to authenticate that call, and not persisted server-side", when: "only when a key is entered at all" },
    ],
  };
}

/**
 * What leaves the device for a given entry — the exact fields, not a vague
 * promise. Used by the Privacy panel to state boundaries concretely.
 */
export function whatLeavesDevice(entry: Entry, opts: { includeEntryHints?: boolean; includeCorrectionHints?: boolean; usingBrowserApiKey?: boolean } = {}): string[] {
  const fields = [
    "Conversation messages for this reflection only (capped at 40 messages, 8k chars each)",
  ];
  if (opts.includeEntryHints) {
    fields.push("Entry hints: id + short sanitized emotion/trigger labels (max 5 entries; no event text, no assumptions, no notes)");
  }
  if (opts.includeCorrectionHints) {
    fields.push("Correction hints: the readings you told Reflect to stop making, plus the reason you gave (max 6, length-capped; rows containing credentials or identifiers are dropped and never sent)");
  }
  // Named `usingBrowserApiKey` historically implied only device-saved keys
  // travelled. That was wrong: a memory-only key is sent with every request
  // too, so the disclosure now describes the key, not where it is kept.
  if (opts.usingBrowserApiKey) {
    fields.push("Your API key: sent transiently to the Reflect server to authenticate this provider call, whether or not it is saved on this device; not stored server-side");
  }
  // Local-only mode sends nothing at all — no key, no API call:
  if (entry.messages.length === 0) return ["Nothing — local-only mode, no API call."];
  return fields;
}

/**
 * Returns the first verbatim entry string (≥12 chars) found inside `text`, or
 * null if the text contains no entry content. Verbatim means literal — a
 * one-word emotion label like "shame" is a category, not content, so short
 * strings and single tokens are intentionally not flagged.
 */
export function containsVerbatimEntryText(text: string, entries: Entry[]): string | null {
  const candidates: string[] = [];
  for (const e of entries) {
    candidates.push(e.title);
    if (e.summary) {
      candidates.push(e.summary.trace.event, ...e.summary.trace.observations, ...e.summary.trace.assumptions, ...e.summary.trace.alternativeInterpretations, ...e.summary.underlyingTriggers);
    }
    for (const m of e.messages) candidates.push(m.content);
  }
  const t = String(text).toLowerCase();
  for (const c of candidates) {
    const n = String(c).toLowerCase().trim();
    if (n.length >= 12 && t.includes(n)) return c;
  }
  return null;
}

// ── export / deletion verification ─────────────────────────────────────
// Destructive and trust-critical actions are verified after the fact: an
// export must round-trip to exactly the entries on device, and a delete must
// leave nothing behind. Failures are reported, never assumed away.

export interface ExportVerification {
  ok: boolean;
  expectedCount: number;
  foundCount: number;
  missingIds: string[];
  extraIds: string[];
  /** Correction keys held locally that are absent from the backup. */
  missingCorrectionKeys: string[];
  error?: string;
}

/**
 * Verify a plaintext export contains every entry — and every correction —
 * currently held locally.
 *
 * Accepts both export shapes: the bare `Entry[]` array older versions wrote,
 * and the current `{ kind, version, entries, corrections }` vault payload. The
 * plaintext export must be a complete backup, so corrections are verified too:
 * "Delete reflection data" removes them, and an export that omitted them would
 * lose the user's correction history permanently on a restore. Checking only
 * entries would report "all N reflections included" for a file that silently
 * dropped the corrections.
 */
export function verifyExport(exportedText: string, entries: Entry[], corrections: Correction[] = []): ExportVerification {
  const empty = { expectedCount: entries.length, foundCount: 0, missingIds: [], extraIds: [], missingCorrectionKeys: [] as string[] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(exportedText);
  } catch {
    return { ...empty, ok: false, error: "Export is not valid JSON." };
  }
  const isVault = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    && Array.isArray((parsed as Record<string, unknown>).entries);
  const rows: unknown[] | null = Array.isArray(parsed)
    ? parsed
    : (isVault ? ((parsed as Record<string, unknown>).entries as unknown[]) : null);
  if (rows === null) {
    return { ...empty, ok: false, error: "Export is neither an entry array nor a vault payload." };
  }
  const exportedIds = new Set<string>();
  for (const row of rows) {
    if (typeof row === "object" && row !== null && typeof (row as Record<string, unknown>).id === "string") {
      exportedIds.add((row as Record<string, unknown>).id as string);
    }
  }
  // A bare array is a legacy entry-only export: it cannot carry corrections, so
  // hold it to the entry guarantee alone rather than failing every old file.
  const correctionKeys = isVault ? readCorrectionKeys(parsed) : null;
  const expectedCorrectionKeys = corrections.map((c) => c.key);
  const missingCorrectionKeys = correctionKeys === null
    ? []
    : expectedCorrectionKeys.filter((key) => !correctionKeys.has(key));
  const expectedIds = entries.map((e) => e.id);
  const missingIds = expectedIds.filter((id) => !exportedIds.has(id));
  return {
    ok: missingIds.length === 0 && missingCorrectionKeys.length === 0,
    expectedCount: entries.length,
    foundCount: exportedIds.size,
    missingIds,
    extraIds: [...exportedIds].filter((id) => !expectedIds.includes(id)),
    missingCorrectionKeys,
  };
}

/** Correction keys present in a parsed vault payload, or null if it is a bare array. */
function readCorrectionKeys(parsed: unknown): Set<string> | null {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const raw = (parsed as Record<string, unknown>).corrections;
  const keys = new Set<string>();
  if (Array.isArray(raw)) {
    for (const row of raw) {
      if (typeof row === "object" && row !== null && typeof (row as Record<string, unknown>).key === "string") {
        keys.add((row as Record<string, unknown>).key as string);
      }
    }
  }
  return keys;
}

export interface DeleteVerification {
  ok: boolean;
  keysStillPresent: string[];
}

export type VaultOverwriteDecision =
  | { action: "proceed" }
  | { action: "refuse"; reason: string }
  | { action: "confirm"; message: string };

/**
 * Decide whether saving a vault may overwrite the one already on this device.
 *
 * THE BUG THIS PREVENTS: "Save vault" encrypted whatever was in memory and
 * wrote it over the stored vault unconditionally. After "Encrypt & clear
 * plaintext" the in-memory data is empty by design — so a user who came back,
 * mistyped their passphrase, and pressed the adjacent "Save vault" button
 * replaced their only copy of months of reflections with an empty vault.
 * Unrecoverable, and the button that did it was the one that sounds harmless.
 *
 * Saving an EMPTY vault over an existing one is therefore always refused: it
 * can never be what the user wants, and there is no undo. Saving non-empty
 * data over an existing vault is legitimate (the user may be re-encrypting
 * deliberately), so it is confirmed rather than blocked.
 */
export function vaultOverwriteDecision(opts: {
  existingVault: boolean;
  entryCount: number;
  correctionCount: number;
}): VaultOverwriteDecision {
  if (!opts.existingVault) return { action: "proceed" };
  if (opts.entryCount === 0 && opts.correctionCount === 0) {
    return {
      action: "refuse",
      reason:
        "A vault is already saved on this device, but no reflections are loaded to put in a new one. " +
        "Saving now would replace your existing vault with an empty one, which cannot be undone. " +
        "Use \"Restore vault\" with your passphrase to load it first.",
    };
  }
  const records = `${opts.entryCount} reflection${opts.entryCount === 1 ? "" : "s"}` +
    (opts.correctionCount > 0 ? ` and ${opts.correctionCount} correction${opts.correctionCount === 1 ? "" : "s"}` : "");
  return {
    action: "confirm",
    message:
      `A vault is already saved on this device. Saving now replaces it with the ${records} currently loaded. ` +
      `If you have not restored the existing vault first, anything only in that vault will be lost. Continue?`,
  };
}

/**
 * Verify an encrypted backup is actually restorable before the user relies on
 * it. An encrypted export that downloads corrupt — truncated file, wrong JSON,
 * a ciphertext that will not open — is the backup you will not have when you
 * need it, so "downloaded" must not be mistaken for "saved".
 *
 * Round-trips the exact bytes: decrypts what was written to the file and
 * checks every local entry id is present in the decrypted payload. This is
 * the encrypted counterpart of verifyExport.
 */
export async function verifyEncryptedBackup(
  serializedBlob: string,
  passphrase: string,
  entries: Entry[],
  corrections: Correction[] = [],
): Promise<ExportVerification> {
  const empty = { expectedCount: entries.length, foundCount: 0, missingIds: [], extraIds: [], missingCorrectionKeys: [] as string[] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(serializedBlob);
  } catch {
    return { ...empty, ok: false, error: "Backup file is not valid JSON." };
  }
  const blobCheck = isEncryptedBlobShape(parsed);
  if (!blobCheck.ok) {
    return { ...empty, ok: false, error: blobCheck.error };
  }
  try {
    const { decryptJson } = await import("./crypto");
    const payload = await decryptJson<unknown>(passphrase, parsed as EncryptedBlob);
    const value = payload as { entries?: unknown; corrections?: unknown };
    const rows = Array.isArray(value?.entries) ? value.entries : [];
    const exportedIds = new Set<string>();
    for (const row of rows) {
      if (typeof row === "object" && row !== null && typeof (row as Record<string, unknown>).id === "string") {
        exportedIds.add((row as Record<string, unknown>).id as string);
      }
    }
    // Corrections are part of the backup's promise, so verify them too: a file
    // that decrypts but dropped the corrections is not a complete restore.
    const exportedCorrectionKeys = new Set<string>();
    if (Array.isArray(value?.corrections)) {
      for (const row of value.corrections) {
        if (typeof row === "object" && row !== null && typeof (row as Record<string, unknown>).key === "string") {
          exportedCorrectionKeys.add((row as Record<string, unknown>).key as string);
        }
      }
    }
    const expectedIds = entries.map((e) => e.id);
    const missingIds = expectedIds.filter((id) => !exportedIds.has(id));
    const missingCorrectionKeys = corrections.map((c) => c.key).filter((key) => !exportedCorrectionKeys.has(key));
    return {
      ok: missingIds.length === 0 && missingCorrectionKeys.length === 0,
      expectedCount: expectedIds.length,
      foundCount: exportedIds.size,
      missingIds,
      extraIds: [...exportedIds].filter((id) => !expectedIds.includes(id)),
      missingCorrectionKeys,
    };
  } catch {
    return { ...empty, ok: false, error: "Backup could not be decrypted with this passphrase — it would not restore." };
  }
}

/** Structural check that a parsed object looks like a Reflect vault blob. */
function isEncryptedBlobShape(parsed: unknown): { ok: boolean; error?: string } {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, error: "Backup file is not an object." };
  const blob = parsed as Record<string, unknown>;
  if (typeof blob.ct !== "string" || typeof blob.salt !== "string" || typeof blob.iv !== "string") {
    return { ok: false, error: "Backup file is missing ciphertext fields." };
  }
  return { ok: true };
}

/** Verify the given localStorage keys were actually removed. */
export function verifyDeletion(keys: string[]): DeleteVerification {
  if (typeof window === "undefined") return { ok: true, keysStillPresent: [] };
  const stillPresent: string[] = [];
  for (const k of keys) {
    try {
      if (window.localStorage.getItem(k) !== null) stillPresent.push(k);
    } catch {
      // blocked storage — nothing was ever written there
    }
  }
  return { ok: stillPresent.length === 0, keysStillPresent: stillPresent };
}
