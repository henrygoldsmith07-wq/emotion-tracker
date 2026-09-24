import { describe, it, expect } from "vitest";
import type { Entry } from "./types";
import { parseImport, sanitizeEntry, isEncryptedBlob, mergeImportedEntries, MAX_IMPORT_ENTRIES } from "./importExport";

function validEntry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "e1",
    createdAt: "2026-01-05T12:00:00.000Z",
    title: "Manager feedback",
    messages: [{ role: "user", content: "Manager said my handover was thin" }],
    status: "complete",
    summary: {
      trace: {
        event: "Manager gave feedback", observations: ["said needs more detail"],
        assumptions: ["they think I'm incompetent"], namedEmotion: "shame",
        alternativeInterpretations: [], intendedOutcome: "o", intendedAction: "a",
        predictedOutcome: "p", followUpAt: null, followUpNote: null,
      },
      coreEmotion: "shame", underlyingTriggers: ["critical feedback"], possibleBiases: [],
      otherPerspective: "p", balancedAssessment: "b", cautionFlags: [], suggestedNextSteps: [],
      hedgedDisclaimer: null,
    },
    ...overrides,
  };
}

describe("isEncryptedBlob", () => {
  it("recognises vault blobs", () => {
    expect(isEncryptedBlob({ v: 1, salt: "a", iv: "b", ct: "c" })).toBe(true);
    expect(isEncryptedBlob({ v: 2, kdf: "PBKDF2-SHA256", iterations: 310000, salt: "a", iv: "b", ct: "c" })).toBe(true);
    expect(isEncryptedBlob({ v: 2, ct: "c" })).toBe(false);
    expect(isEncryptedBlob({ v: 3, salt: "a", iv: "b", ct: "c" })).toBe(false);
    expect(isEncryptedBlob([{ v: 1, ct: "c" }])).toBe(false);
    expect(isEncryptedBlob(null)).toBe(false);
  });
});

describe("parseImport — valid payloads", () => {
  it("round-trips a plain export", () => {
    const list = [validEntry(), validEntry({ id: "e2", title: "Second" })];
    const out = parseImport(JSON.stringify(list));
    expect(out.ok).toBe(true);
    expect(out.error).toBeUndefined();
    expect(out.entries.length).toBe(2);
    expect(out.entries[0].id).toBe("e1");
    expect(out.entries[1].title).toBe("Second");
    expect(out.warnings).toEqual([]);
  });

  it("preserves longitudinal reviews", () => {
    const list = [validEntry({ longitudinalReview: { actualActionTaken: "asked", actualOutcome: "it went fine", assumptionVerdict: "supported", calibrationNote: "n", reviewedAt: "2026-01-20T00:00:00.000Z" } })];
    const out = parseImport(JSON.stringify(list));
    expect(out.entries[0].longitudinalReview?.assumptionVerdict).toBe("supported");
    expect(out.entries[0].longitudinalReview?.actualActionTaken).toBe("asked");
  });
});

describe("parseImport — hostile / malformed payloads", () => {
  it("rejects encrypted vault exports instead of importing them as plaintext", () => {
    const out = parseImport(JSON.stringify({ v: 1, salt: "s", iv: "i", ct: "ciphertext" }));
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/encrypted/i);
    expect(out.entries).toEqual([]);
  });

  it("rejects v2 encrypted backup exports as plaintext too", () => {
    const out = parseImport(JSON.stringify({
      v: 2,
      kdf: "PBKDF2-SHA256",
      iterations: 310000,
      salt: "s",
      iv: "i",
      ct: "ciphertext",
    }));
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/encrypted/i);
  });

  it("rejects non-JSON text", () => {
    const out = parseImport("not json at all {");
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/not valid json/i);
  });

  it("rejects non-array payloads", () => {
    expect(parseImport('{"entries":[]}').ok).toBe(false);
    expect(parseImport('"a string"').ok).toBe(false);
    expect(parseImport("42").ok).toBe(false);
  });

  it("skips hopeless rows and warns", () => {
    const out = parseImport(JSON.stringify([validEntry(), null, "text", 42, { id: "x" }]));
    expect(out.ok).toBe(true);
    expect(out.entries.length).toBe(2); // valid + {id:"x"}
    expect(out.warnings.some((w) => /skipped/i.test(w))).toBe(true);
  });

  it("dedupes by id — first wins", () => {
    const list = [validEntry({ title: "First" }), validEntry({ title: "Duplicate" })];
    const out = parseImport(JSON.stringify(list));
    expect(out.entries.length).toBe(1);
    expect(out.entries[0].title).toBe("First");
    expect(out.warnings.some((w) => /duplicate/i.test(w))).toBe(true);
  });

  it("caps at MAX_IMPORT_ENTRIES and warns", () => {
    const many = Array.from({ length: MAX_IMPORT_ENTRIES + 50 }, (_, i) => validEntry({ id: `e${i}` }));
    const out = parseImport(JSON.stringify(many));
    expect(out.entries.length).toBe(MAX_IMPORT_ENTRIES);
    expect(out.warnings.some((w) => /capped/i.test(w))).toBe(true);
  });
});

