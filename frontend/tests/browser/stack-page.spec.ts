import { expect, test } from "@playwright/test"
import { risen } from "./risen"
import { DETAIL, STACK, mockStackDetail } from "./stack-detail-fixture"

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

test("Logs, Files and Compose take the window under the views", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const [tab, name] of [
    ["logs", "Logs"],
    ["files", "Files"],
    ["compose", "Compose"],
  ] as const) {
    await page.goto(`/docker/stacks/${STACK}?tab=${tab}`)
    // The page's own view, not the workbench's views inside it.
    const panel = page.getByRole("tabpanel", { name, exact: true })
    await expect(panel).toBeVisible()
    const sheet = (await page.locator("[data-slot=page]").boundingBox())!
    const box = (await panel.boundingBox())!
    expect(Math.round(box.x)).toBe(Math.round(sheet.x))
    expect(Math.round(box.width)).toBe(Math.round(sheet.width))
    expect(Math.round(box.y + box.height)).toBe(Math.round(sheet.y + sheet.height))
  }
})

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

// D11: the strip's hairline lands where it waited, across the sheet. The
// stack's services are several products, whose logos are smaller tiles than
// the one the waiting line holds a place for.
for (const width of [390, 1440]) {
  test(`the views' strip holds still while the stack is read at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockStackDetail(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(`**/api/v1/docker/stacks/${STACK}`, async (route) => {
      await held
      await route.fallback()
    })
    await page.goto(`/docker/stacks/${STACK}`)
    const waiting = page.locator("[data-slot=stack-waiting] > div").first()
    await expect(waiting).toBeVisible()
    await risen(page)
    const before = (await waiting.boundingBox())!
    release()
    const strip = page.locator("[data-slot=view-tabs]")
    await expect(strip).toBeVisible()
    await risen(page)
    const after = (await strip.boundingBox())!
    expect(Math.round(after.y + after.height)).toBe(Math.round(before.y + before.height))
    expect(Math.round(after.x)).toBe(Math.round(before.x))
    expect(Math.round(after.width)).toBe(Math.round(before.width))
  })
}
