import { expect, test } from "@playwright/test"
import { LOG_LINES, mockStackDetail } from "./stack-detail-fixture"
import { expectPressBox } from "./press-box"

test("merged messages line up across services and the log tabs have real panels", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=logs")
  const lines = page.getByLabel("Log lines")
  await expect(lines).toContainText("checkpoint complete")
  await page.evaluate(() => document.fonts.ready)
  const starts = await lines
    .locator("[data-row-key]")
    .evaluateAll((rows) =>
      rows.map((row) => Math.round(row.lastElementChild!.getBoundingClientRect().left)),
    )
  expect(starts.length).toBe(LOG_LINES.length)
  expect(new Set(starts).size).toBe(1)
  const tabs = page.getByRole("tablist", { name: "Log view" }).getByRole("tab")
  expect(
    await tabs.evaluateAll((list) =>
      list.every((tab) => document.getElementById(tab.getAttribute("aria-controls")!)),
    ),
  ).toBe(true)
  await tabs.first().focus()
  await page.keyboard.press("ArrowRight")
  await expect(page.getByRole("region", { name: "Stack events" })).toBeVisible()
  await page.getByRole("button", { name: "Output around this" }).first().press("Enter")
  await expect(page.getByRole("tabpanel", { name: "Output" })).toBeFocused()
})

test.describe("stack logs on a touch phone", () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test("lines wrap until the reader chooses otherwise", async ({ page }) => {
    await mockStackDetail(page)
    await page.goto("/docker/stacks/shop?tab=logs")
    const output = page.getByRole("region", { name: "Output" })
    const lines = output.getByLabel("Log lines")
    await expect(lines).toContainText("checkpoint complete")
    const overflow = () => lines.evaluate((el) => el.scrollWidth - el.clientWidth)
    await expect.poll(overflow).toBe(0)
    await output.getByRole("button", { name: "View", exact: true }).click()
    const wrap = page.getByRole("menuitemcheckbox", { name: "Wrap" })
    await expect(wrap).toBeChecked()
    await wrap.click()
    await expect.poll(overflow).toBeGreaterThan(0)
    await page.reload()
    await expect(lines).toContainText("checkpoint complete")
    await expect.poll(overflow).toBeGreaterThan(0)
  })

  test("a restart shows the service and opens readable History under the pane bar", async ({
    page,
  }) => {
    await mockStackDetail(page)
    // The shared fixture counts by service for the picker. Give History one
    // matching line and its time bucket so both tools need their own room.
    const line = LOG_LINES.find((one) => one.source === "worker")!
    await page.route(
      (url) => url.pathname === "/api/v1/logs/search" && url.searchParams.get("limit") === "3000",
      (route) =>
        route.fulfill({
          json: {
            lines: [line],
            matched: 1,
            scanned: 1,
            tookMillis: 1,
            files: [],
            complete: true,
            histogram: [{ start: line.timestamp, total: 1, counts: { error: 1 } }],
          },
        }),
    )
    await page.goto("/docker/stacks/shop?tab=logs")
    const bar = page.getByRole("navigation", { name: "Log view" })
    await bar.getByRole("button", { name: "Events" }).tap()
    const loop = page.getByRole("listitem").filter({ hasText: /^Restarted ×/ })
    const service = loop.locator("[data-slot=fact]").filter({ hasText: "worker" })
    await expect(service).toBeVisible()
    expect(await service.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await loop.getByRole("button", { name: "Output around this" }).tap()
    const output = page.getByRole("region", { name: "Output" })
    await expect(output).toBeFocused()
    const lines = output.getByLabel("Log lines")
    await expect(lines).toContainText("could not reach the queue")
    const timeline = output.getByRole("button", { name: "Timeline" })
    await expect(timeline).toHaveAttribute("aria-expanded", "false")
    await expect(lines.locator("[data-row-key]")).toBeInViewport()
    const level = output.getByRole("group", { name: "Levels" }).getByRole("button")
    await expectPressBox(level)
    await expectPressBox(timeline)
    // The top pixel of Timeline also lay inside the chip above it.
    const chip = (await level.boundingBox())!
    const edge = (await timeline.boundingBox())!
    await page.touchscreen.tap(chip.x + chip.width / 2, Math.ceil(edge.y))
    // A pane this short gives the chart a screen of its own, and the way back.
    const chart = page.getByRole("dialog", { name: "Timeline" })
    await expect(chart.getByRole("group", { name: "Matches over time" })).toBeVisible()
    await chart.getByRole("button", { name: "Close" }).tap()
    await expect(chart).toHaveCount(0)
    await expect(level).toHaveAttribute("aria-pressed", "false")
    await lines.scrollIntoViewIfNeeded()
    await expect(lines).toBeInViewport()
    await expect(bar).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
})
