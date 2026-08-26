// draft.ts — crash-safe autosave for a reflection being written.
// The situation textarea holds the most vulnerable words in the product; a
// refresh or mis-tap must never destroy a half-written entry. Pure helpers,
// storage injected so node tests run without a browser.

export type ReflectionModeChoice = "quick" | "full";

export interface ReflectionDraft {
  situation: string;
  mode: ReflectionModeChoice;
  savedAt: string;
}

const KEY = "reflectDraft:v1";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function safeStorage(): StorageLike | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null; // blocked/private-mode storage — feature silently off
  }
}

/** Parse + validate a stored draft. Corrupt rows become null, never crashes. */
export function parseDraft(raw: string | null): ReflectionDraft | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const p = parsed as Record<string, unknown>;
  const situation = typeof p.situation === "string" ? p.situation : "";
  if (!situation.trim()) return null;
  const mode: ReflectionModeChoice = p.mode === "quick" ? "quick" : "full";
  const savedAt =
    typeof p.savedAt === "string" && !Number.isNaN(new Date(p.savedAt).getTime())
      ? p.savedAt
      : new Date(0).toISOString();
  return { situation, mode, savedAt };
}

export function loadDraft(store: StorageLike | null = safeStorage()): ReflectionDraft | null {
  try {
    return parseDraft(store?.getItem(KEY) ?? null);
  } catch {
    return null;
  }
}

export function saveDraft(
  draft: { situation: string; mode: ReflectionModeChoice },
  store: StorageLike | null = safeStorage(),
): void {
  try {
    store?.setItem(KEY, JSON.stringify({ ...draft, savedAt: new Date().toISOString() }));
  } catch {
    /* quota exceeded — losing an autosave beats breaking typing */
  }
}

export function clearDraft(store: StorageLike | null = safeStorage()): void {
  try {
    store?.removeItem(KEY);
  } catch {
    /* nothing to do */
  }
}

/** Human label for the restore banner. Future timestamps clamp to "just now". */
export function formatDraftAge(savedAt: string, nowMs: number): string {
  const t = new Date(savedAt).getTime();
  if (!Number.isFinite(t)) return "";
  const seconds = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
