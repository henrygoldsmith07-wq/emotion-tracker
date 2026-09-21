# Reflect

**Evidence-aware structured reflection.** Reflect walks you through separating
what happened from the story your mind added, makes a falsifiable prediction,
and checks it against reality — **predict → test → learn**.

## ReflectJob

Write what happened, separate facts from guesses, pick one next action.
Five boxes only:

`event → assumptions → alternatives → action → follow-up`

(The richer internal trace — observations, emotion, outcome, predicted outcome,
falsification checks — is scaffolding for calibration. The UI presents the
five boxes; see `src/lib/reflectJob.ts` for the contract and mapping.)

- **AI off until 3 hand-written entries** — the first three reflections are
  offline and stay on-device; guided AI unlocks after that.
- **Never diagnose** — tentative readings only, hedged (`may involve…` +
  evidence for/against + confidence; below 0.45 the flag is omitted, never
  hedged). If the model hedges, the hedge is shown with its evidence.
- **Follow-up reminder is the only notification** — no marketing, social,
  streak or product nudges.
- **Pulse needs a second, explicit yes. No bulk connect** — checking the box
  is the first yes, a confirm dialog is the second; enabling emits one
  counts-only snapshot, never history or verbatim text.
- **First-run framing:** “this is a notebook, not a clinician.”

- **Multi-provider AI as an enhancement, never a dependency** — NVIDIA
  (`nvapi-…`) or OpenRouter (`sk-or-…`), plus a completely offline guided mode.
- **Trust measured, not claimed** — hedged-language contract, self-calibration,
  falsification checks, correction persistence, human-evaluation campaign.
- **Local-first** — IndexedDB is the canonical store; localStorage holds only
  tiny settings.

## How it works

1. Describe a situation and your first read on it (**Quick** = 1 focused
   question, **Full** = up to 5). Prefer no AI? Choose **offline guided mode**
   and answer the same pipeline yourself.
2. The assistant asks one careful question per step, advancing:
   `event → observations → assumptions → emotion → alternatives → outcome → action → predicted outcome`
3. It concludes with a structured trace: triggers, hedged reasoning-pattern
   flags (evidence for/against + confidence), the other side's perspective, an
   honest assessment, caution flags, and a follow-up checkpoint.
4. The **home screen leads with the loop**: due follow-ups resurface first
   ("What actually happened?"), followed by this week's verdict tally.

## Providers

Guided reflection picks the provider by key shape:

| Key | Provider | Models |
|---|---|---|
| `nvapi-…` | NVIDIA (`integrate.api.nvidia.com`) | Nemotron / Gemma catalogue |
| `sk-or-…` | OpenRouter | free-tier pool with rotation |

- Server keys via `.env.local` (`NVIDIA_API_KEY`, `OPENROUTER_API_KEY`);
  visitors can paste their own instead.
- Model chains live in `src/lib/aiProviders.ts` (`NVIDIA_MODEL` /
  `OPENROUTER_MODEL` pin one slug); selection is **quality-routed** — models
  are scored (grounding, calibration, structure, correction-compliance,
  latency, availability) and attempted best-first past a floor.
- **Observability:** attempts fold into a metadata-only quality store;
  `GET /api/provider-metrics` reports success rate, p50 latency and failure
  classes (timeout / rate-limit / authentication / provider-http /
  invalid-json / schema-failure / empty-response / network / safety-rejection
  / unknown) per model. Durable across serverless instances via Upstash when
  configured. Error classification is deterministic and local (metadata-only;
  provider-error text is secret-redacted before surfacing — see
  [`docs/privacy/classifier-boundary.md`](docs/privacy/classifier-boundary.md)).
- Rate limiting uses the same shared store (120 req/min free path).
- Every completed reflection records **generation provenance** (engine,
  provider, model, prompt version, attempts, latency) on the entry.

## Pattern engine

Recurring assumptions group through a **hybrid semantic pipeline, local by
default**: an in-browser learned embedding model (quantised MiniLM via
transformers.js — text never leaves the device; graceful hash fallback) feeds
cosine candidates, blended with lexical overlap, entity/context anchors and
temporal evidence, then clustered subject to polarity guards. Patterns carry
evidence instances, contradictory instances, temporal decay
(`effectiveStrength = strength × 0.5^(age/60d)`), and status tiers
(`insufficient | expired | emerging | established`). Corrections block rejected
interpretations from resurfacing and are counted for persistence.

## Storage & privacy

IndexedDB is canonical (`entries`, `corrections`, `reviewRecords`,
`studyEvents`) with versioned staged migration from localStorage, atomic
writes, cursor reads, corruption recovery and schema validation. localStorage
keeps only tiny settings. Optional AES-GCM vault (PBKDF2-SHA-256, 120k
iterations) with passphrase verification and re-keying. Exports round-trip
verified; delete-all verifies removal; opt-in retention windows purge with
explicit confirmation. See [`docs/privacy/threat-model.md`](docs/privacy/threat-model.md).

### Accounts & sync (optional)

Sign in with Google to carry reflections between devices. This is off unless the
deployment sets `DATABASE_URL` and Google credentials — without them Reflect has
no sign-in button, no accounts and nothing server-side, exactly as before.

When it is on, **the server stores ciphertext it cannot read**. A snapshot is
sealed on the device with your vault passphrase (the same AES-GCM + PBKDF2 vault
the app already uses) before upload; the passphrase is never transmitted, and
the sync route refuses any payload that is not a sealed blob. Nothing uploads
automatically — only when you press *Upload this device*.

The trade is stated plainly because it is real: the server learns your email
address and when you last uploaded, and **if you lose the passphrase the synced
copy is unrecoverable by anyone**.

## Trust infrastructure

Measured on-device and shown consumer-first ("How reliable is Reflect?") with
full statistics behind *Research details*:

- **Self-calibration** — stated confidence vs user follow-up verdicts
  (`selfCalibration.ts`); ≥0.9 readings must cite real evidence AND include a
  concrete falsification check per assumption or they are rejected.
- **Human-evaluation campaign** (`evalStudy.ts`,
  [`docs/evaluation/`](docs/evaluation/)) — 300–1,000 anonymised items,
  double-blinded reviewers, adjudication, six-label rates, precision,
  false-inference rate, confident-misread tracker, evidence attribution,
  inter-rater agreement, segmented by model/mode/questions/situation/
  confidence/evidence. **Status: open — see RESULTS.md.**
- **Longitudinal cohort run book** (`longitudinal-protocol.md`) — 8–12 week
  study mapping every outcome to existing functions.
- Correction persistence, pattern lifespan/retirement, contradiction rates
  (`validationMetrics.ts`).

## Scripts

```
npm run dev            # develop
npm run verify         # lint + type-check + unit tests + build
npm test               # unit suite
npm run test:trust     # trust regression subset
npm run test:ai-contract
npm run test:e2e       # Playwright
```

CI runs all of it on every PR: quality → trust regression → AI contract
regression → build → Playwright.

## Honest limits

Single-account bias (no access to others' experience); confidence is an
estimate until calibration data exists; semantic grouping still uses a small
model with fallback layers; corrections match lexically/conceptually so novel
paraphrases of a rejected idea can slip through; nothing here is diagnosis,
therapy, or clinical evidence.
