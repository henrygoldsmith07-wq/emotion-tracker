// db.ts â€” IndexedDB is the canonical store for reflection data.
// localStorage remains ONLY for tiny settings (API key, UI flags, pulse opt-in).
//
// Features: versioned migrations, atomic bulk transactions, secondary indexes,
// cursor-based incremental reads, non-destructive open failure handling,
// lightweight schema validation on read, and a one-shot LSâ†’IDB migration.

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { Correction } from "./corrections";
import { sanitizeEntryRow } from "./entrySchema";
import type { Entry } from "./types";

export interface DbCollectionState {
  ready: boolean;
  loadError: string | null;
  writeError: string | null;
}

export function validateCollectionRows<T>(
  rows: unknown[],
  validate: (value: unknown) => value is T,
): { valid: T[]; invalidCount: number } {
  const valid: T[] = [];
  let invalidCount = 0;
  for (const row of rows) {
    if (validate(row)) valid.push(row);
    else invalidCount += 1;
  }
  return { valid, invalidCount };
}

// ── record-level collection diffing ────────────────────────────────────────

/** Row identity for a store, taken from the store's declared keyPath. Returns
 *  null for any row whose key is missing or unusable — the caller then falls
 *  back to a full atomic replacement rather than risking a partial write. */
export function storeKeyReader<T>(store: StoreName): (row: T) => string | null {
  const keyPath = STORES.find((spec) => spec.name === store)?.keyPath;
  if (!keyPath) return () => null;
  return (row: T) => {
    const value = (row as unknown as Record<string, unknown> | null)?.[keyPath];
    return typeof value === "string" || typeof value === "number" ? String(value) : null;
  };
}

export interface CollectionDiff<T> {
  upserts: T[];
  removals: string[];
}

/** Record-level difference between two collection snapshots.
 *
 *  Pure and deliberately conservative: returns null (meaning "this snapshot
 *  cannot be expressed as record-level writes") when a row has no usable key or
 *  when keys collide, so a caller never converts an ambiguous collection into
 *  a partial write that would drop or duplicate rows. An empty diff (nothing
 *  changed) is a legitimate result and is returned as-is. */
export function diffCollection<T>(
  previous: readonly T[],
  next: readonly T[],
  keyOf: (row: T) => string | null,
): CollectionDiff<T> | null {
  const previousByKey = new Map<string, T>();
  for (const row of previous) {
    const key = keyOf(row);
    if (key === null) return null;
    if (previousByKey.has(key)) return null;
    previousByKey.set(key, row);
  }
  const nextKeys = new Set<string>();
  const upserts: T[] = [];
  for (const row of next) {
    const key = keyOf(row);
    if (key === null) return null;
    if (nextKeys.has(key)) return null;
    nextKeys.add(key);
    if (previousByKey.get(key) !== row) upserts.push(row);
  }
  const removals: string[] = [];
  for (const key of previousByKey.keys()) {
    if (!nextKeys.has(key)) removals.push(key);
  }
  return { upserts, removals };
}

/** Apply a record-level diff atomically: deletions and upserts commit together
 *  in a single transaction, so a failure can never leave a half-applied
 *  collection. An empty diff is a no-op rather than an open transaction. */
export async function applyCollectionDiff<T>(
  store: StoreName,
  upserts: readonly T[],
  removals: readonly string[],
): Promise<void> {
  if (upserts.length === 0 && removals.length === 0) return;
  await enqueueStoreMutation(store, () =>
    withStore(store, "readwrite", (s) => {
      for (const key of removals) s.delete(key);
      for (const row of upserts) s.put(row as unknown as Record<string, unknown>);
    }),
  );
}

/** React binding: loads a store (running the one-shot LS→IDB migration first),
 * validates every row on read, and only enables writes AFTER a successful
 * canonical read. A failed read is fail-closed: React may show an error, but
 * it must never replace potentially recoverable IndexedDB data with []. */
