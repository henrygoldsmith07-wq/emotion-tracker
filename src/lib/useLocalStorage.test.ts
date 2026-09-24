import { describe, expect, it } from "vitest";
import { parseStoredValue, storedValueMatchesInitialShape } from "./useLocalStorage";

describe("storedValueMatchesInitialShape", () => {
  it("accepts primitive settings of the same type", () => {
    expect(storedValueMatchesInitialShape("secret-key", "")).toBe(true);
    expect(storedValueMatchesInitialShape(true, false)).toBe(true);
    expect(storedValueMatchesInitialShape(90, 0)).toBe(true);
  });

  it("rejects corrupt JSON values of the wrong primitive type", () => {
    expect(storedValueMatchesInitialShape({ key: "secret" }, "")).toBe(false);
    expect(storedValueMatchesInitialShape("true", false)).toBe(false);
    expect(storedValueMatchesInitialShape("90", 0)).toBe(false);
  });

  it("distinguishes arrays, objects and null", () => {
    expect(storedValueMatchesInitialShape([], [])).toBe(true);
    expect(storedValueMatchesInitialShape({}, [])).toBe(false);
    expect(storedValueMatchesInitialShape({}, {})).toBe(true);
    expect(storedValueMatchesInitialShape([], {})).toBe(false);
    expect(storedValueMatchesInitialShape(null, null)).toBe(true);
    expect(storedValueMatchesInitialShape({}, null)).toBe(false);
  });
});


describe("parseStoredValue", () => {
  it("keeps legacy boolean flags compatible with JSON boolean settings", () => {
    expect(parseStoredValue("1", false)).toBe(true);
    expect(parseStoredValue("0", true)).toBe(false);
    expect(parseStoredValue("true", false)).toBe(true);
    expect(parseStoredValue("false", true)).toBe(false);
  });

  it("does not coerce unrelated primitive types", () => {
    expect(parseStoredValue("1", "")).toBeUndefined();
    expect(parseStoredValue('"1"', 0)).toBeUndefined();
  });
});
