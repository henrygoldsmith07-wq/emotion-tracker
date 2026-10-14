import { test, expect } from "@playwright/test";

const SUMMARY = {
  trace: {
    event: "Manager gave brief critical feedback in standup.",
    observations: ["Manager said 'needs more detail in handover'"],
    assumptions: ["They think I'm incompetent"],
    namedEmotion: "shame",
    alternativeInterpretations: ["Manager wanted quicker handovers for the release"],
    intendedOutcome: "Feel competent and trusted in handovers",
    intendedAction: "Ask manager for one concrete example of good handover",
    predictedOutcome: "If I ask, they'll give one example and I'll feel clearer.",
    followUpAt: "2026-01-20",
    followUpNote: null,
  },
  coreEmotion: "shame",
  underlyingTriggers: ["Critical feedback in front of peers"],
  possibleBiases: [
    {
      type: "catastrophizing",
      description: "This interpretation may involve catastrophizing; the short delay was read as permanent rejection.",
      evidenceFor: ["User said 'it will ruin everything'"],
      evidenceAgainst: ["No evidence the delay is permanent"],
      confidence: 0.7,
    },
  ],
  otherPerspective: "Manager may see this as routine coaching.",
  balancedAssessment: "Feedback was blunt but not personal.",
  cautionFlags: [],
  suggestedNextSteps: ["Ask for an example"],
  hedgedDisclaimer: "These are tentative readings, not diagnoses; weigh them against the evidence listed.",
};

const SITUATION = "Manager gave brief critical feedback in standup.";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("first-run onboarding explains the contract without blocking the start action", async ({ page }) => {
  const panel = page.getByTestId("onboarding-panel");
  await expect(panel).toBeVisible();

  // Heading outline: the onboarding title is the page's only h1 on a first
  // run, and it must not sit at a lower level than the view below it.
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1, name: "How Reflect earns its answers" })).toBeVisible();

  // It states what makes evidence possible, not a feature tour.
  await expect(panel).toContainText("this is a notebook, not a clinician.");
  await expect(panel).toContainText(/no streak/i);

  // Non-blocking by design: the primary action is still right there and usable.
  await page.getByRole("button", { name: "Full reflection →" }).click();
  await expect(panel).toHaveCount(0);

  // Navigating away does not count as dismissing it.
  await page.getByTestId("nav-reflect").click();
  await expect(panel).toBeVisible();

  // Dismissing sticks across a reload.
  await panel.getByRole("button", { name: "Got it" }).click();
  await expect(panel).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("onboarding-panel")).toHaveCount(0);
});

test("first reflection keeps the primary start action usable", async ({ page }) => {
  await page.getByRole("button", { name: "Full reflection →" }).click();
  const box = page.getByPlaceholder(/What happened/i);
  await box.fill("A friend replied much later than I expected.");

  const startByHand = page.getByRole("button", { name: "Start by hand →" });
  await expect(startByHand).toBeEnabled();
  await startByHand.click();

  // The hand-written flow opens on the first of the five boxes. (This used to
  // assert on /Offline guided reflection/i, a string that no component has ever
  // rendered — the assertion was added together with the change that broke the
  // unit tests, so the whole e2e suite was skipped and never surfaced it.)
  await expect(page.getByText("Box 1 · Event")).toBeVisible();
});

async function startReflection(page: import("@playwright/test").Page) {
  // Home CTA opens NewEntryForm
  await page.getByRole("button", { name: "Full reflection →" }).click();
  const box = page.getByPlaceholder(/What happened/i);
  await expect(box).toBeVisible();
  await box.fill(SITUATION);
  await page.getByRole("button", { name: /Start full reflection/ }).click();
}

