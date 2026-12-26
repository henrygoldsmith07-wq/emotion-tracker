import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Entry, ReflectionSummary, StructuredTrace } from "./types";
import {
  buildLongitudinalEvidenceReport,
  renderLongitudinalEvidenceReportMarkdown,
} from "./evidenceReport";

// The report's window, and the range it prints, are expressed in the user's
// OWN calendar days — the same days they lived. Boundary cases therefore only
// mean one thing in one timezone.
//
// Pinning the clock here keeps this file deterministic on every machine.
// Left unpinned it passed in London and failed in New York, which is exactly
// how the UTC-parsing behaviour it now covers survived for so long: the suite
// was green on every machine at or east of UTC.
const originalTz = process.env.TZ;
beforeAll(() => { process.env.TZ = "America/New_York"; });
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

/** An instant built from LOCAL components, so it means the same local time
 *  whichever timezone the clock is pinned to. */
function local(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): string {
  return new Date(year, month - 1, day, hour, minute, second).toISOString();
}

function trace(overrides: Partial<StructuredTrace> = {}): StructuredTrace {
  return {
    event: "Manager gave feedback",
    observations: ["Manager said more detail would help"],
    assumptions: ["They think I am incompetent"],
    namedEmotion: "shame",
    alternativeInterpretations: ["Manager wanted faster handovers"],
    intendedOutcome: "Feel trusted",
    intendedAction: "Ask for an example",
    predictedOutcome: "They will give an example and I will feel clearer",
    followUpAt: "2026-01-20",
    followUpNote: null,
    ...overrides,
  };
}

function summary(overrides: Partial<ReflectionSummary> = {}, t: Partial<StructuredTrace> = {}): ReflectionSummary {
  return {
    trace: trace(t),
    coreEmotion: "shame",
    underlyingTriggers: ["Critical feedback"],
    possibleBiases: [],
    otherPerspective: "Routine coaching",
    balancedAssessment: "Blunt but not personal",
    cautionFlags: [],
    suggestedNextSteps: ["Ask"],
    hedgedDisclaimer: null,
    ...overrides,
  };
}

function entry(id: string, createdAt: string, overrides: Partial<Entry> = {}): Entry {
  return {
    id,
    createdAt,
    title: `Reflection ${id}`,
    messages: [{ role: "user", content: `private conversation ${id}` }],
    status: "complete",
    summary: summary(),
    ...overrides,
  };
}

