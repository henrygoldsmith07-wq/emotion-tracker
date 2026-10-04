import { expect, type Page } from "@playwright/test";

// Shared e2e helpers. Kept here so specs cannot drift apart on the same
// flow (the mobile spec already lacked assertions its sibling had).

/** Start a Quick reflection through the real entry form. The intake line IS
 *  question 1 ("What happened?"), so the flow resumes at question 2. */
export async function startQuick(page: Page, situation: string): Promise<void> {
  await page.getByRole("button", { name: /Quick reflection/ }).first().click();
  await expect(page.getByPlaceholder("What happened?")).toBeVisible();
  await page.getByPlaceholder("What happened?").fill(situation);
  await page.getByRole("button", { name: /Start by hand →|Start quick reflection →/ }).click();
  await expect(page.getByTestId("quick-reflection")).toBeVisible();
}

/** Assert the document has no page-level horizontal overflow. */
export async function expectNoOverflow(page: Page, surface: string, width: number): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow, `${surface} overflows at ${width}px`).toBe(false);
}