/** Write rows straight into the entries store the app actually reads. */
async function seedEntries(page: import("@playwright/test").Page, rows: unknown[]) {
  await page.evaluate(async (payload) => {
    // Clearing the legacy key too: the app still migrates it on load, and a
    // stale value would re-seed rows the test is about to delete.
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
}

/** Read every entry back out of IndexedDB — the store the app really uses. */
async function readEntries(page: import("@playwright/test").Page): Promise<unknown[]> {
  return page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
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

// ReflectJob guardrail: guided AI stays off until 3 hand-written entries.
//
// These rows must go into IndexedDB, not localStorage. Canonical reflection data
// lives in IndexedDB (see page.tsx); localStorage only carries tiny settings.
// Seeding localStorage therefore produced no entries at all, the guard never
// unlocked, and every test using this helper failed on "Start full reflection"
// never appearing — a silent no-op rather than an obvious error. It went
// unnoticed because the unit tests had been failing, so CI skipped e2e
// entirely.
async function seedHandwrittenEntries(page: import("@playwright/test").Page, n = 3) {
  await seedEntries(
    page,
    Array.from({ length: n }, (_, i) => ({
      id: `hand-seed-${i + 1}`,
      createdAt: new Date(Date.now() - (n - i) * 86400000).toISOString(),
      title: `Hand-written seed ${i + 1}`,
      messages: [{ role: "user", content: `Hand-written situation ${i + 1}: what happened by hand` }],
      status: "complete",
      summary: null,
      reflectionEngine: "local",
    })),
  );
  await page.reload();
}

test("local-only mode routes an unlocked reflection into the hand-written flow", async ({ page }) => {
  await seedHandwrittenEntries(page, 3);

  let apiCalls = 0;
  await page.route("**/api/reflect", async (route) => {
    apiCalls += 1;
    await route.abort();
  });

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const localOnly = page.getByRole("checkbox", { name: "Local-only mode" });
  await expect(localOnly).not.toBeChecked();
  await localOnly.check();

  await page.getByRole("button", { name: "Reflect", exact: true }).click();
  await page.getByRole("button", { name: "Full reflection →" }).click();
  await expect(page.getByText(/Local-only mode is on/i)).toBeVisible();
  await page.getByPlaceholder(/What happened/i).fill("I want this reflection to stay entirely on-device.");
  await page.getByRole("button", { name: "Start by hand →" }).click();

  await expect(page.getByText("Box 1 · Event")).toBeVisible();
  expect(apiCalls).toBe(0);
});

test("guided intake warns before sending sensitive initial text", async ({ page }) => {
  await seedHandwrittenEntries(page, 3);

  let apiCalls = 0;
  await page.route("**/api/reflect", async (route) => {
    apiCalls += 1;
    await route.abort();
  });

  await page.getByRole("button", { name: "Full reflection →" }).click();
  const box = page.getByPlaceholder(/What happened/i);
  const sensitive = "Please email me at private.person@example.com about what happened.";
  await box.fill(sensitive);

  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toMatch(/send this text/i);
    await dialog.dismiss();
  });
  await page.getByRole("button", { name: "Start full reflection →" }).click();

  await expect(box).toHaveValue(sensitive);
  expect(apiCalls).toBe(0);
});

test("hand-written reflection resumes from the last completed box", async ({ page }) => {
  await page.getByRole("button", { name: "Full reflection →" }).click();
  const situation = "A friend replied much later than I expected.";
  await page.getByPlaceholder(/What happened/i).fill(situation);
  await page.getByRole("button", { name: "Start by hand →" }).click();

  await expect(page.getByText(`Situation: ${situation}`)).toBeVisible();
  await expect(page.getByText("Box 1 · Event")).toBeVisible();
  await page.getByRole("textbox", { name: "What can you verify actually happened?" }).fill("They replied the next afternoon.");
  await page.getByRole("textbox", { name: "What emotion best describes your reaction?" }).fill("worried");
  await page.getByRole("button", { name: "Next box →" }).click();
  await expect(page.getByText("Box 2 · Assumptions")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "What are you assuming?" })).toBeVisible();

  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: "Reflect", exact: true }).click();
  await expect(page.getByTestId("continue-reflection")).toBeVisible();
  await page.getByRole("button", { name: "Continue →" }).click();

  await expect(page.getByText("Box 2 · Assumptions")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "What are you assuming?" })).toBeVisible();
});

