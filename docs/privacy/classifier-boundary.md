# Privacy boundary: provider-error classification

Status: implemented and tested (`src/lib/errorClassifier.ts`,
`src/lib/errorClassifier.test.ts`). This document states what provider-error
classification does, what it never does, and how the guarantees are enforced.

## What provider-error classification is used for

**One thing only:** classifying *provider errors* — HTTP statuses, transport
failures, malformed replies — into a fixed, local taxonomy:

```
timeout | rate-limit | authentication | provider-http | invalid-json |
schema-failure | empty-response | network | safety-rejection | unknown
```

The classification feeds **metadata-only observability only**: the
model-quality store (`modelRouter.ts`), provider metrics
(`providerMetrics.ts`), and `GET /api/provider-metrics`. It never feeds
reflection reasoning, pattern detection, corrections, calibration, or any
user-visible interpretation.

## Hard guarantees (each enforced in code and proven by a test)

| Guarantee | Enforcement | Test |
|---|---|---|
| No reflection text or prompts are ever sent off-device | Classification is fully synchronous and local — there is no network path; the input type `ErrorSignal` has no content field | `is OFF by default` / e2e test asserts exactly one fetch (the provider) during a failing reflection step |
| No user content can reach any remote service via classification | No remote call exists; `classifyErrorSync` runs entirely on metadata | e2e test asserts classifier.dev was never contacted |
| Secrets are removed before error strings surface to the caller | `redactSecrets` strips provider key shapes (`nvapi-…`, `sk-…`), Bearer tokens, `password/key/secret=…` pairs, emails, card-like digit runs — applied to error strings shown in the UI | `secret redaction` suite |
| Core reflection has zero dependency on remote classification | `classifyErrorSync` is deterministic, synchronous, dependency-free, and answers every failure | deterministic + e2e tests; no network stub required |
| Honest answers degrade to `unknown` | Unmatched metadata is recorded as `unknown` with low confidence rather than guessed | `degrades to unknown with LOW confidence when nothing matches` |

## What is NOT replaced

Classification plays no role in:

- local semantic analysis or pattern clustering (`semantic.ts`, MiniLM
  embeddings via transformers.js — text never leaves the device);
- reflection reasoning or guided conversation (`gemini.ts`, `aiProviders.ts`
  prompts — those go to the user-chosen reflection provider only);
- recurring-pattern detection, correction persistence, confidence/calibration
  (`selfCalibration.ts`, `corrections.ts`, `confidence.ts`).

## Why there is no remote classifier path (removal note)

A previous design sent a structural *shape fingerprint* of provider error
strings to classifier.dev for refinement. That path was removed. The shape
fingerprint collapses every letter run to `w` and every digit run to `#`,
destroying all word and number identity; it preserves only token counts and
punctuation. classifier.dev, however, is a zero-shot *text* classifier — its
only useful signal is the actual text against the labels. A shape fingerprint
carries no semantic content to classify, so a learned model cannot outperform
the local regex taxonomy (which already keys off HTTP status codes and
error-class patterns). The only way a remote classifier could add real signal
over these rules is by receiving the actual error text — which would breach
this privacy boundary. Since the remote path with fingerprinting was useless
and sending real text was unacceptable, the remote path was removed rather than
retained as dead, privacy-risking functionality.

Classification therefore remains: deterministic, local, and metadata-only.

## Data flow

```
provider failure
  └─ noteFailure() in aiProviders.ts
       ├─ ErrorSignal (metadata only: provider, model, httpStatus,
       │                redacted error text, phase)
       └─ classifyErrorSync()  → deterministic label → quality store
                                 + /api/provider-metrics        (always, local)
```

## Configuration

Provider-error classification has no configuration: it is always local and
deterministic. There are no related environment variables.

## Accepted limitations

- The classifier key on tokens like `TimeoutError` / `AbortError` is
  heuristic; novel provider error phrasings fall through to `unknown` at low
  confidence rather than being mislabelled.
- `detectSensitiveData` (`adversarial.ts`) remains the user-facing tripwire
  for sensitive data pasted into a journal; this module's `redactSecrets` is a
  second, independent layer on the telemetry / error-surfacing path.
