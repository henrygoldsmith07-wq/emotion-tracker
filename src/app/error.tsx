"use client";

// error.tsx — the crash page for an unexpected render error in the app shell.
//
// Reflect's whole value is months of irreplaceable Reality Checks sitting in
// this browser. A crash is the single moment a user most needs to hear that
// the data is untouched — the default Next.js crash screen says "Application
// error", which reads as data loss even though it is not: render errors do
// not touch IndexedDB. So this boundary says so explicitly, offers a reload
// (which re-mounts the tree and re-reads storage), and keeps the failure
// visible rather than hiding it behind a spinner.
//
// It deliberately does NOT auto-reload or auto-reset: an unattended reload
// loop would look like the app is mocking the user, and `reset()` alone would
// keep the poisoned state in memory. Reload is the honest fix.

import { useEffect } from "react";

export default function ReflectErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // The digest lets an operator correlate a user's report with a server log
    // without the log carrying journal content. The error object itself stays
    // on-device.
    console.error("[reflect] render error:", error.digest ?? error.message);
  }, [error]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <div role="alert" className="max-w-lg rounded-2xl border border-danger/30 bg-card p-6">
        <h1 className="text-base font-semibold">Something went wrong while rendering</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Your journal is untouched. Everything you have written is stored in this browser
          (IndexedDB) and a render error does not delete anything.
        </p>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Reload to start again from your journal. If it keeps happening, note what you were
          doing when it crashed.
        </p>
        <p className="mt-4 text-[11px] leading-relaxed text-muted">
          Data lives in this browser only. Export from Settings → Backup if you want a copy
          outside the browser.
          {error.digest ? ` Reference: ${error.digest}` : ""}
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-onaccent"
          >
            Reload
          </button>
          <button
            type="button"
            // Recovery without a reload: remounts the crashed segment. Offered
            // second because a reload is the more thorough fix (it also
            // re-reads storage), but this keeps the user in place if the
            // crash was transient.
            onClick={reset}
            className="rounded-xl border border-border bg-card px-4 py-2 text-sm font-medium hover:bg-card-hover"
          >
            Try to recover in place
          </button>
        </div>
      </div>
    </main>
  );
}