test("completed hand-written reflection opens its five-box summary instead of restarting", async ({ page }) => {
  await page.getByRole("button", { name: "Full reflection →" }).click();
  const situation = "I got short feedback on a piece of work.";
  await page.getByPlaceholder(/What happened/i).fill(situation);
  await page.getByRole("button", { name: "Start by hand →" }).click();

  // Event box
  await page.getByRole("textbox", { name: "What can you verify actually happened?" }).fill("They said the introduction needs more evidence.");
  await page.getByRole("textbox", { name: "What emotion best describes your reaction?" }).fill("disappointed");
  await page.getByRole("button", { name: "Next box →" }).click();

  // Assumptions box
  await page.getByRole("textbox", { name: "What are you assuming?" }).fill("They think the whole piece is poor.");
  await page.getByRole("button", { name: "Next box →" }).click();

  // Alternatives box
  await page.getByRole("textbox", { name: "What's another plausible explanation?" }).fill("They may only be commenting on the introduction.");
  await page.getByRole("button", { name: "Next box →" }).click();

  // Action box keeps the richer trace as supporting fields inside one top-level box.
  await page.getByRole("textbox", { name: "What outcome do you want?" }).fill("Know exactly what to improve.");
  await page.getByRole("textbox", { name: "What action would help?" }).fill("Ask which evidence would strengthen the introduction.");
  await page.getByRole("textbox", { name: "What do you predict will happen?" }).fill("They will give one or two concrete examples.");
  await page.getByRole("button", { name: "Next box →" }).click();

  await expect(page.getByText("Box 5 · Follow-up")).toBeVisible();
  await page.getByRole("button", { name: "Complete reflection ✓" }).click();

  // The completion state — a clear "you're done", not another form to inspect.
  await expect(page.getByTestId("reflection-complete")).toBeVisible();
  await expect(page.getByText("That’s it — you’re done.")).toBeVisible();
  await expect(page.getByText("Ask which evidence would strengthen the introduction.")).toBeVisible();

  // Full evidence is one explicit action away.
  await page.getByRole("button", { name: "View full evidence" }).click();
  await expect(page.getByText("Five boxes — structured trace")).toBeVisible();
  await expect(page.getByText(situation)).toBeVisible();
  // Scoped to the summary section: the same sentence also appears in the
  // evidence panel, and this assertion is about the five-box summary showing it.
  await expect(
    page.getByLabel("Five boxes — structured trace").getByText("Ask which evidence would strengthen the introduction."),
  ).toBeVisible();
});

test("history deletion offers a working undo", async ({ page }) => {
  await seedHandwrittenEntries(page, 1);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByText("Hand-written seed 1")).toBeVisible();

  // No native confirm: the toast already offers an undo, so a blocking dialog
  // that itself said "you can undo" was redundant twice over.
  await page.getByRole("button", { name: "Delete Hand-written seed 1" }).click();
  await expect(page.getByText("Hand-written seed 1")).toHaveCount(0);
  await expect(page.getByText("Reflection deleted.")).toBeVisible();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Hand-written seed 1")).toBeVisible();
});

// privacy.ts declared the full boundary and was never rendered anywhere. The
// promise was in prose; the declaration lived in a module only tests could see.
test("Settings shows the privacy boundary rather than asserting it", async ({ page }) => {
  // A reflection is needed for the per-send column to state its real caps.
  await seedEntries(page, [
    {
      id: "e-boundary-1",
      createdAt: new Date().toISOString(),
      title: "Boundary check",
      messages: [{ role: "user", content: "hello" }],
      status: "complete",
      reflectionEngine: "local",
      summary: SUMMARY,
    },
  ]);
  await page.reload();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const panel = page.getByTestId("data-boundary");
  await expect(panel).toBeVisible();

  await expect(panel.getByText("Runs on this device")).toBeVisible();
  await expect(panel.getByText(/vault encryption/i)).toBeVisible();
  await expect(panel.getByText(/capped at 40 messages/i)).toBeVisible();

  // With local-only on, the app says nothing can be sent at all.
  await page.getByLabel("Local-only mode").check();
  await expect(panel.getByText(/Nothing\. Local-only mode is on/)).toBeVisible();
});

