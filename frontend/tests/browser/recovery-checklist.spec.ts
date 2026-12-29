import { expect, test } from "@playwright/test"
import { json, user } from "./host-fixture"
import { stillFrame } from "./risen"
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

for (const width of [1280, 390, 320]) {
  test(`partial recovery counts unknown checks alongside urgent findings at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockWorkbench(page)
    await page.route("**/api/v1/dashboard/health", (route) =>
      json(route, { ok: true, store: { ok: true }, backupScheduler: { ok: true } }),
    )
    await page.route("**/api/v1/backups/resources", (route) =>
      json(route, { resources: [], unavailable: { docker: "No inventory" } }),
    )
    await page.route("**/api/v1/backups/key", (route) =>
      json(route, { exists: true, encryptedArchives: 0, encryptingJobs: 0 }),
    )
    const disk = "data-" + "x".repeat(100)
    let firing = false
    await page.route("**/api/v1/system/alerts", (route) =>
      json(route, {
        subjects: firing
          ? [{ kind: "disk_filling", label: disk, detail: "98% full", state: "firing" }]
          : [],
      }),
    )
    await page.goto("/dashboard/recovery")
    const line = page.getByRole("region", { name: "About recovery" })
    await expect(line).toContainText("Partial results")
    await expect(line).toContainText("4 unknown checks")
    await expect(line).not.toContainText("0 need attention")
    const report = page.locator("[data-slot=page]")
    await expect(report.getByRole("link", { name: "Backups", exact: true })).toHaveAttribute(
      "href",
      "/backups",
    )
    const coverage = report.getByRole("link", { name: "Review Scheduled coverage" })
    await expect(coverage).toHaveAttribute("href", "/backups#coverage")
    const evidence = report.getByText("No local inventory was reported.")
    await expect(evidence).toBeVisible()
    const name = (await coverage.boundingBox())!
    const detail = (await evidence.boundingBox())!
    const row = report.locator("[data-slot=choice-row]").filter({ hasText: "Scheduled coverage" })
    const status = (await row.getByText("Unknown", { exact: true }).boundingBox())!
    const card = (await row.boundingBox())!
    expect(card.x + card.width - status.x - status.width).toBeLessThan(24)
    if (width <= 390) {
      expect(detail.y).toBeGreaterThanOrEqual(name.y + name.height)
      expect(detail.x).toBeCloseTo(name.x, 0)
    } else {
      expect(detail.x).toBeGreaterThan(name.x + name.width)
      expect(status.x).toBeGreaterThan(detail.x + detail.width)
    }
    await expect(report.getByText(/matching .* master key separate from backups/)).toBeVisible()
    await expect(report.getByText("Test a restore on an isolated machine.")).toBeVisible()
    firing = true
    await line.getByRole("button", { name: "Refresh" }).click()
    await expect(line).toContainText("1 needs attention")
    await expect(line).toContainText("4 unknown checks")
    await expect(page.getByRole("link", { name: "Review Free disk space" })).toBeVisible()
    const alert = report.getByText(`${disk} · 98% full`)
    await expect(alert).toBeVisible()
    // The standard row clips long descriptions. Recovery must keep the evidence legible.
    expect(await alert.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
      1,
    )
    expect((await alert.boundingBox())!.height).toBeGreaterThan(24)
    await expect(report.getByText("Urgent", { exact: true })).toBeVisible()
  })
}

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

test("the backup key link waits for the coverage list above it at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockWorkbench(page)
  await page.route("**/api/v1/backups/key", (route) =>
    json(route, { exists: false, encryptedArchives: 1, encryptingJobs: 0 }),
  )
  const coverage = Promise.withResolvers<void>()
  const marks = Promise.withResolvers<void>()
  await page.route("**/api/v1/backups/resources", async (route) => {
    await coverage.promise
    await route.fallback()
  })
  await page.route("**/api/v1/docker/containers/**", async (route) => {
    await marks.promise
    await route.fallback()
  })
  try {
    await page.goto("/backups#backup-key")
    const heading = page.getByRole("heading", { name: "Backup key", exact: true })
    await expect(page.getByText("Check which key opens these archives")).toBeVisible()
    // Give the shell a chance to follow the link while Coverage still has four placeholders.
    await stillFrame(page)
    await expect(heading).not.toBeFocused()
    coverage.resolve()
    await expect(page.locator("#coverage [data-slot=choice-row]")).toHaveCount(12)
    await expect(heading).toBeFocused()
    await expect(heading).toBeInViewport({ ratio: 1 })
  } finally {
    coverage.resolve()
    marks.resolve()
  }
})

for (const [label, id] of [
  ["Backup key export", "backup-key"],
  ["Scheduled coverage", "coverage"],
]) {
  test(`Recovery reaches ${label} after the backup list loads`, async ({ page }) => {
    await mockWorkbench(page)
    await page.setViewportSize({ width: 1040, height: 480 })
    await page.route("**/api/v1/backups/key", (route) =>
      json(route, { exists: false, encryptedArchives: 1, encryptingJobs: 0 }),
    )
    await page.goto("/dashboard/recovery")
    const link = page.getByRole("link", { name: "Review " + label })
    await expect(link).toBeVisible()
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route("**/api/v1/backups/", async (route) => {
      await pending
      await route.fallback()
    })
    try {
      await link.click()
      await expect(page).toHaveURL(new RegExp("/backups#" + id + "$"))
      await expect(page.locator("#" + id)).toBeAttached()
      await expect(page.locator("#" + id)).toBeHidden()
    } finally {
      release()
    }
    await expect(page.locator("#" + id)).toBeInViewport()
    await expect(
      page
        .locator("#" + id)
        .getByRole("heading")
        .first(),
    ).toBeFocused()
    if (id === "backup-key")
      await expect(page.getByText("Check which key opens these archives")).toBeVisible()
  })
}
