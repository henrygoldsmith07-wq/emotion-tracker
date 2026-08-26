import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import OverduePredictions, { selectOverduePredictions } from "./OverduePredictions";
import type { Entry } from "@/lib/types";

const NOW = Date.UTC(2026, 7, 26, 12, 0, 0); // 2026-08-26T12:00:00Z
const DAY = 86400000;

function entryWithPrediction(overrides: {
  id: string;
  windowEndsAt?: string | null;
  outcome?: string | null;
  resolvedAt?: string | null;
  statement?: string;
  confidence?: number | null;
}): Entry {
  const prediction: Record<string, unknown> = {
    schemaVersion: 2,
    id: `${overrides.id}-pred`,
    entryId: overrides.id,
    createdAt: new Date(NOW - 10 * DAY).toISOString(),
    statement: overrides.statement ?? "They will reply within a day.",
    targetOutcome: "",
    windowEndsAt: overrides.windowEndsAt ?? null,
    confidence: overrides.confidence ?? null,
    resolutionRule: null,
    direction: null,
    contextTag: null,
    outcome: overrides.outcome ?? null,
    resolvedAt: overrides.resolvedAt ?? null,
    notes: null,
  };
  return {
    id: overrides.id,
    createdAt: new Date(NOW - 12 * DAY).toISOString(),
    title: `Reflection ${overrides.id}`,
    messages: [],
    status: "complete",
    mode: "full",
    summary: null,
    prediction,
  } as unknown as Entry;
}

describe("selectOverduePredictions", () => {
  it("returns nothing before the mount-time clock snapshot exists", () => {
    expect(selectOverduePredictions([entryWithPrediction({ id: "a", windowEndsAt: new Date(NOW - DAY).toISOString() })], null)).toEqual([]);
  });

  it("selects only unresolved predictions whose window has passed", () => {
    const entries = [
      entryWithPrediction({ id: "future", windowEndsAt: new Date(NOW + DAY).toISOString() }),
      entryWithPrediction({ id: "resolved", windowEndsAt: new Date(NOW - DAY).toISOString(), resolvedAt: new Date(NOW - 3600_000).toISOString() }),
      entryWithPrediction({ id: "scored", windowEndsAt: new Date(NOW - DAY).toISOString(), outcome: "happened" }),
      entryWithPrediction({ id: "unscheduled" }), // no window — not time-testable
      entryWithPrediction({ id: "bad-date", windowEndsAt: "not-a-date" }),
      entryWithPrediction({ id: "overdue", windowEndsAt: new Date(NOW - 2 * DAY).toISOString() }),
    ];
    const items = selectOverduePredictions(entries, NOW);
    expect(items.map((i) => i.entryId)).toEqual(["overdue"]);
    expect(items[0].daysOverdue).toBe(2);
  });

  it("sorts most-overdue first and caps at five", () => {
    const entries = [1, 2, 3, 4, 5, 6, 7].map((n) =>
      entryWithPrediction({ id: `p${n}`, windowEndsAt: new Date(NOW - n * DAY).toISOString() }),
    );
    const items = selectOverduePredictions(entries, NOW);
    expect(items.length).toBe(5);
    expect(items[0].entryId).toBe("p7"); // 7 days overdue
    expect(items[4].entryId).toBe("p3");
  });
});

describe("OverduePredictions render", () => {
  const onResolve = () => {};
  const onOpen = () => {};

  it("renders nothing when there is nothing overdue", () => {
    const html = renderToString(createElement(OverduePredictions, { items: [], onResolve, onOpen }));
    expect(html).toBe("");
  });

  it("renders the overdue statement, confidence chip and three resolution buttons", () => {
    const items = selectOverduePredictions(
      [entryWithPrediction({ id: "x", windowEndsAt: new Date(NOW - 3 * DAY).toISOString(), confidence: 0.7 })],
      NOW,
    );
    const html = renderToString(createElement(OverduePredictions, { items, onResolve, onOpen }));
    expect(html).toContain("3 days overdue");
    expect(html).toContain("70%");
    expect(html).toContain("They will reply within a day.");
    expect((html.match(/>Happened</g) ?? []).length).toBe(1);
    expect((html.match(/>Partly</g) ?? []).length).toBe(1);
    expect((html.match(/>Didn&#x27;t happen</g) ?? []).length).toBe(1);
    expect(html).toContain("Open reflection");
  });
});
