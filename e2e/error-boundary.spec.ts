import { expect, test } from "@playwright/test";
import { startQuick } from "./helpers";

// The crash page is a promise to a user mid-panic: their journal is NOT gone.
// These tests trigger a real render error and verify the three things the
// boundary promises -- the journal survives in IndexedDB, the copy says so,
// and reload recovers. Catching the pageerror is required: Playwright fails a
// test on an uncaught exception otherwise.

test.describe("render error boundary", () => {
  test("a render crash preserves the journal and reload recovers it", async ({ page }) => {
    page.on("pageerror", () => { /* the triggered crash; asserted below */ });
    await page.goto("/");
    await page.evaluate(() => localStorage.clear());

    // Write a real reflection first, so "your journal is untouched" is a claim
    // that can be falsified.
    await startQuick(page, "Crash recovery situation");
    await page.locator('textarea[aria-label="What might you be assuming?"]').fill("It will fail to render.");
    await page.getByRole("button", { name: "Next →" }).click();
    await page.locator('textarea[aria-label="What will you do next?"]').fill("Reload and check.");
    await page.getByRole("button", { name: "Next →" }).click();
    await page.getByRole("button", { name: "Skip prediction" }).click();
    await expect(page.getByTestId("reflection-complete")).toBeVisible();

    const before = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open("reflect");
        open.onerror = () => reject(open.error ?? new Error("open failed"));
        open.onsuccess = () => resolve(open.result);
      });
      const count = await new Promise<number>((resolve, reject) => {
        const tx = db.transaction("entries", "readonly");
        const req = tx.objectStore("entries").count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return count;
    });
    expect(before).toBeGreaterThanOrEqual(1);

    // Trigger a genuine render-phase error, the kind the boundary exists for:
    // HistoryView formats each entry's date during render (monthLabel), so
    // breaking date formatting makes a real React render throw — not a fake
    // event-listener throw, which never enters React's render phase and would
    // not exercise the boundary at all.
    await page.getByTestId("nav-history").click();
    await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
    await page.evaluate(() => {
      const proto = Date.prototype as unknown as { toLocaleDateString: () => string };
      proto.toLocaleDateString = () => {
        throw new Error("test-triggered render failure");
      };
    });
    // Force a re-render that reaches date formatting.
    await page.getByTestId("nav-reflect").click();
    await page.getByTestId("nav-history").click();

    await expect(page.getByRole("alert").filter({ hasText: "Something went wrong while rendering" })).toBeVisible();
    await expect(page.getByText(/journal is untouched/i)).toBeVisible();
    await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();

    // The promise is kept: IndexedDB still holds the entry after the crash.
    const after = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open("reflect");
        open.onerror = () => reject(open.error ?? new Error("open failed"));
        open.onsuccess = () => resolve(open.result);
      });
      const count = await new Promise<number>((resolve, reject) => {
        const tx = db.transaction("entries", "readonly");
        const req = tx.objectStore("entries").count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return count;
    });
    expect(after).toBe(before);

    // Reload recovers the app with the journal intact.
    await page.getByRole("button", { name: "Reload" }).click();
    await expect(page.getByRole("heading", { name: /thing to check|What happened/i }).first()).toBeVisible();
  });
});
