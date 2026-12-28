import { expect, test, type Page } from "@playwright/test"
import { mockFleet } from "./database-fleet-fixture"
import { mockProject } from "./deploy-fixture"
import { mockOverview } from "./overview-fixture"
import { expectPressBox } from "./press-box"

const fleets = [
  {
    name: "Deployments",
    open: async (page: Page) => {
      await mockProject(page, { showcase: true })
      await page.goto("/deploy")
    },
    cards: "[data-slot=project-card]",
    filter: "Search deployments",
    query: "api-production",
  },
  {
    name: "Databases",
    open: async (page: Page) => {
      await mockFleet(page)
      await page.goto("/databases")
    },
    cards: "[data-card=database]",
    filter: "Filter databases",
    query: "shop",
  },
  {
    name: "Overview",
    open: async (page: Page) => {
      await mockOverview(page)
      await page.goto("/")
    },
    cards: "[data-slot=project-card]",
  },
]

for (const fleet of fleets) {
  test(`${fleet.name} gives the card and its name one destination, leaving the menu alone`, async ({
    page,
  }) => {
    await fleet.open(page)
    const card = page.locator(fleet.cards).first()
    const name = card.getByRole("link").first()
    await expect(name).toBeVisible()
    const list = page.url()
    const destination = await name.evaluate((a: HTMLAnchorElement) => a.href)
    const surface = name.locator("..")
    await name.selectText()
    await surface.dispatchEvent("click")
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
      await name.innerText(),
    )
    await page.evaluate(() => window.getSelection()?.removeAllRanges())

    // Middle-clicked links can open a tab without an opener. Only its destination matters.
    await page
      .context()
      .route(destination, (route) =>
        route.fulfill({ contentType: "text/html", body: "<title>Detail</title>" }),
      )
    for (const open of [
      () => surface.dispatchEvent("click", { ctrlKey: true }),
      () => name.click({ button: "middle" }),
    ]) {
      const [tab] = await Promise.all([page.context().waitForEvent("page"), open()])
      await expect(tab).toHaveURL(destination)
      await tab.close()
    }

    await page.context().unroute(destination)
    await card.getByRole("button", { name: /^Actions for / }).click()
    await expect(page.getByRole("menu")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page).toHaveURL(list)
    await name.press("Enter")
    await expect(page).toHaveURL(destination)
  })
}

test.describe("fleet cards on touch", () => {
  test.use({
    viewport: { width: 320, height: 760 },
    hasTouch: true,
    contextOptions: { reducedMotion: "reduce" },
  })

  for (const fleet of fleets) {
    const { filter, query } = fleet
    if (!filter || !query) continue
    test(`${fleet.name} keeps the filtered fleet on return`, async ({ page }) => {
      await fleet.open(page)
      const search = page.getByLabel(filter)
      await search.fill(query)
      const card = page.locator(fleet.cards)
      await expect(card).toHaveCount(1)
      const menu = card.getByRole("button", { name: /^Actions for / })
      await menu.scrollIntoViewIfNeeded()
      await expectPressBox(menu)
      await menu.tap()
      await expect(page.getByRole("menu")).toBeVisible()
      await page.keyboard.press("Escape")
      const name = card.getByRole("link").first()
      const destination = await name.evaluate((a: HTMLAnchorElement) => a.href)
      await name.tap()
      await expect(page).toHaveURL(destination)
      await page.goBack()
      await expect(search).toHaveValue(query)
      await expect(card).toHaveCount(1)
    })
  }
})
