// db.ts â€” IndexedDB is the canonical store for reflection data.
// localStorage remains ONLY for tiny settings (API key, UI flags, pulse opt-in).
//
// Features: versioned migrations, atomic bulk transactions, secondary indexes,
// cursor-based incremental reads, corruption recovery (unopenable DB is reset),
// lightweight schema validation on read, and a one-shot LSâ†’IDB migration.

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { Correction } from "./corrections";
import type { Entry } from "./types";

export interface DbCollectionState {
  ready: boolean;
  loadError: string | null;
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
  const [state, setState] = useState<DbCollectionState>({ ready: false, loadError: null });
  // Initial hydration writes through setItems directly and therefore stays
  // clean. Only calls through setCollection mark a user mutation dirty.
  const mutationVersion = useRef(0);
  const queuedVersion = useRef(0);
  const writeChain = useRef<Promise<void>>(Promise.resolve());

  const setCollection = useCallback<Dispatch<SetStateAction<T[]>>>((value) => {
    mutationVersion.current += 1;
    setItems(value);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        await migrateLocalStorageToIdb();
        const all = await getAll<T>(store);
        if (!alive) return;
        setItems(all.filter((v) => validate(v)));
        setState({ ready: true, loadError: null });
      } catch (error) {
        if (!alive) return;
        const message = error instanceof Error ? error.message : "IndexedDB read failed";
        console.warn(`IndexedDB read failed for "${store}" — persistence remains disabled:`, message);
        setState({ ready: true, loadError: message });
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

    // Serialize full-store replacements. Without this queue, two rapid React
    // updates can commit out of order and an older snapshot can win.
    writeChain.current = writeChain.current.then(async () => {
      try {
        await replaceAll(store, snapshot);
      } catch (error) {
        console.warn(`IndexedDB write failed for "${store}":`, error);
      }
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

/** Corruption recovery: an unopenable/upgrade-crashing DB is deleted and
 *  recreated empty â€” better a clean store than a permanently bricked app. */
function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB unavailable"));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {