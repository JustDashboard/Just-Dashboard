import { expect, test } from "@playwright/test"
import { expectPressBox } from "./press-box"
import { mockPanel, repo } from "./git-panel-fixture"

test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true })

test("the five repository stops keep their badges and labels inside the bar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 360 })
  await mockPanel(page)
  await page.goto(`/git?repo=${encodeURIComponent(repo.path)}`)
  const bar = page.getByRole("navigation", { name: "Repository", exact: true })
  const changes = bar.getByRole("button", { name: "Changes" })
  await expect(changes).toHaveAttribute("aria-description", /[1-9]/)
  for (const width of [390, 460, 512, 568]) {
    await page.setViewportSize({ width, height: 360 })
    await expectPressBox(changes)
    const badge = changes.locator("[aria-hidden=true] > span")
    expect((await badge.boundingBox())!.y).toBeGreaterThanOrEqual((await bar.boundingBox())!.y)
    // The word and its count stand in the stop itself, so the stop is what
    // would cut them.
    expect(await changes.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
})

test("the remote link, branch and sync actions keep separate touch targets after rotation", async ({
  page,
}) => {
  await mockPanel(page)
  await page.goto(`/git?repo=${encodeURIComponent(repo.path)}`)
  const header = page.locator("[data-workbench-header]")
  const remote = header.getByRole("link", { name: "JustDashboard/Just-Dashboard" })
  const branch = header.getByRole("button", { name: /^main/ })
  const sync = header.getByRole("group", { name: "Sync with the remote" })
  await expect(remote).toBeVisible()
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport)
    await expect(header.getByText(repo.name, { exact: true })).toHaveAttribute("title", repo.path)
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(99)
    for (const control of [
      remote,
      branch,
      sync.getByRole("button", { name: "Fetch" }),
      sync.getByRole("button", { name: /^Pull/ }),
      sync.getByRole("button", { name: /^Push/ }),
    ]) {
      await expectPressBox(control)
    }
  }
})

test("a short Changes pane keeps individual files and a tall commit form reachable", async ({
  page,
}) => {
  await mockPanel(page)
  const writes: unknown[] = []
  await page.route(/\/api\/v1\/git\/(stage|unstage|commit)\?/, (route) => {
    const req = route.request()
    writes.push([req.method(), new URL(req.url()).pathname, req.postDataJSON()])
    return route.fulfill({ json: { ok: true, output: "" } })
  })
  await page.goto(`/git?repo=${encodeURIComponent(repo.path)}`)

  // With a fixed commit form, the sticky heading covered the entire file list.
  const panel = page.locator("[data-slot=changes-panel]")
  await panel.getByRole("button", { name: "Stage", exact: true }).first().tap()
  await panel.getByRole("button", { name: "Unstage", exact: true }).tap()

  // When the tree fits beside Changes again, the commit controls have less width.
  await page.setViewportSize({ width: 896, height: 414 })
  await panel.getByRole("button", { name: "as Operator" }).tap()
  const identity = page.getByRole("dialog", { name: "Who commits here" })
  await identity.getByRole("button", { name: "Cancel" }).tap()
  await expect(identity).toHaveCount(0)

  await page.setViewportSize({ width: 780, height: 360 })
  const message = "Update the panel\n\n" + "Explain the changes.\n".repeat(8).trim()
  const draft = panel.getByRole("textbox")
  await draft.tap()
  await draft.fill(message)
  await panel.getByRole("button", { name: "Commit", exact: true }).tap()
  await expect
    .poll(() => writes)
    .toEqual([
      ["POST", "/api/v1/git/stage", { files: ["frontend/src/components/git/github-panel.tsx"] }],
      ["POST", "/api/v1/git/unstage", { files: ["frontend/src/components/git/history-panel.tsx"] }],
      ["POST", "/api/v1/git/commit", { message, amend: false }],
    ])
})
