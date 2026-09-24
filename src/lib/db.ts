// db.ts â€” IndexedDB is the canonical store for reflection data.
// localStorage remains ONLY for tiny settings (API key, UI flags, pulse opt-in).
//
// Features: versioned migrations, atomic bulk transactions, secondary indexes,
// cursor-based incremental reads, non-destructive open failure handling,
// lightweight schema validation on read, and a one-shot LSâ†’IDB migration.

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { Correction } from "./corrections";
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

/** React binding: loads a store (running the one-shot LS→IDB migration first),
 * validates every row on read, and only enables writes AFTER a successful
 * canonical read. A failed read is fail-closed: React may show an error, but
 * it must never replace potentially recoverable IndexedDB data with []. */
export function useDbCollection<T>(
  store: StoreName,
  validate: (v: unknown) => v is T,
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
        if (checked.invalidCount > 0) {
          setState({
            ready: true,
            loadError: `${checked.invalidCount} malformed row${checked.invalidCount === 1 ? "" : "s"} found in ${store}; writes are disabled to preserve the raw IndexedDB data.`,
            writeError: null,
          });
          return;
        }
        setItems(checked.valid);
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

  useEffect(() => {
    if (!state.ready || state.loadError) return;
    const version = mutationVersion.current;
    if (version <= queuedVersion.current) return;
    queuedVersion.current = version;
    const snapshot = items;

    // All writes for a store share the module-level mutation queue, including
    // privacy clears and non-React writers. That prevents a delayed older
    // snapshot from landing after a later destructive operation.
    void replaceAll(store, snapshot)
      .then(() => {
        setState((current) => current.writeError ? { ...current, writeError: null } : current);
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : "IndexedDB write failed";
        console.warn(`IndexedDB write failed for "${store}":`, error);
        setState((current) => ({ ...current, writeError: message }));
      });
  }, [items, state.ready, state.loadError, store]);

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

export function isValidEntry(v: unknown): v is Entry {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  return typeof e.id === "string" && typeof e.createdAt === "string" && Array.isArray(e.messages) && ("summary" in e);
}

export function isValidCorrection(v: unknown): v is Correction {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Record<string, unknown>;
  return typeof c.key === "string" && typeof c.kind === "string" && typeof c.rejectedAt === "string";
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