test("create reflection → receive structured output → inspect evidence", async ({ page }) => {
  await seedHandwrittenEntries(page, 3);
  await page.route("**/api/reflect", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    const messages = (body.messages ?? []) as { role: string }[];
    const assistantCount = messages.filter((m) => m.role === "assistant").length;
    if (assistantCount < 3) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ step: "question", question: `Question ${assistantCount + 1}: What was actually observed here?` }),
      });
    } else {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ step: "summary", summary: SUMMARY }) });
    }
  });

  await startReflection(page);

  // Answer each question until the summary lands. The composer is hidden
  // while a request is in flight, so wait for it before each answer; after the
  // summary the app lands on the completion state.
  const box = page.getByPlaceholder(/Answer one question/i);
  const send = page.getByRole("button", { name: "Send", exact: true });
  for (let i = 0; i < 4; i++) {
    if ((await page.getByTestId("reflection-complete").count()) > 0) break;
    await expect(box).toBeVisible({ timeout: 15_000 });
    await box.fill(`Answer ${i + 1}: what was observed and alternative readings`);
    await send.click();
    await page.waitForTimeout(500);
  }

  await expect(page.getByTestId("reflection-complete")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "View full evidence" }).click();
  await expect(page.getByText("Structured trace")).toBeVisible({ timeout: 10_000 });
  // Observation vs inference separation
  await expect(page.getByText(/Observations \(facts only\)/i)).toBeVisible();
  await expect(page.getByText(/Assumptions to check/i)).toBeVisible();
  // Evidence inspection. The evidence panel is collapsed by default — that is
  // the point of the redesign, the everyday summary is five boxes — so this
  // test has to actually inspect it, which is what it claims to do. Locators are
  // scoped to the disclosure so the assertion cannot accidentally match text
  // elsewhere on the page.
  const evidence = page.locator("details").filter({ hasText: "Evidence & reasoning" });
  await evidence.locator("summary").click();
  await expect(evidence.getByText(/Evidence-linked observations|Evidence for this reading/i).first()).toBeVisible();
  await expect(evidence.getByText(/Evidence against/i)).toBeVisible();
  // Hedged language contract
  await expect(evidence.getByText(/tentative readings, not diagnoses/i).first()).toBeVisible();
});

