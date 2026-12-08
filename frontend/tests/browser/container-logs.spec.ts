import { expect, test, type Page } from "@playwright/test"
import { N8N, RUNNER, STANDALONE, mockContainerPage } from "./container-page-fixture"
import { framesAlongTheSheet } from "./sheet-frame"

/**
 * A container's Logs and Shell tabs as workbenches (0.9.3), drawn as a
 * deployment's Logs page is: one strip of views, the source and its question
 * under it, then the lines — no readings over them, no frame round them.
 */

/** What the History pane asked `/logs/search` for, newest last. */
function searches(page: Page) {
  const asked: URLSearchParams[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith("/api/v1/logs/search")) asked.push(url.searchParams)
  })
  return asked
}

const workbench = (page: Page) => page.locator("[data-slot=logs-workbench]")

test("the logs open on the lines with no readings over them", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}?tab=logs`)

  await expect(page.getByLabel("Log lines").getByText(/execution 88421 started/)).toBeVisible()
  // The four tiles (Exceptions, Errors, OOM, Startup failures) are gone, as
  // reading lines and as tiles.
  await expect(page.locator("[data-slot=reading-line]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  // Live and History; Insights is not offered.
  const modes = page.getByRole("navigation", { name: "Log mode" })
  await expect(modes.getByRole("button", { name: "Live" })).toBeVisible()
  await expect(modes.getByRole("button", { name: "History" })).toBeVisible()
  await expect(modes.getByRole("button", { name: "Insights" })).toHaveCount(0)
  await expect(modes.getByRole("button", { name: "Events" })).toHaveCount(0)

  // The strip is the two views, Output on.
  const strip = page.getByRole("tablist", { name: "Log view" })
  await expect(strip.getByRole("tab")).toHaveText(["Output", "Events"])
  await expect(strip.getByRole("tab", { name: "Output" })).toHaveAttribute("data-state", "active")

  // No frame inside the sheet: the workbench draws no border of its own.
  expect(await framesAlongTheSheet(page)).toEqual([])
  const edge = await workbench(page).evaluate((el) => {
    const style = getComputedStyle(el)
    return [style.borderTopWidth, style.borderLeftWidth, style.borderRadius]
  })
  expect(edge).toEqual(["0px", "0px", "0px"])
})

test("Output and Events are the strip's two views, Events counting the hour's disruptions", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })

  // n8n's last exit was a clean one, days ago: no count.
  await page.goto(`/docker/containers/${N8N}?tab=logs`)
  const strip = page.getByRole("tablist", { name: "Log view" })
  await expect(strip.getByRole("tab", { name: "Events" })).toBeVisible()
  await expect(strip.locator("[data-slot=disruptions]")).toHaveCount(0)

  // The runner exited twenty-three times in the last twenty minutes.
  await page.goto(`/docker/containers/${RUNNER}?tab=logs`)
  const count = strip.locator("[data-slot=disruptions]")
  await expect(count).toHaveText("23")
  await expect(count).toHaveClass(/text-warning/)
  await expect(count).toHaveAttribute("title", "23 exits or restarts in the last hour")

  await strip.getByRole("tab", { name: "Events" }).click()
  const events = page.getByRole("region", { name: "Container events" })
  await expect(events.getByText(/^Restarted ×\d+ in/)).toBeVisible()
  await expect(page.getByLabel("Log lines")).toHaveCount(0)
  await strip.getByRole("tab", { name: "Output" }).click()
  await expect(page.getByLabel("Log lines")).toBeVisible()
})

test("an exit's Output around this opens History on the minute either side", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const asked = searches(page)
  await page.goto(`/docker/containers/${RUNNER}?tab=logs`)
  await page.getByRole("tab", { name: "Events" }).click()

  const events = page.getByRole("region", { name: "Container events" })
  const loop = events.getByRole("listitem").filter({ hasText: /^Restarted ×/ })
  // Its rows keep one height: the loop's events and its last lines open beside it.
  const before = (await loop.boundingBox())!.height
  await loop.getByRole("button", { name: /^Show the \d+ events$/ }).click()
  await expect(page.getByRole("dialog", { name: /^The \d+ events$/ })).toBeVisible()
  await page.keyboard.press("Escape")
  await loop.getByRole("button", { name: "Last lines" }).click()
  await expect(
    page.getByRole("dialog", { name: "Last lines, the minute before its last exit" }),
  ).toBeVisible()
  expect((await loop.boundingBox())!.height).toBe(before)
  await page.keyboard.press("Escape")

  await loop.getByRole("button", { name: "Output around this" }).click()
  await expect(page.getByRole("tab", { name: "Output" })).toHaveAttribute("data-state", "active")
  await expect(
    page.getByRole("navigation", { name: "Log mode" }).getByRole("button", { name: "History" }),
  ).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByText(/^Around \d/)).toBeVisible()
  await expect
    .poll(() => {
      const last = asked.filter((one) => one.get("limit") === "3000").at(-1)
      if (!last) return undefined
      return [last.get("source"), Date.parse(last.get("until")!) - Date.parse(last.get("since")!)]
    })
    .toEqual([`docker:${RUNNER}`, 120_000])

  // Live lets go of the moment.
  await page
    .getByRole("navigation", { name: "Log mode" })
    .getByRole("button", { name: "Live" })
    .click()
  await expect(page.getByText(/^Around \d/)).toHaveCount(0)
})

test("the sources are the container, its stack's services and the Docker daemon", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  // Each source is described by the server as it is opened.
  const described: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith("/logs/source")) described.push(url.searchParams.get("source") ?? "")
  })
  await page.goto(`/docker/containers/${N8N}?tab=logs`)
  await page.getByRole("combobox", { name: "Source" }).click()
  await expect(page.getByRole("option")).toHaveText([
    "automations-n8n-1",
    "All services",
    "Docker daemon",
  ])
  await page.getByRole("option", { name: "All services" }).click()
  await expect.poll(() => described.at(-1)).toBe("stack:automations")
  await page.getByRole("combobox", { name: "Source" }).click()
  await page.getByRole("option", { name: "Docker daemon" }).click()
  await expect.poll(() => described.at(-1)).toBe("journal:docker.service")

  // A container outside a stack has no stack to offer.
  await page.goto(`/docker/containers/${STANDALONE}?tab=logs`)
  await page.getByRole("combobox", { name: "Source" }).click()
  await expect(page.getByRole("option")).toHaveText(["uptime-kuma", "Docker daemon"])
})

test("on a phone the logs are one pane with the views on a bar at its foot", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/docker/containers/${RUNNER}?tab=logs`)

  const bar = page.getByRole("navigation", { name: "Log view" })
  await expect(bar).toBeVisible()
  await expect(page.getByRole("tablist", { name: "Log view" })).toHaveCount(0)
  await expect(bar.getByRole("button", { name: /^Output/ })).toHaveAttribute("aria-current", "page")
  await bar.getByRole("button", { name: /^Events/ }).click()
  await expect(page.getByRole("region", { name: "Container events" })).toBeVisible()
  await expect(bar.getByRole("button", { name: /^Events/ })).toHaveAttribute("aria-current", "page")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  // The bar sits at the foot of the window.
  const box = (await bar.boundingBox())!
  expect(Math.round(box.y + box.height)).toBeGreaterThanOrEqual(844 - 40)
})

test("the shell fills the tab with no frame of its own", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}?tab=shell`)

  const shell = page.locator("[data-slot=shell-workbench]")
  await expect(page.locator(".xterm-rows")).toBeVisible()
  expect(await framesAlongTheSheet(page)).toEqual([])
  const pane = shell.locator("[data-slot=pane]")
  await expect(pane).toHaveAttribute("data-flush", "")
  // The terminal runs to the tab's foot, not to a box with a floor.
  const tab = page.getByRole("tabpanel", { name: "Shell" })
  const [inner, outer] = [(await shell.boundingBox())!, (await tab.boundingBox())!]
  expect(Math.round(inner.y + inner.height)).toBe(Math.round(outer.y + outer.height))
  // The first commands share the keys' strip; the sentence about the host is gone.
  await expect(page.getByRole("button", { name: "Run ps aux" })).toBeVisible()
  await expect(page.getByText(/not the host/)).toHaveCount(0)
  await expect(shell.getByRole("link")).toHaveCount(0)
})
