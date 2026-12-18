import { expect, test } from "@playwright/test"
import { json, user } from "./host-fixture"
import { mockWorkbench } from "./workbench-fixture"

test("recovery links the operator to the job, the key and the firing alert", async ({ page }) => {
  await mockWorkbench(page)
  await page.route("**/api/v1/dashboard/health", (route) =>
    json(route, { ok: true, store: { ok: true }, backupScheduler: { ok: true } }),
  )
  await page.route("**/api/v1/system/alerts", (route) =>
    json(route, {
      subjects: [{ kind: "disk_filling", label: "Data", detail: "98% full", state: "firing" }],
    }),
  )
  await page.route("**/api/v1/backups/key", (route) =>
    json(route, { exists: true, encryptedArchives: 4, encryptingJobs: 1 }),
  )
  await page.goto("/dashboard/recovery")
  await expect(page.getByRole("link", { name: "Review Dashboard data" })).toHaveAttribute(
    "href",
    "/backups/new?resource=dashboard%3Adashboard",
  )
  await expect(page.getByRole("link", { name: "Review Free disk space" })).toHaveAttribute(
    "href",
    "/metrics/alerts",
  )
  await expect(page.getByRole("link", { name: "Review Backup key export" })).toHaveAttribute(
    "href",
    "/backups#backup-key",
  )
  await expect(page.getByText(/Export the backup key/)).toBeVisible()
  await expect(page.getByText("Data · 98% full")).toBeVisible()
  await page.setViewportSize({ width: 390, height: 840 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("a viewer cannot start the recovery inventory by following a link", async ({ page }) => {
  const reads: string[] = []
  await mockWorkbench(page)
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    reads.push(path)
    if (path === "/auth/session")
      return json(route, {
        ...user,
        capabilities: ["read"],
        user: { ...user.user, role: "viewer" },
      })
    return route.fallback()
  })
  await page.goto("/dashboard/recovery")
  await expect(page.getByText("Recovery checks need an administrator")).toBeVisible()
  expect(reads).not.toContain("/system/alerts")
  expect(reads).not.toContain("/backups/resources")
  expect(reads).not.toContain("/backups/key")
})
