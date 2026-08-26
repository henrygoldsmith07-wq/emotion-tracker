// keyboardShortcuts.ts — single-responsibility guards for global shortcuts.
// Kept pure and DOM-loose so they test in plain node.

/** True when the event target is somewhere the user types — shortcuts that
 *  mutate app state must never fire mid-sentence. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  const tag = el.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return el.isContentEditable === true;
}

/** Plain "n" only: no modifiers. Cmd/Ctrl+N belongs to the browser (new
 *  window), Shift+N would surprise, and Alt combos vary by OS layout. */
export function isNewReflectionShortcut(event: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
}): boolean {
  return (
    !event.defaultPrevented &&
    event.key === "n" &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  );
}
