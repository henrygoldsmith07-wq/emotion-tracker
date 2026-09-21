import { describe, expect, it } from "vitest";
import { encryptJson, decryptJson, type EncryptedBlob } from "./crypto";
import type { SyncSnapshot } from "./sync";

/**
 * The guarantee sync exists to keep is that the server receives ciphertext and
 * no key. These tests pin the two halves of that: what a sealed snapshot looks
 * like, and that the route's shape check would reject a plaintext one.
 */

/** Mirrors `isSealedPayload` in src/app/api/sync/route.ts. */
function isSealedPayload(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const blob = value as Record<string, unknown>;
  return (
    blob.v === 1 &&
    typeof blob.ct === "string" &&
    typeof blob.iv === "string" &&
    typeof blob.salt === "string"
  );
}

const snapshot: SyncSnapshot = {
  version: 1,
  entries: [{ id: "e1", title: "a private thing I wrote", messages: [] }],
  corrections: [],
  reviewRecords: [],
  studyEvents: [],
};

describe("encrypted sync payloads", () => {
  it("seals a snapshot into a blob that carries no readable content", async () => {
    const blob = await encryptJson("correct horse battery staple", snapshot);
    const wire = JSON.stringify(blob);
    // The whole point: the text of a reflection must not survive into what is
    // uploaded, in any encoding the server could stumble into reading.
    expect(wire).not.toContain("a private thing I wrote");
    expect(wire).not.toContain("entries");
    expect(isSealedPayload(blob)).toBe(true);
  });

  it("round-trips through the passphrase that sealed it", async () => {
    const blob = await encryptJson("correct horse battery staple", snapshot);
    const restored = await decryptJson<SyncSnapshot>("correct horse battery staple", blob);
    expect(restored).toEqual(snapshot);
  });

  it("cannot be opened with the wrong passphrase", async () => {
    const blob = await encryptJson("correct horse battery staple", snapshot);
    await expect(decryptJson("wrong passphrase", blob)).rejects.toThrow();
  });

  it("rejects a plaintext snapshot at the server boundary", () => {
    // A client bug that skipped encryption must not be able to put reflection
    // text in the database. This is the check that stops it.
    expect(isSealedPayload(snapshot)).toBe(false);
    expect(isSealedPayload({ ct: "x", iv: "y" })).toBe(false); // missing salt
    expect(isSealedPayload({ v: 2, ct: "x", iv: "y", salt: "z" })).toBe(false); // wrong version
    expect(isSealedPayload(null)).toBe(false);
    expect(isSealedPayload("not a blob")).toBe(false);
  });

  it("accepts exactly the shape lib/crypto produces", async () => {
    const blob: EncryptedBlob = await encryptJson("passphrase", { anything: true });
    expect(isSealedPayload(blob)).toBe(true);
  });
});
