export const LOCAL_ONLY_KEY = "reflectLocalOnly";

export function parseLocalOnlyStored(raw: string | null): boolean {
  return raw === "1" || raw === "true";
}

export function isLocalOnlyEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return parseLocalOnlyStored(window.localStorage.getItem(LOCAL_ONLY_KEY));
  } catch {
    return false;
  }
}