export function useDbCollection<T>(
  store: StoreName,
  validate: (v: unknown) => v is T,
  /**
   * Optional second chance for rows the predicate rejects. Normalisation may
   * recover a legacy or partially-written row; anything it still cannot
   * recover is counted as malformed and keeps the store fail-closed.
   */
  normalise?: (v: unknown) => T | null,
): [T[], Dispatch<SetStateAction<T[]>>, DbCollectionState] {
  const [items, setItems] = useState<T[]>([]);
  const [state, setState] = useState<DbCollectionState>({ ready: false, loadError: null, writeError: null });
  const mutationVersion = useRef(0);
  const queuedVersion = useRef(0);

  // Hydration below intentionally calls setItems directly. Only user/app
  // mutations pass through this setter and become eligible for persistence.
  const setCollection = useCallback<Dispatch<SetStateAction<T[]>>>((value) => {
    mutationVersion.current += 1;
    setItems(value);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        await migrateLocalStorageToIdb();
        const all = await getAll<unknown>(store);
        if (!alive) return;
        const checked = validateCollectionRows(all, validate);
        // Rows the predicate rejects get one recovery attempt through the
        // store's normaliser (legacy shapes, partial writes, forward-compatible
        // extras). Recovered rows are used in memory but deliberately NOT
        // written back: re-serialising a row we merely normalised would strip
        // any field this build does not know about. Untouched rows therefore
        // stay byte-identical on disk until the user actually edits them.
        const loaded = checked.valid.slice();
        let unrecoverable = 0;
        if (checked.invalidCount > 0 && normalise) {
          for (const row of all) {
            if (validate(row)) continue;
            const recovered = normalise(row);
            if (recovered) loaded.push(recovered);
            else unrecoverable++;
          }
        } else {
          unrecoverable = checked.invalidCount;
        }
        if (unrecoverable > 0) {
          setState({
            ready: true,
            loadError: `${unrecoverable} malformed row${unrecoverable === 1 ? "" : "s"} found in ${store}; writes are disabled to preserve the raw IndexedDB data.`,
            writeError: null,
          });
          return;
        }
        setItems(loaded);
        // The canonical read IS the on-disk state. Recording it as the
        // write baseline is what makes the first mutation a real diff.
        committedSnapshot.current = loaded;
        setState({ ready: true, loadError: null, writeError: null });
      } catch (error) {
        if (!alive) return;
        const message = error instanceof Error ? error.message : "IndexedDB read failed";
        console.warn(`IndexedDB read failed for "${store}" — persistence remains disabled:`, message);
        setState({ ready: true, loadError: message, writeError: null });
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  // Last snapshot known to be committed. Starts as the hydrated read so the
  // first diff is measured against what is actually on disk, not against [].
  const committedSnapshot = useRef<T[] | null>(null);
  // Row identity for this store comes from its declared keyPath — the same
  // field IndexedDB itself keys on, so a diff can never silently rewrite a
  // different record than the one React believes it edited.
  const keyOf = useMemo(() => storeKeyReader(store), [store]);

  useEffect(() => {
    if (!state.ready || state.loadError) return;
    const version = mutationVersion.current;
    if (version <= queuedVersion.current) return;
    queuedVersion.current = version;
    const snapshot = items;

    // Ordinary edits are record-level: compute what actually changed and write
    // only those rows. A full clear+rewrite is reserved for atomic bulk
    // replacement (imports, restores, corpus snapshots), where "the store now
    // holds exactly this" is the real intent and a partial write would corrupt
    // it. Rewriting every row for a single edited entry would, on a large
    // journal, cost a full-store transaction and briefly leave the collection
    // empty mid-clear.
    //
    // All writes for a store share the module-level mutation queue, including
    // privacy clears and non-React writers. That prevents a delayed older
    // snapshot from landing after a later destructive operation.
    const baseline = committedSnapshot.current ?? [];
    const diff = diffCollection(baseline, snapshot, keyOf);
    const write = diff
      ? applyCollectionDiff(store, diff.upserts, diff.removals)
      : replaceAll(store, snapshot);

    void write
      .then(() => {
        // Only advance the baseline once the write actually committed. A failed
        // write therefore replays on the next mutation instead of being lost.
        committedSnapshot.current = snapshot;
        setState((current) => current.writeError ? { ...current, writeError: null } : current);
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : "IndexedDB write failed";
        console.warn(`IndexedDB write failed for "${store}":`, error);
        setState((current) => ({ ...current, writeError: message }));
      });
    // keyOf is memoised from `store` alone, which is already listed, so this
    // entry can never re-fire the write on its own — it is here because the
    // effect genuinely reads it and the hook rule cannot see through useMemo.
  }, [items, state.ready, state.loadError, store, keyOf]);

  return [items, setCollection, state];
}

export const DB_NAME = "reflect";
export const DB_VERSION = 1;

export type StoreName = "entries" | "corrections" | "reviewRecords" | "studyEvents" | "settings";

interface StoreSpec {
  name: StoreName;
  keyPath: string;
  indexes?: { name: string; keyPath: string | string[] }[];
}

const STORES: StoreSpec[] = [
  { name: "entries", keyPath: "id", indexes: [{ name: "by_createdAt", keyPath: "createdAt" }, { name: "by_status", keyPath: "status" }] },
  { name: "corrections", keyPath: "key", indexes: [{ name: "by_rejectedAt", keyPath: "rejectedAt" }] },
  { name: "reviewRecords", keyPath: "id", indexes: [{ name: "by_interpretation", keyPath: "interpretationId" }] },
  { name: "studyEvents", keyPath: "id", indexes: [{ name: "by_at", keyPath: "at" }] },
  { name: "settings", keyPath: "key" },
];

let dbPromise: Promise<IDBDatabase> | null = null;

/** Open the canonical database without destructive recovery. A failed open
 * may be transient (for example, another tab blocking an upgrade), so failure
 * is surfaced rather than converted into data loss. */
function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB unavailable"));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      const oldVersion = (event as IDBVersionChangeEvent).oldVersion;
      const tx = request.transaction!;
      // Versioned migrations: v0 (fresh) â†’ vN. Future versions append blocks
      // like: if (oldVersion < 2) { ... }
      if (oldVersion < 1) {
        for (const spec of STORES) {
          if (!db.objectStoreNames.contains(spec.name)) {
            const store = db.createObjectStore(spec.name, { keyPath: spec.keyPath });
            for (const idx of spec.indexes ?? []) store.createIndex(idx.name, idx.keyPath);
          }
        }
      }
      void tx;
    };
    request.onsuccess = () => {
      const db = request.result;
      // Cooperate with future upgrades in another tab instead of becoming the
      // blocker ourselves.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("IndexedDB upgrade blocked by another tab"));
  });
  dbPromise.catch(() => {
    // allow a later retry after a transient open/upgrade failure
    dbPromise = null;
  });
  return dbPromise;
}

