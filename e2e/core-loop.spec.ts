import { test, expect } from "@playwright/test";
import { startQuick } from "./helpers";

// The core product loop, end to end:
//   Quick reflection (≈60–90s, three questions + optional prediction)
//   → due check-in surfaces on Home and in Check
//   → Reality Check records the outcome in under a minute
//   → the item leaves the due queue
//   → the learning dashboard reflects the new evidence
//
// Everything runs against the real IndexedDB store; nothing is mocked except
// the network (Quick is on-device by design, so no network is even used).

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

async function readEntries(page: import("@playwright/test").Page): Promise<Record<string, unknown>[]> {
  return page.evaluate(
    () =>
      new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const open = indexedDB.open("reflect");
        open.onerror = () => reject(open.error ?? new Error("failed to open database"));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("entries", "readonly");
          const request = tx.objectStore("entries").getAll();
          request.onsuccess = () => { db.close(); resolve(request.result); };
          request.onerror = () => { db.close(); reject(request.error); };
        };
      }),
  );
}

/** A completed reflection whose check-in is due today. */
function dueEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const date = today.toISOString().slice(0, 10);
  return {
    id: "due-entry-1",
    createdAt: new Date(Date.now() - 5 * 86400000).toISOString(),
    title: "Manager gave brief critical feedback",
    messages: [{ role: "user", content: "Manager gave brief critical feedback in standup." }],
    status: "complete",
    mode: "quick",
    reflectionEngine: "local",
    summary: {
      trace: {
        event: "Manager gave brief critical feedback in standup.",
        observations: ["Manager said 'needs more detail in handover'"],
        assumptions: ["They think I'm incompetent"],
        namedEmotion: "",
        alternativeInterpretations: ["Manager wanted quicker handovers"],
        intendedOutcome: "",
        intendedAction: "Ask manager for one concrete example",
        predictedOutcome: "They will give one example",
        followUpAt: date,
        followUpNote: null,
      },
      coreEmotion: "",
      underlyingTriggers: [],
      possibleBiases: [],
      otherPerspective: "Manager may see this as routine coaching.",
      balancedAssessment: "",
      cautionFlags: [],
      suggestedNextSteps: ["Ask manager for one concrete example"],
      hedgedDisclaimer: null,
    },
    ...overrides,
  };
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
});


test("Quick reflection completes with the simplified three-question flow", async ({ page }) => {
  await startQuick(page, "A friend replied much later than I expected.");

  // Question 1 was the intake line; the flow continues at question 2 — no
  // emotion, outcome or prediction-wording screens anywhere.
  await expect(page.getByText("Question 2 of 3")).toBeVisible();
  await page.locator('textarea[aria-label="What might you be assuming?"]').fill("They are avoiding me.");
  // The alternative explanation is an optional inline expansion, not a step.
  await page.getByRole("button", { name: /Another explanation/ }).click();
  await page.locator('textarea[aria-label="What is another plausible explanation?"]').fill("They were travelling.");
  await page.getByRole("button", { name: "Next →" }).click();

  await page.locator('textarea[aria-label="What will you do next?"]').fill("Ask them directly.");
  await page.getByRole("button", { name: "Next →" }).click();

  // Optional prediction step.
  await expect(page.getByText("What do you think will happen?")).toBeVisible();
  await page.locator('textarea[aria-label="What do you think will happen?"]').fill("They will reply tomorrow.");
  const probability = page.getByLabel("How likely? — probability");
  await expect(probability).toBeVisible();
  // An untouched slider stores no number (nothing is recorded until the user
  // chooses), so the complete-record assertion moves it first.
  await probability.fill("75");
  await expect(page.getByLabel("When will you know?")).toBeVisible();

  await page.getByRole("button", { name: /Finish & lock prediction/ }).click();

  // Completion state, then the prediction is stored complete and locked.
  await expect(page.getByTestId("reflection-complete")).toBeVisible();
  await expect(page.getByText("They will reply tomorrow.")).toBeVisible();

  const rows = await readEntries(page);
  expect(rows).toHaveLength(1);
  const summary = rows[0].summary as { trace: Record<string, unknown> };
  expect(summary.trace.event).toBe("A friend replied much later than I expected.");
  expect(summary.trace.assumptions).toEqual(["They are avoiding me."]);
  const prediction = rows[0].prediction as Record<string, unknown>;
  expect(prediction).toBeTruthy();
  expect(prediction.statement).toBe("They will reply tomorrow.");
  expect(typeof prediction.confidence).toBe("number");
  expect(prediction.windowEndsAt).toBeTruthy();
  expect(prediction.outcome).toBeNull();
});

