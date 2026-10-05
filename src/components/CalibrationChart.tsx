"use client";

// CalibrationChart.tsx — a reliability diagram, drawn honestly.
//
// Why this exists: Reflect computed calibration, Brier, bands and trajectories
// for a long time and rendered every one of them as a number. A number the user
// cannot picture is a number they cannot use. This is the one chart that earns
// its place, because a reliability diagram is the *only* way to see the actual
// shape of the thing being measured: when every point sits on the diagonal, a
// stated 80% really landed 80% of the time.
//
// What it refuses to do:
// - Draw anything below the sample floor. Bands with too few predictions are
//   omitted entirely rather than rendered as a dot, because a dot at the right
//   height is indistinguishable from a real finding at a glance.
// - Hide its uncertainty. Every point carries its 95% Wilson interval, so a
//   band with 2 predictions visibly wobbles and a band with 30 does not.
// - Imply the diagonal is a goal to hit rather than a reference line. Perfect
//   calibration on 100%-confidence predictions that all miss is the worst
//   possible set of forecasts, and a chart that looks "perfect" for that reason
//   is lying by layout.
//
// No charting dependency: this is ~40 lines of SVG, and pulling in a chart
// library to draw four points would add weight to the bundle for nothing.

import type { ProbBandStats } from "@/lib/predictionScoring";

/** Where each band sits on the x axis — the midpoint of its stated range. */
const BAND_MID: Record<string, number> = {
  under50: 0.25,
  fiftyToSixtyNine: 0.6,
  seventyToEightyNine: 0.8,
  ninetyPlus: 0.95,
};

const W = 268;
const H = 200;
const PAD = 26;

/** Bands below this are not drawn at all — see the file header. */
export const CHART_MIN_PER_BAND = 2;

export function CalibrationChart({ bands }: { bands: ProbBandStats[] }) {
  const drawn = bands.filter((b) => b.n >= CHART_MIN_PER_BAND && b.happenedRate != null && b.ci != null);

  if (drawn.length === 0) {
    return (
      <p className="mt-2 text-[11px] leading-relaxed text-muted">
        Nothing to plot yet — a band needs at least {CHART_MIN_PER_BAND} scored predictions before it is
        worth a point. Add predictions with a probability and a check date, and this fills in on its own.
      </p>
    );
  }

  const x = (p: number) => PAD + p * (W - PAD * 2);
  const y = (r: number) => PAD + (1 - r) * (H - PAD * 2);

  const described = drawn
    .map((b) => `you said ${b.label} and it landed ${Math.round((b.happenedRate ?? 0) * 100)}% of the time, ${b.n} predictions`)
    .join("; ");

  return (
    <figure className="mt-3" aria-describedby="reliability-explainer">
      <figcaption className="sr-only">
        Reliability diagram. Points on the diagonal mean your stated probabilities matched what happened.
        {described}.
      </figcaption>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full max-w-[280px] overflow-visible"
        role="img"
        aria-label={`Reliability diagram. ${described}`}
      >
        {/* reference diagonal: stated probability vs realised rate */}
        <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke="currentColor" className="text-border" strokeWidth={1} strokeDasharray="3 3" />
        <text x={x(1) - 2} y={y(1) - 6} textAnchor="end" className="fill-muted text-[9px]">
          as stated
        </text>

        {/* axes */}
        <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(0)} className="text-border" strokeWidth={1} />
        <line x1={x(0)} y1={y(0)} x2={x(0)} y2={y(1)} className="text-border" strokeWidth={1} />

        <text x={x(0)} y={y(0) + 14} className="fill-muted text-[9px]">
          0%
        </text>
        <text x={x(1)} y={y(0) + 14} textAnchor="end" className="fill-muted text-[9px]">
          100%
        </text>
        <text x={x(0)} y={y(1) - 6} className="fill-muted text-[9px]">
          100%
        </text>

        {drawn.map((b) => {
          const cx = x(BAND_MID[b.key] ?? 0.5);
          const cy = y(b.happenedRate ?? 0);
          const top = y(b.ci![1]);
          const bottom = y(b.ci![0]);
          const above = (b.happenedRate ?? 0) > (BAND_MID[b.key] ?? 0.5) + 0.02;
          return (
            <g key={b.key}>
              {/* Wilson interval — the width is the point of this chart */}
              <line x1={cx} y1={top} x2={cx} y2={bottom} className="text-muted" strokeWidth={1} opacity={0.5} />
              <line x1={cx - 3} y1={top} x2={cx + 3} y2={top} className="text-muted" strokeWidth={1} opacity={0.5} />
              <line x1={cx - 3} y1={bottom} x2={cx + 3} y2={bottom} className="text-muted" strokeWidth={1} opacity={0.5} />
              <circle cx={cx} cy={cy} r={4} className={above ? "fill-accent" : "fill-muted"} />
              <text x={cx} y={H - 8} textAnchor="middle" className="fill-muted text-[9px]">
                {b.label}·{b.n}
              </text>
            </g>
          );
        })}
      </svg>

      <p id="reliability-explainer" className="mt-1 text-[11px] leading-relaxed text-muted">
        Each dot is a band of predictions you made; the vertical bar is the range that outcome could plausibly
        have produced. A dot <em>above</em> the dashed line landed less often than you expected; below, more
        often. Dots off the line are not mistakes — a wide bar means there is not enough history to tell yet.
      </p>
    </figure>
  );
}