import { expect, test } from "@playwright/test";
import { startQuick } from "./helpers";

// E2E regression for the IndexedDB deletion bug: a deleted reflection must
// STAY deleted across reloads. putMany-only persistence previously resurrected
// deleted rows because removals were never written to the store. This spec
// was disabled during the localStorage → IndexedDB move; it is re-enabled
// against the current entry-form flow because untested deletion semantics is
// exactly where data-loss bugs hide. Store state is polled rather than slept
// on, so the test stays deterministic and well inside the per-test timeout.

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

test.describe("IndexedDB persistence", () => {
  test("create → reload → delete → reload stays deleted", async ({ page }) => {
    page.on("dialog", (d) => d.accept());
    await page.goto("/");
    await page.evaluate(() => localStorage.clear());

    // Create a reflection through the real flow (Quick, the default path).
    await startQuick(page, "E2E persistence check situation");
    await page.locator('textarea[aria-label="What might you be assuming?"]').fill("This will get deleted.");
    await page.getByRole("button", { name: "Next →" }).click();
    await page.locator('textarea[aria-label="What will you do next?"]').fill("Delete it later.");
    await page.getByRole("button", { name: "Next →" }).click();
    await page.getByRole("button", { name: "Skip prediction" }).click();
    await expect(page.getByTestId("reflection-complete")).toBeVisible();

    // The write lands in IndexedDB (polled, not slept on).
    await expect.poll(async () => (await readEntries(page)).length, { timeout: 10_000 }).toBe(1);

    // Reload — the entry survives.
    await page.reload();
    await expect.poll(async () => (await readEntries(page)).length, { timeout: 10_000 }).toBe(1);

    // Delete it through History. No confirm dialog fires — the delete is
    // immediate and reversible through the undo toast, which is asserted in the
    // next test. (A second dialog handler here would throw "Cannot accept
    // dialog which is already handled".)
    await page.getByTestId("nav-history").click();
    await expect(page.getByText("E2E persistence check situation")).toBeVisible();
    await page.getByRole("button", { name: /Delete E2E persistence check situation/ }).click();
    await expect(page.getByText("E2E persistence check situation")).toHaveCount(0);

    // The removal is written before the reload (polled, not slept on).
    await expect.poll(async () => (await readEntries(page)).length, { timeout: 10_000 }).toBe(0);

    // Reload — it MUST remain deleted (the bug: rows resurrected).
    await page.reload();
    await expect.poll(async () => (await readEntries(page)).length, { timeout: 10_000 }).toBe(0);
    await page.getByTestId("nav-history").click();
    await expect(page.getByText("E2E persistence check situation")).toHaveCount(0);
    await expect(page.getByText("This will get deleted.")).toHaveCount(0);
  });

  test("undo restores a deleted reflection and the restore persists", async ({ page }) => {
    page.on("dialog", (d) => d.accept());
    await page.goto("/");
    await page.evaluate(() => localStorage.clear());
    await startQuick(page, "Undo restores this one");
    await page.locator('textarea[aria-label="What might you be assuming?"]').fill("It will vanish.");
    await page.getByRole("button", { name: "Next →" }).click();
    await page.locator('textarea[aria-label="What will you do next?"]').fill("Test undo.");
    await page.getByRole("button", { name: "Next →" }).click();
    await page.getByRole("button", { name: "Skip prediction" }).click();
    await expect(page.getByTestId("reflection-complete")).toBeVisible();
    await expect.poll(async () => (await readEntries(page)).length, { timeout: 10_000 }).toBe(1);

    await page.getByTestId("nav-history").click();
    await page.getByRole("button", { name: /Delete Undo restores this one/ }).click();
    await expect(page.getByText("Reflection deleted.")).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Undo restores this one")).toBeVisible();

    // The restore is written too — undo must survive a reload.
    await expect.poll(async () => (await readEntries(page)).length, { timeout: 10_000 }).toBe(1);
    await page.reload();
    await expect.poll(async () => (await readEntries(page)).length, { timeout: 10_000 }).toBe(1);
    await page.getByTestId("nav-history").click();
    await expect(page.getByText("Undo restores this one")).toBeVisible();
  });
});
