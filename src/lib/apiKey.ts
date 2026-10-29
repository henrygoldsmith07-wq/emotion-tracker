// apiKey.ts — BYOK key handling, session-first by default.
//
// Reflect is local-first and privacy-conscious, and a provider key is the most
// sensitive thing a user can type here. The previous behaviour stored the key in
// localStorage on every keystroke — before any explicit choice was made, and
// forever after. That is the opposite of what "local-first" should mean.
//
// The default is now MEMORY ONLY: the key lives in React state for this tab
// and is gone on reload. Persisting it to disk is an explicit, clearly-worded
// opt-in ("Remember on this device"), and turning that off erases the stored
// value immediately rather than leaving a copy behind.
//
// Provider routing is unchanged: the key shape still decides NVIDIA vs
// OpenRouter (see aiProviders.ts / gemini.ts), and a server-side key from
// .env.local still works with no key entered at all.

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Where the key is written when the user opts into device persistence. */
export const API_KEY_STORAGE_KEY = "reflectApiKey";
/** Pre-v1 key slot. Migrated once (the user had already chosen to store it),
 *  then removed so the old copy cannot linger. */
export const LEGACY_API_KEY_STORAGE_KEY = "geminiApiKey";

export type ApiKeyStorageMode = "memory" | "device";

export interface ApiKeyState {
  apiKey: string;
  setApiKey: (value: string) => void;
  /** Whether the key is written to this device's storage. */
  rememberOnDevice: boolean;
  setRememberOnDevice: (remember: boolean) => void;
  /** Erase the key from memory and from device storage. */
  forgetApiKey: () => void;
  storageMode: ApiKeyStorageMode;
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // Blocked storage (private mode, disabled cookies) — stay in memory.
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch (error) {
    console.warn(`Could not save "${key}" to this device's storage; the key stays in memory for this tab only.`, error);
  }
}

function removeStorage(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* nothing to undo if storage is unavailable */
  }
}

/** Read the key stored on this device, or null when there is none. */
export function readStoredKey(storageKey: string): string | null {
  return readStorage(storageKey);
}

export interface KeyStorageDecision {
  /** The key text the user now holds in memory. */
  value: string;
  /** Whether the user has opted into device persistence. */
  rememberOnDevice: boolean;
  /** True once the mount read has run — writes are refused before it. */
  hydrated: boolean;
}

/**
 * The one storage rule for a BYOK key edit, in one testable place:
 *
 *   - before hydration, persist NOTHING: a stray empty first-render state must
 *     never overwrite (or erase) a key the user already chose to remember;
 *   - with device persistence ON, the key text is written;
 *   - with it OFF, any stored copy is erased — turning the setting off is a
 *     revoke, not merely "stop writing".
 *
 * Returns the previously stored value (null when none or blocked), so callers
 * never need to reach into storage themselves. Blocked storage degrades to
 * memory: readStorage/writeStorage swallow their own failures.
 */
export function applyKeyStorageRule(storageKey: string, decision: KeyStorageDecision): string | null {
  const stored = readStorage(storageKey);
  if (!decision.hydrated) return stored;
  if (!decision.rememberOnDevice) {
    removeStorage(storageKey);
    return stored;
  }
  if (decision.value) writeStorage(storageKey, decision.value);
  return stored;
}

/**
 * A key persisted by an earlier build lives in the old slot. Those users had
 * already opted into device storage, so honour that choice instead of silently
 * downgrading them to memory-only — but move it to the new slot and delete the
 * old one so exactly one copy exists afterwards.
 */
export function migrateLegacyApiKey(): boolean {
  const legacy = readStorage(LEGACY_API_KEY_STORAGE_KEY);
  if (!legacy) return false;
  if (!readStorage(API_KEY_STORAGE_KEY)) writeStorage(API_KEY_STORAGE_KEY, legacy);
  removeStorage(LEGACY_API_KEY_STORAGE_KEY);
  return true;
}

export function useApiKey(): ApiKeyState {
  const [apiKey, setApiKeyState] = useState("");
  // "Undecided" until we have read storage, so the very first render never
  // writes an empty string over a key the user already chose to remember.
  const [rememberOnDevice, setRememberState] = useState<boolean | null>(null);
  const hydrated = useRef(false);

  // This effect is the one place an external store (Web Storage) is read
  // into React state after mount, and it has to stay an effect:
  //
  //   - reading during render breaks SSR and produces a hydration mismatch,
  //     because `window` does not exist while this module is prerendered;
  //   - useSyncExternalStore is not applicable, because when the user has NOT
  //     opted into device storage the key lives in memory only. Storage is then
  //     not the source of truth, so React state cannot be derived from it.
  //
  // React batches both writes into a single re-render, so this is one extra
  // render on mount and not a cascading update.
  useEffect(() => {
    migrateLegacyApiKey();
    const stored = readStoredKey(API_KEY_STORAGE_KEY);
    hydrated.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setApiKeyState(stored ?? "");
    setRememberState(Boolean(stored));
  }, []);

  const setApiKey = useCallback((value: string) => {
    setApiKeyState(value);
    // Memory-only until the mount read has run, then the opt-in decides:
    // persist when remembered, revoke the stored copy when not.
    applyKeyStorageRule(API_KEY_STORAGE_KEY, {
      value,
      rememberOnDevice: rememberOnDevice ?? false,
      hydrated: hydrated.current,
    });
  }, [rememberOnDevice]);

  const setRememberOnDevice = useCallback((remember: boolean) => {
    setRememberState(remember);
    applyKeyStorageRule(API_KEY_STORAGE_KEY, {
      value: "",
      rememberOnDevice: remember,
      hydrated: hydrated.current,
    });
    if (remember) {
      setApiKeyState((current) => {
        if (current) writeStorage(API_KEY_STORAGE_KEY, current);
        return current;
      });
    }
  }, []);

  const forgetApiKey = useCallback(() => {
    setApiKeyState("");
    removeStorage(API_KEY_STORAGE_KEY);
    removeStorage(LEGACY_API_KEY_STORAGE_KEY);
    setRememberState(false);
  }, []);

  return {
    apiKey,
    setApiKey,
    rememberOnDevice: rememberOnDevice ?? false,
    setRememberOnDevice,
    forgetApiKey,
    storageMode: (rememberOnDevice ?? false) ? "device" : "memory",
  };
}

/** Human-readable description of where a key lives, for the settings UI and
 *  the privacy audit. Pure so both can share one wording. */
export function describeApiKeyStorage(mode: ApiKeyStorageMode): string {
  return mode === "device"
    ? "Saved in this browser's storage on this device until you forget it."
    : "Held in memory for this tab only. It is cleared when you reload or close Reflect.";
}