/** Non-destructive reopen helper. Database deletion is never an automatic
 * recovery strategy: an open error may be transient or caused by another tab,
 * and deleting a journal in response would turn availability trouble into
 * irreversible data loss. */
export async function recoverIfCorrupt(): Promise<void> {
  dbPromise = null;
  await openDatabase();
}

async function withStore<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const objectStore = tx.objectStore(store);
    let result: T | undefined;
    const request = fn(objectStore);
    if (request) request.onsuccess = () => {
      result = request.result;
    };
    tx.oncomplete = () => resolve(result as T);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// â”€â”€ public API â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// All write operations for a store are serialized through one queue. This is
// broader than React state sync: privacy clears, study writes and direct
// record mutations must share the same ordering boundary too.
const storeMutationChains = new Map<StoreName, Promise<unknown>>();

function enqueueStoreMutation<T>(store: StoreName, operation: () => Promise<T>): Promise<T> {
  const previous = storeMutationChains.get(store) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  storeMutationChains.set(store, next);
  void next.finally(() => {
    if (storeMutationChains.get(store) === next) storeMutationChains.delete(store);
  }).catch(() => {
    // The returned promise carries the real error; suppress only cleanup noise.
  });
  return next;
}

export async function flushStoreMutations(stores: readonly StoreName[]): Promise<void> {
  for (const store of [...new Set(stores)]) {
    while (true) {
      const pending = storeMutationChains.get(store);
      if (!pending) break;
      try { await pending; } catch { /* a later destructive op still gets a chance */ }
      if (storeMutationChains.get(store) === pending) break;
    }
  }
}
export async function getAll<T>(store: StoreName): Promise<T[]> {
  return withStore<T[]>(store, "readonly", (s) => s.getAll() as IDBRequest<T[]>);
}

/** Incremental read via cursor â€” for large stores without buffering everything
 *  into memory at once. */
export async function getAllPaged<T>(store: StoreName, pageSize = 200, onPage: (page: T[]) => void): Promise<number> {
  const db = await openDatabase();
  return new Promise<number>((resolve, reject) => {
    let count = 0;
    let page: T[] = [];
    const tx = db.transaction(store, "readonly");
    const cursorRequest = tx.objectStore(store).openCursor();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      page.push(cursor.value as T);
      if (page.length >= pageSize) {
        onPage(page);
        page = [];
      }
      count++;
      cursor.continue();
    };
    tx.oncomplete = () => {
      if (page.length) onPage(page);
      resolve(count);
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  return withStore<T | undefined>(store, "readonly", (s) => s.get(key) as IDBRequest<T | undefined>);
}

export async function put<T>(store: StoreName, value: T): Promise<void> {
  await enqueueStoreMutation(store, () =>
    withStore(store, "readwrite", (s) => s.put(value as unknown as Record<string, unknown>)),
  );
}

export async function remove(store: StoreName, key: IDBValidKey): Promise<void> {
  await enqueueStoreMutation(store, () => withStore(store, "readwrite", (s) => s.delete(key)));
}

/** Atomic multi-row write — all rows commit or none do. */
export async function putMany<T>(store: StoreName, values: T[]): Promise<void> {
  if (values.length === 0) return;
  await enqueueStoreMutation(store, () =>
    withStore(store, "readwrite", (s) => {
      for (const v of values) s.put(v as unknown as Record<string, unknown>);
    }),
  );
}

/** Atomic replacement: clears the store then writes exactly values, inside
 * one transaction. All callers share the per-store mutation queue. */
export async function replaceAll<T>(store: StoreName, values: T[]): Promise<void> {
  await enqueueStoreMutation(store, () =>
    withStore(store, "readwrite", (s) => {
      s.clear();
      for (const v of values) s.put(v as unknown as Record<string, unknown>);
    }),
  );
}

export async function clearStore(store: StoreName): Promise<void> {
  await enqueueStoreMutation(store, () => withStore(store, "readwrite", (s) => s.clear()));
}
/** Clear a set of stores atomically in one transaction. */
export async function clearStores(stores: readonly StoreName[]): Promise<void> {
  const names = [...new Set(stores)];
  if (names.length === 0) return;
  // Drain delayed writes first. Otherwise an older snapshot that has not yet
  // opened its IDB transaction could run after this clear and resurrect data.
  await flushStoreMutations(names);
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(names, "readwrite");
    for (const name of names) tx.objectStore(name).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Store clear failed"));
    tx.onabort = () => reject(tx.error ?? new Error("Store clear aborted"));
  });
}

