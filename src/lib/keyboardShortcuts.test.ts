import { describe, expect, it } from "vitest";
import { isTypingTarget, isNewReflectionShortcut } from "./keyboardShortcuts";

describe("isTypingTarget", () => {
  function fakeEl(tagName: string, extra: Partial<HTMLElement> = {}) {
    return { tagName, ...extra } as unknown as HTMLElement;
  }

  it("treats text-entry elements as typing", () => {
    expect(isTypingTarget(fakeEl("INPUT"))).toBe(true);
    expect(isTypingTarget(fakeEl("TEXTAREA"))).toBe(true);
    expect(isTypingTarget(fakeEl("SELECT"))).toBe(true);
    expect(isTypingTarget(fakeEl("DIV", { isContentEditable: true }))).toBe(true);
  });

  it("ignores case and non-typing targets", () => {
    expect(isTypingTarget(fakeEl("input"))).toBe(true);
    expect(isTypingTarget(fakeEl("BUTTON"))).toBe(false);
    expect(isTypingTarget(fakeEl("BODY"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(window)).toBe(false);
  });
});

describe("isNewReflectionShortcut", () => {
  const base = { key: "n" };
  it("matches bare n", () => {
    expect(isNewReflectionShortcut(base)).toBe(true);
  });
  it("never matches modified keys or uppercase N", () => {
    expect(isNewReflectionShortcut({ key: "N" })).toBe(false);
    expect(isNewReflectionShortcut({ ...base, metaKey: true })).toBe(false);
    expect(isNewReflectionShortcut({ ...base, ctrlKey: true })).toBe(false);
    expect(isNewReflectionShortcut({ ...base, altKey: true })).toBe(false);
  });
  it("respects preventDefault from earlier handlers", () => {
    expect(isNewReflectionShortcut({ ...base, defaultPrevented: true })).toBe(false);
  });
});
