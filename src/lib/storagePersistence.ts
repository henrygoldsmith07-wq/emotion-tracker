// storagePersistence.ts — ask the browser not to evict the journal.
//
// WHY THIS EXISTS
// docs/backup-design.md states the risk plainly: "A lost laptop, a cleared
// profile, or a browser that decides to evict storage can destroy months of
// evidence that cannot be regenerated." Reflect's entire value is longitudinal
// — the evidence accumulates over months of Reflect → Predict → Check → Learn
// loops, and a Reality Check that was never recorded cannot be re-lived.
//
// IndexedDB is "best-effort" by default: under storage pressure the browser may
// evict it without asking. `navigator.storage.persist()` upgrades the origin to
// persistent, which exempts it from that eviction. Nothing in the codebase ever
// called it, so the journal sat in the evictable bucket while the design doc
// named eviction as the top risk to the product's core value.
//
// WHAT THIS DOES NOT DO
// It is a request, not a guarantee. Browsers grant it on their own criteria
// (installed/engaged sites usually qualify; some grant silently, some only
// after a prompt, some refuse). So this module always reports what actually
// happened and never claims protection that was not granted — a false sense of
// safety about a private journal is worse than none.
//
// The honest complement to a granted or refused request is the export that
// already exists; the UI points at it when persistence is unavailable.

/** Result of asking for persistent storage, with the reason for the outcome. */
export interface PersistenceStatus {
  /** "persistent" = granted and confirmed by the browser; "best-effort" = not. */
  state: "persistent" | "best-effort" | "unsupported";
  /** Bytes currently used, when the browser reports it. */
  usageBytes: number | null;
  /** Quota in bytes, when the browser reports it. */
  quotaBytes: number | null;
  /** True when we asked and the browser said yes. */
  granted: boolean;
}

const UNSUPPORTED: PersistenceStatus = {
  state: "unsupported",
  usageBytes: null,
  quotaBytes: null,
  granted: false,
};

function storageManager(): StorageManager | null {
  try {
    if (typeof navigator === "undefined") return null;
    return navigator.storage ?? null;
  } catch {
    return null;
  }
}

/** Read the current state without requesting anything. */
export async function persistenceStatus(): Promise<PersistenceStatus> {
  const sm = storageManager();
  if (!sm || typeof sm.persisted !== "function") return UNSUPPORTED;
  try {
    const persisted = await sm.persisted();
    let usageBytes: number | null = null;
    let quotaBytes: number | null = null;
    if (typeof sm.estimate === "function") {
      try {
        const est = await sm.estimate();
        usageBytes = typeof est.usage === "number" ? est.usage : null;
        quotaBytes = typeof est.quota === "number" ? est.quota : null;
      } catch {
        /* estimate is optional; absence is not an error */
      }
    }
    return { state: persisted ? "persistent" : "best-effort", usageBytes, quotaBytes, granted: persisted };
  } catch {
    return UNSUPPORTED;
  }
}

/**
 * Ask the browser to make this origin's storage persistent.
 *
 * Safe to call on every load: when the origin is already persistent the
 * browser resolves true without prompting, so this does not nag. Never throws —
 * a journal must not fail to open because a storage hint did.
 */
export async function requestPersistence(): Promise<PersistenceStatus> {
  const sm = storageManager();
  if (!sm || typeof sm.persist !== "function") return UNSUPPORTED;
  try {
    // Skip the call when already granted, so we do not re-prompt or re-ask on
    // every mount.
    if (typeof sm.persisted === "function" && (await sm.persisted())) {
      return await persistenceStatus();
    }
    const granted = await sm.persist();
    const status = await persistenceStatus();
    // Trust the browser's reported state over the return value: some engines
    // resolve true without actually flipping the flag, and we must not claim
    // protection that is not in force.
    return granted && status.state === "best-effort"
      ? { ...status, granted: false }
      : status;
  } catch {
    return await persistenceStatus();
  }
}

/** Human-readable summary for the UI — never overstates the outcome. */
export function describePersistence(status: PersistenceStatus): string {
  if (status.state === "unsupported") {
    return "This browser does not report storage-persistence state, so Reflect cannot tell whether your journal is protected from eviction.";
  }
  if (status.state === "persistent") {
    return "Your journal is stored persistently: this browser will not clear it to reclaim space without your involvement.";
  }
  return "Your journal is stored best-effort: this browser may clear it if it needs space. Export a backup to keep it safe.";
}

/** Format a byte count for display. Kept local to avoid a formatting dep. */
export function formatBytes(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[i]}`;
}
