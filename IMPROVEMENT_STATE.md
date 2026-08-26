# Improvement state — 2026-08-26 hardening pass

Goal: close the highest-leverage defects from the 2026-08-26 deep audit
without disturbing working trust/privacy contracts.

## Baseline evidence

- CI runs #39/#40 on main completed in ~4-5s with zero recorded steps
  (successful run #35 took 3m22s): environment-level startup failure, not a
  test regression. Logs unavailable (BlobNotFound). Rerun of #40 (attempt 2)
  reproduced the same signature with runner_id=0 and zero steps — GitHub is
  refusing to start jobs: Actions minutes/billing on this private repo.
- `e2e/persistence.spec.ts` fully skipped; 2 of 4 tests in
  `e2e/reflect.spec.ts` are `test.fixme`; the active export/delete test
  asserted on localStorage although IndexedDB is canonical (false green).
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
- No service worker existed despite local-first product claims.

## Shipped (this branch)

1. rateLimit.ts + rateLimit.test.ts — both forwarding headers now require
   TRUST_PROXY=1; unproxied callers share the "unknown" bucket. Regression
   test covers spoofed x-real-ip rotation. Existing contract ("unknown"
   fallback) preserved so current tests stay green.
2. Failure taxonomy end-to-end — rate_limit added to FailureClass;
   rateLimitFailures counter on ModelStats; explicit FAILURE_COUNTER map
   replaces string concatenation ("rate_limit"+"Failures" could never match a
   property); Upstash switch persists it; provider-metrics exposes it;
   aiProviders classifies 429/402 identically for both stores. Regression
   pair pins 429→rateLimitFailures / 500→httpFailures through callChatStep.
3. durableStorage.ts — latency ZSET pruned to 7 days and capped at newest 20
   samples by score rank, mirroring MAX_LATENCY_SAMPLES=20 in-process.
4. Overdue-predictions digest (new user-facing feature) —
   OverduePredictions.tsx selector+card surfaces unresolved forecasts whose
   window passed (top five, most-overdue first) with one-tap Happened /
   Partly / Didn't-happen wired through page's handleResolvePrediction so
   study events fire identically; HomeView integrates between follow-ups and
   This-week using its mount-safe clock snapshot.
5. Component-test foundation without new dependencies — vitest esbuild jsx:
   automatic unlocks .tsx smoke tests under node via react-dom/server;
   OverduePredictions + ServiceWorkerRegistrar covered (selector skip-paths,
   ordering/cap, SSR visibility contracts).
6. Offline app shell — public/sw.js (network-first navigations with cached-
   shell fallback; cache-first immutable _next/static + logo.svg; SWR other
   same-origin GETs; /api/ excluded by construction); production-only delayed
   registrar mounted at root layout; /sw.js no-store + Service-Worker-Allowed
   headers restored now that the file exists.
7. reflect.spec export/delete rewritten against canonical IndexedDB — seeds
   the full v1 schema (all five stores, matching db.ts), asserts zero rows
   after Delete all data, keeps legacy-key check as secondary guard.
8. privacy.ts + threat-model.md — hint cap corrected to 5; threat-model row
   documents the header-spoofing defense as addressed.

## Deliberately rejected / deferred

- Re-enabling persistence.spec / fixme specs without local Playwright
  iteration still risks red selectors; export/delete rewrite is statically
  schema-matched but equally awaits a real run.
- gemini.ts predictedOutcome backfill kept as-is: deliberate normalization;
  vaguePredictionReason neutralizes placeholders in scoring.
- SummaryView (44KB) / TrustPanel (22KB) decomposition queued; the JSX smoke
  path opened this pass makes incremental extraction safe.

## Unproven here

- Unit/e2e suites not executed this session (no local checkout; sandbox has
  no registry access). Verification gate: CI on this branch once Actions
  minutes are restored, plus local `npm run verify` before merge. Residual
  risk concentrates in browser-only behavior (SW lifecycle, IDB e2e).

## Next highest-leverage steps

1. Restore Actions minutes (spend limit / public repo), then read CI results
   for this branch and fix whatever real signal appears.
2. Local Playwright pass: re-enable persistence spec with fake-indexeddb
   seeding harness; verify offline mode (go offline after first visit).
3. Decompose SummaryView/TrustPanel into tested units.
4. Run human-eval campaign tranche 1 so trust claims gain data.
