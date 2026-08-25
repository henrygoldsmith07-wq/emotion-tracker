# Longitudinal cohort study — run book (Reflect)

20–50 participants walk reflect → predict → act → follow up → compare for
8–12 weeks using the app as-is. **No new measurement code is needed** — every
outcome below maps to an existing exported function over an entries export.

## Protocol

| Week | Activity |
|---|---|
| 0 | Onboard: full reflection on a live situation (prediction required), schedule follow-up |
| 1–8 | ≥1 reflection/week (mix full & quick); complete every due follow-up review |
| 4 | Midpoint check-in (cohort snapshot exported) |
| 8 | Post window closes |
| 12 | Retention: last follow-up reviews compared |

Participants export their data via Settings → Export at weeks 0/4/8/12;
exports are pseudonymous IDs chosen by the participant.

## Outcome → function map (all existing)

| Question | Function |
|---|---|
| Unsupported assumptions decrease? | `decisionImprovement()` (before vs after unsupported-rate) |
| Prediction calibration improves? | `predictionAccuracySeries()`, `selfCalibration().ordering` |
| Actions followed through? | `actionFollowThrough()` (actionLoggedPct / completedPct) |
| Correction recurrence decreases? | `correctionPersistence()` (`validationMetrics.ts`) |
| Full vs quick differ? | Segment both of the above by `entry.mode` |
| Time required decreases? | `durationMs` per entry trend |
| Follow-ups completed? | `calibrationFor().totalReviewed` / due counts |

## Analysis & publication

Aggregate across participant exports with `analyseCohort`-style folding
(reuse `docs/evaluation/RESULTS.md` format). Report n, completion, retention,
and every rate with its denominator — no claims below 20 completers.

## Status

**OPEN.** Requires only real participants walking the loop. AI pilots may
rehearse analysis but are never published as human results.
