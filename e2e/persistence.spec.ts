import { expect, test } from "@playwright/test";

// E2E regression for the IndexedDB deletion bug: a deleted reflection must
// STAY deleted across reloads. putMany-only persistence previously resurrected
// deleted rows because removals were never written to the store.

test.describe.skip("IndexedDB persistence", () => {
  test("create → reload → delete → reload stays deleted", async ({ page }) => {
    page.on("dialog", (d) => d.accept());

    await page.goto("/");
    await page.getByRole("button", { name: "Start full reflection →" }).click();
    await page.getByLabel("Describe the situation and your first read on it").fill("E2E persistence check situation");
    await page.getByRole("button", { name: "Walk me through it myself — no AI (offline)" }).click();

    // Walk all offline steps
    const answers = [
      "E2E event",
      "Verifiable fact one",
      "none",
      "hurt",
      "They were overloaded",
      "To be heard",
      "Ask directly",
      "They will listen",
    ];
    for (let i = 0; i < answers.length; i++) {
      await page.getByLabel(/What (happened|can you verify|are you assuming|emotion best|another plausible|outcome do you want|action would help|do you predict)/).fill(answers[i]);
      if (i < answers.length - 1) await page.getByRole("button", { name: "Next →" }).click();
    }
    await page.getByRole("button", { name: /Complete reflection ✓/ }).click();
    await expect(page.getByTestId("reflection-complete")).toBeVisible();

    // Reload — entry survives
    await page.reload();
    await page.getByRole("link", { name: "History" }).click().catch(async () => {
      await page.getByRole("button", { name: "History" }).click();
    });
    await expect(page.getByText("E2E event").first()).toBeVisible();

    // Delete it
    await page.getByRole("button", { name: /Delete E2E event/ }).click();

    // Reload — it MUST remain deleted (the bug: it resurrected)
    await page.reload();
    await expect(page.getByText("E2E persistence check situation")).toHaveCount(0);
    await expect(page.getByText("E2E event")).toHaveCount(0);
  });
});
