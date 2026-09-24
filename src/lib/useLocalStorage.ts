"use client";

import { useEffect, useState } from "react";

export function storedValueMatchesInitialShape(parsed: unknown, initialValue: unknown): boolean {
  if (Array.isArray(initialValue)) return Array.isArray(parsed);
  if (initialValue === null) return parsed === null;
  if (typeof initialValue === "object") {
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  }
  return typeof parsed === typeof initialValue;
}

export function parseStoredValue<T>(stored: string, initialValue: T): T | undefined {
  // Backwards compatibility for older boolean flags that used "1"/"0"
  // instead of JSON true/false.
  if (typeof initialValue === "boolean") {
    if (stored === "1") return true as T;
    if (stored === "0") return false as T;
  }
  try {
    const parsed: unknown = JSON.parse(stored);
    return storedValueMatchesInitialShape(parsed, initialValue) ? (parsed as T) : undefined;
  } catch {
    return undefined;
  }
}

export function useLocalStorage<T>(key: string, initialValue: T) {
  const [loaded, setLoaded] = useState(false);
  const [value, setValue] = useState<T>(initialValue);

  // Reads localStorage on mount (client-only, so state starts empty during
  // SSR and hydration, then syncs). This unavoidably causes one extra
  // render after mount; that's the standard tradeoff for SSR-safe
  // localStorage-backed state, not a bug.
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(key);
      if (stored !== null) {
        const parsed = parseStoredValue(stored, initialValue);
        if (parsed !== undefined) {
          // eslint-disable-next-line react-hooks/set-state-in-effect
          setValue(parsed);
        }
      }
    } catch {
      // blocked storage (e.g. Safari private mode) — run in memory only
    }
    setLoaded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (!loaded) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // quota exceeded or blocked storage — keep state in memory
      console.warn(`Could not persist "${key}" to localStorage; changes stay in this session only.`);
    }
  }, [key, value, loaded]);

  return [value, setValue] as const;
}
