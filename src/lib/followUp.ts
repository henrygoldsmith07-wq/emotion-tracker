// followUp.ts — the follow-up feature's own vocabulary.
//
// The calendar-date contract itself lives in `localDate.ts`, because it is
// shared by the follow-up date, the prediction window and the weekly review,
// and it has to be decided in exactly one place.

/** The check-in delays the UI offers, in days. */
export const FOLLOW_UP_DELAYS = [
  { days: 1, label: "Tomorrow" },
  { days: 3, label: "In 3 days" },
  { days: 7, label: "In a week" },
  { days: 14, label: "In 2 weeks" },
] as const;
