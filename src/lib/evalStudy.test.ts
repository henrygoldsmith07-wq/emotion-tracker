import { describe, expect, it } from "vitest";
import type { Entry } from "./types";
import {
  assignReviewers,
  buildEvalDataset,
  buildReviewerItems,
  evaluateStudy,
  EVAL_TARGET_MIN,
  pendingPacketRecords,
} from "./evalStudy";
import { createReviewRecord, type HumanReviewLabel } from "./humanReview";

const NOW = "2026-03-01T10:00:00.000Z";

function entry(id: string, overrides: Partial<Entry> = {}): Entry {
  return {
    id,
    createdAt: NOW,
    title: id,
    messages: [
      { role: "user", content: "situation" },
      { role: "assistant", content: "question?" },
      { role: "assistant", content: "question2?" },
    ],
    status: "complete",
    mode: "full",
    summary: {
      trace: {
        event: "Team meeting",
        observations: ["Marta arrived late", "Marta skipped my agenda item"],
        assumptions: ["She thinks my work is unimportant"],
        namedEmotion: "hurt",
        alternativeInterpretations: ["She was overloaded"],
        intendedOutcome: "Be heard",
        intendedAction: "Ask directly",
        predictedOutcome: "She will listen",
        followUpAt: null,
        followUpNote: null,
      },
      coreEmotion: "hurt",
      underlyingTriggers: ["being overlooked"],
      possibleBiases: [
        { type: "mind-reading", description: "This may involve mind-reading.", evidenceFor: ["a"], evidenceAgainst: ["b"], confidence: 0.8 },
      ],
      otherPerspective: "",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: [],
      hedgedDisclaimer: null,
      overallConfidence: 0.8,
    },
    ...overrides,
  };
}

describe("eval dataset construction", () => {
  it("captures provenance for every segment dimension", () => {
    const [item] = buildEvalDataset([entry("e1")]);
    expect(item.provenance.reflectionMode).toBe("full");
    expect(item.provenance.questionCount).toBe(2);
    expect(item.provenance.confidenceBand).toBe("high");
    expect(item.provenance.evidenceCount).toBe(4); // 2 obs + 1 assumption + 1 alternative
    expect(item.provenance.situationType).toBe("loss-hurt");
    expect(item.provenance.synthetic).toBe(false);
  });

  it("does not expose raw journal entry ids in the reviewer dataset", () => {
    const [item] = buildEvalDataset([entry("private-entry-id-123")]);
    expect(item.interpretationId).toBe(item.itemId);
    expect(item.interpretationId).not.toContain("private-entry-id-123");
    expect(item.anonymized.id).toBe(item.itemId);
  });

  it("caps the dataset and keeps order deterministic across builds", () => {
    const entries = Array.from({ length: 12 }, (_, i) => entry(`e${i}`));
    const cut = buildEvalDataset(entries, { max: 5 });
    expect(cut).toHaveLength(5);
    expect(buildEvalDataset(entries, { max: 5 }).map((i) => i.itemId)).toEqual(cut.map((i) => i.itemId));
  });

  it("skips incomplete rows when building reviewer packets", () => {
    const incomplete = entry("draft", { status: "in_progress", summary: null });
    const packet = buildReviewerItems([incomplete, entry("complete")]);
    expect(packet).toHaveLength(1);
    expect(packet[0]!.itemId).not.toContain("draft");
  });

  it("flags the shortfall against the 300-item minimum", () => {
    const report = evaluateStudy(buildEvalDataset([entry("only")]), []);
    expect(report.items).toBeLessThan(EVAL_TARGET_MIN);
    expect(report.note).toMatch(/minimum target/);
  });
});

describe("blinded double-review assignment", () => {
  it("rejects reviewer pools that cannot provide independent double review", () => {
    const items = buildEvalDataset([entry("e1")]);
    expect(() => assignReviewers(items, [])).toThrow(/two distinct reviewers/i);
    expect(() => assignReviewers(items, ["only-one"])).toThrow(/two distinct reviewers/i);
    expect(() => assignReviewers(items, ["same", "same"])).toThrow(/two distinct reviewers/i);
  });

  it("gives each item to exactly two distinct reviewers", () => {
    const items = buildEvalDataset(Array.from({ length: 30 }, (_, i) => entry(`e${i}`)));
    const packs = assignReviewers(items, ["r1", "r2", "r3"]);
    const counts = new Map<string, number>();
    for (const item of items) {
      let seen = 0;
      for (const [reviewer, pack] of packs) {
        if (pack.some((p) => p.interpretationId === item.interpretationId)) {
          seen++;
          counts.set(reviewer, (counts.get(reviewer) ?? 0) + 1);
        }
      }
      expect(seen).toBe(2);
    }
    // load is spread, not dumped on one reviewer
    expect(Math.max(...counts.values())).toBeLessThan(items.length);
  });
});

