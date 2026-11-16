# Reflect — privacy threat model

Scope: the Reflect app (`apps/emotion-tracker`). Everything here describes the
system as built and tested in `src/lib/privacy.ts`, `crypto.ts`, `pulse.ts`,
`adversarial.ts` and the API route — not aspirations.

## Assets

1. **Reflection content** — events, observations, assumptions, messages. The
   most sensitive data in the system.
2. **Derived interpretations** — patterns, biases, calibration. Sensitive by
   inference even when individually small.
3. **API key** (BYOK) — stored locally; grants paid model access.
4. **Study/event logs** — opt-in only; timestamps and counts, never text.

## Actors

| Actor | Access | Mitigations |
|---|---|---|
| User | Full local access to their own data | Vault encryption; explicit destructive-action confirms; export/delete verification |
| Other users of same device / browser profile | Anything in localStorage without OS-level protection | Optional encrypted vault + "encrypt & clear"; no accounts, nothing server-side |
| Reflect server | Receives only what one request carries | Stateless route: no logging of bodies, generic errors, rate limits; BYOK or operator key |
| AI provider | The current conversation + ≤8 label-only entry hints per request | Data minimisation by construction (`memory.ts` caps; hints carry id/emotion/trigger labels, never verbatim); local-only mode sends nothing |
| Network observer | Traffic in transit | HTTPS everywhere; API key sent per-request over TLS, never persisted server-side |
| Pulse aggregator (opt-in) | CustomEvent snapshot dispatched on the page only when user opted in | Counts-only summary (`pulseSafeSummary`); verbatim-leak tests guard the contract |

## Trust boundaries

- **Import** — untrusted file → `parseImport` sanitises every row (shape,
  sizes, dedupe, cap). Malformed input degrades to warnings, never corruption.
- **Provider output** — untrusted model response → validation layers reject
  unhedged/unsupported/malformed output before it reaches storage.
- **Storage** — quota/blocked-storage guarded writes; corrupt JSON rejected at
  read time.
- **Offline shell** — the service worker (`public/sw.js`) runs on the app's own
  origin with access to a Cache Storage that outlives a session. It caches the
  application (the document and the hashed JS/CSS that renders it) and nothing
  else. See "The offline shell" below.

## The offline shell

Reflect is installable and opens without a network, which means a copy of the
app lives in the browser's Cache Storage rather than only in a temp directory.
That is a new persistent store on the origin, so it is worth being precise
about what is in it.

**What it holds:** the app's own HTML, JavaScript and CSS, plus a handful of
static files (the logo, the manifest, the icons). None of this is the user's
content — the journal lives in IndexedDB, which the worker never opens.

**What it must never hold:** anything the user wrote. Guided AI sends a
reflection to `/api/reflect`; the worker does not intercept that route at
all, in either direction, and does not cache any response. This is not a
convention but an enforced invariant: `src/lib/offlineShell.test.ts` runs
`public/sw.js` in a sandbox against a fake Cache Storage and a fake network,
and asserts that an API request is never claimed by the worker. An
e2e test makes the same assertion against a real browser's Cache Storage.

**Why the document is fetched network-first:** a service worker that serves a
stale document can run yesterday's code against today's database. Reflect
caches the document only as a fallback for when the network has failed, and
serves build assets from cache only because their URLs contain a content
hash — a cached copy is always the right copy for that URL.

**Residual risk:** any code able to write to this origin's Cache Storage
could substitute app code for a later offline load. That is the same
origin-trust boundary the rest of the app already has (the threat model's
"other users of the same browser profile" and XSS rows), not a new one —
but it is now a *persistent* one, and `public/sw.js` is served with
`Cache-Control: no-store` so that a legitimate update is picked up
immediately rather than lingering in the cache.

## Attack scenarios & status

| Scenario | Status |
|---|---|
| Prompt injection via reflection text | Detected (`adversarial.ts`); pure injection blocked at the route (≥0.9 confidence) |
| Sensitive data pasted into a journal (emails/cards/credentials) | Detected locally (`detectSensitiveData`) so the user can redact before sending |
| Verbatim content leaking through aggregates (Pulse/hints) | Blocked and tested (`containsVerbatimEntryText`, `pulseSafeSummary`) |
| Reflection content leaking to classifier.dev via error classification | Impossible by construction: there is no remote classification path; provider-error classification is fully local and deterministic, so no reflection/journal content or provider error text ever leaves the device via classification — tested (`errorClassifier.test.ts`) |
| Reflection content entering the offline cache | Impossible by construction: the worker does not intercept `/api/` at all, and the journal is in IndexedDB, which the worker never opens — enforced by running the worker in a sandbox (`offlineShell.test.ts`) and by inspecting a real browser's Cache Storage (e2e) |
| Silent data loss on delete/export | Verified post-action (`verifyExport`, `verifyDeletion`) |
| Stale data lingering indefinitely | Opt-in retention windows with explicit confirmed purge (`retention.ts`) |
| Weak passphrase reuse | Strength meter; PBKDF2-SHA-256 310k iterations for new vaults (120k stays readable for legacy v1 backups), per-vault random salt; `verifyPassphrase` before restore |

## Accepted limitations

- localStorage is readable by any code running in the page origin (XSS risk is
  mitigated by React escaping and zero `dangerouslySetInnerHTML`, but not
  eliminable). The vault exists precisely for this reason.
- The server fallback key means anonymous use bills the operator; abuse is
  bounded by rate limits keyed behind `TRUST_PROXY`. Without a trusted proxy
  in front, no request header is trusted to identify the caller, so every
  caller shares one bucket — `x-forwarded-for` and `x-real-ip` are both
  client-controlled, and honouring either unconditionally let a caller mint
  a fresh quota on every request, which would have defeated the limit on the
  paid route entirely.
- Lexical privacy audits can miss paraphrased leaks; they are a tripwire, not
  proof.
