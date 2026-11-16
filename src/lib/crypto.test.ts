import { describe, it, expect } from "vitest";
import { __encryptLegacyV1ForTest, decryptJson, encryptJson, passphraseStrength, rekeyVault, verifyPassphrase } from "./crypto";

// The vault's KDF is deliberately expensive — 310k PBKDF2-SHA256 iterations
// for new v2 vaults (120k stays frozen for legacy v1 restores) so a stolen
// vault cannot be opened quickly. Every case here costs roughly a second of CPU,
// and a few chain several derivations.
//
// Vitest's default per-test timeout is 5s, which the `rekeyVault` case (one
// encrypt + one rekey + one decrypt + two passphrase verifications = five
// derivations) exceeds on a loaded or slower machine. It then failed as a
// TIMEOUT rather than an assertion, and the worker it killed took the
// repository-wide copy scan down with it — a green suite turning red for
// reasons that have nothing to do with the code under test.
//
// The timeout below is a time BUDGET, not a relaxed assertion: every check in
// these tests still has to pass, and the KDF cost is unchanged. It simply stops
// a deliberate, bounded cost from being read as a hang.
const KDF_TEST_TIMEOUT = 30_000;

describe("crypto vault", () => {
  it("encrypts and decrypts JSON", async () => {
    const payload = [{ id: "1", text: "hello" }];
    const blob = await encryptJson("correct horse battery staple", payload);
    expect(blob.v).toBe(2);
    expect(blob.iterations).toBeGreaterThan(120_000);
    expect(blob.ct).toBeTruthy();
    const out = await decryptJson<typeof payload>("correct horse battery staple", blob);
    expect(out).toEqual(payload);
  }, KDF_TEST_TIMEOUT);

  it("wrong passphrase fails to decrypt", async () => {
    const blob = await encryptJson("correct horse battery staple", { x: 1 });
    await expect(decryptJson("wrong passphrase here!", blob)).rejects.toThrow();
  }, KDF_TEST_TIMEOUT);

  it("tampered ciphertext fails to decrypt", async () => {
    const blob = await encryptJson("correct horse battery staple", { secret: "hi" });
    const tampered = { ...blob, ct: blob.ct.slice(0, -2) + "AA" };
    await expect(decryptJson("correct horse battery staple", tampered as typeof blob)).rejects.toThrow();
  }, KDF_TEST_TIMEOUT);

  it("empty payload round-trips", async () => {
    const blob = await encryptJson("another good passphrase 123!", []);
    expect(await decryptJson("another good passphrase 123!", blob)).toEqual([]);
  }, KDF_TEST_TIMEOUT);

  it("rejects unsupported vault version", async () => {
    const blob = await encryptJson("correct horse battery staple", { x: 1 });
    await expect(decryptJson("correct horse battery staple", { ...blob, v: 3 } as unknown as typeof blob)).rejects.toThrow(/Unsupported/);
  }, KDF_TEST_TIMEOUT);

  it("still decrypts legacy v1 vaults after the KDF upgrade", async () => {
    const legacy = await __encryptLegacyV1ForTest("legacy passphrase", { old: true });
    expect(legacy.v).toBe(1);
    await expect(decryptJson("legacy passphrase", legacy)).resolves.toEqual({ old: true });
  }, KDF_TEST_TIMEOUT);

  it("rejects malicious v2 KDF work factors before expensive derivation", async () => {
    const blob = await encryptJson("correct horse battery staple", { x: 1 });
    await expect(
      decryptJson("correct horse battery staple", { ...blob, iterations: 50_000_000 }),
    ).rejects.toThrow(/KDF/);
  }, KDF_TEST_TIMEOUT);

  it("verifyPassphrase distinguishes right from wrong key", async () => {
    const blob = await encryptJson("correct horse battery staple", { x: 1 });
    expect(await verifyPassphrase("correct horse battery staple", blob)).toBe(true);
    expect(await verifyPassphrase("wrong passphrase!", blob)).toBe(false);
  }, KDF_TEST_TIMEOUT);

  it("rekeyVault changes the passphrase without losing data", async () => {
    const blob = await encryptJson("old passphrase", { entries: [{ id: "1" }] });
    const rekeyed = await rekeyVault("old passphrase", "new passphrase 42", blob);
    const out = await decryptJson<{ entries: { id: string }[] }>("new passphrase 42", rekeyed);
    expect(out.entries[0].id).toBe("1");
    // old passphrase no longer works on the rekeyed blob
    expect(await verifyPassphrase("old passphrase", rekeyed)).toBe(false);
  }, KDF_TEST_TIMEOUT);

  it("rekeyVault rejects a wrong old passphrase", async () => {
    const blob = await encryptJson("old passphrase", { x: 1 });
    await expect(rekeyVault("wrong old", "new", blob)).rejects.toThrow();
  }, KDF_TEST_TIMEOUT);

  it("corrupted base64 never silently restores", async () => {
    const blob = await encryptJson("correct horse battery staple", { secret: "hi" });
    const corrupted = { ...blob, salt: blob.salt.slice(0, -2) + "AA" };
    await expect(decryptJson("correct horse battery staple", corrupted as typeof blob)).rejects.toThrow();
  }, KDF_TEST_TIMEOUT);

  it("passphraseStrength grades", () => {
    expect(passphraseStrength("short").label).toBe("too short");
    expect(passphraseStrength("LongEnough1!").score).toBeGreaterThanOrEqual(2);
  }, KDF_TEST_TIMEOUT);
});
