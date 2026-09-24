import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { clearContentStores, clearStores, getAll, put, replaceAll, validateCollectionRows } from "./db";

describe("content-store deletion", () => {
  it("clears every reflection-content store but leaves settings alone", async () => {
    await put("entries", { id: "e1", createdAt: "2026-01-01", messages: [], summary: null, status: "complete", title: "x" });
    await put("corrections", { key: "c1", kind: "pattern", rejectedAt: "2026-01-01" });
    await put("reviewRecords", { id: "r1", interpretationId: "i1", labels: [] });
    await put("studyEvents", { id: "s1", type: "reflection_started", at: "2026-01-01" });
    await put("settings", { key: "theme", value: "dark" });

    await clearContentStores();

    expect(await getAll("entries")).toHaveLength(0);
    expect(await getAll("corrections")).toHaveLength(0);
    expect(await getAll("reviewRecords")).toHaveLength(0);
    expect(await getAll("studyEvents")).toHaveLength(0);
    expect(await getAll("settings")).toEqual([{ key: "theme", value: "dark" }]);
  });
  it("orders a privacy clear after already-queued collection replacements", async () => {
    const pending = replaceAll("entries", [
      { id: "old", createdAt: "2026-01-01", messages: [], summary: null, status: "complete", title: "old" },
    ]);
    const clearing = clearStores(["entries"]);
    await Promise.all([pending, clearing]);
    expect(await getAll("entries")).toEqual([]);
  });
});

describe("collection read validation", () => {
  it("reports malformed rows instead of silently filtering them away", () => {
    const rows: unknown[] = [
      { id: "ok" },
      { id: 42 },
      null,
    ];
    const result = validateCollectionRows(
      rows,
      (value): value is { id: string } =>
        typeof value === "object" &&
        value !== null &&
        typeof (value as { id?: unknown }).id === "string",
    );
    expect(result.valid).toEqual([{ id: "ok" }]);
    expect(result.invalidCount).toBe(2);
  });
});
