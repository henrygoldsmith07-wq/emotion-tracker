"use client";

/**
 * Optional, end-to-end encrypted sync for a signed-in Google account.
 *
 * The contract this module exists to keep: **reflection content is encrypted
 * on this device before it leaves it, and the server never receives a key.**
 * Sync uploads the same AES-GCM blob the local vault already uses, sealed with
 * the user's passphrase. The server can store it, serve it back and delete it;
 * it cannot read it.
 *
 * Conflict handling is last-writer-wins on `updatedAt`, decided here rather
 * than on the server — which could not compare two blobs it cannot open. The
 * UI surfaces both timestamps and asks before overwriting a newer remote copy,
 * because silently discarding a reflection history is not an acceptable
 * default.
 */
import { decryptJson, encryptJson, type EncryptedBlob } from "./crypto";

export type SyncStatus =
  | { status: "signed-out" }
  | { status: "unavailable"; message: string }
  | { status: "ok"; updatedAt: string }
  | { status: "empty" }
  | { status: "conflict"; remoteUpdatedAt: string }
  | { status: "error"; message: string };

/** Everything sync carries. Versioned so a newer client can migrate an old blob. */
export interface SyncSnapshot {
  version: 1;
  entries: unknown[];
  corrections: unknown[];
  reviewRecords: unknown[];
  studyEvents: unknown[];
}

export interface SignedInUser {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
}

/**
 * Auth.js publishes the session at /api/auth/session and answers `{}` when
 * signed out — an empty user is the signed-out state, not a failure.
 */
export async function currentUser(): Promise<SignedInUser | null> {
  try {
    const response = await fetch("/api/auth/session", { headers: { accept: "application/json" } });
    if (!response.ok) return null;
    const session = (await response.json()) as {
      user?: { id?: string; email?: string; name?: string | null; image?: string | null };
    };
    if (!session?.user?.id || !session.user.email) return null;
    return {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      image: session.user.image,
    };
  } catch {
    return null;
  }
}

/** True when this deployment has Google sign-in configured at all. */
export async function signInAvailable(): Promise<boolean> {
  try {
    const response = await fetch("/api/auth/providers", { headers: { accept: "application/json" } });
    if (!response.ok) return false;
    const providers = (await response.json()) as Record<string, unknown> | null;
    return Boolean(providers && providers.google);
  } catch {
    return false;
  }
}

/** Reads the remote snapshot's metadata without needing the passphrase. */
export async function remoteUpdatedAt(): Promise<string | null> {
  const response = await fetch("/api/sync", { headers: { accept: "application/json" } });
  if (!response.ok) return null;
  const body = (await response.json()) as { state?: { updated_at?: string } | null };
  return body.state?.updated_at ?? null;
}

/**
 * Seals `snapshot` with `passphrase` and stores it for this account.
 *
 * `expectedRemoteUpdatedAt` is the timestamp the caller believes is currently
 * on the server. When the server has moved on since, the push is refused as a
 * conflict rather than clobbering a copy this device has never seen. Pass
 * `null` to mean "there should be nothing there yet", or `force` to overwrite
 * deliberately after the user has been asked.
 */
export async function push(
  passphrase: string,
  snapshot: SyncSnapshot,
  expectedRemoteUpdatedAt: string | null,
  force = false,
): Promise<SyncStatus> {
  if (!passphrase) return { status: "error", message: "Set a vault passphrase first." };
  try {
    if (!force) {
      const actual = await remoteUpdatedAt();
      if (actual !== expectedRemoteUpdatedAt) {
        return { status: "conflict", remoteUpdatedAt: actual ?? "" };
      }
    }
    const payload = await encryptJson(passphrase, snapshot);
    const response = await fetch("/api/sync", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payload, version: snapshot.version }),
    });
    if (response.status === 401) return { status: "signed-out" };
    if (response.status === 503) {
      return { status: "unavailable", message: "Sync is not configured for this deployment." };
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      return { status: "error", message: body.error ?? `Sync failed (${response.status})` };
    }
    const body = (await response.json()) as { updated_at: string };
    return { status: "ok", updatedAt: body.updated_at };
  } catch (error) {
    return { status: "error", message: (error as Error).message };
  }
}

/**
 * Fetches and opens this account's snapshot. A wrong passphrase is reported as
 * such rather than as a sync failure — the difference matters to the user, and
 * only this device can tell them apart.
 */
export async function pull(
  passphrase: string,
): Promise<{ snapshot: SyncSnapshot; updatedAt: string } | SyncStatus> {
  if (!passphrase) return { status: "error", message: "Set a vault passphrase first." };
  try {
    const response = await fetch("/api/sync", { headers: { accept: "application/json" } });
    if (response.status === 401) return { status: "signed-out" };
    if (response.status === 503) {
      return { status: "unavailable", message: "Sync is not configured for this deployment." };
    }
    if (!response.ok) return { status: "error", message: `Sync failed (${response.status})` };

    const body = (await response.json()) as {
      state?: { payload: EncryptedBlob; updated_at: string } | null;
    };
    if (!body.state) return { status: "empty" };

    try {
      const snapshot = await decryptJson<SyncSnapshot>(passphrase, body.state.payload);
      return { snapshot, updatedAt: body.state.updated_at };
    } catch {
      return {
        status: "error",
        message: "Wrong passphrase for this account's synced data, or the copy is corrupt.",
      };
    }
  } catch (error) {
    return { status: "error", message: (error as Error).message };
  }
}

/** Removes this account's snapshot from the server. Local data is untouched. */
export async function deleteRemote(): Promise<SyncStatus> {
  try {
    const response = await fetch("/api/sync", { method: "DELETE" });
    if (response.status === 401) return { status: "signed-out" };
    if (!response.ok) return { status: "error", message: `Delete failed (${response.status})` };
    return { status: "empty" };
  } catch (error) {
    return { status: "error", message: (error as Error).message };
  }
}
