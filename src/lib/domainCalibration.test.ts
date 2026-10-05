import { describe, expect, it } from "vitest";
import { DOMAIN_FLOOR, buildDomainCalibration } from "./domainCalibration";
import type { Entry, PredictionOutcome, PredictionRecord } from "./types";

/** A scored prediction. `p` is stated confidence, `hit` is the realised outcome. */
function scored(p: number, hit: boolean, tag: string | null, extra: Partial<Entry["prediction"]> = {}): Partial<Entry> {
  const outcome: PredictionOutcome = hit ? "happened" : "not_happened";
  return {
    createdAt: "2026-01-01T00:00:00.000Z",
    prediction: {
      statement: "a concrete prediction about something",
      confidence: p,
      direction: null,
      outcome,
      notes: null,
      // A resolution only counts when the window actually closed — see
      // normalizePredictionRecord's resolutionValid gate.
      resolvedAt: "2026-01-03T00:00:00.000Z",
      contextTag: tag,
      windowEndsAt: "2026-01-02T00:00:00.000Z",
      resolutionRule: null,
      targetOutcome: "something",
      recordedAt: "2026-01-01T00:00:00.000Z",
      scoringVersion: 2,
      withdrawnAt: null,
      studyArm: null,
      ...extra,
    },
  } as Partial<Entry>;
}

function withIds(entries: Partial<Entry>[]): Entry[] {
  return entries.map((e, i) => ({ ...e, id: `e${i}`, messages: [], status: "complete" }) as Entry);
}

/** Drops the outcome so the record can never be treated as resolved. */
function unresolved(base: Partial<Entry>): Partial<Entry> {
  const p = base.prediction as unknown as Record<string, unknown>;
  return { ...base, prediction: { ...p, outcome: null, resolvedAt: null } as unknown as PredictionRecord };
}

