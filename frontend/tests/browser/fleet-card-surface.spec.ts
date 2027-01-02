import { expect, test, type Page } from "@playwright/test"
import { mockFleet } from "./database-fleet-fixture"
import { hold } from "./database-fixture"
import { deployment, mockProject } from "./deploy-fixture"
import { mockOverview } from "./overview-fixture"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"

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
      // The host and the fleet arrive separately. Start checking the cards
      // once the overview has a project the reader can open.
      await page
        .getByRole("list", { name: "Deployment projects" })
        .getByRole("link")
        .first()
        .waitFor()
    },
    cards: "[data-slot=project-card]",
  },
]

for (const path of ["/deploy", "/"]) {
  test(`a live project at ${path} fills its placeholder and respects reduced motion`, async ({
    page,
  }) => {
    if (path === "/") await mockOverview(page, { deployments: [deployment] })
    else await mockProject(page)
    const fleet = hold()
    await page.route("**/api/v1/deploy/?view=fleet", async (route) => {
      await fleet.until
      await route.fallback()
    })
    await page.goto(path)
    const placeholder = page.locator('ul[aria-hidden="true"] > li > [data-slot=skeleton]').first()
    await expect(placeholder).toBeVisible()
    const before = (await placeholder.boundingBox())!
    fleet.release()
    const card = page.locator("[data-slot=project-card]").first()
    const edge = card.locator("[data-slot=border-beam]")
    await expect(edge).toBeVisible()
    await risen(page)
    const after = (await card.boundingBox())!
    expect(after.height).toBe(before.height)
    expect(after.width).toBeCloseTo(before.width, 0)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await expect(edge).toBeHidden()
    await expect(card.getByRole("link").first()).toBeVisible()
    expect((await card.boundingBox())!.height).toBe(after.height)
  })
}

test("starting a stopped database lights just its card and leaves the fleet open", async ({
  page,
}) => {
  const starting = hold()
  const server = await mockFleet(page, { fleet: { 2: { ok: false, state: "stopped" } } })
  server.answer("POST /databases/2/power", async () => {
    await starting.until
  })
  await page.goto("/databases")
  const card = page.locator("[data-card=database]").filter({
    has: page.getByRole("link", { name: "Open blog" }),
  })
  const edge = card.locator("[data-slot=border-beam]")
  await expect(card.getByRole("button", { name: "Start blog" })).toBeVisible()
  await expect(edge).toHaveCount(0)
  await risen(page)
  const before = (await card.boundingBox())!
  try {
    await card.getByRole("button", { name: "Start blog" }).click()
    await expect(card).toContainText("Starting…")
    await expect(edge).toBeVisible()
    expect((await card.boundingBox())!.height).toBe(before.height)
    await expect(page).toHaveURL(/\/databases$/)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await expect(edge).toBeHidden()
  } finally {
    starting.release()
  }
})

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

    // A background tab can finish loading before Playwright attaches. As on the repository
    // cards, have the document report its address and count navigations to catch double opens.
    const visits: string[] = []
    await page.context().route(destination, (route) => {
      if (route.request().isNavigationRequest()) visits.push(route.request().url())
      return route.fulfill({
        contentType: "text/html",
        body: `<script>
          new BroadcastChannel("fleet-card").postMessage(location.href)
          window.close()
        </script>`,
      })
    })
    for (const open of [
      () => surface.dispatchEvent("click", { ctrlKey: true }),
      () => name.click({ button: "middle" }),
    ]) {
      const arrival = page.evaluate(
        () =>
          new Promise<string>((resolve) => {
            const channel = new BroadcastChannel("fleet-card")
            channel.onmessage = ({ data }) => {
              channel.close()
              resolve(data)
            }
          }),
      )
      await open()
      expect(await arrival).toBe(destination)
      expect(visits.splice(0)).toEqual([destination])
      await expect.poll(() => page.context().pages().length).toBe(1)
      await expect(page).toHaveURL(list)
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
    test(`${fleet.name} keeps the actions, name and any filter on return`, async ({ page }) => {
      await fleet.open(page)
      const search = filter && page.getByLabel(filter)
      if (search && query) await search.fill(query)
      const cards = page.locator(fleet.cards)
      await expect(cards).toHaveCount(search ? 1 : 3)
      const card = cards.first()
      const menu = card.getByRole("button", { name: /^Actions for / })
      await menu.scrollIntoViewIfNeeded()
      await expectPressBox(menu)
      await menu.tap()
      await expect(page.getByRole("menu")).toBeVisible()
      await page.keyboard.press("Escape")
      const name = card.getByRole("link").first()
      const destination = await name.evaluate((a: HTMLAnchorElement) => a.href)
      if (fleet.name === "Databases") {
        // The database uses the surface around its short name for the rest of the target.
        await expect(name).toBeInViewport()
        const box = (await name.boundingBox())!
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 21)
      } else {
        await expectPressBox(name)
        await name.tap()
      }
      await expect(page).toHaveURL(destination)
      await page.goBack()
      if (search && query) await expect(search).toHaveValue(query)
      await expect(cards).toHaveCount(search ? 1 : 3)
      await expect(name).toHaveJSProperty("href", destination)
    })
  }
})
