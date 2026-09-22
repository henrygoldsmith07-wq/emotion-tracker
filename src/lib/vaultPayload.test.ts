import { describe, expect, it } from "vitest";
import type { Correction } from "./corrections";
import type { Entry } from "./types";
import { buildVaultPayload, mergeVaultData, parseVaultPayload, sanitizeCorrection } from "./vaultPayload";

function entry(id: string, title = id): Entry {
  return {
    id,
    createdAt: "2026-01-01T00:00:00.000Z",
    title,
    messages: [{ role: "user", content: "A situation" }],
    summary: null,
    status: "complete",
    reflectionEngine: "local",
  };
}

function correction(key: string): Correction {
  return {
    key,
    kind: "assumption",
    rejectedAt: "2026-01-02T00:00:00.000Z",
    timestamp: "2026-01-02T00:00:00.000Z",
    rejectedInterpretation: "they think I am incompetent",
    replacementUnderstanding: "I do not know what they think",
  };
}

describe("vault payload v2", () => {
  it("round-trips entries plus correction history", () => {
    const payload = buildVaultPayload([entry("e1")], [correction("c1")]);
    const parsed = parseVaultPayload(payload);
    expect(parsed.ok).toBe(true);
    expect(parsed.legacy).toBe(false);
    expect(parsed.entries.map((e) => e.id)).toEqual(["e1"]);
    expect(parsed.corrections.map((c) => c.key)).toEqual(["c1"]);
    expect(parsed.corrections[0].rejectedInterpretation).toBe("they think I am incompetent");
  });

  it("restores legacy entry-only vault contents", () => {
    const parsed = parseVaultPayload([entry("old")]);
    expect(parsed.ok).toBe(true);
    expect(parsed.legacy).toBe(true);
    expect(parsed.entries[0].id).toBe("old");
    expect(parsed.corrections).toEqual([]);
  });

  it("rejects malformed correction records instead of fabricating them", () => {
    expect(sanitizeCorrection({ key: "x", kind: "assumption", rejectedAt: "bad" })).toBeNull();
    expect(sanitizeCorrection({ key: "", kind: "assumption", rejectedAt: "2026-01-01" })).toBeNull();
  });

  it("keeps current records when a stale vault contains matching ids/keys", () => {
    const currentEntry = entry("same", "Current");
    const oldEntry = entry("same", "Old backup");
    const currentCorrection = correction("same-correction");
    const oldCorrection = { ...correction("same-correction"), replacementUnderstanding: "old" };
    const merged = mergeVaultData(
      [currentEntry],
      [currentCorrection],
      [oldEntry, entry("new")],
      [oldCorrection, correction("new-correction")],
    );
    expect(merged.entries.find((e) => e.id === "same")?.title).toBe("Current");
    expect(merged.entriesAdded).toBe(1);
    expect(merged.corrections.find((item) => item.key === "same-correction")?.replacementUnderstanding).toBe("I do not know what they think");
    expect(merged.correctionsAdded).toBe(1);
  });
});
