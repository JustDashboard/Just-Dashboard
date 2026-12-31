import { expect, test, type Page } from "@playwright/test"
import { iso, json, now, user } from "./host-fixture"
import { expectPressBox } from "./press-box"

async function fixture(page: Page, viewer = false, output = ["Repository unreachable"]) {
  const startedAt = iso(now - 90000)
  const job = {
    id: "job-5",
    title: "Refresh repositories",
    kind: "apt",
    status: "failed",
    startedAt,
    lines: output.length,
  }
  const run = { id: 41, runNumber: 3, projectId: 7, requestedAt: startedAt, state: "queued" }
  const requests: string[] = []
  await page.routeWebSocket(/\/api\/v1\//, () => {})
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    requests.push(path)
    switch (path) {
      case "/auth/session":
        return json(
          route,
          viewer
            ? {
                ...user,
                capabilities: ["read"],
                user: { ...user.user, role: "viewer", hiddenSections: ["deploy", "backups"] },
              }
            : user,
        )
      case "/dashboard/update":
        return json(route, {
          version: "0.9.27",
          latest: "0.9.27",
          releases: [],
          check: { enabled: true },
        })
      case "/dashboard/config":
        return json(route, { run: { id: "cfg", action: "restart", status: "success", startedAt } })
      case "/jobs/":
        return json(route, [job])
      case "/jobs/job-5":
        return json(route, {
          job,
          lines: output.map((text, i) => ({ seq: i + 1, stream: "stderr", text, at: startedAt })),
        })
      case "/deploy/":
        return json(route, {
          deployments: [{ id: 7, name: "Shop", lastRun: run }],
          activeWork: [{ projectName: "Shop", run }],
        })
      case "/backups/":
        return json(route, [
          { id: 2, name: "Orders", lastRun: { id: 17, status: "success", startedAt } },
        ])
      default:
        return json(route, [])
    }
  })
  return requests
}

test("operations reopen jobs and keep the exact deployment and backup run", async ({ page }) => {
  await fixture(page)
  await page.goto("/dashboard/operations")
  await expect(page.getByRole("link", { name: "Open Shop #3" })).toHaveAttribute(
    "href",
    "/deploy/7/runs/41",
  )
  await expect(page.getByRole("link", { name: "Open Orders" })).toHaveAttribute(
    "href",
    "/backups/2?run=17",
  )
  await expect(page.getByRole("link", { name: "Open Restart dashboard" })).toHaveAttribute(
    "href",
    "/dashboard/configuration",
  )
  await page.getByRole("button", { name: /^Failed\s*1$/ }).click()
  await expect(page.getByRole("link", { name: "Open Orders" })).toHaveCount(0)
  await page.getByRole("button", { name: "Open Refresh repositories" }).click()
  await expect(page.getByRole("dialog", { name: "Job output" })).toContainText(
    "Repository unreachable",
  )
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: /^All\s*4$/ }).click()
  await page.getByLabel("Search operations").fill("orders")
  await expect(page.getByRole("link", { name: "Open Orders" })).toBeVisible()
  await expect(page.locator("[data-slot=choice-row]")).toHaveCount(1)
})

