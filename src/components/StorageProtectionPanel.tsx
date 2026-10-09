"use client";

import { useEffect, useState } from "react";
import {
  describePersistence,
  formatBytes,
  persistenceStatus,
  requestPersistence,
  type PersistenceStatus,
} from "@/lib/storagePersistence";

// StorageProtectionPanel — states whether the journal is protected from
// browser eviction, and offers the request if it is not.
//
// docs/backup-design.md names eviction as the top risk to this product's core
// value: "months of evidence that cannot be regenerated". The app never asked
// the browser to keep it, so this both asks (in the app shell) and reports the
// true outcome here. It never claims protection that was not granted — a
// private journal being told it is safe when it is not is worse than silence.

export default function StorageProtectionPanel() {
  const [status, setStatus] = useState<PersistenceStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      void persistenceStatus().then((s) => { if (alive) setStatus(s); });
    }, 0);
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);

  if (!status) return null;

  const protectedAlready = status.state === "persistent";

  return (
    <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="storage-protection-title" data-testid="storage-protection">
      <h2 id="storage-protection-title" className="text-sm font-semibold">Storage protection</h2>
      <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">
        Your reflections live in this browser, and browsers are allowed to clear site data
        when they need space. Reflect asks for persistent storage so that cannot happen
        silently.
      </p>

      <p
        role="status"
        className={`mt-3 rounded-lg border px-3 py-2 text-xs leading-relaxed ${
          protectedAlready
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700"
            : "border-amber-500/30 bg-amber-500/10 text-amber-700"
        }`}
      >
        {describePersistence(status)}
      </p>

      {status.usageBytes != null && (
        <p className="mt-2 text-[11px] text-muted">
          Using {formatBytes(status.usageBytes)}
          {status.quotaBytes != null ? ` of about ${formatBytes(status.quotaBytes)} available` : ""}.
        </p>
      )}

      {!protectedAlready && status.state !== "unsupported" && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void requestPersistence()
              .then(setStatus)
              .finally(() => setBusy(false));
          }}
          className="mt-3 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover disabled:opacity-50"
        >
          {busy ? "Asking…" : "Ask this browser to keep my journal"}
        </button>
      )}

      <p className="mt-3 text-[11px] leading-relaxed text-muted/80">
        Some browsers decide this on their own and may decline. If protection is not granted,
        the export buttons below are the reliable way to keep your record — Reflect cannot
        promise your browser will not clear it.
      </p>
    </section>
  );
}
