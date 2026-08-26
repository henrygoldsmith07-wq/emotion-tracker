import { describe, expect, it } from "vitest";
import { clearDraft, formatDraftAge, loadDraft, parseDraft, saveDraft } from "./draft";

const MINUTE = 60_000;

function memoryStore(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    _map: map,
  };
}

describe("parseDraft", () => {
  it("rejects null, garbage JSON, non-objects, and blank situations", () => {
    expect(parseDraft(null)).toBeNull();
    expect(parseDraft("{not json")).toBeNull();
    expect(parseDraft("42")).toBeNull();
    expect(parseDraft(JSON.stringify({ situation: "   ", mode: "full" }))).toBeNull();
  });

  it("normalizes malformed fields without crashing", () => {
    const draft = parseDraft(JSON.stringify({ situation: "Something happened", mode: "chaos", savedAt: "nope" }));
    expect(draft).toEqual({
      situation: "Something happened",
      mode: "full",
      savedAt: new Date(0).toISOString(),
    });
  });

  it("accepts quick mode and valid timestamps", () => {
    const draft = parseDraft(JSON.stringify({ situation: "x", mode: "quick", savedAt: "2026-08-26T10:00:00Z" }));
    expect(draft?.mode).toBe("quick");
    expect(draft?.savedAt).toBe("2026-08-26T10:00:00Z");
  });
});

describe("load/save/clear round-trip", () => {
  it("persists and restores a draft", () => {
    const store = memoryStore();
    saveDraft({ situation: "Half-written thought", mode: "quick" }, store);
    expect(loadDraft(store)?.situation).toBe("Half-written thought");
    expect(loadDraft(store)?.mode).toBe("quick");
    clearDraft(store);
    expect(loadDraft(store)).toBeNull();
  });
});

describe("formatDraftAge", () => {
  const now = Date.UTC(2026, 7, 26, 12, 0, 0);
  it("formats the human buckets", () => {
    expect(formatDraftAge(new Date(now - 30_000).toISOString(), now)).toBe("just now");
    expect(formatDraftAge(new Date(now - 5 * MINUTE).toISOString(), now)).toBe("5m ago");
    expect(formatDraftAge(new Date(now - 3 * 60 * MINUTE).toISOString(), now)).toBe("3h ago");
    expect(formatDraftAge(new Date(now - 2 * 24 * 60 * MINUTE).toISOString(), now)).toBe("2d ago");
  });

  it("clamps future timestamps and survives invalid ones", () => {
    expect(formatDraftAge(new Date(now + 5 * MINUTE).toISOString(), now)).toBe("just now");
    expect(formatDraftAge("not-a-date", now)).toBe("");
  });
});
