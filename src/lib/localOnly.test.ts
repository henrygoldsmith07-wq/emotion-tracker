import { describe, expect, it } from "vitest";
import { parseLocalOnlyStored } from "./localOnly";

describe("parseLocalOnlyStored", () => {
  it("recognises legacy and JSON true values", () => {
    expect(parseLocalOnlyStored("1")).toBe(true);
    expect(parseLocalOnlyStored("true")).toBe(true);
  });

  it("keeps false, missing and malformed values off", () => {
    expect(parseLocalOnlyStored("0")).toBe(false);
    expect(parseLocalOnlyStored("false")).toBe(false);
    expect(parseLocalOnlyStored(null)).toBe(false);
    expect(parseLocalOnlyStored("yes")).toBe(false);
  });
});