test("Quick mode skips the prediction without penalty and Full keeps the deep process", async ({ page }) => {
  // Quick with skip
  await startQuick(page, "Skipped the prediction this time.");
  await page.locator('textarea[aria-label="What might you be assuming?"]').fill("Nothing much.");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.locator('textarea[aria-label="What will you do next?"]').fill("Let it go.");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "Skip prediction" }).click();
  await expect(page.getByTestId("reflection-complete")).toBeVisible();

  // Full mode still exposes the structured five-box hand-written process.
  // The button label depends on whether guided AI has unlocked (the completed
  // Quick reflection may already count as the hand-written one); both of the
  // unlocked labels below route to the local flow when clicked as written.
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: /Full reflection/ }).click();
  await page.getByPlaceholder(/What happened/i).fill("A deeper situation worth exploring.");
  await page.getByRole("button", { name: /Do it myself/ }).click();
  await expect(page.getByText("Box 1 · Event")).toBeVisible();
});

test("unfinished Quick reflection resumes at the first unanswered question", async ({ page }) => {
  await startQuick(page, "Half-written situation.");
  await page.locator('textarea[aria-label="What might you be assuming?"]').fill("They forgot on purpose.");
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(page.locator('textarea[aria-label="What will you do next?"]')).toBeVisible();

  // Leave mid-flow and come back through Home's continue section.
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: "Reflect", exact: true }).click();
  await expect(page.getByTestId("continue-reflection")).toBeVisible();
  await page.getByRole("button", { name: "Continue →" }).click();

  // Resumes on question 3 with prior answers intact.
  await expect(page.getByTestId("quick-reflection")).toBeVisible();
  await expect(page.locator('textarea[aria-label="What will you do next?"]')).toBeVisible();
});

