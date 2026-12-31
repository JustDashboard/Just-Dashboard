import { expect, test, type Route } from "@playwright/test"
import { expectToolFrame } from "./detail-frame"
import { risen } from "./risen"
import { DETAIL, STACK, mockStackDetail } from "./stack-detail-fixture"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * The stack's page as a place of its own (0.9.22): no rail of the other stacks
 * and no walk, the views in the address, the old addresses landing on the
 * views that took them in, and the workbenches held to the window. What each
 * view draws is `stack-detail.spec.ts`'s.
 */

test("the page is the stack alone: no rail beside it and no walk", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/stacks/${STACK}?tab=logs`)

  // The operator took the rail away on 10 Dec 2026, as the container's two
  // days before; the list is one press back.
  await expect(page.locator("[data-slot=host-identity]")).toContainText(STACK)
  await expect(page.locator("[data-slot=stack-rail]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Next stack" })).toHaveCount(0)
  await page.keyboard.press("Alt+ArrowDown")
  await expect(page).toHaveURL(new RegExp(`/docker/stacks/${STACK}\\?tab=logs$`))
  await page.locator("[data-slot=page-context]").getByRole("link", { name: "Stacks" }).click()
  await expect(page).toHaveURL(/\/docker\/stacks$/)
})

test("the views are in the address", async ({ page }) => {
  await mockStackDetail(page)
  const strip = page.getByRole("tablist", { name: `Views of ${STACK}` })
  await page.goto(`/docker/stacks/${STACK}`)
  await expect(strip.getByRole("tab")).toHaveText(["Overview", "Logs", "Files", "Compose"])
  await strip.getByRole("tab", { name: "Logs" }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/stacks/${STACK}\\?tab=logs$`))
  // The first view is the bare address.
  await strip.getByRole("tab", { name: "Overview" }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/stacks/${STACK}$`))
})

test("the old views' addresses land where they went", async ({ page }) => {
  await mockStackDetail(page)
  const strip = page.getByRole("tablist", { name: `Views of ${STACK}` })
  // Services was the Overview, Deploy preview and History are Compose's.
  for (const [old, now] of [
    ["services", "Overview"],
    ["preview", "Compose"],
    ["history", "Compose"],
  ] as const) {
    await page.goto(`/docker/stacks/${STACK}?tab=${old}`)
    await expect(strip.getByRole("tab", { name: now })).toHaveAttribute("data-state", "active")
  }
})

test("a stack with no directory has no Files", async ({ page }) => {
  await mockStackDetail(page, { detail: { ...DETAIL, workingDir: "" } })
  await page.goto(`/docker/stacks/${STACK}?tab=files`)
  const strip = page.getByRole("tablist", { name: `Views of ${STACK}` })
  await expect(strip.getByRole("tab", { name: "Overview" })).toHaveAttribute("data-state", "active")
  await expect(strip.getByRole("tab", { name: "Files" })).toHaveCount(0)
})

for (const name of ["Logs", "Files", "Compose"]) {
  test(`${name} fills the panel and expands in Focus`, async ({ page }) => {
    await mockStackDetail(page)
    const tab = name.toLowerCase()
    const read = page.waitForResponse(`**/api/v1/docker/stacks/${STACK}`)
    await page.goto(`/docker/stacks/${STACK}?tab=${tab}`)
    await read
    // The page's own view, not the workbench's views inside it.
    const panel = page.getByRole("tabpanel", { name, exact: true })
    await expect(panel).toBeVisible()
    // Logs and Files are tools; Compose is a page of groups that scrolls.
    await expectToolFrame(page, panel, { group: name !== "Compose" })
  })
}

test("a stack nothing here can act on says so on its line, not in a paragraph", async ({
  page,
}) => {
  await mockStackDetail(page, { detail: { ...DETAIL, managed: false } })
  await page.goto(`/docker/stacks/${STACK}`)
  const line = page.locator("[data-slot=host-identity]")
  // The reason is the fact's title, read on hover.
  await expect(line.getByTitle(/No compose file for this stack is reachable/)).toHaveText(
    "Read-only",
  )
  await expect(page.getByText("Read-only here")).toHaveCount(0)
  await expect(line.getByRole("button", { name: "Deploy" })).toHaveCount(0)
})

test("the line says only what is not the expected answer", async ({ page }) => {
  await mockStackDetail(page)
  await page.goto(`/docker/stacks/${STACK}`)
  const facts = page.locator("[data-slot=host-identity] [data-slot=fact]")
  await expect(facts.filter({ hasText: `/srv/${STACK}` })).toHaveCount(1)
  // compose.yaml is the name compose finds on its own.
  await expect(facts.filter({ hasText: "compose.yaml" })).toHaveCount(0)
  await expect(facts.filter({ hasText: "published" })).toHaveCount(0)
})

test("on a phone the stack's page is one pane with no rail", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/docker/stacks/${STACK}`)
  await expect(page.locator("[data-slot=host-identity]")).toContainText(STACK)
  await expect(page.locator("[data-slot=stack-rail]")).toHaveCount(0)
  const scroll = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(scroll).toBeLessThanOrEqual(0)
})

