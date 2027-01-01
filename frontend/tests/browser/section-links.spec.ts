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
      await expect(page.locator("[data-workspace-shell-scroll]")).toBeInViewport({ ratio: 1 })
    }
    await check("health-checks")
    // The house ring, not the browser's white box with square corners.
    const title = page.locator("#health-checks").getByRole("heading").first()
    await expect(title).toHaveCSS("outline-style", "solid")
    await expect(title).not.toHaveCSS("border-top-left-radius", "0px")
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

  test(`the Traffic alerts link waits for the rows above it at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockProject(page, { showcase: true })
    const release = Promise.withResolvers<void>()
    const held = new Set<string>()
    for (const path of [
      "environments/12/triggers",
      "environments/12/schedules",
      "previews",
      "previews/approvals",
    ]) {
      await page.route("**/api/v1/deploy/7/" + path, async (route) => {
        held.add(path)
        await release.promise
        await route.fallback()
      })
    }
    const heading = page.getByRole("heading", { name: "Traffic alerts", exact: true })
    const rule = page.getByText("more than 1% of requests fail over 5 min")
    try {
      await page.goto("/deploy/7/settings/automation#alerts")
      await expect.poll(() => held.size).toBe(4)
      await expect(rule).toBeVisible()
      await expect(heading).not.toBeFocused()
    } finally {
      release.resolve()
    }
    const add = page.getByRole("button", { name: "Add alert", exact: true })
    await expect(heading).toBeFocused()
    await expect(add).toBeInViewport({ ratio: 1 })
    await expect(rule).toBeInViewport({ ratio: 1 })
    await page.reload()
    await expect(heading).toBeFocused()
    await expect(add).toBeInViewport({ ratio: 1 })
    await expect(rule).toBeInViewport({ ratio: 1 })
  })

  for (const failed of [false, true])
    test(`Health checks waits for the settings above it ${failed ? "until they cannot be read" : "to be read"} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      await mockProject(page)
      const read = Promise.withResolvers<void>()
      const asked = Promise.withResolvers<void>()
      await page.route("**/api/v1/deploy/7/environments/12/rollback-watch", async (route) => {
        asked.resolve()
        await read.promise
        if (failed) await route.fulfill({ status: 502, body: "" })
        else await route.fallback()
      })
      const heading = page.locator("#health-checks").getByRole("heading").first()
      const above = page.locator("#rollback-watch")
      try {
        await page.goto("/deploy/7/settings/runtime#health-checks")
        await asked.promise
        await expect(heading).toBeVisible()
        // Longer than the shell takes to go to a section that is ready.
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done(0))),
            ),
        )
        await expect(above).toHaveAttribute("data-section-pending")
        await expect(heading).not.toBeFocused()
      } finally {
        read.resolve()
      }
      await expect(above.getByRole(failed ? "alert" : "switch").first()).toBeAttached()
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

test("the policy rules link keeps the phone's scrolling pane in view", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockNetwork(page)
  await page.goto("/network/routing?tab=overview#policy-rules")
  const rules = page.locator("#policy-rules")
  await expect(rules.getByRole("heading").first()).toBeFocused()
  await expect(rules).toBeInViewport({ ratio: 1 })
  await expect(page.locator("main#content")).toHaveJSProperty("scrollTop", 0)
  await expect(page.locator("[data-workspace-shell-scroll]")).toBeInViewport({ ratio: 1 })
})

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
