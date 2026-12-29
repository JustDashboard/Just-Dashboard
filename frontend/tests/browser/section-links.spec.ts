import { expect, test } from "@playwright/test"
import { mockProject } from "./deploy-fixture"
import { mockNetwork, type Mutation } from "./network-fixture"
import { mockWorkbench } from "./workbench-fixture"

for (const width of [1440, 390]) {
  test(`section links reach a heading on entry, reload, a new fragment and Back at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockProject(page)
    await page.goto("/deploy/7/settings/runtime#health-checks")
    const check = async (id: string) => {
      const heading = page
        .locator("#" + id)
        .getByRole("heading")
        .first()
      await expect(heading).toBeFocused()
      await expect(heading).toBeInViewport({ ratio: 1 })
    }
    await check("health-checks")
    await page.reload()
    await check("health-checks")
    await page.evaluate(() => {
      location.hash = "runtime"
    })
    await check("runtime")
    await page.goBack()
    await check("health-checks")
  })

  test(`Automatic deployment keeps focus when the branch watch arrives at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockProject(page)
    const watch = Promise.withResolvers<void>()
    await page.route("**/api/v1/deploy/7/environments/12/git-watch", async (route) => {
      await watch.promise
      await route.fallback()
    })
    const heading = page.getByRole("heading", { name: "Automatic deployment", exact: true })
    try {
      await page.goto("/deploy/7/settings/general#automatic-deployment")
      await expect(heading).toBeVisible()
      await expect(heading).not.toBeFocused()
    } finally {
      watch.resolve()
    }
    await expect(page.getByRole("form", { name: "Automatic deployment" })).toBeAttached()
    await expect(heading).toBeFocused()
    await expect(heading).toBeInViewport({ ratio: 1 })
  })

  test(`a firewall fragment reaches the status without touching enforcement at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    const writes: Mutation[] = []
    await mockNetwork(page, writes)
    await page.goto("/network/firewall#firewall-enabled")
    const state = page.locator("#firewall-enabled")
    await expect(state).toBeFocused()
    await expect(state).toBeInViewport({ ratio: 1 })
    await expect(state).toHaveText("Active")
    await page.keyboard.press("Enter")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    expect(writes.filter((request) => request.path.startsWith("/firewall"))).toEqual([])
  })
}

test("scrolling while a section is waiting cancels its pending handoff", async ({ page }) => {
  await mockWorkbench(page)
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/backups/", async (route) => {
    await pending
    await route.fallback()
  })
  await page.goto("/backups#coverage")
  const coverage = page.locator("#coverage")
  try {
    await expect(coverage).toBeAttached()
    await expect(coverage).toBeHidden()
    await page.mouse.wheel(0, 50)
  } finally {
    release()
  }
  await expect(coverage).toBeVisible()
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )
  await expect(coverage.getByRole("heading").first()).not.toBeFocused()
})
