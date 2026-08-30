"use client";

/**
 * Google account and optional end-to-end encrypted sync.
 *
 * The whole section is hidden unless the deployment has both Google
 * credentials and a database — Reflect without them is exactly what it always
 * was, and showing a dead sign-in button would be worse than showing nothing.
 *
 * Sync is opt-in per action, never automatic. Nothing is uploaded because you
 * signed in; something is uploaded when you press the button, and only after
 * being sealed with your vault passphrase on this device.
 */
import { useCallback, useEffect, useState } from "react";
import { signIn, signOut } from "next-auth/react";
import { getAll, replaceAll } from "@/lib/db";
import {
  currentUser,
  deleteRemote,
  pull,
  push,
  remoteUpdatedAt,
  signInAvailable,
  type SignedInUser,
  type SyncSnapshot,
} from "@/lib/sync";

/** Google's four-colour "G", inlined so the button needs no network image. */
function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z" />
      <path fill="#FBBC05" d="M3.97 10.72a5.41 5.41 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z" />
    </svg>
  );
}

async function readLocalSnapshot(): Promise<SyncSnapshot> {
  const [entries, corrections, reviewRecords, studyEvents] = await Promise.all([
    getAll<unknown>("entries"),
    getAll<unknown>("corrections"),
    getAll<unknown>("reviewRecords"),
    getAll<unknown>("studyEvents"),
  ]);
  return { version: 1, entries, corrections, reviewRecords, studyEvents };
}

async function writeLocalSnapshot(snapshot: SyncSnapshot): Promise<void> {
  await replaceAll("entries", snapshot.entries ?? []);
  await replaceAll("corrections", snapshot.corrections ?? []);
  await replaceAll("reviewRecords", snapshot.reviewRecords ?? []);
  await replaceAll("studyEvents", snapshot.studyEvents ?? []);
}

const button =
  "rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover disabled:opacity-40";

export default function AccountBar() {
  const [available, setAvailable] = useState(false);
  const [user, setUser] = useState<SignedInUser | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [knownRemote, setKnownRemote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const signedIn = await currentUser();
    setUser(signedIn);
    setKnownRemote(signedIn ? await remoteUpdatedAt() : null);
  }, []);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const enabled = await signInAvailable();
      if (!mounted) return;
      setAvailable(enabled);
      if (enabled) await refresh();
    })();
    return () => {
      mounted = false;
    };
  }, [refresh]);

  // Nothing to offer on a deployment without accounts configured.
  if (!available) return null;

  async function handlePush(force = false) {
    setBusy(true);
    setMessage(null);
    const result = await push(passphrase, await readLocalSnapshot(), knownRemote, force);
    setBusy(false);
    if (result.status === "ok") {
      setKnownRemote(result.updatedAt);
      setMessage("Uploaded. The server holds ciphertext it cannot read.");
      return;
    }
    if (result.status === "conflict") {
      // Never overwrite a copy this device has not seen without asking.
      const when = result.remoteUpdatedAt
        ? new Date(result.remoteUpdatedAt).toLocaleString()
        : "unknown";
      if (confirm(`Another device uploaded at ${when}. Overwrite it with this device's copy?`)) {
        await handlePush(true);
        return;
      }
      setMessage("Left the other device's copy alone. Restore first if you want it.");
      return;
    }
    setMessage("message" in result ? result.message : "Sync failed.");
  }

  async function handlePull() {
    setBusy(true);
    setMessage(null);
    const result = await pull(passphrase);
    setBusy(false);
    if ("snapshot" in result) {
      if (
        !confirm(
          "Replace this device's reflections with the synced copy? Export first if you have local work that has not been uploaded.",
        )
      ) {
        setMessage("Nothing changed.");
        return;
      }
      await writeLocalSnapshot(result.snapshot);
      setKnownRemote(result.updatedAt);
      setMessage("Restored. Reload to see the restored reflections.");
      return;
    }
    if (result.status === "empty") {
      setMessage("Nothing has been uploaded for this account yet.");
      return;
    }
    setMessage("message" in result ? result.message : "Sync failed.");
  }

  return (
    <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="account-title">
      <h2 id="account-title" className="text-sm font-semibold">Account &amp; sync</h2>
      <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">
        Optional. Signing in lets this account carry your reflections between devices.
        Everything is encrypted on this device with your vault passphrase before it is
        uploaded — <span className="font-medium text-foreground">the server stores ciphertext it cannot read</span>,
        and the passphrase is never sent. Lose the passphrase and the synced copy is unrecoverable.
      </p>

      {user ? (
        <>
          <p className="mt-3 text-xs text-muted">
            Signed in as <span className="font-medium text-foreground">{user.email}</span>
            {knownRemote ? ` · last upload ${new Date(knownRemote).toLocaleString()}` : " · nothing uploaded yet"}
          </p>

          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Vault passphrase</span>
              <input
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                autoComplete="current-password"
                placeholder="the passphrase that seals your data"
                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-accent focus:ring-1 focus:ring-accent/20"
              />
            </label>
            <button onClick={() => void handlePush()} disabled={busy || !passphrase} className={button}>
              Upload this device
            </button>
            <button onClick={() => void handlePull()} disabled={busy || !passphrase} className={button}>
              Restore from account
            </button>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              onClick={async () => {
                await signOut({ redirect: false });
                setUser(null);
                setKnownRemote(null);
                setPassphrase("");
                setMessage("Signed out. Your reflections stay on this device.");
              }}
              className={button}
            >
              Sign out
            </button>
            <button
              onClick={async () => {
                if (!confirm("Delete the synced copy from the server? This device keeps its data.")) return;
                await deleteRemote();
                setKnownRemote(null);
                setMessage("Removed the synced copy from the server.");
              }}
              className="rounded-lg border border-danger/30 bg-dangersoft px-3 py-1.5 text-xs font-medium text-danger hover:brightness-95"
            >
              Delete synced copy
            </button>
          </div>
        </>
      ) : (
        <button
          onClick={() => void signIn("google")}
          className="mt-3 flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover"
        >
          <GoogleMark />
          Continue with Google
        </button>
      )}

      {message ? <p className="mt-2 text-xs text-muted">{message}</p> : null}
    </section>
  );
}
