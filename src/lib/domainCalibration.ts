// domainCalibration.ts — calibration per subject area, not just overall.
//
// Every prediction carries an optional free-text contextTag ("work", "him",
// "exams"). The field has been captured, normalised, exported and displayed
// since it was added — and no metric ever read it. That was the single largest
// gap in the calibration story: the product could tell you how well you predict
// in general, and nothing at all about WHERE you predict well. A user who is
// well calibrated on exams and badly overconfident about people is the normal
// case, not the exception, and the overall number averages it into invisibility.
//
// Reporting contract, same as the rest of the calibration layer:
// - Only predictions that were actually scoreable participate: a stated
//   probability, a binary outcome, and a statement that says something. See
//   isInformative() and binaryPairs() in predictionScoring.
// - Groups below DOMAIN_FLOOR are listed with their count and NO rate. Two
//   predictions under "work" are not a domain finding, they are two data points.
// - A domain is only called better or worse than the rest once BOTH sides clear
//   the floor and the gap is larger than sampling noise explains. Otherwise the
//   honest statement is "too few to call it a difference".
// - Domains are compared on Brier (how close the number came to reality), never
//   on landing rate alone: how often things happen is mostly about the world.
// - No verdict is ever derived from a domain's absolute Brier. A domain with 6
//   easy predictions can beat one with 6 hard ones without the user being
//   better at the second, so every comparison is against the user's own
//   baseline, never against an abstract "good" score.

import type { Entry } from "./types";
import {
  brierScore,
  collectPredictions,
  isInformative,
  wilsonInterval,
  type BinaryPair,
} from "./predictionScoring";

/** Below this, a group is listed but never described as a pattern. */
export const DOMAIN_FLOOR = 5;

/**
 * A gap between two domains must exceed this before it is called a difference.
 * Deliberately far above zero: at these sample sizes almost everything is
 * nominally different, and saying so is how a product teaches a user to
 * distrust its own numbers.
 */
export const DOMAIN_GAP_FLOOR = 0.2;

export type DomainFinding = "stronger" | "weaker" | "tilted" | "similar";

export interface DomainStats {
  /** Normalised tag, as the user typed it. */
  tag: string;
  n: number;
  /** Mean stated probability across the domain. */
  avgStated: number | null;
  /** Share that actually happened, with a 95% Wilson interval. */
  happenedRate: number | null;
  ci: [number, number] | null;
  /** mean(p − y): over/underconfidence inside this domain only. */
  bias: number | null;
  /** mean (p − y)², lower is better. */
  brier: number | null;
  /** true once n >= DOMAIN_FLOOR, which is where rates may be shown at all. */
  reportable: boolean;
}

export interface DomainComparison {
  tag: string;
  n: number;
  finding: DomainFinding;
  /** Always true of the data it was derived from; never implies causation. */
  note: string;
}

export interface DomainCalibration {
  /** All tagged groups, largest first, including sub-floor ones. */
  domains: DomainStats[];
  /** Domains we are willing to characterise. */
  comparisons: DomainComparison[];
  /** Scoreable predictions that carried no tag — never silently dropped. */
  untagged: number;
  /** How many domains clear the floor. */
  reportableCount: number;
  /** One honest sentence for the whole layer, or null when there is nothing. */
  summary: string | null;
}

function mean(xs: number[]): number | null {
  return xs.length === 0 ? null : xs.reduce((s, v) => s + v, 0) / xs.length;
}

function fmtBrier(v: number): string {
  return v.toFixed(2);
}

/** Same number, phrased for a person: "50 points below", "10 points above". */
function pointsFromOutcome(bias: number): string {
  const pts = Math.round(Math.abs(bias) * 100);
  return bias >= 0 ? `${pts} points above` : `${pts} points below`;
}

/**
 * Per-domain calibration over every scoreable, tagged prediction.
 */
export function buildDomainCalibration(entries: Entry[]): DomainCalibration {
  const grouped = new Map<string, BinaryPair[]>();
  let untagged = 0;

  for (const sp of collectPredictions(entries)) {
    const { record, outcome } = sp;
    if (record.confidence == null) continue;
    if (!isInformative(record)) continue;
    if (outcome !== "happened" && outcome !== "not_happened") continue;

    const pair: BinaryPair = {
      id: sp.entryId,
      p: record.confidence,
      y: outcome === "happened" ? 1 : 0,
    };

    const raw = record.contextTag?.trim();
    if (!raw) {
      untagged++;
      continue;
    }
    // Case and spacing are presentation, not identity: "Work" and "work " are
    // the same area to the person who typed them.
    const tag = raw.toLowerCase().replace(/\s+/g, " ");
    const list = grouped.get(tag);
    if (list) list.push(pair);
    else grouped.set(tag, [pair]);
  }

  const domains: DomainStats[] = [...grouped.entries()]
    .map(([tag, pairs]) => {
      const n = pairs.length;
      const hits = pairs.filter((x) => x.y === 1).length;
      const [lo, hi] = wilsonInterval(hits, n);
      return {
        tag,
        n,
        avgStated: mean(pairs.map((x) => x.p)),
        happenedRate: hits / n,
        ci: [lo, hi] as [number, number],
        bias: mean(pairs.map((x) => x.p - x.y)),
        brier: brierScore(pairs),
        reportable: n >= DOMAIN_FLOOR,
      };
    })
    .sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag));

  const comparisons = compareDomains(domains);

  return {
    domains,
    comparisons,
    untagged,
    reportableCount: domains.filter((d) => d.reportable).length,
    summary: domainSummary(domains, comparisons, untagged),
  };
}

