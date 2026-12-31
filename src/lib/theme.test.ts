import { describe, expect, it } from "vitest";
import {
  applyThemeToRoot,
  parseThemeChoice,
  readStoredThemeChoice,
  resolveTheme,
  storeThemeChoice,
  THEME_BOOT_SCRIPT,
  THEME_KEY,
} from "./theme";

describe("theme choice", () => {
  it("reads a stored choice and falls back to system for anything else", () => {
    expect(parseThemeChoice("dark")).toBe("dark");
    expect(parseThemeChoice("light")).toBe("light");
    expect(parseThemeChoice("system")).toBe("system");
    expect(parseThemeChoice(null)).toBe("system");
    expect(parseThemeChoice("purple")).toBe("system");
  });

  it("follows the OS preference only when the choice is system", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("survives storage that throws", () => {
    const broken = {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
    };
    expect(readStoredThemeChoice(broken)).toBe("system");
    expect(() => storeThemeChoice(broken, "dark")).not.toThrow();
  });

  it("writes the choice under the key the boot script reads", () => {
    const writes: Record<string, string> = {};
    storeThemeChoice({ setItem: (k: string, v: string) => { writes[k] = v; } }, "dark");
    expect(writes[THEME_KEY]).toBe("dark");
    expect(THEME_BOOT_SCRIPT).toContain(THEME_KEY);
  });

  it("applies the resolved theme to the root element", () => {
    const root = { dataset: {} as Record<string, string> };
    applyThemeToRoot(root as unknown as HTMLElement, "dark");
    expect(root.dataset.theme).toBe("dark");
    applyThemeToRoot(root as unknown as HTMLElement, "light");
    expect(root.dataset.theme).toBe("light");
  });
});
