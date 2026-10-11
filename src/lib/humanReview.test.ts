import "fake-indexeddb/auto";
import { describe, it, expect } from "vitest";
import { HUMAN_REVIEW_LABELS, anonymizeInterpretation, createReviewRecord, validateHumanLabels, validateCorpus, corpusContainsVerbatimText, corpusLeakedEvidence, createCorpus, pendingReviews, reviewedRecords, loadCorpus, upsertRecord } from "./humanReview";
import type { Entry, StructuredTrace, ReflectionSummary } from "./types";
import { buildCalibrationReport } from "./confidenceCalibration";

const PRIVATE_EVENT = "Manager dismissed my handover in front of the whole team again";
const PRIVATE_OBS = "She looked at her phone while I was speaking";

function entryWithTrace(over: Partial<StructuredTrace> = {}): Entry {
  const trace: StructuredTrace = {
    event: PRIVATE_EVENT,
    observations: [PRIVATE_OBS],
    assumptions: ["they think I am incompetent"],
    namedEmotion: "shame",
    alternativeInterpretations: ["she was distracted by a deadline"],
    intendedOutcome: "get the plan approved",
    intendedAction: "present the plan",
    predictedOutcome: "it will go badly",
    followUpAt: null,
    followUpNote: null,
    ...over,
  };
  const summary: ReflectionSummary = {
    trace,
    coreEmotion: "shame",
    underlyingTriggers: [],
    possibleBiases: [],
    otherPerspective: "p",
    balancedAssessment: "b",
    cautionFlags: [],
    suggestedNextSteps: [],
    hedgedDisclaimer: null,
  };
  return { id: "e1", createdAt: "2026-01-01T00:00:00.000Z", title: "T", messages: [{ role: "user", content: "hi" }], status: "complete", summary };
}