describe("import merge safety", () => {
  it("keeps current entries when an imported backup has the same id", () => {
    const current = [validEntry({ id: "same", title: "Current version" })];
    const incoming = [
      validEntry({ id: "same", title: "Older backup" }),
      validEntry({ id: "new", title: "New from backup" }),
    ];
    const merged = mergeImportedEntries(current, incoming);
    expect(merged.entries).toHaveLength(2);
    expect(merged.entries.find((entry) => entry.id === "same")?.title).toBe("Current version");
    expect(merged.entries.find((entry) => entry.id === "new")?.title).toBe("New from backup");
    expect(merged.added).toBe(1);
    expect(merged.keptExisting).toBe(1);
  });
});

describe("sanitizeEntry", () => {
  it("coerces missing fields to safe defaults", () => {
    const e = sanitizeEntry({ id: "x", createdAt: "2026-01-01T00:00:00.000Z", status: "in_progress" }, 0)!;
    expect(e.title).toBe("Imported reflection");
    expect(e.messages).toEqual([]);
    // in_progress with no messages is pointless — demoted to complete
    expect(e.status).toBe("complete");
    expect(e.summary).toBeNull();
  });

  it("filters malformed messages and caps their content", () => {
    const e = sanitizeEntry(
      {
        id: "m1", createdAt: "2026-01-01T00:00:00.000Z", status: "complete",
        messages: [
          { role: "user", content: "  " },
          { role: "assistant", content: "hi there" },
          { role: "user", content: "x".repeat(10000) },
          "not a message",
          null,
          { role: "system", content: "dropped role" },
        ],
      },
      0,
    )!;
    expect(e.messages.length).toBe(2); // "hi there" + truncated user msg
    expect(e.messages[0].role).toBe("assistant");
    expect(e.messages[1].content.length).toBeLessThanOrEqual(8000);
  });

  it("drops summaries without a structured trace", () => {
    const e = sanitizeEntry({ id: "s1", createdAt: "2026-01-01T00:00:00.000Z", status: "complete", summary: { coreEmotion: "shame" } }, 0)!;
    expect(e.summary).toBeNull();
  });

  it("keeps a valid summary intact", () => {
    const raw = validEntry();
    const e = sanitizeEntry(raw, 0)!;
    expect(e.summary?.coreEmotion).toBe("shame");
    expect(e.summary?.trace.event).toBe("Manager gave feedback");
  });

  it("assigns a generated id when missing and keeps first-seen order", () => {
    const a = sanitizeEntry({ createdAt: "2026-01-01T00:00:00.000Z" }, 0)!;
    const b = sanitizeEntry({ createdAt: "2026-01-02T00:00:00.000Z" }, 1)!;
    expect(a.id).toMatch(/^import-/);
    expect(b.id).toMatch(/^import-/);
    expect(a.id).not.toBe(b.id);
  });

  it("preserves provenance, engine and duration when safe", () => {
    const raw = validEntry({
      reflectionEngine: "ai",
      durationMs: 12345,
      generation: {
        engine: "ai",
        provider: "openrouter",
        model: "example/model",
        promptVersion: "v7",
        schemaVersion: 2,
        startedAt: "2026-01-05T12:00:00.000Z",
        completedAt: "2026-01-05T12:00:12.000Z",
        attempts: 1,
        latencyMs: 850,
      },
    });
    const e = sanitizeEntry(raw, 0)!;
    expect(e.reflectionEngine).toBe("ai");
    expect(e.durationMs).toBe(12345);
    expect(e.generation?.engine).toBe("ai");
    expect(e.generation?.provider).toBe("openrouter");
    expect(e.generation?.model).toBe("example/model");
  });

  it("lets generation provenance override a conflicting top-level engine", () => {
    const raw = validEntry({
      reflectionEngine: "local",
      generation: {
        engine: "ai",
        provider: "openrouter",
        model: "example/model",
        promptVersion: "v1",
        schemaVersion: 1,
        startedAt: "2026-01-05T12:00:00.000Z",
        completedAt: "2026-01-05T12:00:03.000Z",
        attempts: 1,
        latencyMs: 500,
      },
    });
    const e = sanitizeEntry(raw, 0)!;
    expect(e.reflectionEngine).toBe("ai");
    expect(e.generation?.engine).toBe("ai");
  });

  it("drops generation metadata with impossible timestamps", () => {
    const raw = validEntry({
      reflectionEngine: "ai",
      generation: {
        engine: "ai",
        provider: "openrouter",
        model: "example/model",
        promptVersion: "v1",
        schemaVersion: 1,
        startedAt: "2026-01-05T12:00:05.000Z",
        completedAt: "2026-01-05T12:00:03.000Z",
        attempts: 1,
        latencyMs: 500,
      },
    });
    const e = sanitizeEntry(raw, 0)!;
    expect(e.generation).toBeUndefined();
    expect(e.reflectionEngine).toBe("ai");
  });

  it("drops review timestamps that predate the reflection", () => {
    const e = sanitizeEntry({
      ...validEntry(),
      createdAt: "2026-01-10T00:00:00.000Z",
      longitudinalReview: {
        actualActionTaken: "Asked",
        actualOutcome: "It was fine",
        assumptionVerdict: "supported",
        calibrationNote: null,
        reviewedAt: "2026-01-05T00:00:00.000Z",
      },
    }, 0)!;
    expect(e.longitudinalReview?.assumptionVerdict).toBe("supported");
    expect(e.longitudinalReview?.reviewedAt).toBeNull();
  });

  it("does not fabricate a review timestamp from an empty review object", () => {
    const e = sanitizeEntry({ id: "r0", createdAt: "2026-01-01T00:00:00.000Z", longitudinalReview: {} }, 0)!;
    expect(e.longitudinalReview).toBeUndefined();
  });

  it("drops an imported prediction outcome resolved before maturity", () => {
    const e = sanitizeEntry({
      id: "pred-early",
      createdAt: "2026-01-01T00:00:00.000Z",
      prediction: {
        schemaVersion: 2,
        id: "p1",
        entryId: "pred-early",
        createdAt: "2026-01-01T00:00:00.000Z",
        statement: "They will reply",
        targetOutcome: "A reply arrives",
        windowEndsAt: "2026-01-10T00:00:00.000Z",
        confidence: 0.8,
        resolutionRule: null,
        direction: null,
        contextTag: null,
        outcome: "happened",
        resolvedAt: "2026-01-05T00:00:00.000Z",
        notes: null,
      },
    }, 0)!;
    expect(e.prediction?.outcome).toBeNull();
    expect(e.prediction?.resolvedAt).toBeNull();
  });

  it("drops non-prospective imported forecast windows", () => {
    const e = sanitizeEntry({
      id: "pred-backdated-window",
      createdAt: "2026-01-10T00:00:00.000Z",
      prediction: {
        schemaVersion: 2,
        id: "p-backdated",
        entryId: "pred-backdated-window",
        createdAt: "2026-01-10T00:00:00.000Z",
        statement: "A reply will arrive",
        targetOutcome: "A reply arrives",
        windowEndsAt: "2026-01-05T00:00:00.000Z",
        confidence: 0.8,
        resolutionRule: null,
        direction: null,
        contextTag: null,
        outcome: "happened",
        resolvedAt: "2026-01-11T00:00:00.000Z",
        notes: null,
      },
    }, 0)!;
    expect(e.prediction?.windowEndsAt).toBeNull();
    expect(e.prediction?.outcome).toBeNull();
    expect(e.prediction?.resolvedAt).toBeNull();
  });

  it("drops withdrawals that predate the forecast commitment", () => {
    const e = sanitizeEntry({
      id: "pred-early-withdraw",
      createdAt: "2026-01-10T00:00:00.000Z",
      predictionHistory: [{
        schemaVersion: 2,
        id: "old-early-withdraw",
        entryId: "pred-early-withdraw",
        createdAt: "2026-01-10T00:00:00.000Z",
        statement: "A reply will arrive",
        targetOutcome: "A reply arrives",
        windowEndsAt: "2026-01-20T00:00:00.000Z",
        confidence: 0.8,
        resolutionRule: null,
        direction: null,
        contextTag: null,
        outcome: null,
        resolvedAt: null,
        notes: null,
        withdrawnAt: "2026-01-09T00:00:00.000Z",
      }],
    }, 0)!;
    expect(e.predictionHistory?.[0].withdrawnAt).toBeNull();
  });

  it("drops a forged withdrawal that occurs after the forecast window", () => {
    const e = sanitizeEntry({
      id: "pred-withdraw",
      createdAt: "2026-01-01T00:00:00.000Z",
      predictionHistory: [{
        schemaVersion: 2,
        id: "old",
        entryId: "pred-withdraw",
        createdAt: "2026-01-01T00:00:00.000Z",
        statement: "They will reply",
        targetOutcome: "A reply arrives",
        windowEndsAt: "2026-01-10T00:00:00.000Z",
        confidence: 0.8,
        resolutionRule: null,
        direction: null,
        contextTag: null,
        outcome: null,
        resolvedAt: null,
        notes: null,
        withdrawnAt: "2026-01-11T00:00:00.000Z",
      }],
    }, 0)!;
    expect(e.predictionHistory?.[0].withdrawnAt).toBeNull();
  });

  it("normalises the verdict field", () => {
    const e = sanitizeEntry({ id: "v1", createdAt: "2026-01-01T00:00:00.000Z", longitudinalReview: { assumptionVerdict: "bogus", actualOutcome: "fine" } }, 0)!;
    expect(e.longitudinalReview?.assumptionVerdict).toBeNull();
    expect(e.longitudinalReview?.actualOutcome).toBe("fine");
  });
});