test("due follow-up opens Reality Check and completing it clears the queue", async ({ page }) => {
  await seedEntries(page, [dueEntry()]);

  // Home leads with the due queue.
  await expect(page.getByTestId("due-queue")).toBeVisible();
  await expect(page.getByText("1 thing to check")).toBeVisible();
  // One h1 per screen: the due queue is the primary heading, so the
  // "start a reflection" heading steps down to h2 instead of leaving two.
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/thing to check/i);

  // Check is its own worklist, not a second copy of Home: the Check tab used
  // to render HomeView verbatim, so two of five nav destinations were identical
  // in the exact state a user spends most of their time in.
  await page.getByTestId("nav-check").click();
  await expect(page.getByTestId("check-view")).toBeVisible();
  await expect(page.getByTestId("check-view").getByText("1 thing to check")).toBeVisible();
  // The same question, reachable from the worklist.
  await expect(page.getByRole("button", { name: "Check what happened →" }).first()).toBeVisible();

  await page.getByRole("button", { name: "Check what happened →" }).first().click();

  // The dedicated Reality Check experience: Then + Now, not the old session.
  await expect(page.getByTestId("reality-check")).toBeVisible();
  await expect(page.getByText("Then", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("They think I'm incompetent")).toBeVisible();

  await page.getByLabel("What actually happened?").fill("They said the handover was mostly fine.");
  await page.getByLabel("What did you actually do?").fill("Asked for one concrete example.");
  await page.getByRole("button", { name: /^Unsupported/ }).click();
  await page.getByRole("button", { name: "Didn't happen" }).click();
  await page.getByLabel("What would you want to remember next time?").fill("Silence is not a verdict.");
  await page.getByRole("button", { name: "Record what happened" }).click();

  // One concise learning result and a clear Done action.
  await expect(page.getByTestId("reality-check-done")).toBeVisible();
  await expect(page.getByText(/didn.t hold|useful one/i).first()).toBeVisible();

  // The next check-in is pre-filled with verdict-aware timing and the reason is
  // shown, rather than offering an empty date field for the user to invent.
  // suggestFollowUp was implemented and tested but never reached this screen.
  await expect(page.getByTestId("next-check-reason")).toContainText(/check in 3 days/i);
  const suggestedInput = page.getByLabel("Next check-in date");
  await expect(suggestedInput).not.toHaveValue("");
  const suggested = await suggestedInput.inputValue();
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  expect(suggested >= todayIso).toBeTruthy();
  await page.getByRole("button", { name: "Schedule & finish" }).click();

  // The item left the due queue, and Home returns to the reflection-first
  // state (spec: once due follow-ups are done, Home goes back to normal).
  await expect(page.getByTestId("due-queue")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "What happened?" })).toBeVisible();

  // And the outcome landed in the write-once records, with the scheduled
  // follow-up travelling with it.
  const rows = await readEntries(page);
  const review = rows[0].longitudinalReview as Record<string, unknown>;
  expect(review.assumptionVerdict).toBe("unsupported");
  expect(review.actualOutcome).toContain("mostly fine");
  expect(review.calibrationNote).toContain("Silence is not a verdict");
  const savedSummary = rows[0].summary as { trace: { followUpAt?: string } };
  expect(savedSummary.trace.followUpAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test("Reality Check cannot score a prediction before its evaluation date", async ({ page }) => {
  const future = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const entry = dueEntry({
    id: "future-pred-1",
    prediction: {
      schemaVersion: 2,
      id: "pred-future",
      entryId: "future-pred-1",
      createdAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      statement: "They will give one example",
      targetOutcome: "They will give one example",
      windowEndsAt: future,
      confidence: 0.8,
      resolutionRule: null,
      direction: null,
      contextTag: null,
      outcome: null,
      resolvedAt: null,
      notes: null,
      withdrawnAt: null,
      scoringVersion: 2,
    },
  });
  await seedEntries(page, [entry]);

  await page.getByRole("button", { name: "Check what happened →" }).first().click();
  await expect(page.getByTestId("reality-check")).toBeVisible();

  // The outcome options are disabled until the window matures; only
  // "impossible to judge" stays open.
  const happened = page.getByRole("button", { name: "Happened", exact: true });
  await expect(happened).toBeDisabled();
  await expect(page.getByText(/opens for scoring on/i)).toBeVisible();

  await page.getByLabel("What actually happened?").fill("Still waiting to see.");
  await page.getByRole("button", { name: /^Supported/ }).click();
  await page.getByRole("button", { name: "Record what happened" }).click();
  await expect(page.getByTestId("reality-check-done")).toBeVisible();

  const rows = await readEntries(page);
  const prediction = rows[0].prediction as Record<string, unknown>;
  expect(prediction.outcome).toBeNull();
  expect(prediction.resolvedAt).toBeNull();
});

test("Learn leads with evidence-backed findings and honest empty states", async ({ page }) => {
  // Empty: no fabricated insights.
  await page.getByRole("button", { name: "Learn", exact: true }).click();
  await expect(page.getByTestId("learned-synthesis")).toBeVisible();
  await expect(page.getByText(/honest answer|no learning yet/i).first()).toBeVisible();

  // With two contradicting check-ins of the same assumption the learning card
  // appears and its weak evidence is labelled as such rather than dressed up.
  const base = dueEntry({ id: "ins-1" }) as Record<string, unknown>;
  const summary1 = JSON.parse(JSON.stringify(base.summary)) as Record<string, unknown>;
  const summary2 = JSON.parse(JSON.stringify(base.summary)) as Record<string, unknown>;
  const review = {
    actualActionTaken: "Asked for one concrete example",
    actualOutcome: "They said the handover was mostly fine",
    assumptionVerdict: "unsupported",
    calibrationNote: "Assumption one",
    reviewedAt: new Date().toISOString(),
    predictionRating: null,
    nextTimePrediction: null,
  };
  await seedEntries(page, [
    { ...base, id: "ins-1", summary: summary1, longitudinalReview: { ...review } },
    { ...base, id: "ins-2", title: "Second reflection", summary: summary2, longitudinalReview: { ...review } },
    { ...base, id: "ins-3", title: "Third reflection" },
  ]);

  await page.getByRole("button", { name: "Learn", exact: true }).click();
  await expect(page.getByTestId("learned-synthesis")).toBeVisible();
  await expect(page.getByText(/Based on \d+ check-in/).first()).toBeVisible();
  // Evidence tiers label tiny samples honestly (product behaviour change:
  // the old "weak evidence" badge became the tier label).
  await expect(page.getByText("too little evidence").first()).toBeVisible();
});

test("Learn keeps research detail behind a disclosure", async ({ page }) => {
  await page.getByRole("button", { name: "Learn", exact: true }).click();
  const research = page.locator("details").filter({ hasText: "Evidence & research details" });
  await expect(research.locator("summary")).toBeVisible();
  // Collapsed by default: no calibration stats on the primary surface.
  await expect(page.getByText(/Brier/).first()).toBeHidden();
  await research.locator("summary").click();
  await expect(page.getByText(/Brier|How reliable is Reflect/).first()).toBeVisible();
});

test("History filters find recurring situations without mutating entries", async ({ page }) => {
  await seedEntries(page, [dueEntry(), dueEntry({ id: "due-entry-2", title: "Second manager situation" })]);

  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByText("Manager gave brief critical feedback")).toBeVisible();

  await page.getByLabel("Search history").fill("manager");
  await expect(page.getByText("2 of 2 reflections")).toBeVisible();

  await page.getByRole("button", { name: "Clear" }).click();
  await page.getByLabel("Filter by mode").selectOption("quick");
  await expect(page.getByText(/2 of 2 reflections/)).toBeVisible();
  await page.getByLabel("Filter by review status").selectOption("reviewed");
  await expect(page.getByText("Nothing matches")).toBeVisible();

  // Stored rows untouched by filtering/search.
  const rows = await readEntries(page);
  expect(rows).toHaveLength(2);
  expect((rows[0].summary as { trace: { event: string } }).trace.event).toContain("critical feedback");
});

