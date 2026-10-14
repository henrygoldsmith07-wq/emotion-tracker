"use client";

import { localOnlyAudit, whatLeavesDevice } from "@/lib/privacy";
import type { Entry } from "@/lib/types";

// DataBoundaryPanel — states the privacy boundary as a list, not a promise.
//
// privacy.ts already declares the full inventory (what runs locally, what
// leaves the device and when, and the concrete per-send fields with their
// caps). It was tested, and it was never rendered — so the promise the app
// made in prose was never checked against the declaration the code actually
// held. This renders the declaration.
//
// On fullPrivacyAudit(): it is deliberately NOT shown here. It audits specific
// payloads — the export JSON, the server payload, the analytics payload, the
// provider payload — and the app does not hold those at render time. Rendering
// it live would check every surface against an empty object and return a
// confident all-pass that says nothing. A green tick that means nothing is
// worse than no tick, so this panel shows only the inventory, which is true by
// construction.

export default function DataBoundaryPanel({ localOnly, hasApiKey, hasCorrections, latestEntry }: {
  localOnly: boolean;
  hasApiKey: boolean;
  /** True when suppressing corrections exist — they ride along with every guided request. */
  hasCorrections: boolean;
  latestEntry?: Entry;
}) {
  const { localOnly: stays } = localOnlyAudit();
  // The per-send list is the precise one: it states the caps, which the global
  // inventory does not. Falls back to the canonical first line when there is no
  // reflection yet to describe.
  const perSend = latestEntry
    ? whatLeavesDevice(latestEntry, { includeEntryHints: true, includeCorrectionHints: hasCorrections, usingBrowserApiKey: hasApiKey })
    : ["Conversation messages for the current reflection only"];

  return (
    <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="boundary-title" data-testid="data-boundary">
      <h2 id="boundary-title" className="text-sm font-semibold">Where your data goes</h2>
      <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">
        This is the same list the app&apos;s privacy tests check, shown rather than asserted.
        {localOnly
          ? " Local-only mode is on, so the outbound column is currently inactive."
          : ""}
      </p>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-emerald-800">
            Runs on this device
          </h3>
          <ul className="mt-2 flex flex-col gap-1">
            {stays.map((item) => (
              <li key={item} className="flex gap-1.5 text-[11px] leading-relaxed text-foreground/80">
                <span aria-hidden="true" className="text-emerald-700">·</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className={`rounded-xl border p-3 ${localOnly ? "border-border bg-background opacity-60" : "border-amber-500/25 bg-amber-500/5"}`}>
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-amber-800">
            Sent when you message the AI
          </h3>
          {localOnly ? (
            <p className="mt-2 text-[11px] leading-relaxed text-muted">
              Nothing. Local-only mode is on — no request is made, so none of this can be sent.
            </p>
          ) : (
            <>
              <ul className="mt-2 flex flex-col gap-1">
                {perSend.map((item) => (
                  <li key={item} className="flex gap-1.5 text-[11px] leading-relaxed text-foreground/80">
                    <span aria-hidden="true" className="text-amber-700">·</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              {!hasApiKey && (
                <p className="mt-2 text-[11px] leading-relaxed text-muted">
                  No API key entered, so these calls are currently inactive.
                </p>
              )}
              <p className="mt-2 text-[11px] leading-relaxed text-muted/80">
                Nothing is sent until you type a message and send it yourself.
              </p>
            </>
          )}
        </div>
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-muted/80">
        Reflections are stored in this browser&apos;s IndexedDB. Pulse (counts only) and the
        outcome study are opt-in, store no reflection text, and upload nothing.
      </p>

      {/* The one credential on this device is NOT inside the vault. The vault
          encrypts reflections with AES-GCM; the API key, when the user asks for
          it to be remembered, is written to localStorage as plaintext because it
          has to be readable to be sent. The disclosure used to say nothing about
          this, which left a user reading about an encryption vault with no way to
          know their provider key was the one thing it does not cover. Saying so
          plainly is the honest version, and it pairs with the session-first
          default: memory-only until the user opts in. */}
      {hasApiKey && (
        <p className="mt-1 text-[11px] leading-relaxed text-muted/80" data-testid="api-key-storage-note">
          Your remembered AI key is stored in this browser&apos;s storage as plaintext so it can be
          sent with each request — it is <span className="font-medium text-foreground">not</span> covered
          by the reflection vault. Untick “Remember on this device” to keep it in memory for this
          tab only.
        </p>
      )}
    </section>
  );
}