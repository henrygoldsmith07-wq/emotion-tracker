# Reflect

**Evidence-aware structured reflection.** Reflect walks you through separating
what happened from the story your mind added, makes a falsifiable prediction,
and checks it against reality — **predict → test → learn**.

## ReflectJob

Write what happened, separate facts from guesses, pick one next action.

- **Quick** (the default) — three questions plus an optional prediction:
  *What happened? → What might you be assuming? → What will you do next? →
  What do you think will happen?*
- **Full** — the structured five-box pass:
  `event → assumptions → alternatives → action → follow-up`.

The richer internal trace — observations, emotion, outcome, predicted outcome,
falsification checks — is scaffolding for calibration. Product-level values
(thresholds, copy, pipeline labels, evidence tiers) live in one place:
`src/lib/productContract.ts`.

- **AI off until 1 hand-written entry** — your first reflection is written by
  hand and stays on-device; guided AI unlocks after that and is always optional.
- **Never diagnose** — tentative readings only, hedged (`may involve…` +
  evidence for/against + confidence; below 0.45 the flag is omitted, never
  hedged). If the model hedges, the hedge is shown with its evidence.
- **Follow-up reminder is the only notification** — no marketing, social,
  streak or product nudges. It is opt-in (default off), fires at most once a
  day, and only when a prediction or check-in you already wrote has come due.
  It shows a count and never quotes reflection text. Delivered by the browser
  while the app is open — there is no push service and no server subscription
  (`reminders.ts`).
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
- **Installable, and it opens without a network** — Reflect is a progressive
  web app. Add it to your home screen and it launches like an app, and it
  works with no connection: your journal is on this device, so the app is
  too. The offline shell caches the *application* only — never a reflection,
  never an AI request (see `docs/privacy/threat-model.md`).

## How it works

1. Something happens; you write what happened, what you're assuming, and what
   you'll do next (**Quick**, ~30–60 seconds). **Full** adds the deeper
   structured process. Prefer no AI? Choose the hand-written flow — everything
   works offline.
2. Optionally make a prediction: what will happen, how likely, when you'll
   know. It locks at save time and is scored only after its evaluation date.
3. Reflect brings it back as a **Reality Check**: Then (what you assumed and
   predicted) vs Now (what actually happened), plus one line to remember.
4. **Learn** accumulates only what your completed Reality Checks support —
   evidence tiers, sample counts, source reflections — and says so when the
   evidence is thin.
5. The **home screen leads with the loop**: due Reality Checks resurface
   first ("What actually happened?"), then unfinished reflections, then the
   Quick Reflection action.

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

## Trust infrastructure

Measured on-device and shown consumer-first ("How reliable is Reflect?") with
full statistics behind *Research details*:

- **Self-calibration** — stated confidence vs user follow-up verdicts
  (`selfCalibration.ts`). A reading scoring itself ≥0.9 must cite substantive
  evidence AND at least one falsification check, or it is rejected
  (`validation.ts`); any scored reading that names an assumption must name a
  way to disprove it.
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
node scripts/generate-icons.mjs   # re-cut the app icons from public/logo.svg
```

CI runs all of it on every PR: quality → trust regression → AI contract
regression → unit tests in a second timezone → build → Playwright.

## Honest limits

Single-account bias (no access to others' experience); confidence is an
estimate until calibration data exists; semantic grouping still uses a small
model with fallback layers; corrections match lexically/conceptually so novel
paraphrases of a rejected idea can slip through; nothing here is diagnosis,
therapy, or clinical evidence.

The follow-up reminder is delivered by the browser while Reflect is open.
There is no push service and no server subscription, so a reminder cannot
reach you once the app is closed — installing Reflect makes returning to it
one tap, but it does not change that limit. Guided AI needs a connection;
writing, reading, checking and learning do not.

