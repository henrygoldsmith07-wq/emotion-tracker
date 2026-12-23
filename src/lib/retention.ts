// retention.ts — data-retention settings: how long reflections stay on device.
// Retention is opt-in and applied explicitly: nothing is deleted silently on
// load. `applyRetention` is pure so the UI can show exactly what would be
// removed before the user confirms.
//
// Purging a reflection must also purge the corrections that quote it. A
// Correction carries verbatim `rejectedInterpretation` and `affectedFacts`
// copied out of the reflection that produced it (see corrections.ts), so
// deleting the entry alone would leave the user's words behind in a store the
// purge did not touch — and keep suppressing readings built from data that no
// longer exists. Single-entry delete already cascades this way (page.tsx
// handleDelete); retention is the bulk path and has to do the same.

import type { Entry } from "./types";
import { correctionsReferencing, type Correction } from "./corrections";

export const RETENTION_KEY = "reflectRetentionDays";
/** 0 = keep forever (default). Otherwise days. */
export const RETENTION_CHOICES = [0, 30, 90, 180, 365] as const;

function canUseStorage(): boolean {
  return typeof window !== "undefined";
}

export function getRetentionDays(): number {
  if (!canUseStorage()) return 0;
  try {
    const raw = window.localStorage.getItem(RETENTION_KEY);
    if (raw === null) return 0;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || !Number.isFinite(n)) return 0;
    return n;
  } catch {
    return 0;
  }
}

export function setRetentionDays(days: number): void {
  if (!canUseStorage()) return;
  try {
    if (!Number.isInteger(days) || days < 0 || !Number.isFinite(days)) return;
    window.localStorage.setItem(RETENTION_KEY, String(days));
  } catch {
    console.warn("Could not save retention setting.");
  }
}

export function clearRetentionSetting(): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.removeItem(RETENTION_KEY);
  } catch {
    // blocked storage — nothing to clean up
  }
}

export interface RetentionOutcome {
  kept: Entry[];
  purged: Entry[];
}

/** Split entries into kept vs older-than-retention-window, by createdAt. */
export function applyRetention(entries: Entry[], now = new Date(), retentionDays = getRetentionDays()): RetentionOutcome {
  if (!retentionDays || retentionDays <= 0) return { kept: entries.slice(), purged: [] };
  const cutoff = now.getTime() - retentionDays * 86400000;
  const kept: Entry[] = [];
  const purged: Entry[] = [];
  for (const e of entries) {
    const t = new Date(e.createdAt).getTime();
    if (!Number.isNaN(t) && t < cutoff) purged.push(e);
    else kept.push(e);
  }
  return { kept, purged };
}

export interface RetentionPurgeOutcome {
  kept: Entry[];
  purged: Entry[];
  keptCorrections: Correction[];
  purgedCorrections: Correction[];
}

/**
 * Split entries — and the corrections that reference them — into kept vs
 * purged. `applyRetention` decides which reflections are older than the
 * window; this adds the cascade that keeps the two stores consistent.
 */
export function applyRetentionWithCorrections(
  entries: Entry[],
  corrections: Correction[],
  now = new Date(),
  retentionDays = getRetentionDays(),
): RetentionPurgeOutcome {
  const { kept, purged } = applyRetention(entries, now, retentionDays);
  if (purged.length === 0) {
    return { kept, purged, keptCorrections: corrections.slice(), purgedCorrections: [] };
  }
  const removedKeys = new Set<string>();
  for (const entry of purged) {
    for (const key of correctionsReferencing(corrections, entry.id)) removedKeys.add(key);
  }
  return {
    kept,
    purged,
    keptCorrections: corrections.filter((c) => !removedKeys.has(c.key)),
    purgedCorrections: corrections.filter((c) => removedKeys.has(c.key)),
  };
}
