import { test, expect } from "@playwright/test";
import { expectNoOverflow, startQuick } from "./helpers";

// Mobile-first regression: the core loop must work at narrow widths with no
// page-level horizontal scrolling, at the widths real devices use.

const WIDTHS = [320, 375, 390, 430] as const;

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
});

for (const width of WIDTHS) {
  test(`no page-level horizontal overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });

    // Home
    await expect(page.getByRole("heading", { name: "What happened?" })).toBeVisible();
    await expectNoOverflow(page, "Home", width);

    // Quick Reflection
    await startQuick(page, `Small screen at ${width}.`);
    await expectNoOverflow(page, "Quick", width);

    // Learn
    await page.getByTestId("nav-learn").click();
    await expect(page.getByTestId("learned-synthesis")).toBeVisible();
    await expectNoOverflow(page, "Learn", width);

    // History (with the filter row)
    await page.getByTestId("nav-history").click();
    await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
    await expectNoOverflow(page, "History", width);

    // Settings
    await page.getByTestId("nav-settings").click();
    await expect(page.getByRole("heading", { name: /Settings|Privacy/i }).first()).toBeVisible();
    await expectNoOverflow(page, "Settings", width);
  });
}

test("primary actions stay reachable one-handed at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });

  // Nav is scrollable but visible and labelled.
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav).toBeVisible();

  // The Quick CTA is a real button with adequate touch target size.
  const cta = page.getByRole("button", { name: /Quick reflection/ }).first();
  await expect(cta).toBeVisible();
  const box = await cta.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(40);
});
