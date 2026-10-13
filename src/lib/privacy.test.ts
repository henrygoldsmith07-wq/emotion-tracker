import { describe, it, expect } from "vitest";
import type { Entry } from "./types";
import { localOnlyAudit, whatLeavesDevice, containsVerbatimEntryText, verifyEncryptedBackup, verifyExport, vaultOverwriteDecision } from "./privacy";
import { buildVaultPayload, parseVaultPayload } from "./vaultPayload";

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "e1",
    createdAt: "2026-01-01T00:00:00.000Z",
    title: "Manager feedback",
    messages: [{ role: "user", content: "Manager said my handover was thin" }],
    status: "complete",
    summary: {
      trace: {
        event: "Manager gave critical feedback in standup", observations: ["they said needs more detail"],
        assumptions: ["they think I am incompetent"], namedEmotion: "shame", alternativeInterpretations: [],
        intendedOutcome: "o", intendedAction: "a", predictedOutcome: "p", followUpAt: null, followUpNote: null,
      },
      coreEmotion: "shame", underlyingTriggers: ["critical feedback"], possibleBiases: [],
      otherPerspective: "p", balancedAssessment: "b", cautionFlags: [], suggestedNextSteps: [], hedgedDisclaimer: null,
    },
    ...overrides,
  };
}

describe("localOnlyAudit", () => {
  it("inventories local processing and the single network call", () => {
    const audit = localOnlyAudit();
    expect(audit.localOnly.length).toBeGreaterThan(5);
    expect(audit.localOnly.some((s) => /encryption/i.test(s))).toBe(true);
    expect(audit.network.length).toBeGreaterThan(0);
    expect(audit.network[0].what).toMatch(/messages/i);
    // The correction-hint surface is declared, not silent — it is the first
    // time correction text leaves the device.
    expect(audit.network.some((n) => /Correction hints/i.test(n.what))).toBe(true);
  });
});

describe("whatLeavesDevice", () => {
  it("lists only the current reflection's messages by default", () => {
    const fields = whatLeavesDevice(entry());
    expect(fields.length).toBe(1);
    expect(fields[0]).toMatch(/messages/i);
  });
  it("with hints enabled, adds a non-verbatim hints line", () => {
    const fields = whatLeavesDevice(entry(), { includeEntryHints: true });
    expect(fields.length).toBe(2);
    expect(fields[1]).toMatch(/no event text, no assumptions/i);
  });
  it("declares correction hints when the guided path sends them", () => {
    const fields = whatLeavesDevice(entry(), { includeEntryHints: true, includeCorrectionHints: true });
    expect(fields.length).toBe(3);
    expect(fields[2]).toMatch(/stop making/i);
    // The safeguard is part of the disclosure, not a silent behaviour.
    expect(fields[2]).toMatch(/credentials or identifiers are dropped/i);
  });
  it("discloses browser API-key transit when BYOK is active", () => {
    const fields = whatLeavesDevice(entry(), { usingBrowserApiKey: true });
    expect(fields.some((field) => /API key/i.test(field))).toBe(true);
    expect(fields.some((field) => /server/i.test(field))).toBe(true);
  });
  it("local-only session (no messages) sends nothing", () => {
    const e = entry({ messages: [] });
    expect(whatLeavesDevice(e)).toEqual(["Nothing — local-only mode, no API call."]);
  });
});

describe("containsVerbatimEntryText", () => {
  it("detects verbatim assumption text in a payload", () => {
    const e = entry();
    const leak = containsVerbatimEntryText("User wrote: they think I am incompetent and then stopped", [e]);
    expect(leak).toBe("they think I am incompetent");
  });
  it("does not flag counts-only summaries", () => {
    const e = entry();
    expect(containsVerbatimEntryText("3 reflections · 1 reviewed · 1 unsupported", [e])).toBeNull();
  });
  it("does not flag short category labels like emotions", () => {
    const e = entry({ summary: { ...entry().summary!, coreEmotion: "shame" } });
    expect(containsVerbatimEntryText("core emotion: shame", [e])).toBeNull();
  });
});

