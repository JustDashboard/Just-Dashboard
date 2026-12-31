import { expect, test } from "@playwright/test"
import { json, mockHost, user } from "./host-fixture"
import { risen } from "./risen"

/**
 * An address no page claims, inside the shell: what happened, the address that
 * was asked for, and the nearest page there is as the way on, with no picture.
 * `app-states.spec.ts` holds that the shell and the heading are kept.
 */

test.beforeEach(async ({ page }) => {
  await mockHost(page)
})

test("an address under a section offers that section's page before the Overview", async ({
  page,
}) => {
  await page.goto("/metrics/no-such-view")
  const state = page.locator("[data-slot=empty-state]")
  await expect(state).toContainText("Page not found")
  // Only the address asked for, with no guess about the cause.
  await expect(state.getByText("/metrics/no-such-view", { exact: true })).toBeVisible()
  await expect(state.locator("[data-slot=wire-flow]")).toHaveCount(0)
  // One brand-faced command, the nearest page; the Overview is the second way.
  const nearest = state.getByRole("link", { name: "Open Metrics", exact: true })
  await expect(nearest).toHaveAttribute("href", "/metrics")
  await expect(nearest).toHaveAttribute("data-variant", "default")
  const overview = state.getByRole("link", { name: "Back to the Overview" })
  await expect(overview).toHaveAttribute("data-variant", "outline")
  await expect(overview).toHaveAttribute("href", "/")
  await nearest.click()
  await expect(page).toHaveURL(/\/metrics$/)
})

test("an address under no page offers the Overview alone", async ({ page }) => {
  await page.goto("/this-page-does-not-exist")
  const state = page.locator("[data-slot=empty-state]")
  await expect(state.locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(state.locator("p")).toHaveText(["Page not found", "/this-page-does-not-exist"])
  // No section to offer: the Overview is the one way on, and nothing else names it again.
  await expect(state.getByRole("link", { name: /^Open / })).toHaveCount(0)
  await expect(state.getByRole("link", { name: "Back to the Overview" })).toHaveAttribute(
    "data-variant",
    "default",
  )
  // No dashed box round a question mark any more.
  await expect(state).not.toHaveClass(/border-dashed/)
})

test("a page the role does not reach is not offered", async ({ page }) => {
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/metrics/alerts/nowhere")
  const state = page.locator("[data-slot=empty-state]")
  // Alerts is an administrator's: a reader is offered Metrics above it.
  await expect(state.getByRole("link", { name: "Open Metrics", exact: true })).toBeVisible()
  await expect(state.getByRole("link", { name: "Open Alerts" })).toHaveCount(0)
})

for (const width of [1280, 390]) {
  test(`the full path wraps above both recovery links at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const path = "/docker/images/a/" + "unbroken".repeat(24)
    await page.goto(path)
    const state = page.locator("[data-slot=empty-state]")
    const address = state.getByText(path, { exact: true })
    await expect(address).toBeVisible()
    await risen(page)
    expect(
      await address.evaluate(
        // The address stands in a line of its own words, which has no `clientHeight`.
        (node) =>
          node.getBoundingClientRect().height > parseFloat(getComputedStyle(node).lineHeight),
      ),
    ).toBe(true)
    await expect(state.getByRole("link", { name: "Open Images", exact: true })).toBeVisible()
    await expect(state.getByRole("link", { name: "Back to the Overview" })).toHaveAttribute(
      "href",
      "/",
    )
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false)
    const box = (await state.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
  })
}