describe("longitudinal evidence reports", () => {
  it("builds a versioned report with linked evidence and trend totals", () => {
    const first = entry("jan", "2026-01-05T12:00:00.000Z", {
      longitudinalReview: {
        actualActionTaken: "Asked for an example",
        actualOutcome: "They clarified the request",
        assumptionVerdict: "unsupported",
        calibrationNote: "The first reading was too personal",
        reviewedAt: "2026-01-10T12:00:00.000Z",
      },
    });
    const second = entry("feb", "2026-02-05T12:00:00.000Z", {
      summary: summary({ coreEmotion: "calm" }, { followUpAt: "2026-02-20" }),
    });
    const report = buildLongitudinalEvidenceReport([first, second], {
      generatedAt: "2026-03-01T12:00:00.000Z",
    });

    expect(report.format).toBe("reflect.longitudinal-evidence-report");
    expect(report.schemaVersion).toBe(1);
    expect(report.summary).toMatchObject({ totalEntries: 2, completedEntries: 2, reviewedEntries: 1 });
    expect(report.range).toEqual({ from: "2026-01-05", to: "2026-02-05" });
    expect(report.timeline.map((period) => period.period)).toEqual(["2026-01", "2026-02"]);
    expect(report.calibration.unsupported).toBe(1);
    expect(report.evidence.observations).toBe(2);
    expect(report.evidence.linkedObservations).toBe(2);
    expect(report.evidence.records[0].entryId).toBe("jan");
    expect(report.findings.every((finding) => finding.entryIds.length > 0)).toBe(true);
  });

  it("filters by an inclusive date window and excludes incomplete entries from evidence", () => {
    // The window names local days, so the entries are built from local
    // components: one second before the window opens, the very first instant
    // of the window, one inside it, and the first instant after it closes.
    const before = entry("before", local(2026, 1, 31, 23, 59, 59));
    const inside = entry("inside", local(2026, 2, 1, 0, 0, 0));
    const incomplete = entry("incomplete", local(2026, 2, 10, 12, 0, 0), { status: "in_progress", summary: null });
    const after = entry("after", local(2026, 3, 1, 0, 0, 0));

    const report = buildLongitudinalEvidenceReport([before, inside, incomplete, after], {
      from: "2026-02-01",
      to: "2026-02-28",
      generatedAt: local(2026, 3, 1, 12, 0, 0),
    });

    expect(report.summary.totalEntries).toBe(2);
    expect(report.summary.completedEntries).toBe(1);
    expect(report.evidence.records.map((record) => record.entryId)).toEqual(["inside"]);
    expect(report.timeline).toHaveLength(1);
    expect(report.timeline[0].entryIds).toEqual(["inside"]);
  });

  it("includes a reflection written in the last second of the window's last day", () => {
    // The window's last day runs to 23:59:59.999 LOCAL. Read as UTC, it
    // closed at 19:59 the previous evening, so a reflection written late that
    // night fell out of the report that was supposed to cover it.
    const lastSecond = entry("last", local(2026, 2, 28, 23, 59, 59));
    const report = buildLongitudinalEvidenceReport([lastSecond], {
      from: "2026-02-01",
      to: "2026-02-28",
      generatedAt: local(2026, 3, 1, 12, 0, 0),
    });
    expect(report.summary.totalEntries).toBe(1);
  });

  it("keeps message content out of the report while preserving structured evidence", () => {
    const report = buildLongitudinalEvidenceReport([
      entry("private", "2026-01-05T12:00:00.000Z", {
        messages: [{ role: "user", content: "This private transcript must never be exported in the report" }],
        summary: summary({}, {
          observations: ["More detail was requested"],
          assumptions: ["More detail means I am incompetent"],
        }),
      }),
    ], { generatedAt: "2026-01-06T12:00:00.000Z" });

    const serialised = JSON.stringify(report);
    expect(serialised).not.toContain("private transcript");
    expect(report.evidence.records[0]).not.toHaveProperty("messages");
    expect(report.evidence.records[0].observations).toEqual(["More detail was requested"]);
    expect(report.evidence.records[0].links[0].linkedAssumptions).toContain("More detail means I am incompetent");
  });

  it("renders a readable Markdown report with evidence citations", () => {
    const report = buildLongitudinalEvidenceReport([entry("a", "2026-01-05T12:00:00.000Z")], {
      generatedAt: "2026-01-06T12:00:00.000Z",
    });
    const markdown = renderLongitudinalEvidenceReportMarkdown(report);

    expect(markdown).toContain("# Longitudinal evidence report");
    expect(markdown).toContain("## Evidence timeline");
    expect(markdown).toContain("## Findings");
    expect(markdown).toContain("Evidence: `a`");
    expect(markdown).not.toContain("private conversation");
  });

  it("prints each reflection's date as the local calendar day it was written", () => {
    // 23:30 on 28 Feb in New York is 04:30 on 1 Mar UTC. The report window
    // ends on 28 Feb local, so the record must not be dated 1 Mar.
    const report = buildLongitudinalEvidenceReport([entry("late", local(2026, 2, 28, 23, 30, 0))], {
      from: "2026-02-01",
      to: "2026-02-28",
      generatedAt: local(2026, 3, 1, 12, 0, 0),
    });
    const markdown = renderLongitudinalEvidenceReportMarkdown(report);
    expect(markdown).toContain("### Reflection late · 2026-02-28");
    expect(markdown).not.toContain("· 2026-03-01");
  });

  it("returns a safe empty report when there are no completed reflections", () => {
    const report = buildLongitudinalEvidenceReport([
      entry("draft", "2026-01-05T12:00:00.000Z", { status: "in_progress", summary: null }),
    ], { generatedAt: "2026-01-06T12:00:00.000Z" });

    expect(report.summary).toMatchObject({ totalEntries: 1, completedEntries: 0, reviewedEntries: 0 });
    expect(report.range).toEqual({ from: "2026-01-05", to: "2026-01-05" });
    expect(report.timeline).toEqual([]);
    expect(report.evidence.records).toEqual([]);
    expect(renderLongitudinalEvidenceReportMarkdown(report)).toContain("No completed reflections in this window");
  });
});
