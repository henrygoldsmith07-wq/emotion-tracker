// emotionOverrides.ts — the user's own corrections to Reflect's emotion taxonomy.
//
// The canonical layer in emotions.ts folds "worried" and "nervous" into one
// family so a single experience is not counted twice. That folding is a guess,
// and a guess is only allowed to stand if the user can overturn it. This module
// is that override table: a small map from the label the user wrote to the label
// they want it counted under.
//
// It lives in its own module rather than inside either consumer because the
// Settings screen writes it and the Patterns screen reads it; sharing the key
// and the normalisation through one place is what stops those two from drifting
// into two incompatible copies of the same setting.

import { emotionKey, sanitizeOverrides, type EmotionOverrides } from "./emotions";
import { useLocalStorage } from "./useLocalStorage";

/** Single source of truth for the storage key. */
export const EMOTION_OVERRIDES_KEY = "reflectEmotionOverrides";

export interface EmotionOverrideControls {
  /** Sanitised table, safe to hand straight to emotionStats. */
  overrides: EmotionOverrides;
  /** Count a label under `canonical`. Passing an empty label removes it. */
  setOverride: (raw: string, canonical: string) => void;
  removeOverride: (raw: string) => void;
}

/**
 * Read and edit the override table.
 *
 * Values are sanitised on read rather than on write so a hand-edited or
 * corrupted localStorage entry can never reach aggregation: a malformed value
 * silently disappears from the table instead of rendering as a broken label in
 * the user's own emotion history.
 */
export function useEmotionOverrides(): EmotionOverrideControls {
  const [stored, setStored] = useLocalStorage<EmotionOverrides>(EMOTION_OVERRIDES_KEY, {});
  const overrides = sanitizeOverrides(stored);

  function write(mutate: (current: EmotionOverrides) => EmotionOverrides): void {
    // Re-derive from the sanitised view so one bad entry cannot be laundered
    // into a valid-looking one by a later edit.
    setStored(sanitizeOverrides(mutate(sanitizeOverrides(stored))));
  }

  return {
    overrides,
    setOverride(raw, canonical) {
      const key = emotionKey(raw);
      if (!key) return;
      write((current) => {
        const next = { ...current };
        if (canonical.trim()) next[key] = canonical.trim().slice(0, 60);
        else delete next[key];
        return next;
      });
    },
    removeOverride(raw) {
      const key = emotionKey(raw);
      if (!key) return;
      write((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    },
  };
}
