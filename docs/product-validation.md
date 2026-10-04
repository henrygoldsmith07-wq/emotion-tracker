# Reflect — Product validation plan

This plan answers one question: **does Reflect help people think more clearly
about uncertain situations, and learn from what actually happened?** It does
not attempt to prove psychological benefit, and no measurement here is a
clinical instrument.

## Core metric

**Closed-loop rate = completed Reality Checks ÷ eligible completed reflections.**

A reflection is *eligible* once its check-in date has passed — or, when it set
no date, once it is at least `CLOSED_LOOP_ELIGIBLE_DAYS` (7) old. This is the
one number to optimise: it rises only when someone writes an interpretation,
returns, and records reality. It cannot be gamed by writing more.

Computed on-device by `src/lib/productMetrics.ts` (`computeProductMetrics`).
Nothing is uploaded; the numbers exist so the user (and this study) can read
them locally.

## Study design

### Participants

5–15 people. Realistic sample — enough to find friction and abandonment, not
enough for population statistics. Everyone gets the same build.

### Duration

1–3 weeks initially. Two weeks is the first point where repeat use and the
closed-loop rate become readable.

### Task

Use Reflect naturally when they notice themselves interpreting an uncertain
situation (a message with an unclear tone, a pending result, a difficult
conversation). No quota, no prompts beyond Reflect's own follow-up reminder —
instructed usage would measure the instructions, not the product.

### Quantitative measures (read from `computeProductMetrics`)

| Measure | What it answers |
|---|---|
| Quick completion rate | Is the core flow completable at all? |
| Full completion rate | Does the deep flow survive contact with real use? |
| Closed-loop rate | Does the loop actually close? (headline) |
| Prediction resolution rate | Do predictions survive to their check date? |
| Quick median time | Is Quick really 30–60 seconds? |
| Repeat-use median interval | Does anyone come back unprompted? |
| Abandonment points | Where in Quick / Reality Check do users stop? |
| Reflections feeding Learn insights | Does evidence accumulate usefully? |
| Pattern correction rate | Are generated findings wrong often enough to annoy? |

### Qualitative questions

Asked at the end, ideally while looking at the user's own record:

1. Did writing the reflection make your interpretation of the situation
   clearer?
2. Did the Reality Check teach you anything useful about your own reasoning?
3. Did Reflect ever feel repetitive or preachy?
4. Did it ever make a claim that your data didn't support?
5. Was anything confusing or heavy to operate?
6. Would you use it without anyone asking you to?
7. Which part provided the most value? Which the least?

### Decision thresholds (pre-registered, not adjusted after)

- **Keep the loop:** median Quick time under 90s and closed-loop rate above
  30% among eligible reflections.
- **Rework Reality Check:** if check-ins are started but not submitted — the
  form is too long or the value is unclear.
- **Rework Learn:** if participants report any unsupported claim (question 4)
  more than once — evidence tiers are the first suspect.
- **Kill or reshape a feature:** used by fewer than 1 in 5 participants and
  rated valueless in question 7.

## What this study is not

It is not a clinical trial, not a mood intervention evaluation, and not an
engagement optimisation exercise. Completion counts are a means to measure the
loop closing; a user who writes one reflection per week and closes every loop
is a better outcome than one who writes daily and never returns. There are no
streaks, and this plan deliberately does not measure time in app.
