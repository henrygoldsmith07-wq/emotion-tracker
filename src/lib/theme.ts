// theme.ts — the appearance choice (System / Light / Dark).
//
// The choice is one tiny local setting. It is written as data-theme on <html>,
// which the token layer in globals.css reads; "system" follows the OS through
// prefers-color-scheme. Pure functions so they can be tested without a DOM.

export type ThemeChoice = "system" | "light" | "dark";

export const THEME_KEY = "reflectTheme";
export const DARK_QUERY = "(prefers-color-scheme: dark)";

export function parseThemeChoice(raw: string | null | undefined): ThemeChoice {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

export function resolveTheme(choice: ThemeChoice, systemPrefersDark: boolean): "light" | "dark" {
  if (choice === "system") return systemPrefersDark ? "dark" : "light";
  return choice;
}

/** Runs before first paint so a dark-theme reader never sees a white flash. */
export const THEME_BOOT_SCRIPT =
  '!function(){try{var c=localStorage.getItem("' + THEME_KEY + '");' +
  'var d=c==="dark"||(c!=="light"&&matchMedia("' + DARK_QUERY + '").matches);' +
  'document.documentElement.dataset.theme=d?"dark":"light"}catch(e){}}()';

export function readStoredThemeChoice(storage: Pick<Storage, "getItem"> | null | undefined): ThemeChoice {
  if (!storage) return "system";
  try {
    return parseThemeChoice(storage.getItem(THEME_KEY));
  } catch {
    return "system";
  }
}

export function storeThemeChoice(storage: Pick<Storage, "setItem"> | null | undefined, choice: ThemeChoice): void {
  if (!storage) return;
  try {
    storage.setItem(THEME_KEY, choice);
  } catch {
    // Storage blocked: the choice still applies to this session through the DOM.
  }
}

export function applyThemeToRoot(root: HTMLElement | null | undefined, theme: "light" | "dark"): void {
  if (!root?.dataset) return;
  root.dataset.theme = theme;
}
