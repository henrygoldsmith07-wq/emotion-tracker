# Privacy boundary: classifier.dev integration

Status: implemented and tested (`src/lib/errorClassifier.ts`,
`src/lib/errorClassifier.test.ts`). This document states what the integration
does, what it can never do, and how the guarantees are enforced.

## What classifier.dev is used for

**One thing only:** refining the classification of *provider errors* — HTTP
statuses, transport failures, malformed replies — into a fixed taxonomy:

```
timeout | rate-limit | authentication | provider-http | invalid-json |
schema-failure | empty-response | network | safety-rejection | unknown
```

The classification feeds metadata-only observability: the model-quality store
(`modelRouter.ts`), provider metrics (`providerMetrics.ts`), and
`GET /api/provider-metrics`. It never feeds reflection reasoning, pattern
detection, corrections, calibration, or any user-visible interpretation.

## Hard guarantees (each enforced in code and proven by a test)

| Guarantee | Enforcement | Test |
|---|---|---|
| No reflection text or prompts are ever sent to classifier.dev | The input type `ErrorSignal` has no content field; the outbound payload is allowlisted to `{schema, provider, model, httpStatus, phase, shape}`; unknown keys are stripped | `never sends reflection text even via a hostile extra field on the signal` |
| No user content can survive even if it lands in an error string | The error message is structurally fingerprinted (`shapeFingerprint`): every letter run becomes `w`, every digit run becomes `#` — words are destroyed before serialisation | `shape fingerprint — user content cannot survive` |
| Secrets are removed before anything leaves the process | `redactSecrets` strips provider key shapes (`nvapi-…`, `sk-…`), Bearer tokens, `password/key/secret=…` pairs, emails, card-like digit runs — applied to error strings surfaced to callers as well | `secret redaction` suite |
| The app's provider key is never the classifier credential | classifier.dev auth uses only `CLASSIFIER_API_KEY` (operator-level), never the BYOK key | payload tests assert the outbound body/headers |
| Core reflection has zero dependency on classifier.dev | `classifyErrorSync` is deterministic, synchronous, dependency-free, and answers every failure; the remote call is fire-and-forget, 3s-capped, and its failure is swallowed | `is OFF by default`, `falls back to the deterministic result when classifier.dev is unreachable` |
| classifier.dev is off by default | No remote call happens unless `CLASSIFIER_API_URL` is set | end-to-end test asserts exactly one fetch (the provider) during a failing reflection step |
| Low-confidence remote answers never override honesty | Remote labels outside the taxonomy or below `REMOTE_CONFIDENCE_FLOOR` (0.6) are discarded; unmatched input degrades to `unknown` at low confidence | `discards remote labels…`, `discards remote results below the confidence floor` |

## What is NOT replaced

classifier.dev plays no role in:

- local semantic analysis or pattern clustering (`semantic.ts`, MiniLM
  embeddings via transformers.js — text never leaves the device);
- reflection reasoning or guided conversation (`gemini.ts`, `aiProviders.ts`
  prompts — those go to the user-chosen reflection provider only);
- recurring-pattern detection, correction persistence, confidence/calibration
  (`selfCalibration.ts`, `corrections.ts`, `confidence.ts`).

Journal content reaches exactly one destination: the reflection provider the
user chose, per the existing boundary in `privacy.ts`. classifier.dev never
receives it — not verbatim, not redacted, not fingerprinted.

## Data flow

```
provider failure
  └─ noteFailure() in aiProviders.ts
       ├─ ErrorSignal (metadata only: provider, model, httpStatus,
       │                redacted error text, phase)
       ├─ classifyErrorSync()  → deterministic label → quality store
       │                         + /api/provider-metrics        (always, local)
       └─ refineRemotely()     → classifier.dev               (opt-in only)
            payload: { schema, provider, model, httpStatus, phase,
                       shape: fingerprint(redactSecrets(msg)) }
```

## Configuration

| Env var | Effect |
|---|---|
| `CLASSIFIER_API_URL` | Unset (default): classifier.dev is never contacted. Set: failure classification may be refined remotely. |
| `CLASSIFIER_API_KEY` | Optional bearer token for the classifier endpoint. Never the reflection provider key. |

## Accepted limitations

- The shape fingerprint keeps punctuation and token counts; it is designed so
  that *content* cannot survive, not to be reversible. No text is sent
  verbatim in any case.
- The deterministic classifier is intentionally conservative: anything it
  cannot attribute confidently is recorded as `unknown` rather than guessed.
- `detectSensitiveData` (`adversarial.ts`) remains the user-facing tripwire
  for sensitive data pasted into a journal; this module's redaction is a
  second, independent layer on the telemetry path.