test("reject/correct interpretation and verify correction later", async ({ page }) => {
  // Corrections live in IndexedDB alongside the entries (moved from
  // localStorage earlier in the project's history). Seed the entries store
  // directly and read the corrections store back the same way.
  await seedEntries(page, [
    {
      id: "e-dismiss-1",
      createdAt: new Date().toISOString(),
      title: "Manager feedback",
      messages: [{ role: "user", content: "Manager said handover thin" }],
      status: "complete",
      reflectionEngine: "local",
      summary: SUMMARY,
    },
  ]);
  await page.reload();

  // Open the entry via History, then its full evidence
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByText("Manager feedback").first().click();
  await expect(page.getByText("Five boxes — structured trace")).toBeVisible();
  const evidence = page.locator("details").filter({ hasText: "Evidence & reasoning" });
  await evidence.locator("summary").click();
  await expect(page.getByText(/Patterns to consider/i)).toBeVisible();

  // Reject the interpretation
  await page.getByRole("button", { name: /Stop showing this pattern/i }).first().click();

  // Correction stored in IndexedDB with rich propagation fields
  const corrections = await page.evaluate(
    () =>
      new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const open = indexedDB.open("reflect");
        open.onerror = () => reject(open.error ?? new Error("failed to open database"));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("corrections", "readonly");
          const request = tx.objectStore("corrections").getAll();
          request.onsuccess = () => { db.close(); resolve(request.result); };
          request.onerror = () => { db.close(); reject(request.error); };
        };
      }),
  );
  expect(corrections.length).toBeGreaterThan(0);
  expect(String(corrections[0].key)).toContain("catastrophizing");
  expect(corrections[0].rejectedInterpretation ?? corrections[0].reason).toBeTruthy();
  expect(corrections[0].rejectedAt || corrections[0].timestamp).toBeTruthy();

  // Pattern hidden immediately
  await expect(page.getByText(/Patterns to consider/i)).not.toBeVisible({ timeout: 5000 });

  // Correction persists across reloads — rejected pattern must not resurface
  await page.reload();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByText("Manager feedback").first().click();
  await expect(page.getByText("Five boxes — structured trace")).toBeVisible();
  const evidence2 = page.locator("details").filter({ hasText: "Evidence & reasoning" });
  await evidence2.locator("summary").click();
  await expect(page.getByText(/Patterns to consider/i)).not.toBeVisible({ timeout: 5000 });
});

// Corrections used to be write-only from the user's side: stored, counted in
// two panels, and never once shown. These lock in that the claim, the reason,
// and the user's own corrected reading are all visible and persist.
test("corrections are visible to the user with the reason they gave", async ({ page }) => {
  await seedEntries(page, [
    {
      id: "e-ledger-1",
      createdAt: new Date().toISOString(),
      title: "Monday standup",
      messages: [{ role: "user", content: "He cut me off again in the meeting" }],
      status: "complete",
      reflectionEngine: "local",
      summary: SUMMARY,
    },
  ]);
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("reflect");
        open.onerror = () => reject(open.error ?? new Error("failed to open database"));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("corrections", "readwrite");
          tx.objectStore("corrections").put({
            key: "contradiction:e-ledger-1:e-ledger-2",
            kind: "contradiction",
            rejectedAt: "2026-01-05T00:00:00.000Z",
            timestamp: "2026-01-05T00:00:00.000Z",
            reason: "Different weeks entirely, not a contradiction.",
            rejectedInterpretation: "Two readings pull in opposite directions.",
          });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error ?? new Error("seed failed")); };
        };
      }),
  );
  await page.reload();

  await page.getByRole("button", { name: "Learn", exact: true }).click();
  const ledger = page.locator("details").filter({ hasText: "What you have corrected" });
  await expect(ledger).toBeVisible();
  await ledger.locator("summary").click();

  await expect(page.getByText("Two readings pull in opposite directions.")).toBeVisible();
  await expect(page.getByText(/Different weeks entirely/)).toBeVisible();

  // It survives a reload — the record of what Reflect changed is not ephemeral.
  await page.reload();
  await page.getByRole("button", { name: "Learn", exact: true }).click();
  await expect(page.locator("details").filter({ hasText: "What you have corrected" })).toBeVisible();
});

// A stored key had no way to be erased: forgetApiKey() existed and nothing
// called it, and the UI claimed the key was "stored at rest in this browser"
// when the default is memory-only.
test("a saved API key can actually be forgotten", async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem("reflectApiKey", "sk-or-test-key-not-real");
  });
  await page.reload();
  await page.getByRole("button", { name: "Settings", exact: true }).click();

  await expect(page.getByLabel("Remember on this device")).toBeChecked();
  await expect(page.getByText(/Saved in this browser's storage/)).toBeVisible();

  await page.getByRole("button", { name: "Forget key" }).click();

  await expect(page.getByLabel("Remember on this device")).not.toBeChecked();
  await expect(page.getByText(/Held in memory for this tab only/)).toBeVisible();
  const leftover = await page.evaluate(() => localStorage.getItem("reflectApiKey"));
  expect(leftover).toBeNull();
});