/**
 * Characterise each reportable domain against the pooled remainder. Both sides
 * must clear the floor, so a real domain is never compared against two stray
 * predictions — that comparison would manufacture a finding every time.
 */
function compareDomains(domains: DomainStats[]): DomainComparison[] {
  const reportable = domains.filter((d) => d.reportable);
  if (reportable.length < 2) return [];

  const out: DomainComparison[] = [];
  for (const domain of reportable) {
    const others = reportable.filter((o) => o.tag !== domain.tag);
    const restN = others.reduce((s, o) => s + o.n, 0);
    if (restN < DOMAIN_FLOOR) continue;

    const weighted = (pick: (o: DomainStats) => number | null): number =>
      others.reduce((s, o) => s + (pick(o) ?? 0) * o.n, 0) / restN;

    const restBrier = weighted((o) => o.brier);
    const brierGap = restBrier - (domain.brier ?? 0);
    const restBias = weighted((o) => o.bias);
    const domainBias = domain.bias ?? 0;

    // Quality first. Brier is symmetric: saying 10% and being wrong is exactly
    // as wrong as saying 90% and being wrong, so it can rank a domain without
    // ever rewarding a flattering kind of error.
    if (Math.abs(brierGap) >= DOMAIN_GAP_FLOOR) {
      const stronger = brierGap > 0;
      out.push({
        tag: domain.tag,
        n: domain.n,
        finding: stronger ? "stronger" : "weaker",
        note: `In “${domain.tag}” your predictions landed ${stronger ? "closer to" : "further from"} the outcome than your other predictions (Brier ${fmtBrier(domain.brier ?? 0)} vs ${fmtBrier(restBrier)} elsewhere) — across ${domain.n} scored predictions.`,
      });
      continue;
    }

    // Equal accuracy, different lean. That is not "better" or "worse" —
    // underconfident is no more virtuous than overconfident — it is which way
    // this area pulls your numbers, which is what a user can actually act on.
    if (Math.abs(domainBias - restBias) >= DOMAIN_GAP_FLOOR) {
      out.push({
        tag: domain.tag,
        n: domain.n,
        finding: "tilted",
        note: `In “${domain.tag}” your stated probabilities ran ${pointsFromOutcome(domainBias)} the outcome, where your other predictions ran ${pointsFromOutcome(restBias)} it — across ${domain.n} scored predictions, at the same overall accuracy.`,
      });
      continue;
    }

    out.push({
      tag: domain.tag,
      n: domain.n,
      finding: "similar",
      note: `In “${domain.tag}” your numbers sit close to your overall pattern (${domain.n} scored) — not enough of a difference to call.`,
    });
  }
  return out;
}

function domainSummary(domains: DomainStats[], comparisons: DomainComparison[], untagged: number): string | null {
  if (domains.length === 0) {
    return untagged > 0
      ? `None of your ${untagged} scored prediction${untagged === 1 ? "" : "s"} carried a tag, so there is nothing to compare areas yet.`
      : null;
  }

  const reportable = domains.filter((d) => d.reportable);
  if (reportable.length === 0) {
    const thin = domains.length;
    return `You have tagged ${thin} area${thin === 1 ? "" : "s"}, but none has ${DOMAIN_FLOOR} scored predictions yet — no rates are shown until they do.`;
  }

  const strongest = comparisons.find((c) => c.finding === "stronger");
  const weakest = comparisons.find((c) => c.finding === "weaker");
  const parts: string[] = [];
  if (strongest) parts.push(`closest to the outcome in “${strongest.tag}”`);
  if (weakest) parts.push(`furthest from it in “${weakest.tag}”`);

  if (parts.length === 0) {
    return `${reportable.length} area${reportable.length === 1 ? "" : "s"} now clear the sample floor, and your predictions are close to your overall pattern in all of them.`;
  }
  return `Across ${reportable.length} area${reportable.length === 1 ? "" : "s"} with enough history, your predictions are ${parts.join(" and ")}.`;
}
