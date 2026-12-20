import { expect, type Page } from "@playwright/test"

/** The same named tabs are in the view picker when the sheet is narrow. */
export async function openPageViews(page: Page) {
  const controls = page.locator('[data-slot="page-view-controls"]')
  await expect(controls).toBeVisible()
  const picker = controls.locator('[data-slot="page-view-picker"]')
  if ((await picker.isVisible()) && (await picker.getAttribute("aria-expanded")) !== "true") {
    await picker.click()
    await expect(page.locator('[data-slot="page-view-menu"]')).toBeVisible()
  }
}

export async function choosePageView(page: Page, name: string | RegExp, exact = false) {
  await openPageViews(page)
  await page.locator('[data-slot="page-view-list"]').getByRole("tab", { name, exact }).click()
}