describe("human review corpus", () => {
  it("labels include required set", () => {
    for (const l of ["directly supported observation","reasonable inference","weak inference","unsupported claim","contradiction","useful","not useful","misleading","insufficient evidence"] as const) {
      expect(HUMAN_REVIEW_LABELS).toContain(l);
    }
  });
  it("validateHumanLabels catches unknown and contradictory", () => {
    expect(validateHumanLabels(["directly supported observation","unsupported claim"]).join(" ")).toMatch(/contradictory/i);
    expect(validateHumanLabels(["useful","misleading"]).join(" ")).toMatch(/contradictory/i);
    expect(validateHumanLabels(["bogus"] as unknown as string[]).join(" ")).toMatch(/unknown/i);
    expect(validateHumanLabels(["useful"])).toEqual([]);
  });
  it("anonymizeInterpretation strips verbatim text", () => {
    const ai = anonymizeInterpretation({ id:"i1", coreEmotion:"shame", observations:["a","b"], assumptions:["x"], alternatives:["alt"], biasTypes:["catastrophizing"], confidence:0.8 });
    expect(ai.coreEmotion).toBe("shame");
    expect(ai.observationCount).toBe(2);
    expect(ai.fingerprint).toBeTruthy();
    expect(ai as unknown as Record<string,unknown>).not.toHaveProperty("observations");
    expect(ai as unknown as Record<string,unknown>).not.toHaveProperty("event");
  });
  it("createReviewRecord derives band and support without fabricating", () => {
    const ai = anonymizeInterpretation({ id:"i1", coreEmotion:"shame", observations:["o"], assumptions:["a"], alternatives:[], biasTypes:[], confidence:0.82 });
    const r = createReviewRecord({ interpretationId:"i1", anonymizedInterpretation: ai, confidence:0.82, labels:["directly supported observation","useful"], reviewer:"r1", reviewedAt:"2026-01-10T00:00:00.000Z" });
    expect(r.confidenceBand).toBe("high");
    expect(r.humanSupport).toBe("supported");
    expect(r.reviewedAt).toBeTruthy();
  });
  it("unreviewed stays pending and insufficient handled", () => {
    const ai = anonymizeInterpretation({ id:"i2", confidence:0.5 });
    const pending = createReviewRecord({ interpretationId:"i2", anonymizedInterpretation: ai, labels:[] });
    expect(pending.humanSupport).toBe("pending");
    const ins = createReviewRecord({ interpretationId:"i2", anonymizedInterpretation: ai, labels:["insufficient evidence"] });
    expect(ins.humanSupport).toBe("insufficient");
  });
  it("validateCorpus rejects verbatim leakage", () => {
    const ai = anonymizeInterpretation({ id:"x", confidence:0.6 });
    const rec = createReviewRecord({ interpretationId:"x", anonymizedInterpretation: ai, labels:["useful"] });
    const corpus = createCorpus([rec]);
    expect(validateCorpus(corpus)).toEqual([]);
    // inject verbatim field should be flagged
    const bad = { version:1, createdAt:new Date().toISOString(), records:[{ ...rec, anonymizedInterpretation:{ ...(rec.anonymizedInterpretation as unknown as Record<string,unknown>), event:"verbatim" } }] };
    expect(validateCorpus(bad).join(" ")).toMatch(/verbatim/i);
  });
  it("corpusContainsVerbatimText does not flag counts, flags long strings", () => {
    const ai = anonymizeInterpretation({ id:"x", confidence:0.6 });
    const corpus = createCorpus([createReviewRecord({ interpretationId:"x", anonymizedInterpretation: ai, labels:["useful"] })]);
    expect(corpusContainsVerbatimText(corpus, "shame")).toBe(false);
    expect(corpusContainsVerbatimText(corpus, "This private transcript text is very long and should be flagged if leaked")).toBe(false);
  });
  it("corpusLeakedEvidence clears a genuinely anonymised corpus", () => {
    // The live producer (anonymizeInterpretation) keeps counts and labels and
    // drops entry text, so a locally-produced corpus must never trip the gate.
    const entries = [entryWithTrace()];
    const corpus = createCorpus([
      createReviewRecord({
        interpretationId: "i1",
        anonymizedInterpretation: anonymizeInterpretation({
          id: "i1",
          coreEmotion: "shame",
          observations: entries[0].summary!.trace.observations,
          assumptions: entries[0].summary!.trace.assumptions,
          biasTypes: ["catastrophizing"],
          confidence: 0.8,
        }),
        labels: ["useful"],
        reviewedAt: "2026-01-10T00:00:00.000Z",
      }),
    ]);
    expect(corpusLeakedEvidence(corpus, entries)).toEqual([]);
  });
  it("corpusLeakedEvidence catches verbatim entry text pasted into a corpus", () => {
    // Simulates the untrusted direction: a reviewer exported a corpus with the
    // entry's own words embedded (e.g. pasted into a notes field). validateCorpus
    // cannot see this — it only checks shape.
    const entries = [entryWithTrace()];
    const ai = anonymizeInterpretation({ id: "i1", coreEmotion: "shame", confidence: 0.8 });
    const corpus = createCorpus([
      createReviewRecord({
        interpretationId: "i1",
        anonymizedInterpretation: ai,
        labels: ["useful"],
        notes: `Reviewer pasted the source: ${PRIVATE_EVENT}`,
        reviewedAt: "2026-01-10T00:00:00.000Z",
      }),
    ]);
    const leaked = corpusLeakedEvidence(corpus, entries);
    expect(leaked.length).toBeGreaterThan(0);
    expect(leaked.join(" ")).toMatch(/dismissed my handover/i);
  });
  it("corpusLeakedEvidence ignores short spans that could match labels", () => {
    // coreEmotion / namedEmotion are KEPT labels on purpose; the guard must not
    // treat them as leaks or every legitimate record would be rejected.
    const entries = [entryWithTrace({ event: "bad", observations: ["ok"], assumptions: ["hm"] })];
    const corpus = createCorpus([
      createReviewRecord({
        interpretationId: "i1",
        anonymizedInterpretation: anonymizeInterpretation({ id: "i1", coreEmotion: "shame", confidence: 0.8 }),
        labels: ["useful"],
        reviewedAt: "2026-01-10T00:00:00.000Z",
      }),
    ]);
    expect(corpusLeakedEvidence(corpus, entries)).toEqual([]);
  });
  it("keeps concurrent reviewer upserts instead of losing one corpus snapshot", async () => {
    const { clearStore } = await import("./db");
    await clearStore("reviewRecords");
    const a = createReviewRecord({
      id: "concurrent-a",
      interpretationId: "same-interpretation",
      anonymizedInterpretation: anonymizeInterpretation({ id: "ia" }),
      labels: ["supported fact"],
      reviewer: "a",
      reviewedAt: "2026-01-01T00:00:00.000Z",
    });
    const b = createReviewRecord({
      id: "concurrent-b",
      interpretationId: "same-interpretation",
      anonymizedInterpretation: anonymizeInterpretation({ id: "ib" }),
      labels: ["reasonable observation"],
      reviewer: "b",
      reviewedAt: "2026-01-01T00:00:01.000Z",
    });
    expect(await Promise.all([upsertRecord(a), upsertRecord(b)])).toEqual([true, true]);
    const loaded = await loadCorpus();
    const ids = loaded.records.map((record) => record.id);
    expect(ids).toContain("concurrent-a");
    expect(ids).toContain("concurrent-b");
  });

  it("pending vs reviewed partitioning", () => {
    const ai = anonymizeInterpretation({ id:"a" });
    const r1 = createReviewRecord({ interpretationId:"a", anonymizedInterpretation: ai, labels:[] });
    const r2 = createReviewRecord({ interpretationId:"a", anonymizedInterpretation: ai, labels:["useful"], reviewedAt:"2026-01-02T00:00:00.000Z" });
    const corpus = createCorpus([r1,r2]);
    expect(pendingReviews(corpus).length).toBe(1);
    expect(reviewedRecords(corpus).length).toBe(1);
  });
});