describe("buildDomainCalibration", () => {
  it("returns nothing to say when there are no predictions at all", () => {
    const result = buildDomainCalibration([]);
    expect(result.domains).toEqual([]);
    expect(result.comparisons).toEqual([]);
    expect(result.summary).toBeNull();
  });

  it("groups by tag, normalising case and spacing", () => {
    const result = buildDomainCalibration(
      withIds([
        scored(0.8, true, "Work"),
        scored(0.8, true, "work "),
        scored(0.8, true, "  WORK"),
      ]),
    );
    expect(result.domains).toHaveLength(1);
    expect(result.domains[0].tag).toBe("work");
    expect(result.domains[0].n).toBe(3);
  });

  it("does not report rates for a group below the floor", () => {
    const result = buildDomainCalibration(withIds([scored(0.9, true, "work"), scored(0.1, false, "work")]));

    const work = result.domains[0];
    expect(work.n).toBe(2);
    expect(work.reportable).toBe(false);
    expect(result.reportableCount).toBe(0);
    expect(result.summary).toMatch(/none has 5 scored predictions yet/);
  });

  it("counts untagged predictions instead of dropping them", () => {
    const result = buildDomainCalibration(
      withIds([scored(0.8, true, null), scored(0.8, false, null), scored(0.8, true, "work")]),
    );
    expect(result.untagged).toBe(2);
    expect(result.domains[0].n).toBe(1);
  });

  it("excludes unresolved, partial and uninformative predictions", () => {
    const result = buildDomainCalibration(
      withIds([
        scored(0.8, true, "work"),
        unresolved(scored(0.8, true, "work")),
        scored(0.8, true, "work", { statement: "" }),
        scored(0.8, true, "work", { confidence: null }),
      ]),
    );
    expect(result.domains[0].n).toBe(1);
    expect(result.untagged).toBe(0);
  });

  it("names the stronger domain when one is clearly better calibrated", () => {
    // Work: high confidence, always right  -> tight Brier.
    // Home: middling confidence, half wrong -> loose Brier.
    const work = [
      scored(0.8, true, "work"),
      scored(0.8, true, "work"),
      scored(0.8, true, "work"),
      scored(0.8, true, "work"),
      scored(0.8, true, "work"),
    ];
    const home = [
      scored(0.5, false, "home"),
      scored(0.9, false, "home"),
      scored(0.2, false, "home"),
      scored(0.95, false, "home"),
      scored(0.6, false, "home"),
    ];
    const result = buildDomainCalibration(withIds([...work, ...home]));

    const workCmp = result.comparisons.find((c) => c.tag === "work");
    const homeCmp = result.comparisons.find((c) => c.tag === "home");
    expect(workCmp?.finding).toBe("stronger");
    expect(homeCmp?.finding).toBe("weaker");
    expect(result.summary).toMatch(/closest to the outcome in “work”/);
    // A domain finding must never be phrased as causation.
    expect(workCmp?.note).not.toMatch(/because|caused/);
  });

  it("refuses to compare two domains that behave the same", () => {
    const same = (tag: string) =>
      [scored(0.7, true, tag), scored(0.7, false, tag), scored(0.7, true, tag), scored(0.7, false, tag), scored(0.7, true, tag)];
    const result = buildDomainCalibration(withIds([...same("work"), ...same("home")]));

    expect(result.comparisons.every((c) => c.finding === "similar")).toBe(true);
    expect(result.summary).toMatch(/close to your overall pattern in all of them/);
  });

  it("will not compare a real domain against a stray second domain", () => {
    const work = Array.from({ length: 6 }, () => scored(0.8, true, "work"));
    const result = buildDomainCalibration(withIds([...work, scored(0.1, false, "home")]));

    expect(result.reportableCount).toBe(1);
    expect(result.comparisons).toEqual([]);
  });

  it("calls a lean a tilt, not a strength — underconfidence is not virtue", () => {
    // Work always lands, home never does, but both are stated at 50%.
    // Brier is identical (0.25 each); only the direction differs.
    const work = Array.from({ length: 5 }, () => scored(0.5, true, "work"));
    const home = Array.from({ length: 5 }, () => scored(0.5, false, "home"));
    const result = buildDomainCalibration(withIds([...work, ...home]));

    const workStats = result.domains.find((d) => d.tag === "work");
    const homeStats = result.domains.find((d) => d.tag === "home");
    expect(workStats?.happenedRate).toBe(1);
    expect(workStats?.bias).toBeCloseTo(-0.5);
    expect(homeStats?.bias).toBeCloseTo(0.5);

    // Neither domain is "stronger": a 100% landing rate is about the world,
    // not a skill the user has.
    expect(result.comparisons.every((c) => c.finding === "tilted")).toBe(true);
    const workCmp = result.comparisons.find((c) => c.tag === "work");
    expect(workCmp?.note).toMatch(/50 points below/);
    expect(workCmp?.note).toMatch(/same overall accuracy/);
    expect(workCmp?.note).not.toMatch(/better|worse|stronger/);
  });

  it("distinguishes optimism from pessimism inside a domain", () => {
    const over = Array.from({ length: 5 }, () => scored(0.9, false, "work"));
    const under = Array.from({ length: 5 }, () => scored(0.1, true, "home"));
    const result = buildDomainCalibration(withIds([...over, ...under]));

    const workStats = result.domains.find((d) => d.tag === "work");
    const homeStats = result.domains.find((d) => d.tag === "home");
    expect(workStats?.bias).toBeCloseTo(0.9);
    expect(homeStats?.bias).toBeCloseTo(-0.9);
    // Both are wildly wrong in opposite directions, and Brier is symmetric
    // about that, so neither domain is better.
    const workCmp = result.comparisons.find((c) => c.tag === "work");
    expect(workCmp?.finding).toBe("tilted");
    expect(workCmp?.note).toMatch(/90 points above/);
    expect(result.comparisons.find((c) => c.tag === "home")?.note).toMatch(/90 points below/);
  });

  it("names the weaker domain when one is genuinely worse calibrated", () => {
    // Work: stated 80%, right every time. Home: stated 80%, wrong every time.
    const work = Array.from({ length: 5 }, () => scored(0.8, true, "work"));
    const home = Array.from({ length: 5 }, () => scored(0.8, false, "home"));
    const result = buildDomainCalibration(withIds([...work, ...home]));

    expect(result.comparisons.find((c) => c.tag === "work")?.finding).toBe("stronger");
    expect(result.comparisons.find((c) => c.tag === "home")?.finding).toBe("weaker");
  });

  it("never characterises a domain on absolute quality alone", () => {
    // Every domain is bad in absolute terms, but identically bad.
    const bad = (tag: string) =>
      [scored(0.95, false, tag), scored(0.9, false, tag), scored(0.85, false, tag), scored(0.8, false, tag), scored(0.75, false, tag)];
    const result = buildDomainCalibration(withIds([...bad("work"), ...bad("home")]));
    expect(result.comparisons.every((c) => c.finding === "similar")).toBe(true);
  });

  it("shows a Wilson interval so a 1-of-5 domain cannot read as certainty", () => {
    const pairs = [
      scored(0.8, true, "work"),
      scored(0.8, false, "work"),
      scored(0.8, false, "work"),
      scored(0.8, false, "work"),
      scored(0.8, false, "work"),
    ];
    const result = buildDomainCalibration(withIds(pairs));
    const work = result.domains[0];
    expect(work.happenedRate).toBeCloseTo(0.2);
    expect(work.ci).not.toBeNull();
    expect(work.ci![0]).toBeGreaterThan(0);
    expect(work.ci![1]).toBeGreaterThan(work.ci![0]);
  });

  it("floor is a real constant the UI can reference", () => {
    expect(DOMAIN_FLOOR).toBe(5);
  });
});