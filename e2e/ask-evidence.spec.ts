import { expect, test } from "@playwright/test";

// "Ask your evidence" is the product's most differentiating capability: a
// local, grounded answer engine over the user's own Reality Checks that
// refuses to invent patterns and always states its uncertainty. It had unit
// tests but no end-to-end coverage, so nothing proved the panel renders, the
// suggestion chips work, answers carry their counts, and the empty state stays
// empty in the running product.

async function seedEntries(page: import("@playwright/test").Page, rows: unknown[]) {
  await page.evaluate(async (payload) => {
    localStorage.removeItem("reflectEntries");
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("reflect");
      open.onerror = () => reject(open.error ?? new Error("failed to open database"));
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("entries", "readwrite");
        const store = tx.objectStore("entries");
        for (const row of payload as Record<string, unknown>[]) store.put(row);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error ?? new Error("seed transaction failed")); };
      };
    });
  }, rows);
  await page.reload();
}

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const summary = {
    trace: {
      event: "Manager gave brief critical feedback in standup.",
      observations: ["Manager said 'needs more detail in handover'"],
      assumptions: ["They think I'm incompetent"],
      namedEmotion: "shame",
      alternativeInterpretations: ["Manager wanted quicker handovers"],
      intendedOutcome: "Feel competent",
      intendedAction: "Ask manager for one concrete example",
      predictedOutcome: "They will give one example",
      followUpAt: null,
      followUpNote: null,
    },
    coreEmotion: "shame",
    underlyingTriggers: ["Critical feedback"],
    possibleBiases: [],
    otherPerspective: "Manager may see this as routine coaching.",
    balancedAssessment: "Feedback was blunt but not personal.",
    cautionFlags: [],
    suggestedNextSteps: [],
    hedgedDisclaimer: null,
  };
  return {
    id: "ask-1",
    createdAt: "2026-09-10T10:00:00.000Z",
    title: "Manager gave brief critical feedback",
    messages: [{ role: "user", content: "text" }],
    status: "complete",
    mode: "quick",
    reflectionEngine: "local",
    summary,
    longitudinalReview: {
      actualActionTaken: "Asked for one concrete example",
      actualOutcome: "They said the handover was mostly fine",
      assumptionVerdict: "unsupported",
      calibrationNote: "Silence is not a verdict",
      reviewedAt: "2026-09-12T10:00:00.000Z",
      predictionRating: null,
      nextTimePrediction: null,
    },
    prediction: null,
    ...overrides,
  };
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
});

test.describe("Ask your evidence", () => {
  test("answers an assumption question with counts, examples and uncertainty", async ({ page }) => {
    const e2 = entry({ id: "ask-2", title: "Second reflection" });
    (e2.summary as { trace: { assumptions: string[] } }).trace.assumptions = ["They think I'm incompetent"];
    await seedEntries(page, [entry(), e2]);

    await page.getByRole("button", { name: "Learn", exact: true }).click();
    const panel = page.getByTestId("ask-evidence");
    await expect(panel).toBeVisible();

    // Suggestion chips ask a full question with one click.
    await panel.getByRole("button", { name: /annoyed with me/i }).click();

    const answer = page.getByTestId("ask-answer");
    await expect(answer).toBeVisible();
    // Grounded in the data: names the assumption and states its counts.
    await expect(answer).toContainText(/think I.m incompetent/i);
    await expect(answer).toContainText(/checked/i);
    // Explicit uncertainty is always stated.
    await expect(answer).toContainText(/Association only|raw material|checked case/i);
    // Examples link back into the journal.
    await expect(answer.getByRole("button").first()).toBeVisible();
  });

  test("refuses to invent a pattern when there is no evidence", async ({ page }) => {
    await seedEntries(page, []);
    await page.getByRole("button", { name: "Learn", exact: true }).click();
    const panel = page.getByTestId("ask-evidence");
    await panel.getByLabel("Ask a question about your evidence").fill("What is my deepest fear?");
    await panel.getByRole("button", { name: "Ask" }).click();

    const answer = page.getByTestId("ask-answer");
    await expect(answer).toContainText(/not enough evidence/i);
    // No invented examples: the empty state stays empty.
    await expect(answer.getByRole("button")).toHaveCount(0);
  });

  test("every answer carries an uncertainty line", async ({ page }) => {
    await seedEntries(page, [entry()]);
    await page.getByRole("button", { name: "Learn", exact: true }).click();
    const panel = page.getByTestId("ask-evidence");
    await panel.getByRole("button", { name: /annoyed with me/i }).click();
    const answer = page.getByTestId("ask-answer");
    await expect(answer).toBeVisible();
    const uncertainty = await answer.locator("p").last().textContent();
    expect(uncertainty && uncertainty.length).toBeGreaterThan(0);
  });
});