// docs/backup-design.md names browser eviction as the top risk to the thing
// that makes Reflect valuable, and nothing ever asked the browser to keep it.
test("Settings reports whether the journal is protected from eviction", async ({ page }) => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const panel = page.getByTestId("storage-protection");
  await expect(panel).toBeVisible();
  await expect(panel.getByText(/Storage protection/i)).toBeVisible();
  // The status line is one of the three honest outcomes, never a bare promise.
  await expect(
    panel.getByText(/stored persistently|stored best-effort|cannot tell whether your journal/i),
  ).toBeVisible();
});

test("export/delete privacy controls", async ({ page }) => {
  // Seeded into IndexedDB and verified there. This used to seed localStorage
  // and assert localStorage was emptied afterwards — which passed for the wrong
  // reason: the app never stored reflections there, so "deleted" was trivially
  // true and no entry was ever exercised.
  await seedEntries(page, [
    {
      id: "e-export-1",
      createdAt: new Date().toISOString(),
      title: "Exportable",
      messages: [{ role: "user", content: "private content export test" }],
      status: "complete",
      summary: null,
    },
  ]);
  await page.goto("/");
  await expect.poll(async () => (await readEntries(page)).length, { timeout: 10_000 }).toBe(1);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByText(/Privacy · Export · Encryption/i)).toBeVisible({ timeout: 5000 });
  // These labels drifted from the buttons PrivacyBar actually renders
  // ("Export JSON (readable)" / "Delete reflection data"). The suite had not
  // been able to run since the unit tests started failing, so the drift was
  // never caught.
  await expect(page.getByRole("button", { name: "Export JSON (readable)" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete reflection data" })).toBeVisible();

  page.on("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Delete reflection data" }).click();
  await expect.poll(async () => (await readEntries(page)).length, { timeout: 10_000 }).toBe(0);
});

// The boundary panel is the product's privacy promise made visible. It must
// disclose the one credential that the reflection vault does NOT cover — a
// remembered API key sits in localStorage as plaintext so it can be sent — or
// a user reading about AES-GCM vault encryption has no way to know their
// provider key is the single thing it leaves out.
test("the boundary panel discloses that a remembered API key is not vault-encrypted", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.getByRole("button", { name: "Settings", exact: true }).click();

  const panel = page.getByTestId("data-boundary");
  await expect(panel).toBeVisible();

  // No key remembered yet (session-first default) — no warning about a stored key.
  await expect(page.getByTestId("api-key-storage-note")).toHaveCount(0);

  // Enter a key AND opt into device storage: now there IS a plaintext key on disk.
  await page.getByLabel("API key").fill("nvapi-test-key-for-disclosure");
  await page.getByRole("checkbox", { name: /Remember on this device/i }).check();

  const note = page.getByTestId("api-key-storage-note");
  await expect(note).toBeVisible();
  await expect(note).toContainText(/plaintext/i);
  // It must name the vault explicitly — that contrast is the whole point.
  await expect(note).toContainText(/not.*covered by the reflection vault/i);
  // And the way out.
  await expect(note).toContainText(/Remember on this device/i);

  // Opting out removes the disclosure, because the key is then memory-only.
  await page.getByRole("checkbox", { name: /Remember on this device/i }).uncheck();
  await expect(page.getByTestId("api-key-storage-note")).toHaveCount(0);
});

// The reminder policy existed and was tested; nothing delivered a reminder, so
// the setting could not be offered honestly. It can now.
test("the follow-up reminder is opt-in and states its own limits", async ({ page }) => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const panel = page.getByTestId("reminder-settings");
  await expect(panel).toBeVisible();

  // Default off, and the copy says exactly what would be sent.
  await expect(panel.getByRole("checkbox")).not.toBeChecked();
  await expect(panel.getByText(/only when a prediction or check-in you already wrote has come due/i)).toBeVisible();
  await expect(panel.getByText(/never to encourage you to write more/i)).toBeVisible();
  await expect(panel.getByText(/shows a count and nothing else/i)).toBeVisible();
});