describe("verifyEncryptedBackup", () => {
  const passphrase = "backup verification passphrase";

  it("verifies a round-trippable backup as complete", async () => {
    const { encryptJson } = await import("./crypto");
    const rows = [entry(), entry({ id: "e2", title: "Second" })];
    const blob = await encryptJson(passphrase, { kind: "reflect-vault", version: 2, entries: rows, corrections: [] });
    const check = await verifyEncryptedBackup(JSON.stringify(blob), passphrase, rows);
    expect(check.ok).toBe(true);
    expect(check.foundCount).toBe(2);
    expect(check.missingIds).toEqual([]);
  });

  it("flags a backup that decrypts but is missing entries", async () => {
    const { encryptJson } = await import("./crypto");
    const rows = [entry(), entry({ id: "e2", title: "Second" })];
    // Only one row was written into the blob even though two exist locally.
    const blob = await encryptJson(passphrase, { kind: "reflect-vault", version: 2, entries: [rows[0]], corrections: [] });
    const check = await verifyEncryptedBackup(JSON.stringify(blob), passphrase, rows);
    expect(check.ok).toBe(false);
    expect(check.missingIds).toEqual(["e2"]);
  });

  it("refuses a backup that cannot be decrypted with the given passphrase", async () => {
    const { encryptJson } = await import("./crypto");
    const rows = [entry()];
    const blob = await encryptJson("a completely different passphrase", { kind: "reflect-vault", version: 2, entries: rows, corrections: [] });
    const check = await verifyEncryptedBackup(JSON.stringify(blob), passphrase, rows);
    expect(check.ok).toBe(false);
    expect(check.error).toMatch(/decrypt/i);
  });

  it("refuses a truncated or non-vault file before decryption", async () => {
    const rows = [entry()];
    const truncated = await verifyEncryptedBackup('{"ct":"only-half-a', passphrase, rows);
    expect(truncated.ok).toBe(false);
    const notVault = await verifyEncryptedBackup(JSON.stringify({ hello: "world" }), passphrase, rows);
    expect(notVault.ok).toBe(false);
    expect(notVault.error).toMatch(/ciphertext|object/i);
  });
});

describe("verifyExport — vault payload shape", () => {
  it("verifies the current { kind, version, entries } export shape", () => {
    const rows = [entry(), entry({ id: "e2", title: "Second" })];
    const payload = JSON.stringify({ kind: "reflect-vault", version: 2, entries: rows, corrections: [] });
    const check = verifyExport(payload, rows);
    expect(check.ok).toBe(true);
    expect(check.foundCount).toBe(2);
  });

  it("still verifies the legacy bare-array shape older versions wrote", () => {
    const rows = [entry()];
    const check = verifyExport(JSON.stringify(rows), rows);
    expect(check.ok).toBe(true);
  });

  it("reports entries missing from a vault payload", () => {
    const rows = [entry(), entry({ id: "e2", title: "Second" })];
    const payload = JSON.stringify({ kind: "reflect-vault", version: 2, entries: [rows[0]], corrections: [] });
    const check = verifyExport(payload, rows);
    expect(check.ok).toBe(false);
    expect(check.missingIds).toEqual(["e2"]);
  });

  it("rejects an object that is neither shape", () => {
    const check = verifyExport(JSON.stringify({ oops: true }), [entry()]);
    expect(check.ok).toBe(false);
    expect(check.error).toMatch(/neither/i);
  });
});

describe("lossless plaintext round-trip", () => {
  it("corrections survive export → delete → import", () => {
    // The bug this guards: the plaintext export wrote Entry[] only, while
    // "Delete reflection data" also removes corrections — so export → delete →
    // import silently lost the user's correction history for good. The export
    // now carries both, and parseVaultPayload restores both.
    const rows = [entry()];
    const corrections = [
      { key: "assumption:they think i am incompetent", kind: "assumption" as const, rejectedAt: "2026-01-02T00:00:00.000Z", reason: "not evidenced" },
      { key: "pattern:emotion:shame", kind: "pattern" as const, rejectedAt: "2026-01-03T00:00:00.000Z" },
    ];
    const exported = buildVaultPayload(rows, corrections);
    // Round-trip through JSON exactly as the file does.
    const restored = parseVaultPayload(JSON.parse(JSON.stringify(exported)));
    expect(restored.ok).toBe(true);
    expect(restored.entries.map((e) => e.id)).toEqual(["e1"]);
    expect(restored.corrections.map((c) => c.key)).toEqual(corrections.map((c) => c.key));
    // And the export verifies as complete before the user deletes anything.
    expect(verifyExport(JSON.stringify(exported), rows).ok).toBe(true);
  });
});