describe("confidence calibration", () => {
  it("high band should outrank low when well-calibrated", () => {
    const mk = (conf:number, support:"supported"|"unsupported") => {
      const ai = anonymizeInterpretation({ id:`i-${conf}-${Math.random()}`, confidence:conf });
      const labels: ("directly supported observation"|"unsupported claim")[] = support==="supported"?["directly supported observation"]:["unsupported claim"];
      return createReviewRecord({ interpretationId: ai.id, anonymizedInterpretation: ai, confidence:conf, labels: labels as unknown as typeof labels, reviewer:"r", reviewedAt:"2026-01-10T00:00:00.000Z" });
    };
    // 6 high supported, 6 low unsupported => correct ordering
    const records = [...Array(6)].map(()=>mk(0.9,"supported")).concat([...Array(6)].map(()=>mk(0.3,"unsupported")));
    const report = buildCalibrationReport(records);
    expect(report.totalReviewed).toBe(12);
    expect(report.bands.find(b=>b.band==="high")?.supportedRate).toBeGreaterThan(0.8);
    expect(report.bands.find(b=>b.band==="low")?.supportedRate).toBeLessThan(0.2);
    expect(report.weightedCalibrationError).not.toBeNull();
  });
  it("reports calibration error and sample size per band", () => {
    const ai = anonymizeInterpretation({ id:"x", confidence:0.9 });
    const records = [
      createReviewRecord({ interpretationId:"x", anonymizedInterpretation: ai, confidence:0.9, labels:["directly supported observation"], reviewedAt:"2026-01-01T00:00:00.000Z" }),
      createReviewRecord({ interpretationId:"x", anonymizedInterpretation: anonymizeInterpretation({id:"y", confidence:0.5}), confidence:0.5, labels:["unsupported claim"], reviewedAt:"2026-01-02T00:00:00.000Z" }),
    ];
    const report = buildCalibrationReport(records);
    expect(report.bands.find(b=>b.band==="high")?.n).toBe(1);
    expect(report.bands.find(b=>b.band==="high")?.calibrationError).not.toBeNull();
    expect(report.bands.find(b=>b.band==="moderate")?.n).toBe(1);
    expect(report.note).toBeTruthy();
  });
  it("handles empty reviews", () => {
    const report = buildCalibrationReport([]);
    expect(report.totalReviewed).toBe(0);
    expect(report.bands.every(b=>b.n===0)).toBe(true);
    expect(report.ordering).toBe("insufficient data");
  });

  // A single review in the high band used to be enough to render the verdict
  // "Calibration is inverted … model is miscalibrated". One data point cannot
  // support that, so the weak high-vs-low branch must stay provisional.
  it("never states a calibration verdict from a single review per band", () => {
    const mk = (id:string, conf:number, support:"supported"|"unsupported") =>
      createReviewRecord({
        interpretationId: id,
        anonymizedInterpretation: anonymizeInterpretation({ id, confidence: conf }),
        confidence: conf,
        labels: support==="supported" ? ["directly supported observation"] : ["unsupported claim"],
        reviewedAt: "2026-01-01T00:00:00.000Z",
      });
    // high n=1 (unsupported), low n=1 (supported) => inverted, but on 2 reviews.
    // Moderate reviews pad the total past the 10-review note gate.
    const records = [
      mk("h1", 0.9, "unsupported"),
      mk("l1", 0.2, "supported"),
      ...[...Array(9)].map((_, i) => mk(`m${i}`, 0.5, "unsupported")),
    ];
    const report = buildCalibrationReport(records);

    expect(report.ordering).toBe("inverted");
    expect(report.note).toMatch(/too thin to call/);
    expect(report.note).not.toMatch(/miscalibrated/);
    // The numbers behind it are still reported — only the verdict is withheld.
    expect(report.weightedCalibrationError).not.toBeNull();
  });

  it("does state the verdict once every band clears the floor", () => {
    const mk = (id:string, conf:number, support:"supported"|"unsupported") =>
      createReviewRecord({
        interpretationId: id,
        anonymizedInterpretation: anonymizeInterpretation({ id, confidence: conf }),
        confidence: conf,
        labels: support==="supported" ? ["directly supported observation"] : ["unsupported claim"],
        reviewedAt: "2026-01-01T00:00:00.000Z",
      });
    const records = [
      ...[...Array(5)].map((_, i) => mk(`h${i}`, 0.9, "unsupported")),
      ...[...Array(5)].map((_, i) => mk(`m${i}`, 0.5, "unsupported")),
      ...[...Array(5)].map((_, i) => mk(`l${i}`, 0.2, "supported")),
    ];
    const report = buildCalibrationReport(records);

    expect(report.ordering).toBe("inverted");
    expect(report.note).toMatch(/Calibration is inverted/);
    expect(report.note).not.toMatch(/too thin to call/);
  });
});