// â”€â”€ schema validation on read â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const ENTRY_STATUSES = new Set(["in_progress", "complete"]);
const MESSAGE_ROLES = new Set(["user", "assistant"]);
const PROVENANCE_ENGINES = new Set(["ai", "local"]);
const PROVENANCE_PROVIDERS = new Set(["nvidia", "openrouter"]);
const VERDICTS = new Set(["supported", "unsupported", "partial", "unclear"]);
const PREDICTION_RATINGS = new Set(["accurate", "partial", "inaccurate", "not_testable"]);
const PREDICTION_OUTCOMES = new Set(["happened", "partial", "not_happened"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isIsoDate(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "" && !Number.isNaN(new Date(v).getTime());
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((item) => typeof item === "string");
}

/** Deep structural check of a stored summary. The hedged-language contract is
 *  enforced at generation time by validation.ts and is deliberately NOT
 *  re-applied here: a row must never be discarded because a stored string once
 *  failed a prompt contract. This guard exists to stop corrupt data reaching
 *  code that assumes the shape. */
function isValidStoredSummary(v: unknown): boolean {
  if (!isPlainObject(v) || !isPlainObject(v.trace)) return false;
  const t = v.trace;
  if (typeof t.event !== "string") return false;
  if (!isStringArray(t.observations) || !isStringArray(t.assumptions)) return false;
  if (!isStringArray(t.alternativeInterpretations)) return false;
  if (typeof t.namedEmotion !== "string" || typeof t.intendedAction !== "string") return false;
  if (t.followUpAt !== null && t.followUpAt !== undefined && !isIsoDate(t.followUpAt)) return false;
  if (t.assumptionChecks !== undefined && t.assumptionChecks !== null) {
    if (!Array.isArray(t.assumptionChecks)) return false;
    if (!t.assumptionChecks.every((c) => isPlainObject(c) && typeof c.assumption === "string" && typeof c.falsifier === "string")) return false;
  }
  if (!isStringArray(v.underlyingTriggers) || !isStringArray(v.cautionFlags) || !isStringArray(v.suggestedNextSteps)) return false;
  if (!Array.isArray(v.possibleBiases)) return false;
  if (!v.possibleBiases.every((b) => isPlainObject(b) && typeof b.type === "string" && typeof b.description === "string"
    && typeof b.confidence === "number" && Number.isFinite(b.confidence)
    && b.confidence >= 0 && b.confidence <= 1
    && isStringArray(b.evidenceFor) && isStringArray(b.evidenceAgainst))) return false;
  if (v.overallConfidence !== undefined && v.overallConfidence !== null) {
    if (typeof v.overallConfidence !== "number" || !Number.isFinite(v.overallConfidence)
      || v.overallConfidence < 0 || v.overallConfidence > 1) return false;
  }
  return typeof v.coreEmotion === "string";
}

/** Deep structural check of a stored prediction record. Chronology is NOT
 *  re-derived here (sanitizePrediction owns that); this only refuses rows that
 *  could corrupt scoring math. */
function isValidStoredPrediction(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  if (typeof v.id !== "string" || typeof v.entryId !== "string") return false;
  if (!isIsoDate(v.createdAt)) return false;
  if (typeof v.statement !== "string" || !v.statement.trim()) return false;
  if (typeof v.targetOutcome !== "string") return false;
  if (v.confidence !== null && v.confidence !== undefined
    && (typeof v.confidence !== "number" || !Number.isFinite(v.confidence) || v.confidence < 0 || v.confidence > 1)) return false;
  if (v.outcome !== null && v.outcome !== undefined && !PREDICTION_OUTCOMES.has(v.outcome as string)) return false;
  if (v.outcome && !isIsoDate(v.resolvedAt)) return false;
  return true;
}

/** Deep structural check of generation provenance: a partially-written
 *  provenance record is worse than none, because it looks like evidence of how
 *  a reflection was produced. */
function isValidStoredProvenance(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  if (!PROVENANCE_ENGINES.has(v.engine as string)) return false;
  if (!isIsoDate(v.startedAt) || !isIsoDate(v.completedAt)) return false;
  if (new Date(v.completedAt as string).getTime() < new Date(v.startedAt as string).getTime()) return false;
  if (v.provider !== null && v.provider !== undefined && !PROVENANCE_PROVIDERS.has(v.provider as string)) return false;
  if (v.attempts !== undefined && (typeof v.attempts !== "number" || !Number.isFinite(v.attempts) || v.attempts < 0)) return false;
  return true;
}

function isValidStoredReview(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (!isPlainObject(v)) return false;
  if (v.assumptionVerdict !== null && v.assumptionVerdict !== undefined
    && !VERDICTS.has(v.assumptionVerdict as string)) return false;
  if (v.predictionRating !== null && v.predictionRating !== undefined
    && !PREDICTION_RATINGS.has(v.predictionRating as string)) return false;
  if (v.reviewedAt !== null && v.reviewedAt !== undefined && !isIsoDate(v.reviewedAt)) return false;
  return true;
}

export function isValidEntry(v: unknown): v is Entry {
  if (!isPlainObject(v)) return false;
  if (typeof v.id !== "string" || !v.id.trim()) return false;
  if (!isIsoDate(v.createdAt)) return false;
  if (typeof v.title !== "string") return false;
  if (!Array.isArray(v.messages)) return false;
  if (!v.messages.every((m) => isPlainObject(m) && MESSAGE_ROLES.has(m.role as string) && typeof m.content === "string")) return false;
  if (!ENTRY_STATUSES.has(v.status as string)) return false;
  if (v.summary !== null && v.summary !== undefined && !isValidStoredSummary(v.summary)) return false;
  if (!isValidStoredReview(v.longitudinalReview)) return false;
  if (v.prediction !== null && v.prediction !== undefined && !isValidStoredPrediction(v.prediction)) return false;
  if (v.predictionHistory !== undefined && v.predictionHistory !== null) {
    if (!Array.isArray(v.predictionHistory) || !v.predictionHistory.every(isValidStoredPrediction)) return false;
  }
  if (v.generation !== undefined && v.generation !== null && !isValidStoredProvenance(v.generation)) return false;
  return true;
}

/** Recovery pass for stored rows the predicate above rejects. Never invents
 *  identity: a row without a usable id or createdAt is reported as
 *  unrecoverable rather than rewritten into a record that can never be
 *  addressed again. */
export function coerceStoredEntry(v: unknown): Entry | null {
  return sanitizeEntryRow(v, { mode: "local" });
}

export function isValidCorrection(v: unknown): v is Correction {
  if (!isPlainObject(v)) return false;
  if (typeof v.key !== "string" || !v.key.trim()) return false;
  if (typeof v.kind !== "string" || !v.kind.trim()) return false;
  if (!isIsoDate(v.rejectedAt)) return false;
  return true;
}

// â”€â”€ one-shot localStorage â†’ IndexedDB migration (versioned stages) â”€â”€â”€â”€â”€

interface StageJob { store: StoreName; ls: string; extract?: (p: unknown) => unknown[]; validate: (v: unknown) => boolean; }
interface MigrationStage { v: number; flag: string; jobs: StageJob[] }

const isRecord = (v: unknown): boolean =>
  typeof v === "object" && v !== null && typeof (v as Record<string, unknown>).id === "string" &&
  typeof (v as Record<string, unknown>).interpretationId === "string";
const isEvent = (v: unknown): boolean =>
  typeof v === "object" && v !== null && typeof (v as Record<string, unknown>).id === "string" &&
  typeof (v as Record<string, unknown>).type === "string" && typeof (v as Record<string, unknown>).at === "string";

export const MIGRATION_STAGES: MigrationStage[] = [
  {
    v: 1, flag: "reflectIdbMigrated.v1",
    jobs: [
      { store: "entries", ls: "reflectEntries", validate: isValidEntry },
      { store: "corrections", ls: "reflectCorrections", validate: isValidCorrection },
    ],
  },
  {
    v: 2, flag: "reflectIdbMigrated.v2",
    jobs: [
      { store: "reviewRecords", ls: "reflectHumanReviewCorpus", extract: (p) => (typeof p === "object" && p !== null && Array.isArray((p as { records?: unknown[] }).records) ? (p as { records: unknown[] }).records : []), validate: isRecord },
      { store: "studyEvents", ls: "reflectOutcomeStudyEvents", validate: isEvent },
    ],
  },
];

/** Pure stage planner â€” parse + validate every source, decide without
 *  touching IDB or LS. Returns rows-per-store to write, or aborted=true when
 *  any source/row fails (stage must retry next launch). */
export function planMigrationStage(
  stage: MigrationStage,
  read: (key: string) => string | null,
): { plan: { store: StoreName; ls: string; rows: unknown[] }[]; aborted: boolean } {
  const plan: { store: StoreName; ls: string; rows: unknown[] }[] = [];
  for (const job of stage.jobs) {
    const raw = read(job.ls);
    if (!raw) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { plan: [], aborted: true };
    }
    if (job.extract) parsed = job.extract(parsed);
    if (!Array.isArray(parsed)) return { plan: [], aborted: true };
    const rows = parsed.filter((row) => job.validate(row));
    if (rows.length !== parsed.length) return { plan: [], aborted: true };
    if (rows.length > 0) plan.push({ store: job.store, ls: job.ls, rows });
  }
  return { plan, aborted: false };
}

/** Versioned one-shot migration. TRUE all-or-nothing per stage: parse and
 *  validate every source first; if ANY row is invalid the whole stage writes
 *  nothing, removes nothing, and does NOT set its flag â€” so it retries cleanly
 *  next launch. Valid stages commit atomically across their stores. */
export async function migrateLocalStorageToIdb(): Promise<{ migrated: Partial<Record<StoreName, number>> }> {
  if (typeof window === "undefined" || typeof indexedDB === "undefined") return { migrated: {} };
  const migrated: Partial<Record<StoreName, number>> = {};

  for (const stage of MIGRATION_STAGES) {
    try {
      if (window.localStorage.getItem(stage.flag) === "1") continue;

      const { plan, aborted } = planMigrationStage(stage, (k) => window.localStorage.getItem(k));
      if (aborted) {
        console.warn(`localStorage ? IndexedDB migration v${stage.v} skipped: invalid rows — will retry next launch`);
        continue;
      }

      // Atomic commit across the stage's stores.
      const names = [...new Set(plan.map((p) => p.store))];
      if (names.length > 0) {
        const db = await openDatabase();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(names, "readwrite");
          for (const p of plan) {
            const s = tx.objectStore(p.store);
            for (const row of p.rows) s.put(row as unknown as Record<string, unknown>);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
        for (const p of plan) migrated[p.store] = (migrated[p.store] ?? 0) + p.rows.length;
      }

      // Only now: remove legacy keys and mark the stage complete.
      for (const p of plan) window.localStorage.removeItem(p.ls);
      window.localStorage.setItem(stage.flag, "1");
    } catch (error) {
      console.warn(`localStorage ? IndexedDB migration v${stage.v} deferred:`, error instanceof Error ? error.message : error);
    }
  }
  return { migrated };
}
export const CONTENT_STORES = ["entries", "corrections", "reviewRecords", "studyEvents"] as const;

/** Clear all reflection-content stores in ONE transaction.
 * A multi-store wipe must be all-or-nothing: four independent clear()
 * transactions can partially succeed if the browser/storage fails midway. */
export async function clearContentStores(): Promise<void> {
  await clearStores(CONTENT_STORES);
}