describe("verifyExport — corrections are part of the backup promise", () => {
  const corrections = [
    { key: "assumption:they think i am incompetent", kind: "assumption" as const, rejectedAt: "2026-01-02T00:00:00.000Z" },
  ];

  it("fails when the payload dropped the corrections", () => {
    // The failure this guards: checking entries alone reports "all 1 reflection
    // included" for a file that silently lost the correction history — the one
    // thing a user cannot re-derive from their reflections.
    const rows = [entry()];
    const payload = JSON.stringify({ kind: "reflect-vault", version: 2, entries: rows, corrections: [] });
    const check = verifyExport(payload, rows, corrections);
    expect(check.ok).toBe(false);
    expect(check.missingCorrectionKeys).toEqual(["assumption:they think i am incompetent"]);
    // Entries were fine — only the corrections were lost.
    expect(check.missingIds).toEqual([]);
  });

  it("passes when both entries and corrections are present", () => {
    const rows = [entry()];
    const payload = JSON.stringify({ kind: "reflect-vault", version: 2, entries: rows, corrections });
    expect(verifyExport(payload, rows, corrections).ok).toBe(true);
  });

  it("holds a legacy bare-array export to the entry guarantee only", () => {
    // An entry-only file cannot carry corrections; failing every old export
    // would be worse than accepting the weaker guarantee it was written with.
    const rows = [entry()];
    const check = verifyExport(JSON.stringify(rows), rows, corrections);
    expect(check.ok).toBe(true);
    expect(check.missingCorrectionKeys).toEqual([]);
  });
});

describe("vaultOverwriteDecision — Save vault must never destroy a vault", () => {
  it("proceeds when no vault exists yet", () => {
    expect(vaultOverwriteDecision({ existingVault: false, entryCount: 0, correctionCount: 0 })).toEqual({ action: "proceed" });
  });

  it("REFUSES to overwrite an existing vault with an empty one", () => {
    // The data-loss path this guards: Encrypt & clear leaves the loaded data
    // empty by design; pressing the adjacent Save vault afterwards would
    // replace months of reflections with an empty vault, with no undo.
    const d = vaultOverwriteDecision({ existingVault: true, entryCount: 0, correctionCount: 0 });
    expect(d.action).toBe("refuse");
    if (d.action === "refuse") {
      expect(d.reason).toMatch(/empty/i);
      expect(d.reason).toMatch(/cannot be undone/i);
      // It must tell the user the way out, not just say no.
      expect(d.reason).toMatch(/Restore vault/i);
    }
  });

  it("still refuses when only empty entries remain but a vault is present", () => {
    // Corrections alone are not a reason to allow clobbering either — the guard
    // keys on there being nothing meaningful to save.
    expect(vaultOverwriteDecision({ existingVault: true, entryCount: 0, correctionCount: 0 }).action).toBe("refuse");
  });

  it("confirms a deliberate overwrite when real data is loaded", () => {
    const d = vaultOverwriteDecision({ existingVault: true, entryCount: 12, correctionCount: 3 });
    expect(d.action).toBe("confirm");
    if (d.action === "confirm") {
      expect(d.message).toMatch(/12 reflections and 3 corrections/);
      expect(d.message).toMatch(/lost/i);
    }
  });

  it("proceeds when a vault exists but nothing is loaded and nothing was ever saved", () => {
    // hasVault false and no stored key: a fresh device, no risk to guard.
    expect(vaultOverwriteDecision({ existingVault: false, entryCount: 0, correctionCount: 0 }).action).toBe("proceed");
  });
});