test("AI-provider failure shows error and allows retry", async ({ page }) => {
  await seedHandwrittenEntries(page, 3);
  let called = 0;
  await page.route("**/api/reflect", async (route) => {
    called++;
    if (called === 1) {
      await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Claude did not return a structured response" }) });
    } else {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ step: "question", question: "Retry question: what was observed?" }) });
    }
  });

  await startReflection(page);

  // First request fails — error surfaces to the user, not silently swallowed
  await expect(page.getByText(/Claude did not return a structured response|Something went wrong/i).first()).toBeVisible({ timeout: 10_000 });

  // Failures never auto-retry (a transient error must not loop against the
  // paid API): the user gets an explicit Try again action instead.
  const retry = page.getByRole("button", { name: /Try again/i });
  await expect(retry).toBeVisible({ timeout: 10_000 });
  await retry.click();

  // The retried request succeeds and the question appears — no duplicated
  // user message, the same in-flight turn resumes.
  await expect(page.getByText("Retry question: what was observed?")).toBeVisible({ timeout: 10_000 });
});

// The guided path used to enforce corrections only AFTER the fact: the client
// checked the model's answer and threw it away, making the user retry. The
// server-side preventive half (prompt hint + finalizeSummary check) existed
// but was dead code because the route was never sent the corrections. This
// locks the request itself carrying them.
test("guided AI is told which interpretations the user rejected", async ({ page }) => {
  await seedHandwrittenEntries(page, 3);

  let sentCorrections: unknown;
  await page.route("**/api/reflect", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (body.corrections !== undefined) sentCorrections = body.corrections;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ step: "question", question: "What was actually observed here?" }),
    });
  });

  // A correction the user made on the Patterns panel.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("reflect");
        open.onerror = () => reject(open.error ?? new Error("failed to open database"));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("corrections", "readwrite");
          tx.objectStore("corrections").put({
            key: "assumption:they think i am incompetent",
            kind: "assumption",
            rejectedAt: "2026-02-01T00:00:00.000Z",
            timestamp: "2026-02-01T00:00:00.000Z",
            rejectedInterpretation: "They think I am incompetent",
            reason: "No evidence for this at all.",
          });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error ?? new Error("seed failed")); };
        };
      }),
  );
  await page.reload();

  await startReflection(page);
  await expect(page.getByText("What was actually observed here?")).toBeVisible({ timeout: 10_000 });

  // The rejected reading travelled with the request, so the model can avoid it
  // instead of being corrected after the fact.
  expect(sentCorrections).toBeTruthy();
  const sent = JSON.stringify(sentCorrections);
  expect(sent).toContain("They think I am incompetent");
  expect(sent).toContain("No evidence for this at all.");
});

// An accepted reading is the OPPOSITE verdict. Sending it as "do not repeat"
// would invert the user's decision, so it must never ride along.
test("an accepted reading is never sent as a rejected one", async ({ page }) => {
  await seedHandwrittenEntries(page, 3);

  let sentCorrections: unknown = "not-set";
  await page.route("**/api/reflect", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    sentCorrections = body.corrections;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ step: "question", question: "What was actually observed here?" }),
    });
  });

  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("reflect");
        open.onerror = () => reject(open.error ?? new Error("failed to open database"));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("corrections", "readwrite");
          tx.objectStore("corrections").put({
            key: "insight:emotion:shame",
            kind: "accepted",
            rejectedAt: "2026-02-01T00:00:00.000Z",
            rejectedInterpretation: "Shame keeps recurring around deadlines.",
            reason: "User confirmed this reading.",
          });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error ?? new Error("seed failed")); };
        };
      }),
  );
  await page.reload();

  await startReflection(page);
  await expect(page.getByText("What was actually observed here?")).toBeVisible({ timeout: 10_000 });

  expect(sentCorrections).toBeUndefined();
});