test("a viewer's hidden modules and admin configuration are never requested", async ({ page }) => {
  const requests = await fixture(page, true)
  await page.setViewportSize({ width: 390, height: 840 })
  await page.goto("/dashboard/operations")
  await expect(page.getByRole("button", { name: "Open Refresh repositories" })).toBeVisible()
  for (const path of ["/dashboard/config", "/deploy/", "/backups/"])
    expect(requests).not.toContain(path)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test.describe("phone header", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("the keyboard hint leaves the full Refresh target free", async ({ page }) => {
    await fixture(page, true)
    await page.goto("/dashboard/operations")
    const refresh = page.getByRole("button", { name: "Refresh", exact: true })
    await expect(refresh).toBeEnabled()
    await refresh.focus()
    await expect(page.getByRole("tooltip")).toHaveText("Refresh")
    await expectPressBox(refresh)
  })
})

for (const width of [1280, 390]) {
  test(`an empty list keeps Refresh and an empty search keeps Clear filters at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await fixture(page, true)
    let idle = true
    await page.route("**/api/v1/jobs/", (route) => (idle ? json(route, []) : route.fallback()))
    await page.goto("/dashboard/operations")
    const search = page.getByLabel("Search operations")
    const all = page.getByRole("button", { name: /^All\s*\d+$/ })
    await expect(page.getByText("No recent operations")).toBeVisible()
    await expect(search).toHaveCount(0)
    await expect(all).toHaveCount(0)
    idle = false
    const refresh = page.getByRole("button", { name: "Refresh", exact: true })
    await expect(refresh.locator("svg")).toBeVisible()
    if (width === 390) {
      const box = await refresh.boundingBox()
      expect(box!.width).toBeCloseTo(box!.height, 1)
    }
    await refresh.click()
    await search.fill("nothing matches this")
    await expect(page.getByText("No matching operations")).toBeVisible()
    await expect(all).toBeVisible()
    await page.getByRole("button", { name: "Clear filters" }).click()
    await expect(search).toHaveValue("")
    await expect(page.getByRole("button", { name: "Open Refresh repositories" })).toBeVisible()
  })
}

test("one unavailable source leaves the other operations usable", async ({ page }) => {
  await fixture(page)
  await page.route("**/api/v1/backups/", (route) =>
    route.fulfill({ status: 503, body: "Unavailable" }),
  )
  await page.goto("/dashboard/operations")
  await expect(page.getByText("Partial results", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Open Shop #3" })).toBeVisible()
  await expect(page.getByText("Idle", { exact: true })).toHaveCount(0)
})

test("an interrupted Compose job reopens by its original ID without replaying it", async ({
  page,
}) => {
  await fixture(page)
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/v1/"))
      writes.push(new URL(request.url()).pathname)
  })
  const job = {
    id: "saved-compose",
    kind: "docker.compose.shop.restart",
    target: "shop",
    title: "Compose · shop · restart web",
    capability: "system.admin",
    status: "failed",
    error: "Check the stack before trying again. Nothing was retried.",
    startedAt: iso(now - 90000),
    endedAt: iso(now - 30000),
    exitCode: -1,
    lines: 0,
  }
  await page.route("**/api/v1/jobs/", (route) => json(route, [job]))
  await page.route("**/api/v1/jobs/saved-compose", (route) => json(route, { job, lines: null }))
  await page.goto("/dashboard/operations")
  await page.getByRole("button", { name: "Open Compose · shop · restart web" }).click()
  const output = page.getByRole("dialog", { name: "Job output" })
  await expect(output).toContainText(job.error)
  await expect(output.getByRole("button", { name: "Stop" })).toHaveCount(0)
  expect(writes).toEqual([])
})

test("a disconnected console follows the completed job from the next poll", async ({ page }) => {
  await fixture(page)
  const job = {
    id: "offline",
    kind: "docker.compose.shop.restart",
    target: "shop",
    title: "Compose · shop · restart",
    capability: "system.admin",
    status: "running",
    startedAt: iso(now - 90000),
    lines: 0,
  }
  let finished = false
  const result = () =>
    finished
      ? {
          ...job,
          status: "failed",
          exitCode: 7,
          error: "Compose exited with status 7",
          endedAt: iso(now - 2000),
          lines: 1,
        }
      : job
  await page.routeWebSocket(/\/jobs\/offline\/stream/, () => {})
  await page.route("**/api/v1/jobs/", (route) => json(route, [result()]))
  await page.route("**/api/v1/jobs/offline", (route) =>
    json(route, {
      job: result(),
      lines: finished
        ? [{ seq: 1, text: "Could not restart web", stream: "stderr", at: iso(now - 2000) }]
        : [],
    }),
  )
  await page.goto("/dashboard/operations")
  await page.getByRole("button", { name: "Open Compose · shop · restart" }).click()
  const output = page.getByRole("dialog", { name: "Job output" })
  await expect(output).toBeVisible()
  finished = true
  await expect(output).toContainText("Could not restart web", { timeout: 20000 })
  await expect(output).toContainText("Compose exited with status 7")
})

test("long job output wraps and scrolls inside the dialog on a phone", async ({ page }) => {
  const lines = Array.from({ length: 32 }, (_, i) => `repository-${i}-${"a".repeat(96)}`)
  await fixture(page, false, lines)
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto("/dashboard/operations")
  const open = page.getByRole("button", { name: "Open Refresh repositories" })
  await open.click()
  const output = page.getByRole("dialog", { name: "Job output" })
  const log = output.getByRole("log", { name: "Refresh repositories" })
  await expect(log).toContainText(lines.at(-1)!)
  await expect.poll(() => log.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await expect
    .poll(() => log.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1)
  const shell = page.locator("[data-workspace-shell-scroll]")
  const before = await shell.evaluate((el) => el.scrollTop)
  await log.evaluate((el) => (el.scrollTop = 0))
  await expect(log.getByText(lines[0])).toBeInViewport()
  await page.keyboard.press("Escape")
  await expect(open).toBeFocused()
  expect(await shell.evaluate((el) => el.scrollTop)).toBe(before)
})
