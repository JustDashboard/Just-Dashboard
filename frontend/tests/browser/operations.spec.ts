import { expect, test, type Page } from "@playwright/test"
import { iso, json, now, user } from "./host-fixture"

async function fixture(page: Page, viewer = false) {
  const startedAt = iso(now - 90000)
  const job = {
    id: "job-5",
    title: "Refresh repositories",
    kind: "apt",
    status: "failed",
    startedAt,
    lines: 1,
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
          lines: [{ seq: 1, stream: "stderr", text: "Repository unreachable", at: startedAt }],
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
