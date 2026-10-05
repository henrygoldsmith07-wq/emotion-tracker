"use client";

// DomainCalibrationCard.tsx — "where do I predict well, and where don't I?"
//
// This is the layer the product was missing. Every prediction has carried an
// optional area tag ("work", "him", "exams") since the field was introduced,
// and until now nothing ever read it. So the honest overall number — which
// averages a well-calibrated exam record together with a reckless one about a
// person — was the only calibration story Reflect could tell, and it is exactly
// the number that hides the useful part.
//
// Everything shown here is already gated by the honesty rules in
// domainCalibration.ts: no rates below the sample floor, no domain called
// better or worse without the user's own remainder as the baseline, and a
// difference in lean ("you under-call this area") kept strictly separate from a
// difference in quality ("you are better at this area").

import { DOMAIN_FLOOR, type DomainCalibration, type DomainStats } from "@/lib/domainCalibration";

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

export function DomainCalibrationCard({ calibration }: { calibration: DomainCalibration }) {
  const { domains, comparisons, untagged, summary } = calibration;

  if (domains.length === 0) {
    if (untagged === 0) return null;
    return (
      <section aria-label="Calibration by area" className="mt-4">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Where you predict</p>
        <p className="mt-1 text-[11px] leading-relaxed text-muted">{summary}</p>
      </section>
    );
  }

  return (
    <section aria-label="Calibration by area" className="mt-4">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Where you predict</p>
      {summary && <p className="mt-1 text-[11px] leading-relaxed text-muted">{summary}</p>}

      <ul className="mt-2 space-y-1.5">
        {domains.map((d) => (
          <DomainRow key={d.tag} domain={d} />
        ))}
      </ul>

      {untagged > 0 && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
          {untagged} scored prediction{untagged === 1 ? "" : "s"} carried no area tag and{" "}
          {untagged === 1 ? "is" : "are"} left out of these comparisons. Tag a prediction to include it.
        </p>
      )}

      {comparisons.length > 0 && (
        <ul className="mt-2 space-y-1">
          {comparisons.map((c) => (
            <li key={c.tag} className="text-[11px] leading-relaxed text-muted">
              {c.note}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DomainRow({ domain }: { domain: DomainStats }) {
  // Below the floor we show the count and nothing else. A rate on two
  // predictions is not a weaker finding, it is a wrong one.
  if (!domain.reportable) {
    return (
      <li className="flex items-baseline justify-between gap-3 rounded-lg border border-border px-2.5 py-1.5">
        <span className="text-xs">“{domain.tag}”</span>
        <span className="shrink-0 text-[10px] tabular-nums text-muted">
          {domain.n} scored · needs {DOMAIN_FLOOR}
        </span>
      </li>
    );
  }

  return (
    <li className="rounded-lg border border-border px-2.5 py-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs">“{domain.tag}”</span>
        <span className="shrink-0 text-[10px] tabular-nums text-muted">n={domain.n}</span>
      </div>
      <div className="mt-1 grid grid-cols-3 gap-2 text-[10px] tabular-nums">
        <Metric label="you said" value={`${Math.round((domain.avgStated ?? 0) * 100)}%`} />
        <Metric
          label="landed"
          value={pct(domain.happenedRate ?? 0)}
          hint={
            domain.ci
              ? `range ${Math.round(domain.ci[0] * 100)}–${Math.round(domain.ci[1] * 100)}%`
              : undefined
          }
        />
        <Metric
          label="off by"
          value={`${domain.bias != null && domain.bias >= 0 ? "+" : "−"}${Math.abs(Math.round((domain.bias ?? 0) * 100))} pts`}
          hint="average"
        />
      </div>
    </li>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <p className="text-muted">{label}</p>
      <p className="text-[11px]">{value}</p>
      {hint && <p className="text-[9px] text-muted">{hint}</p>}
    </div>
  );
}