// D11: the active view lands where its placeholder stood.
for (const width of [390, 1440]) {
  test(`the content holds still while the stack is read at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockStackDetail(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(`**/api/v1/docker/stacks/${STACK}`, async (route) => {
      await held
      await route.fallback()
    })
    await page.goto(`/docker/stacks/${STACK}`)
    const waiting = page.locator("[data-slot=page-views-waiting] > div").last()
    await expect(waiting).toBeVisible()
    await risen(page)
    const identity = page.locator("[data-slot=host-identity]")
    const head = await identity.boundingBox()
    const before = (await waiting.boundingBox())!
    release()
    const panel = page.locator("[data-page-views=focus] > [data-state=active]")
    await expect(panel).toBeVisible()
    await risen(page)
    // The panel also holds the hover gutter. Measure where the readings land.
    const after = (await panel.locator(":scope > div").boundingBox())!
    expect(await identity.boundingBox()).toEqual(head)
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(Math.round(after.y)).toBe(Math.round(before.y))
    expect(Math.round(after.x)).toBe(Math.round(before.x))
    expect(Math.round(after.width)).toBe(Math.round(before.width))
  })
}

for (const view of ["Logs", "Files", "Compose"]) {
  test(`shared tabs links select ${view} and keep a single view in the address`, async ({
    page,
  }) => {
    await mockStackDetail(page)
    const views = page.getByRole("tablist", { name: `Views of ${STACK}` })
    const read = page.waitForResponse(`**/api/v1/docker/stacks/${STACK}`)
    await page.goto(`/docker/stacks/${STACK}?tabs=${view.toLowerCase()}`)
    await read
    await expect(views.getByRole("tab", { name: view })).toHaveAttribute("aria-selected", "true")
    await expect(page).toHaveURL(`/docker/stacks/${STACK}?tab=${view.toLowerCase()}`)
  })
}

test("an explicit tab wins over the alias and preserves repeated unrelated parameters", async ({
  page,
}) => {
  await mockStackDetail(page)
  const views = page.getByRole("tablist", { name: `Views of ${STACK}` })
  await page.goto(`/docker/stacks/${STACK}?tab=logs&tabs=files&keep=1&keep=2`)
  await expect(views.getByRole("tab", { name: "Logs" })).toHaveAttribute("aria-selected", "true")
  await views.getByRole("tab", { name: "Overview" }).click()
  await expect(page).toHaveURL(`/docker/stacks/${STACK}?keep=1&keep=2`)
})

const unavailable = (route: Route) =>
  route.fulfill({
    status: 503,
    json: { error: { code: "unavailable", message: "Read unavailable" } },
  })

test("a failed first read can be retried and a failed refresh keeps the last stack", async ({
  page,
}) => {
  await mockStackDetail(page)
  const api = `**/api/v1/docker/stacks/${STACK}`
  // Not the first request alone: that one is the document's, and is asked again by the page before
  // anybody is told that it failed (`lib/early-reads.ts`).
  let failing = true
  await page.route(api, (route) => (failing ? unavailable(route) : route.fallback()))
  await page.goto(`/docker/stacks/${STACK}`)
  const retry = page.getByRole("button", { name: "Try again", exact: true })
  await expect(retry).toBeVisible()
  failing = false
  await retry.click()
  const identity = page.getByRole("region", { name: `About ${STACK}` })
  await expect(identity).toBeVisible()
  await page.route(api, unavailable, { times: 1 })
  await page.keyboard.press("F5")
  const stale = page.getByText("Not updating", { exact: true })
  await expect(stale).toBeVisible()
  await expect(identity).toBeVisible()
  await expect(page.getByRole("region", { name: "Services" })).toBeVisible()
  await retry.click()
  await expect(stale).toHaveCount(0)
})

test("a failed route lookup retries without replacing the services", async ({ page }) => {
  await mockStackDetail(page)
  await page.route(`**/api/v1/docker/stacks/${STACK}/routes`, unavailable, { times: 1 })
  await page.goto(`/docker/stacks/${STACK}`)
  await expect(page.getByRole("region", { name: "Services" })).toBeVisible()
  await page.getByRole("button", { name: "Try again", exact: true }).click()
  await expect(page.getByText("through api.shop.example.com")).toBeVisible()
})

for (const width of [320, 390]) {
  test.describe(`touch Overview at ${width}px`, () => {
    test.use({ hasTouch: true, viewport: { width, height: 844 } })
    test("the panel holds the port exposure, action and warning and returns to a filtered row", async ({
      page,
    }) => {
      await mockStackDetail(page, {
        detail: { ...DETAIL, git: { ...DETAIL.git, branch: "very-long-branch-".repeat(10) } },
      })
      await page.goto(`/docker/stacks/${STACK}`)
      const panel = page.locator("[data-page-views=focus] > [data-state=active]")
      const ports = page.getByRole("region", { name: "Ports" })
      const trace = ports.getByRole("link", { name: "Trace the path to port 3000/tcp" })
      await expect(page.getByText("2 uncommitted")).toBeInViewport()
      await expect(page.getByText("1 behind")).toBeInViewport()
      await expect(page.locator("[data-workspace-item=db] .text-warning")).toContainText("512 MB")
      await expect(ports.getByText("through api.shop.example.com")).toBeVisible()
      await risen(page)
      expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await trace.scrollIntoViewIfNeeded()
      await expect(trace).toBeInViewport({ ratio: 0.99 })
      for (const word of ["through api.shop.example.com", "ufw allows it", "from anywhere"]) {
        const label = ports.getByText(word, { exact: true }).first()
        expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      }
      await page.getByRole("button", { name: "All events" }).scrollIntoViewIfNeeded()
      await page.getByRole("button", { name: "1 service failing" }).click()
      await expect(page.locator("[data-workspace-item=worker]")).toBeInViewport({ ratio: 0.99 })
    })
  })
}