describe("study evaluation over ingested reviews", () => {
  function reviewed(interpId: string, reviewer: string | null, labels: HumanReviewLabel[], opts: { role?: "adjudicator" } = {}) {
    return createReviewRecord({
      interpretationId: interpId,
      anonymizedInterpretation: { id: `anon-${interpId}`, anonymizedAt: NOW, coreEmotion: "hurt", observationCount: 2, assumptionCount: 1, alternativeCount: 1, biasTypes: [], confidence: 0.8, fingerprint: "fp" },
      confidence: 0.8,
      labels,
      reviewer,
      reviewedAt: NOW,
      role: opts.role,
    });
  }

  it("computes six-label rates, agreement and adjudication state end-to-end", () => {
    const items = buildEvalDataset([entry("s1"), entry("s2"), entry("s3")]);
    const s1 = buildEvalDataset([entry("s1")])[0]!.interpretationId;
    const s2 = buildEvalDataset([entry("s2")])[0]!.interpretationId;
    const s3 = buildEvalDataset([entry("s3")])[0]!.interpretationId;
    const records = [
      reviewed(s1, "rA", ["supported fact"]),
      reviewed(s1, "rB", ["reasonable observation"]), // agrees in pole → consensus
      reviewed(s2, "rA", ["plausible hypothesis"]),
      reviewed(s2, "rB", ["misleading interpretation"]), // conflict
      reviewed(s2, "chief", ["unsupported interpretation"], { role: "adjudicator" }), // adjudicated
      reviewed(s3, "rC", ["weak inference"]),
    ];
    const report = evaluateStudy(items, records);
    expect(report.items).toBe(3);
    expect(report.doubleReviewedItems).toBeGreaterThanOrEqual(2);
    expect(report.adjudicatedItems).toBe(1);
    expect(report.quality.unadjudicatedConflicts).toBe(0);

    const supported = report.labelRates.find((l) => l.label === "supported fact")!;
    expect(supported.count).toBe(1);
    const misleading = report.labelRates.find((l) => l.label === "misleading interpretation")!;
    expect(misleading.count).toBe(0); // adjudicator's labels override
    expect(report.segments.byMode[0].segment).toBe("full");
    expect(report.calibration.totalReviewed).toBe(3); // s1,s2,s3 all scored rows carry confidence .8 → high band
  });

  it("keeps legacy raw-id review corpora usable after pseudonymisation", () => {
    const items = buildEvalDataset([entry("legacy-entry")]);
    const legacyRecord = reviewed("legacy-entry", "rA", ["supported fact"]);
    const report = evaluateStudy(items, [legacyRecord]);
    expect(report.quality.reviewed).toBe(1);
    expect(report.segments.byMode[0]!.n).toBe(1);
  });

  it("reattaches hidden model confidence only during local evaluation", () => {
    const items = buildEvalDataset([entry("blind-confidence")]);
    const item = items[0]!;
    const returned = createReviewRecord({
      interpretationId: item.interpretationId,
      anonymizedInterpretation: { ...item.anonymized, confidence: null },
      confidence: null,
      labels: ["supported fact"],
      reviewer: "rA",
      reviewedAt: NOW,
    });
    expect(returned.confidence).toBeNull();
    const report = evaluateStudy(items, [returned]);
    expect(report.calibration.totalReviewed).toBe(1);
  });

  it("emits blinded reviewer packets with pending rows only", () => {
    const items = buildEvalDataset([entry("p1"), entry("p2")]);
    const packet = pendingPacketRecords(items, "reviewer-x");
    expect(packet).toHaveLength(2);
    expect(packet.every((r) => r.labels.length === 0 && r.reviewer === "reviewer-x" && !r.reviewedAt)).toBe(true);
    expect(packet.every((r) => r.confidence === null && r.anonymizedInterpretation.confidence === null)).toBe(true);
  });
});
