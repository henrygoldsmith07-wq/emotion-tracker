# Design: optional encrypted backup / sync (not implemented)

**Status: design only.** This pass deliberately does not implement cloud sync.
This document exists so the decision is revisited deliberately, with the
threat model and recovery story written down before code.

## Why consider it

Reflect's entire value is longitudinal: evidence accumulates over months of
Reflect → Predict → Check → Learn loops. Today the canonical store is IndexedDB
on one browser profile. A lost laptop, a cleared profile, or a browser that
decides to evict storage can destroy months of evidence that cannot be
regenerated — the user can re-download the app, but they cannot re-live their
Reality Checks. Exports mitigate this only for users who remember to run them.

So: yes, local-only storage is a real risk to the thing that makes Reflect
valuable. But backup must not quietly become a surveillance or lock-in surface.

## Requirements

1. **Strictly opt-in.** Nothing leaves the device until the user enables
   backup and sees a plain-language explanation of exactly what is stored.
2. **End-to-end encrypted before transmission.** The backup payload is
   encrypted on-device with a key derived from a user-held passphrase or a
   device-generated recovery key. The server stores opaque ciphertext.
3. **The server cannot read reflection contents** — no plaintext, no server-
   side search, no metadata beyond what sync mechanics require (blob size,
   timestamp, key identifier).
4. **Local-first stays fully usable.** Backup failure never blocks writing;
   the app works completely offline with backup enabled or disabled.
5. **Easy restore on another device** from passphrase/recovery key alone.
6. **Explicit recovery model.** Lose the key = lose the backup. This is stated
   at setup, not buried. We do not escrow keys.
7. **No hidden analytics dependence.** Backup transport is separate from
   Pulse (which is counts-only and separately opt-in) and from any telemetry.

## Sketch

- **Payload:** the same records `db.ts` already owns (entries, corrections,
  settings that are not secrets), serialized with `entrySchema` sanitization.
  The existing export format is the natural starting point.
- **Crypto:** reuse the existing export encryption (`src/lib/crypto.ts`):
  AES-GCM with a key derived via PBKDF2/scrypt from the passphrase. Versioned
  envelope so key-derivation parameters can evolve.
- **Transport:** a single append-only blob per key id. Simplest safe model: a
  monolithic encrypted snapshot written on change (debounced), read at restore.
  Incremental sync (per-entry blobs + tombstones) is possible later but is the
  main complexity risk; do not start there.
- **Server:** trivial object storage behind authenticated upload/download of
  opaque blobs. The server API sees: key id, ciphertext, size, timestamp.
  It never sees entry counts per se (single blob), text, or predictions.
- **Conflict:** last-writer-wins per snapshot with a manifest of blob
  generations; restore offers "this device's data", "backup", or a per-entry
  merge later. Start with restore-replaces-after-explicit-confirmation.

## What would make it worth building

- Study participants (docs/product-validation.md) report losing or fearing
  losing their data, or simply do not run manual exports.
- Enough users exist that "export regularly" is not a realistic ask.

## What would make it wrong to build

- If the only way to fund the server requires reading content or metadata
  beyond the sketch above.
- If key management UI cannot be made honest and simple (the passphrase screen
  is where most E2EE products fail their users).

## Non-goals

Multi-device live sync, shared journals, social anything, server-side
intelligence over reflections. Those are out of scope by product definition.
