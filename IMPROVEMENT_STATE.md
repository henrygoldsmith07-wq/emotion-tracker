# Improvement state — 2026-08-26 hardening pass

Goal: close the highest-leverage defects from the 2026-08-26 deep audit
without disturbing working trust/privacy contracts.

## Baseline evidence

- CI runs #39/#40 on main completed in ~4-5s with zero recorded steps
  (successful run #35 took 3m22s): environment-level startup failure, not a
  test regression. Logs unavailable (BlobNotFound). Rerun of #40 dispatched
  2026-08-26 to re-diagnose.
- `e2e/persistence.spec.ts` fully skipped; 2 of 4 tests in
  `e2e/reflect.spec.ts` are `test.fixme`; the active export/delete test
  asserts on localStorage although IndexedDB is canonical.
- `rateLimit.getClientIp` trusted `x-real-ip` unconditionally while its own
  comment claimed spoof-proofing.
- Provider HTTP-failure classification diverged between stores:
  in-memory counted 429/402 under httpFailures; Upstash received class
  "rate_limit", which its switch never handled (silent drop).
- Durable latency ZSET grew one member per attempt, never trimmed; p50 read
  pulled the full range.
- Dead monorepo references: `vercel.json` ignoreCommand ->
  missing `scripts/vercel-ignore.mjs`; `next.config.ts` headers for absent
  `/sw.js`.
- Docs promised ≤8 entry hints; code caps at 5.

## Shipped (this branch)

1. rateLimit.ts + rateLimit.test.ts — both forwarding headers now require
   TRUST_PROXY=1; unproxied callers share the "unknown" bucket. Regression
   test covers spoofed x-real-ip rotation. Existing contract ("unknown"
   fallback) preserved so current tests stay green.
2. aiProviders.ts — single failureClass used for BOTH quality stores;
   rate-limit responses count as HTTP failures everywhere until modelRouter
   grows a dedicated bucket (documented interim alignment).
3. durableStorage.ts — latency ZSET pruned to 7 days and capped at newest 20
   samples by score rank, mirroring MAX_LATENCY_SAMPLES=20 in-process.
4. privacy.ts + threat-model.md — hint cap corrected to 5; new threat-model
   row documents the header-spoofing defense as addressed.
5. vercel.json / next.config.ts — dead monorepo/PWA references removed.
6. CI rerun dispatched for run #40 (diagnostic; outcome pending at write time).

## Deliberately rejected / deferred

- Richer failure taxonomy (`rate_limit` as a first-class ModelStats field)
  touches modelRouter.ts types, provider-metrics route output, and tests.
  Worth doing properly later; interim parity chosen to keep this slice small.
- Re-enabling skipped e2e suites without the ability to run Playwright locally
  risks landing red selectors on top of an already-red pipeline. The export/
  delete assertion rewrite (IndexedDB-aware) is queued behind local harness
  iteration.
- gemini.ts predictedOutcome backfill kept as-is: it is a deliberate product
  normalization and vaguePredictionReason already neutralizes placeholders in
  scoring.

## Unproven here

- Unit/e2e suites were not executed in this session (no local checkout +
  network-restricted sandbox); verification gate is CI on this branch plus a
  local `npm run verify` before merge.

## Next highest-leverage steps

1. Read rerun logs of #40; if billing/quota, fix Actions spend limit or move
   repo public; if real failures, triage.
2. Rebuild e2e harness against IndexedDB (fake-indexeddb seeding), re-enable
   persistence spec, rewrite export/delete assertions to inspect IDB.
3. Add rate_limit to FailureClass taxonomy end-to-end.
4. Run the human-eval campaign tranche 1 so trust claims gain data.