test("mobile-critical controls carry accessible labels at narrow width", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });

  // Navigation is labelled.
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();

  // SPA view swaps move focus into the new content and announce the view, so
  // keyboard users are not left on the nav button that was just clicked and
  // screen-reader users hear which screen they landed on.
  const announcement = page.locator("#main-content > .sr-only[aria-live]");
  await page.getByTestId("nav-learn").click();
  await expect(page.getByTestId("learned-synthesis")).toBeVisible();
  await expect(page.locator("#main-content")).toBeFocused();
  await expect(announcement).toHaveText(/Learn/);
  await page.getByTestId("nav-history").click();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await expect(page.locator("#main-content")).toBeFocused();
  await expect(announcement).toHaveText(/History/);
  // Quick reflection controls are all labelled at mobile width.
  await startQuick(page, "Small screen situation.");
  await page.locator('textarea[aria-label="What might you be assuming?"]').fill("It will be awkward.");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.locator('textarea[aria-label="What will you do next?"]').fill("Send the message.");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.locator('textarea[aria-label="What do you think will happen?"]').fill("They will reply same day.");
  await expect(page.getByLabel("How likely? — probability")).toBeVisible();
  await expect(page.getByLabel("When will you know?")).toBeVisible();
  await page.getByRole("button", { name: /Finish & lock prediction/ }).click();
  await expect(page.getByTestId("reflection-complete")).toBeVisible();

  // No accidental horizontal overflow on the completion screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
});

test("History stays responsive on a months-deep journal", async ({ page }) => {
  // The product's value is longitudinal — 150 reflections is the intended end
  // state, not an edge case. The row list must apply `content-visibility: auto`
  // so off-screen rows skip layout and paint. The class existed in the
  // stylesheet but was never applied, which made History — the screen the app
  // asks people to come back to — the slowest one in the product.
  const base = dueEntry();
  const rows = Array.from({ length: 150 }, (_, i) => ({
    ...base,
    id: `bulk-${i}`,
    title: `Bulk reflection number ${i}`,
    createdAt: new Date(Date.now() - i * 86400000).toISOString(),
  }));
  await seedEntries(page, rows);

  await page.getByTestId("nav-history").click();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await expect.poll(async () => page.getByRole("button", { name: /Delete Bulk reflection number 0/ }).count()).toBeGreaterThan(0);

  // The optimization is actually applied. The rule targets `.cv-list > *`, so
  // the property lands on the ROWS, not the container — assert on a row.
  const applied = await page.evaluate(() => {
    const container = document.querySelector(".cv-list");
    const row = container?.firstElementChild;
    if (!row) return "missing";
    return getComputedStyle(row).contentVisibility;
  });
  expect(applied).toBe("auto");

  // And the view re-renders without a timeout-class delay.
  const started = Date.now();
  await page.getByTestId("nav-check").click();
  await page.getByTestId("nav-history").click();
  await expect(page.getByText("Bulk reflection number 0").last()).toBeVisible();
  expect(Date.now() - started).toBeLessThan(20_000);
});

test("Quick reflection survives a reload through IndexedDB", async ({ page }) => {
  await startQuick(page, "Persistence across reload.");
  await page.locator('textarea[aria-label="What might you be assuming?"]').fill("It will vanish.");
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(page.getByText("Question 3 of 3")).toBeVisible();
  await expect(page.locator('textarea[aria-label="What will you do next?"]')).toBeVisible();
  // Let the debounced IndexedDB write land before reloading — the entry log
  // is the resume source, so the reload must see the just-typed answer.
  await page.waitForTimeout(600);

  await page.reload();
  await expect(page.getByTestId("continue-reflection")).toBeVisible();
  await page.getByRole("button", { name: "Continue →" }).click();
  await expect(page.getByTestId("quick-reflection")).toBeVisible();
  await expect(page.getByText("Question 3 of 3")).toBeVisible();
  await expect(page.locator('textarea[aria-label="What will you do next?"]')).toBeVisible();
});
