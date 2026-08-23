# Independent evaluation protocol (human review campaign)

Goal: turn Reflect's measurement machinery into published-style evidence, e.g.
> "Across 600 independently reviewed interpretations, 91% were grounded or
> reasonable hypotheses; 2.4% unsupported; 0.8% misleading."

## Dataset

- Source: completed local reflections via `buildEvalDataset()` — anonymised by
  `anonymizeInterpretation` (counts + emotion label + confidence only; never
  verbatim text).
- Size: 300 minimum (`EVAL_TARGET_MIN`), 1,000 target.
- Provenance per item: producing model, reflection mode, question count,
  situation type (emotion-derived bucket), confidence band, evidence amount.

## Reviewers

- ≥2 independent human reviewers per interpretation, blinded: `assignReviewers()`
  deterministically spreads items so no pair colludes and load is spread.
- Third reviewer adjudicates supported-vs-unsupported conflicts
  (`role: "adjudicator"` records override via `resolveEffectiveRecords`).

## Export / import flow

1. `assignReviewers()` → per-reviewer packets → `pendingPacketRecords()`
   serialised to JSON files (one per reviewer) from the TrustPanel corpus export
   path or a script.
2. Reviewers return labelled JSON (six-label vocabulary).
3. Import merges rows by record id; `evaluateStudy(dataset, records)` computes:

| Metric | Function |
|---|---|
| supported-fact / reasonable-observation / plausible-hypothesis / weak-inference / unsupported / misleading rates | `labelRates` |
| precision (grounded share) | `quality.strictPrecision` |
| false-inference rate | `quality.falseInferenceRate` |
| confident-misread rate | `quality.harmfulConfidentRate` |
| evidence attribution | `attribution.rate` |
| inter-rater agreement | `reliability.*` |
| confidence calibration | `calibration.bands/ordering` |

4. Segmentation: `report.segments.byModel / byMode / byQuestionCount /
   bySituationType / byConfidenceBand / byEvidenceAmount`.

## Integrity rules

- Labels are never fabricated. Pending packets stay pending until a human
  returns them.
- AI-pilot runs (models as raters) must set `reviewer: "ai:<model>"` and are
  reported separately; they validate the pipeline but are **never** mixed into
  human numbers or the headline claim above.
- Unresolved conflicts are excluded from rates and counted in
  `unresolvedConflicts`, not silently averaged.
