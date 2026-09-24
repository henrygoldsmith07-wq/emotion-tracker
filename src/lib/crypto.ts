// Local vault encryption using WebCrypto AES-GCM + PBKDF2.
// All crypto runs client-side — nothing leaves the browser. "Local-only mode"
// means the Reflect API is not called at all.
//
// Blob v2 stores its KDF work factor explicitly. v1 did not, so its historical
// 120k PBKDF2 setting is frozen forever for backward-compatible restores.

const LEGACY_PBKDF2_ITERS = 120_000;
const CURRENT_PBKDF2_ITERS = 310_000;
const MIN_ACCEPTED_PBKDF2_ITERS = 50_000;
const MAX_ACCEPTED_PBKDF2_ITERS = 1_000_000;
const SALT_LEN = 16;
const IV_LEN = 12;

function enc(s: string): Uint8Array { return new TextEncoder().encode(s); }
function dec(b: Uint8Array): string { return new TextDecoder().decode(b); }
function b64(b: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < b.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, Array.from(b.subarray(i, i + CHUNK)) as unknown as number[]);
  }
  return btoa(s);
}
function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc(passphrase) as unknown as BufferSource, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as unknown as BufferSource, iterations, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export interface EncryptedBlobV1 {
  v: 1;
  salt: string;
  iv: string;
  ct: string;
}

export interface EncryptedBlobV2 {
  v: 2;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string;
  iv: string;
  ct: string;
}

export type EncryptedBlob = EncryptedBlobV1 | EncryptedBlobV2;

function iterationsFor(blob: EncryptedBlob): number {
  if (blob.v === 1) return LEGACY_PBKDF2_ITERS;
  if (
    blob.kdf !== "PBKDF2-SHA256" ||
    !Number.isInteger(blob.iterations) ||
    blob.iterations < MIN_ACCEPTED_PBKDF2_ITERS ||
    blob.iterations > MAX_ACCEPTED_PBKDF2_ITERS
  ) {
    throw new Error("Unsupported or unsafe vault KDF parameters");
  }
  return blob.iterations;
}

function validateEncodedParts(blob: EncryptedBlob): void {
  if (!blob.salt || !blob.iv || !blob.ct) throw new Error("Incomplete encrypted vault");
  const salt = fromB64(blob.salt);
  const iv = fromB64(blob.iv);
  if (salt.byteLength !== SALT_LEN || iv.byteLength !== IV_LEN) {
    throw new Error("Invalid encrypted vault parameters");
  }
}

async function encryptWithIterations(
  passphrase: string,
  value: unknown,
  iterations: number,
): Promise<{ salt: string; iv: string; ct: string }> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
  const key = await deriveKey(passphrase, salt, iterations);
  const pt = enc(JSON.stringify(value));
  const ctBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as unknown as BufferSource }, key, pt as unknown as BufferSource);
  return { salt: b64(salt), iv: b64(iv), ct: b64(new Uint8Array(ctBuf)) };
}

/** New backups are self-describing v2 blobs, so future KDF upgrades cannot
 * strand files created by older Reflect versions. */
export async function encryptJson(passphrase: string, value: unknown): Promise<EncryptedBlobV2> {
  const encrypted = await encryptWithIterations(passphrase, value, CURRENT_PBKDF2_ITERS);
  return {
    v: 2,
    kdf: "PBKDF2-SHA256",
    iterations: CURRENT_PBKDF2_ITERS,
    ...encrypted,
  };
}

export async function decryptJson<T>(passphrase: string, blob: EncryptedBlob): Promise<T> {
  if (blob.v !== 1 && blob.v !== 2) throw new Error("Unsupported vault version");
  validateEncodedParts(blob);
  const salt = fromB64(blob.salt);
  const iv = fromB64(blob.iv);
  const ct = fromB64(blob.ct);
  const key = await deriveKey(passphrase, salt, iterationsFor(blob));
  const ptBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as unknown as BufferSource }, key, ct as unknown as BufferSource);
  return JSON.parse(dec(new Uint8Array(ptBuf))) as T;
}

export async function verifyPassphrase(passphrase: string, blob: EncryptedBlob): Promise<boolean> {
  try {
    await decryptJson(passphrase, blob);
    return true;
  } catch {
    return false;
  }
}

export async function rekeyVault(passphrase: string, newPassphrase: string, blob: EncryptedBlob): Promise<EncryptedBlobV2> {
  const value = await decryptJson(passphrase, blob);
  return encryptJson(newPassphrase, value);
}

export function passphraseStrength(p: string): { score: 0 | 1 | 2 | 3; label: string } {
  if (p.length < 8) return { score: 0, label: "too short" };
  let s = 0;
  if (p.length >= 12) s++;
  if (/[A-Z]/.test(p) && /[a-z]/.test(p)) s++;
  if (/[0-9]/.test(p) && /[^A-Za-z0-9]/.test(p)) s++;
  if (s <= 0) return { score: 1, label: "weak" };
  if (s === 1) return { score: 1, label: "weak" };
  if (s === 2) return { score: 2, label: "okay" };
  return { score: 3, label: "strong" };
}

// Test-only compatibility helper: proves that v1 files created with the
// historical work factor remain decryptable after v2 becomes the default.
export async function __encryptLegacyV1ForTest(passphrase: string, value: unknown): Promise<EncryptedBlobV1> {
  const encrypted = await encryptWithIterations(passphrase, value, LEGACY_PBKDF2_ITERS);
  return { v: 1, ...encrypted };
}
