import { expect, test } from "@playwright/test"
import { expectPressBox } from "./press-box"
import { expectTextFits } from "./text-fit"
import {
  deployment,
  expectSaved,
  forkPullRequest,
  healthyOperations,
  json,
  mockProject,
  now,
  previewEnvironment,
  project,
  projectPullRequests,
  pullRequest,
  run,
  saveBar,
  saveSettings,
  user,
} from "./deploy-fixture"
import { risen } from "./risen"
import type { DeploymentRuntimeServices } from "../../src/lib/types"

/**
 * The project's own pages: Overview, Deployments, Logs, Runtime, Console and
 * the game tabs. Every scenario mirrors a behaviour the pre-rebuild
 * `deploy-ui.spec.ts` protected on `deployment-overview.tsx`,
 * `deployment-workspace.tsx`, `deployment-runtime.tsx`, `deployment-logs.tsx`,
 * `deployment-console.tsx` and `deployment-game.tsx` — the selectors changed
 * with the redesign (real routes, `Row`/`Panel`, `VerbActions` menus),
 * the behaviours did not.
 */

test("a legacy project tab preserves the environment, other filters and fragment", async ({
  page,
}) => {
  await mockProject(page)
  await page.goto("/deploy/7?tab=runtime&env=production&range=1h#project-environment")
  await expect(page).toHaveURL("/deploy/7/runtime?env=production&range=1h#project-environment")
})

test("a legacy ?tab= link lands on the new runtime route", async ({ page }) => {
  await mockProject(page)
  await page.goto("/deploy/7?tab=runtime")
  await expect(page).toHaveURL(/\/deploy\/7\/runtime$/)
})

test("a run deployed from a specific version names that version, not the branch", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/runs**", (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get("view") !== "engine") return route.fallback()
    return json(route, {
      runs: [
        {
          ...run,
          state: "succeeded",
          sourceRevision: "a1b2c3d4e5f6",
          metadata: { requestedRef: "v1.4.2" },
        },
      ],
      running: false,
    })
  })
  await page.goto("/deploy/7/deployments")
  // The row's provenance is a commit line: the version asked for as the
  // branch chip, the commit it resolved to, and who asked.
  const row = page.getByRole("listitem").filter({ hasText: "#1 Deploy" })
  await expect(row.getByText("v1.4.2", { exact: true })).toBeVisible()
  await expect(row.getByText("a1b2c3d", { exact: true })).toBeVisible()
  await expect(row.getByText("by operator", { exact: true })).toBeVisible()
  await expect(row.getByText("main", { exact: true })).toHaveCount(0)
})

test("the website preview is a desktop-width page shrunk into one tile that opens the site", async ({
  page,
}) => {
  await mockProject(page)
  let requests = 0
  await page.route("**/api/v1/deploy/7/preview-frame", (route) => {
    requests++
    return route.fulfill({
      contentType: "text/html",
      body: '<h1 id="app">My deployed website</h1>',
    })
  })
  await page.goto("/deploy/7")
  await expect.poll(() => requests).toBe(1)

  const tile = page.getByRole("link", { name: "Open api.example.test in a new tab" })
  await expect(tile).toHaveAttribute("href", "https://api.example.test/")
  await expect(tile).toHaveAttribute("target", "_blank")
  const preview = page.locator('iframe[title="Website preview for api-production"]')
  await expect(preview).toBeAttached()
  // Laid out at 1280 wide and scaled down: the frame's box on the page is no
  // wider than the tile it sits in, and its own layout width stays desktop.
  const [shown, tileWidth, laidOut] = await Promise.all([
    preview.evaluate((frame) => frame.getBoundingClientRect().width),
    tile.evaluate((element) => element.getBoundingClientRect().width),
    preview.evaluate((frame) => (frame as HTMLIFrameElement).offsetWidth),
  ])
  expect(laidOut).toBe(1280)
  expect(shown).toBeLessThanOrEqual(tileWidth)
  expect(shown).toBeGreaterThan(tileWidth * 0.9)

  // The strip re-lays the same frame at a phone's width: no second page load.
  await page.getByRole("radio", { name: "Phone", exact: true }).click()
  await expect
    .poll(() => preview.evaluate((frame) => (frame as HTMLIFrameElement).offsetWidth))
    .toBe(390)
  expect(requests).toBe(1)
  await expect(page).toHaveURL(/\/deploy\/7$/)
})

for (const hasTouch of [false, true]) {
  test.describe(`wide runtime on ${hasTouch ? "touch" : "mouse"}`, () => {
    test.use({ hasTouch, viewport: { width: 1720, height: 1000 } })

    test("the service link and the copyable container id have separate targets", async ({
      page,
    }) => {
      await mockProject(page, { showcase: true })
      await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})
      // The release shows a plain ID until Docker supplies the copyable identity.
      const listed = page.waitForResponse("**/api/v1/docker/containers/")
      await page.goto("/deploy/7/runtime")
      await listed
      const list = page.getByRole("list", { name: "Runtime services" })
      const size = hasTouch ? 44 : 24
      await expectPressBox(list.getByRole("button", { name: /^Copy c0ffee/ }), size)
      await expectPressBox(
        list.getByRole("link", { name: "api-production-r20", exact: true }),
        size,
      )
    })
  })
}

test("runtime services link to the exact Docker containers and stacks", async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  const runtime: DeploymentRuntimeServices = {
    status: "available",
    observedAt: now,
    services: [
      {
        containerId: "abc123",
        name: "web-live",
        releaseId: 20,
        liveRelease: true,
        state: "running",
        health: "healthy",
        imageId: "sha256:abc",
        stack: "jd-e12",
        service: "web",
      },
      {
        containerId: "def456",
        name: "web-candidate",
        releaseId: 21,
        liveRelease: false,
        state: "exited",
        health: "unavailable",
        imageId: "sha256:def",
      },
    ],
  }
  await mockProject(page, { normalized: true, runtime })
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/deploy/7/runtime")
    const list = page.getByRole("list", { name: "Runtime services" })
    await expect(list.getByText("Live", { exact: true })).toBeVisible()
    await expect(list.getByText("Other release", { exact: true })).toBeVisible()
    // Without Docker's listing a card says what the release engine observed,
    // in the word Docker's pages use for that state, and whether anything
    // checks health.
    await expect(list.getByText("Stopped", { exact: true })).toBeVisible()
    await expect(list.getByText("health not observed", { exact: true })).toBeVisible()
    await expect(list.getByRole("link", { name: "web-live", exact: true })).toHaveAttribute(
      "href",
      "/docker/containers/abc123",
    )
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    await list.screenshot({ path: testInfo.outputPath(`runtime-${width}.png`) })
  }

  // No map over the lists: which container a domain's requests land on is
  // said in words under the domains.
  await expect(page.getByTestId("domains-reach")).toHaveText("Requests reach web-live")

  const containerLink = page.getByRole("link", { name: "web-live", exact: true })
  await containerLink.focus()
  await expect(containerLink).toBeFocused()

  await page.getByRole("button", { name: "Actions for web-live" }).click()
  await page.getByRole("menuitem", { name: /Open stack/ }).click()
  await expect(page).toHaveURL(/\/docker\/stacks\/jd-e12$/)
})

test("a replicated release reads as its replicas on the overview and the runtime page", async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  const replica = (index: number, state: string, health: string) => ({
    containerId: `replica${index}`.padEnd(12, "0"),
    name: index === 1 ? "jd-e12-r20" : `jd-e12-r20-${index}`,
    releaseId: 20,
    liveRelease: true,
    state,
    health,
    imageId: "sha256:abc",
    replica: index,
    replicas: 3,
  })
  const runtime: DeploymentRuntimeServices = {
    status: "available",
    observedAt: now,
    services: [
      replica(1, "running", "healthy"),
      replica(2, "running", "unhealthy"),
      replica(3, "running", "healthy"),
    ],
  }
  await mockProject(page, { normalized: true, runtime })
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/deploy/7")
  const wiring = page.getByRole("list", { name: "How the project is wired" })
  await expect(wiring.getByText("2 of 3 replicas healthy")).toBeVisible()
  await wiring.screenshot({ path: testInfo.outputPath("replicas-overview-1280.png") })

  await page.goto("/deploy/7/runtime")
  const list = page.getByRole("list", { name: "Runtime services" })
  await expect(list.getByText("#2 · replica 2 of 3")).toBeVisible()
  await expect(list.getByText(/replica \d of 3/)).toHaveCount(3)
})

test("runtime evidence distinguishes unavailable Docker from an empty managed inventory", async ({
  page,
}) => {
  const unavailable: DeploymentRuntimeServices = {
    status: "unavailable",
    observedAt: now,
    reason: "Docker cannot be reached. Open Docker to check the connection.",
    services: [],
  }
  await mockProject(page, { normalized: true, runtime: unavailable })
  await page.goto("/deploy/7/runtime")
  await expect(page.getByText("Runtime unavailable", { exact: true })).toBeVisible()
  await expect(page.getByText(unavailable.reason!)).toBeVisible()
  // The notice carries the one thing to do about it.
  await expect(page.getByRole("link", { name: /Open Docker/ })).toHaveAttribute("href", "/docker")
  await expect(page.getByText("No managed runtime services", { exact: true })).toHaveCount(0)

  await mockProject(page, {
    normalized: true,
    runtime: { status: "available", observedAt: now, services: [] },
  })
  await page.goto("/deploy/7/runtime")
  await expect(page.getByText("No managed runtime services", { exact: true })).toBeVisible()
  await expect(page.getByText("Runtime unavailable", { exact: true })).toHaveCount(0)
})

test("the overview says how much of the time the deployment was up, and over what record", async ({
  page,
}, testInfo) => {
  await mockProject(page)
  await page.goto("/deploy/7")
  await expect(page.getByRole("heading", { name: "Availability" })).toBeVisible()
  // The figure comes before the delivery figures: a visitor's reading before the team's.
  const availability = page.getByRole("heading", { name: "Availability" })
  const delivery = page.getByRole("heading", { name: "Delivery" })
  await expect(delivery).toBeVisible()
  expect((await availability.boundingBox())!.y).toBeLessThan((await delivery.boundingBox())!.y)
  // The sentence says how far the record really reaches, so nine days never
  // read as a steady month; a day is a mark on the ribbon where it happened.
  await expect(page.getByText("Up 99.95% of the last 9 days", { exact: true })).toBeVisible()
  await expect(
    page.getByText("6 min down across 2 incidents, none in the last 24 hours", { exact: true }),
  ).toBeVisible()
  await expect(page.getByText("100%", { exact: true })).toBeVisible()
  await expect(page.getByText("99.94%", { exact: true })).toBeVisible()
  await expect(page.getByText("99.95%", { exact: true })).toBeVisible()
  await expect(page.getByText(/record since/)).toBeVisible()

  const days = page.getByTestId("availability-days").locator("li")
  await expect(days).toHaveCount(30)
  await expect(page.getByTestId("availability-days").locator('[data-tone="unknown"]')).toHaveCount(
    21,
  )
  // Pointing at a day puts it on the line the windows were on, and the block
  // holds its height while it does.
  const ribbon = page.getByTestId("availability-days").locator("..")
  const before = (await ribbon.boundingBox())!.height
  await days.nth(27).hover()
  await expect(ribbon.getByText(/· 6 min down · 2 incidents$/)).toBeVisible()
  expect((await ribbon.boundingBox())!.height).toBe(before)
  await page.mouse.move(0, 0)

  await page.getByRole("button", { name: "How availability is worked out" }).hover()
  await expect(
    page.getByText(/counts as down until the container comes back/).first(),
  ).toBeVisible()

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    await page
      .getByRole("heading", { name: "Availability" })
      .locator("..")
      .locator("..")
      .screenshot({ path: testInfo.outputPath(`availability-${width}.png`) })
  }
})

test("an availability the server cannot read says why, in place of a figure", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/availability**", (route) =>
    json(route, {
      status: "unavailable",
      reason: "Docker is unavailable on this host, so container lifecycle cannot be observed.",
      observedAt: now,
      down: false,
      windows: [],
    }),
  )
  await page.goto("/deploy/7")
  await expect(page.getByRole("heading", { name: "Availability" })).toBeVisible()
  await expect(
    page.getByText(
      "Docker is unavailable on this host, so container lifecycle cannot be observed.",
    ),
  ).toBeVisible()
  await expect(page.getByTestId("availability-days")).toHaveCount(0)
})

test("the overview reads in sentences, with no metric tile anywhere in it", async ({ page }) => {
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/7")
  await expect(page.getByRole("heading", { name: "Delivery" })).toBeVisible()
  await expect(page.locator('[data-slot="reading-line"]')).toHaveCount(4)
  await expect(page.getByRole("link", { name: "CPU on Runtime" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Traffic on Logs", exact: true })).toBeVisible()
  await expect(page.getByTestId("insights-daily")).toBeVisible()
  await expect(page.getByRole("heading", { name: "Release history" })).toHaveCount(0)
  await expect(page.locator('[data-slot="stat-tile"]')).toHaveCount(0)
})

test("the deployments tab reports delivery figures with their basis and window", async ({
  page,
}, testInfo) => {
  await mockProject(page)
  await page.goto("/deploy/7/deployments")
  await expect(page.getByRole("heading", { name: "Delivery" })).toBeVisible()
  // The Overview's lead, on the source's mark, then the figures as one line
  // of facts whose basis is each one's title.
  await expect(
    page.getByText("9 of 12 releases succeeded in the last 30 days", { exact: true }),
  ).toBeVisible()
  const facts = page.locator('[data-slot="delivery-facts"]')
  await expect(facts).not.toContainText("% succeeded")
  await expect(facts.getByTitle("9 successful over 30 days")).toHaveText("2.1 a week")
  await expect(facts.getByTitle("Mean over 2 recovered failures")).toHaveText("1.5h to recover")
  await expect(facts.getByText("1 failed in a row")).toHaveClass(/text-destructive/)
  await expect(page.getByText(/Health gate failed/)).toBeVisible()
  await expect(page.getByTestId("insights-daily").locator("li")).toHaveCount(31)
  // Release time is drawn on the same days as the releases, against a scale
  // it names: the slowest day at the top and the window's median ruled across.
  const durations = page.getByTestId("insights-durations")
  await expect(durations.locator("li")).toHaveCount(31)
  await expect(page.getByText("median 1m 35s", { exact: true })).toBeVisible()
  // Each day answers under the pointer, the empty ones too, in both charts.
  const tooltip = page.getByRole("tooltip")
  await durations.locator("li").first().hover()
  await expect(tooltip).toHaveText(/Aug 4.*1m 35s, median of 1 successful release/)
  await durations.locator("li").nth(1).hover()
  await expect(tooltip).toHaveText(/Aug 5.*No successful release/)
  const releases = page.getByTestId("insights-daily")
  await releases.locator("li").first().hover()
  await expect(tooltip).toHaveText(/Aug 4.*1 succeeded.*1 failed/)
  await releases.locator("li").nth(1).hover()
  await expect(tooltip).toHaveText(/Aug 5.*No releases/)
  // One tab stop for a chart of 31 days, and the arrows walk them.
  await expect(releases.locator('li[tabindex="0"]')).toHaveCount(1)
  await releases.locator("li").nth(1).focus()
  await page.keyboard.press("ArrowLeft")
  await expect(tooltip).toHaveText(/Aug 4.*1 succeeded/)
  await page.mouse.move(0, 0)
  await page.keyboard.press("Escape")
  await expect(tooltip).toHaveCount(0)
  await expect(page.getByText(/^3 failed releases · last /)).toBeVisible()

  // A reason for failing narrows the history to the failed runs, and each
  // status chip counts what it would show.
  await expect(page.getByRole("button", { name: /^All/ })).toHaveText(/All\s*1/)
  // Each cause's press is named by the cause it shows (WCAG 2.5.3).
  await page
    .getByRole("button", { name: /, show the failed deployments$/ })
    .first()
    .click()
  await expect(page.getByRole("button", { name: /^Failed/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByText("No deployments match", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Clear filters", exact: true }).click()

  await page.getByRole("combobox", { name: "Insights window" }).click()
  await page.getByRole("option", { name: "Last 7 days" }).click()
  await expect(
    page.getByText("2 of 3 releases succeeded in the last 7 days", { exact: true }),
  ).toBeVisible()
  await expect(facts).not.toContainText("% succeeded")
  await expect(page.getByTestId("insights-daily").locator("li")).toHaveCount(8)
  await expect(page.getByTestId("insights-durations").locator("li")).toHaveCount(8)

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`deployments-${width}.png`), fullPage: true })
  }
})

// Why releases failed is read as figures, not as bars of different lengths:
// each cause a row of one height with its count and its share of every failed
// release in columns that end on one edge, at a laptop's width and a phone's.
for (const viewport of [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`the failure causes are figures in columns at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await mockProject(page)
    await page.goto("/deploy/7")
    const failures = page
      .getByRole("heading", { name: "Why releases failed" })
      .locator("xpath=ancestor::header[1]/..")
    await expect(failures.locator("[data-slot=bar-list]")).toHaveCount(0)
    const rows = failures.locator("[data-slot=rank-row]")
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText("×2")
    // Two of the three failed releases, and one of them.
    await expect(rows.first().locator("[data-slot=rank-share]")).toHaveText("67%")
    await expect(rows.nth(1).locator("[data-slot=rank-share]")).toHaveText("33%")
    await failures.scrollIntoViewIfNeeded()
    await risen(page)
    const boxes = await Promise.all((await rows.all()).map((row) => row.boundingBox()))
    expect(boxes.map((box) => box!.height)).toEqual([32, 32])
    expect(boxes[1]!.y - boxes[0]!.y).toBe(32)
    const edges = await Promise.all(
      (await failures.locator("[data-slot=rank-share]").all()).map(async (cell) => {
        const box = (await cell.boundingBox())!
        return Math.round(box.x + box.width)
      }),
    )
    expect(new Set(edges).size).toBe(1)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
}

test("a window nothing succeeded in draws no release time, and a lone cause no bar", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/insights**", (route) =>
    json(route, {
      projectId: 7,
      windowDays: 30,
      generatedAt: now,
      runs: 2,
      succeeded: 0,
      failed: 2,
      rolledBack: 0,
      cancelled: 0,
      successRate: 0,
      failureStreak: 2,
      medianDurationSeconds: 0,
      p95DurationSeconds: 0,
      deploysPerWeek: 0,
      meanRecoverySeconds: 0,
      recoveredFailures: 0,
      lastFailureAt: now,
      daily: Array.from({ length: 31 }, (_, index) => ({
        date: `2026-08-${String(1 + index).padStart(2, "0")}`,
        succeeded: 0,
        failed: index === 30 ? 2 : 0,
        cancelled: 0,
        medianDurationSeconds: 0,
      })),
      topFailures: [{ code: "build_failed", count: 2 }],
    }),
  )
  await page.goto("/deploy/7/deployments")
  await expect(page.getByTestId("insights-daily").locator("li")).toHaveCount(31)
  // A day with no successful release has no duration: thirty-one of them are
  // not a chart of zeros, and the reading says why it is empty.
  await expect(page.getByTestId("insights-durations")).toHaveCount(0)
  await expect(page.getByText("no release succeeded in this window", { exact: true })).toBeVisible()
  await expect(
    page.getByText("no failure followed by a success yet", { exact: true }),
  ).toBeVisible()

  // One cause is every failure, so it is named with its count and still
  // narrows the list — a full bar beside nothing compared nothing.
  const failures = page
    .getByRole("heading", { name: "Why releases failed" })
    .locator("xpath=ancestor::header[1]/..")
  await expect(failures.locator("[data-slot=bar-list]")).toHaveCount(0)
  // Named by the words it shows, its press said in its tip.
  const cause = failures.getByRole("button", { name: /^Build failed/ })
  await expect(cause).toHaveAttribute("title", "Show the failed deployments")
  await expect(cause).toHaveText(/Build failed\s*×2/)
  await cause.click()
  await expect(page.getByRole("button", { name: /^Failed/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

// The base fixture's single run is still mid-flight and carries no release
// yet; rollback and comparison read the run that *produced* each release, so
// this stands in two completed ones — the shape a real fleet has once more
// than one deployment has finished.
async function mockTwoCompletedReleases(page: import("@playwright/test").Page, paged = false) {
  const runs = [
    { ...run, id: 84, runNumber: 2, state: "succeeded", releaseId: 20, operation: "deploy" },
    {
      ...run,
      id: 83,
      runNumber: 1,
      state: "succeeded",
      releaseId: 19,
      operation: "deploy",
      requestedAt: "2026-09-02T12:00:00Z",
      endedAt: "2026-09-02T12:02:00Z",
    },
  ]
  await page.route("**/api/v1/deploy/7/runs**", (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get("view") !== "engine") return route.fallback()
    if (paged) {
      return json(
        route,
        url.searchParams.has("before")
          ? { runs: [runs[1]], running: false }
          : { runs: [runs[0]], running: false, nextBefore: runs[0].id },
      )
    }
    return json(route, { runs, running: false })
  })
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    json(route, { project, running: false, deployment: { ...deployment, activeRun: undefined } }),
  )
}

test("a retained release's row compares against the live one", async ({ page }) => {
  await mockProject(page)
  await mockTwoCompletedReleases(page)
  await page.goto("/deploy/7/deployments")

  const retainedRow = page.getByRole("listitem").filter({ hasText: "#1 Deploy" })
  const liveRow = page.getByRole("listitem").filter({ hasText: "#2 Deploy" })
  await expect(liveRow.getByText("Live", { exact: true })).toBeVisible()

  // Each run's leading mark is who started it; the live release is a state.
  await expect(liveRow.getByRole("link", { name: "Open #2 Deploy", exact: true })).toBeVisible()

  await retainedRow.getByRole("button", { name: "Actions for #1 Deploy", exact: true }).click()
  const link = page.getByRole("menuitem", { name: /Compare with live/ })
  const href = "/deploy/7/deployments/compare?environment=12&from=19&to=20"
  await expect(link).toHaveAttribute("href", href)
  const query = page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith("/releases/20/comparison"),
  )
  await link.click()
  expect(new URL((await query).url()).searchParams.get("from")).toBe("19")
  await expect(page).toHaveURL(href)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  // The two releases are named as every other surface names them.
  const comparison = page.getByRole("region", { name: "What changed", exact: true })
  await expect(comparison.getByTitle("Release #1 compared with release #2")).toBeVisible()
  await expect(comparison.getByText(project.name, { exact: true })).toBeVisible()
  await expect(comparison.getByText("source revision")).toBeVisible()
  // A revision reads short, as the header draws the two releases.
  await expect(comparison.getByText("9988776 → a12bc34")).toBeVisible()
  const image = comparison.getByRole("region", { name: "Upstream image" })
  await expect(image.getByText("newer image upstream", { exact: true })).toHaveCount(1)
  await expect(image).toContainText("aaaaaaaaaaaa → upstream bbbbbbbbbbbb")
  await expect(image).not.toContainText("The upstream tag now points")
  const variables = comparison.getByRole("region", { name: "Variables" })
  await expect(variables.getByText("API_TOKEN")).toBeVisible()
  await expect(variables.getByText("digest only")).toBeVisible()
  // What did not change is one line, not a section per part.
  await expect(comparison.getByText(/^Unchanged: /)).toBeVisible()
  await expect(comparison.getByRole("region", { name: "Retained artifacts" })).toBeVisible()

  // A changed live target and a different viewport do not change this saved pair.
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    json(route, { project, running: false, deployment: { ...deployment, liveReleaseId: 21 } }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await expect(comparison.getByTitle("Release #1 compared with release #2")).toBeVisible()
  await expect(image).toContainText("aaaaaaaaaaaa → upstream bbbbbbbbbbbb")
  await expect(comparison.getByText("retained for rollback to release 2")).toBeVisible()
  await expect(variables.getByText("digest only")).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )

  await page.setViewportSize({ width: 320, height: 770 })
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  await page.evaluate(() => document.fonts.ready)
  const retained = comparison.getByRole("region", { name: "Retained artifacts" })
  for (const value of [
    variables.getByText("API_TOKEN"),
    variables.getByText("digest only"),
    image.getByText("example.test/api:v2"),
    retained.getByText("example.test/api:v2"),
  ]) {
    await expect(value).toBeVisible()
    expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), String(value)).toBe(
      true,
    )
  }
})

test("Back returns from a comparison to the filtered deployment list", async ({ page }) => {
  await mockProject(page)
  await mockTwoCompletedReleases(page)
  await page.goto("/deploy/7/deployments")
  const filter = page
    .getByRole("group", { name: "Deployment status" })
    .getByRole("button", { name: /^Ready/ })
  await filter.click()
  await page.getByRole("button", { name: "Actions for #1 Deploy", exact: true }).click()
  await page.getByRole("menuitem", { name: "Compare with live" }).click()
  await expect(page.getByTitle("Release #1 compared with release #2")).toBeVisible()
  await page.goBack()
  await expect(filter).toHaveAttribute("aria-pressed", "true")
})

test("a comparison returns to the older deployment that opened it", async ({ page }) => {
  await mockProject(page)
  await mockTwoCompletedReleases(page, true)
  await page.goto("/deploy/7/deployments")
  const filter = page
    .getByRole("group", { name: "Deployment status" })
    .getByRole("button", { name: /^Ready/ })
  await filter.click()
  await page.getByRole("button", { name: "Load older deployments" }).click()
  const row = page.getByRole("link", { name: "Open #1 Deploy", exact: true })
  await expect(row).toBeVisible()
  await page.getByRole("button", { name: "Actions for #1 Deploy", exact: true }).click()
  await page.getByRole("menuitem", { name: "Compare with live" }).click()
  await expect(page.getByTitle("Release #1 compared with release #2")).toBeVisible()
  await page.getByRole("main").getByRole("link", { name: "Deployments", exact: true }).click()
  await expect(filter).toHaveAttribute("aria-pressed", "true")
  await expect(row).toBeFocused()
  await expect(row).toBeInViewport()
  await expect(page.getByRole("button", { name: "Load older deployments" })).toHaveCount(0)
})

test("a missing release or an incomplete comparison link never falls back to another pair", async ({
  page,
}) => {
  await mockProject(page)
  const requests: string[] = []
  await page.route("**/api/v1/deploy/7/environments/12/releases/*/comparison**", (route) => {
    requests.push(route.request().url())
    return route.fulfill({
      status: 404,
      json: { error: { code: "not_found", message: "Release not found" } },
    })
  })
  await page.goto("/deploy/7/deployments/compare?environment=12&to=20")
  await expect(page.getByText(/This link needs one environment/)).toBeVisible()
  expect(requests).toHaveLength(0)
  await page.goto("/deploy/7/deployments/compare?environment=12&from=19&to=20")
  await expect(page.getByText(/One or both releases could not be found/)).toBeVisible()
  expect(new Set(requests.map((url) => new URL(url).search))).toEqual(new Set(["?from=19"]))
  await page.locator('[data-slot=page-context] a[href="/deploy/7/deployments"]').click()
  await expect(page).toHaveURL(/\/deploy\/7\/deployments$/)
})

test("the live release's row opens what changed in it", async ({ page }) => {
  await mockProject(page)
  await mockTwoCompletedReleases(page)
  await page.goto("/deploy/7/deployments")
  const liveRow = page.getByRole("listitem").filter({ hasText: "#2 Deploy" })
  await liveRow.getByRole("button", { name: "Actions for #2 Deploy", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: /Compare with live/ })).toHaveCount(0)
  const changes = page.getByRole("menuitem", { name: /What changed in this release/ })
  await expect(changes).toHaveAttribute(
    "href",
    "/deploy/7/deployments/compare?environment=12&from=19&to=20",
  )
  await changes.click()
  const sheet = page.getByRole("region", { name: "What changed", exact: true })
  await expect(sheet.getByTitle("Release #1 compared with release #2")).toBeVisible()
})

test("a retained release's row rolls back to live through the dialog", async ({ page }) => {
  const dashboard = await mockProject(page, {
    operations: { ...healthyOperations, domains: { status: "available", domains: [] } },
  })
  await mockTwoCompletedReleases(page)
  await page.goto("/deploy/7/deployments")

  const retainedRow = page.getByRole("listitem").filter({ hasText: "#1 Deploy" })
  // Roll back to this release — straight to the review step, no typed phrase.
  await retainedRow.getByRole("button", { name: "Actions for #1 Deploy", exact: true }).click()
  await page.getByRole("menuitem", { name: /Roll back to this release/ }).click()
  const dialog = page.getByRole("dialog", { name: "Roll back to release #1" })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole("textbox")).toHaveCount(0)
  await expect(dialog.getByRole("region", { name: "Domains" })).toHaveText(
    "The live release has no public domains",
  )
  await expect(dialog.getByText(/not rolled back/)).toBeVisible()
  // What moves is said as data, beside the release it moves to.
  await expect(dialog.getByText("Release #2", { exact: true })).toBeVisible()
  await expect(dialog.getByText("Release #1", { exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Roll back", exact: true }).click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/90$/)
  expect(dashboard.actions()).toEqual(["rollback"])
})

test("the overview withdraws rollback domains while its shared operations read refreshes and fails", async ({
  page,
}) => {
  await mockProject(page)
  await mockTwoCompletedReleases(page)
  const refreshing = Promise.withResolvers<void>()
  let reads = 0
  await page.route("**/api/v1/deploy/7/operations*", async (route) => {
    if (++reads === 1) return json(route, healthyOperations)
    await refreshing.promise
    return route.fulfill({ status: 503, json: { error: { message: "Unavailable" } } })
  })
  await page.goto("/deploy/7")
  await page.getByRole("button", { name: "Production actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Roll back", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: /^Roll back/ })
  await dialog.getByRole("button", { name: "Continue" }).click()
  const domains = dialog.getByRole("region", { name: "Domains" })
  await expect(domains).toContainText("api.example.test")
  expect(reads).toBe(1)
  await page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")))
  await expect.poll(() => reads).toBe(2)
  await expect(domains).toHaveText("Domains not confirmed")
  const failed = page.waitForResponse("**/api/v1/deploy/7/operations*")
  refreshing.resolve()
  expect((await failed).status()).toBe(503)
  await expect(domains).toHaveText("Domains not confirmed")
})

test("pin and unpin a release from its row menu", async ({ page }) => {
  await mockProject(page)
  await mockTwoCompletedReleases(page)
  let releases = [
    {
      id: 20,
      projectId: 7,
      environmentId: 12,
      number: 2,
      runId: 84,
      predecessorReleaseId: 19,
      state: "live",
      planRevision: 2,
      sourceRevision: "a12bc34d56ef7890",
      configDigest: `sha256:${"b".repeat(64)}`,
      variablesDigest: `sha256:${"c".repeat(64)}`,
      strategy: "blue_green",
      expectedDowntime: false,
      createdAt: now,
      activatedAt: now,
      pinned: false,
    },
    {
      id: 19,
      projectId: 7,
      environmentId: 12,
      number: 1,
      runId: 83,
      state: "retained",
      planRevision: 1,
      sourceRevision: "99887766554433221100",
      configDigest: `sha256:${"e".repeat(64)}`,
      variablesDigest: `sha256:${"f".repeat(64)}`,
      strategy: "blue_green",
      expectedDowntime: false,
      createdAt: "2026-09-02T12:00:00Z",
      retiredAt: now,
      pinned: true,
    },
  ]
  const pinCalls: { id: number; pinned: boolean }[] = []
  await page.route("**/api/v1/deploy/7/environments/12/releases**", (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/deploy/7/environments/12/releases" && request.method() === "GET") {
      return json(route, releases)
    }
    const match = path.match(/^\/deploy\/7\/environments\/12\/releases\/(\d+)\/pin$/)
    if (match && request.method() === "PUT") {
      const id = Number(match[1])
      const { pinned } = request.postDataJSON() as { pinned: boolean }
      pinCalls.push({ id, pinned })
      releases = releases.map((release) => (release.id === id ? { ...release, pinned } : release))
      return json(
        route,
        releases.find((release) => release.id === id),
      )
    }
    return route.fallback()
  })
  await page.goto("/deploy/7/deployments")

  const retainedRow = page.getByRole("listitem").filter({ hasText: "#1 Deploy" })
  const liveRow = page.getByRole("listitem").filter({ hasText: "#2 Deploy" })
  await expect(retainedRow.getByText("Pinned", { exact: true })).toBeVisible()
  await expect(liveRow.getByText("Pinned", { exact: true })).toHaveCount(0)

  await retainedRow.getByRole("button", { name: "Actions for #1 Deploy", exact: true }).click()
  await page.getByRole("menuitem", { name: "Unpin release" }).click()
  await expect(page.getByText("Release unpinned", { exact: true })).toBeVisible()
  await expect(retainedRow.getByText("Pinned", { exact: true })).toHaveCount(0)

  await liveRow.getByRole("button", { name: "Actions for #2 Deploy", exact: true }).click()
  await page.getByRole("menuitem", { name: "Pin release" }).click()
  await expect(page.getByText("Release pinned", { exact: true })).toBeVisible()
  await expect(liveRow.getByText("Pinned", { exact: true })).toBeVisible()

  expect(pinCalls).toEqual([
    { id: 19, pinned: false },
    { id: 20, pinned: true },
  ])
})

test("Load older deployments appends a page using the environment and cursor", async ({ page }) => {
  await mockProject(page)
  const requests: URLSearchParams[] = []
  await page.route("**/api/v1/deploy/7/runs**", (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get("view") !== "engine") return route.fallback()
    // The newest page carries a cursor, which is what makes the engine's
    // "there is more" visible as the button in the first place.
    if (!url.searchParams.has("before")) {
      return json(route, { runs: [run], running: true, nextBefore: run.id })
    }
    requests.push(url.searchParams)
    return json(route, {
      runs: [
        {
          ...run,
          id: 50,
          runNumber: 0,
          state: "succeeded",
          requestedAt: "2026-09-01T12:00:00Z",
          endedAt: "2026-09-01T12:01:00Z",
        },
      ],
      running: false,
    })
  })
  await page.goto("/deploy/7/deployments")
  await expect(page.getByText("#1 Deploy", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Load older deployments", exact: true }).click()
  await expect(page.getByText("#0 Deploy", { exact: true })).toBeVisible()
  expect(requests).toHaveLength(1)
  expect(requests[0].get("environment")).toBe("12")
  expect(requests[0].get("before")).toBe("84")
  expect(requests[0].get("limit")).toBe("30")
  expect(requests[0].get("state")).toBeNull()

  // The mocked page carries no `nextBefore`, so the engine is out of older
  // runs and the button that asked for more of them goes away.
  await expect(page.getByRole("button", { name: "Load older deployments" })).toHaveCount(0)
})

test("a project whose newest page has no cursor never offers older deployments", async ({
  page,
}) => {
  await mockProject(page)
  await page.goto("/deploy/7/deployments")
  await expect(page.getByText("#1 Deploy", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Load older deployments" })).toHaveCount(0)
})

test("a rolled-back run offers no Retry", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/runs**", (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get("view") !== "engine") return route.fallback()
    return json(route, {
      runs: [{ ...run, state: "rolled_back", releaseId: undefined }],
      running: false,
    })
  })
  await page.goto("/deploy/7/deployments")
  await page.getByRole("button", { name: "Actions for #1 Deploy", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Open deployment" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Retry" })).toHaveCount(0)
})

test("a legacy project's commit rollback uses ordinary confirmation", async ({ page }) => {
  await mockProject(page, { normalized: false })
  await page.goto("/deploy/7/deployments")
  const list = page.getByRole("list", { name: "Recoverable commits" })
  await expect(list.getByText("Current release")).toBeVisible()
  const row = list.getByRole("listitem").filter({ hasText: "Known-good release" })
  await row.getByRole("button", { name: "Roll back" }).click()

  const dialog = page.getByRole("dialog", { name: "Roll back" })
  await expect(dialog).toContainText("api-production")
  const confirmButton = dialog.getByRole("button", { name: "Roll back", exact: true })
  await expect(dialog.getByPlaceholder("Type the phrase above")).toHaveCount(0)
  await expect(confirmButton).toBeEnabled()
  await confirmButton.click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/86$/)
})

test("the console tab opens the default shell with only actions and fullscreen", async ({
  page,
}, testInfo) => {
  const runtime: DeploymentRuntimeServices = {
    status: "available",
    observedAt: now,
    services: [
      {
        containerId: "abc123",
        name: "jd-e12-r20",
        releaseId: 20,
        liveRelease: true,
        state: "running",
        health: "healthy",
        imageId: "sha256:abc",
      },
      {
        containerId: "def456",
        name: "jd-e12-r19",
        releaseId: 19,
        liveRelease: false,
        state: "running",
        health: "healthy",
        imageId: "sha256:def",
      },
    ],
  }
  await mockProject(page, { normalized: true, runtime })
  const socketUrls: URL[] = []
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/exec/, (socket) => {
    socketUrls.push(new URL(socket.url()))
  })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    socketUrls.length = 0
    await page.goto("/deploy/7/console")
    await expect(page.getByText("jd-e12-r20 · deployment shell")).toBeVisible()
    await expect
      .poll(() => socketUrls.at(-1)?.pathname)
      .toBe("/api/v1/docker/containers/abc123/exec")
    expect(socketUrls.at(-1)?.searchParams.has("cmd")).toBe(false)
    expect(socketUrls.at(-1)?.searchParams.has("user")).toBe(false)
    await expect(page.getByRole("combobox", { name: "Shell", exact: true })).toHaveCount(0)
    await expect(page.getByRole("combobox", { name: "Run as", exact: true })).toHaveCount(0)
    await expect(page.getByRole("combobox", { name: "Console container" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: /^Search scrollback/ })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Send a saved command" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Terminal settings" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Terminal actions" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Fullscreen", exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`console-${width}.png`), fullPage: true })
  }

  await page.getByRole("button", { name: "Terminal actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Save scrollback" })).toBeVisible()
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Fullscreen", exact: true }).click()
  await expect(page.getByRole("button", { name: "Leave fullscreen (Esc)" })).toBeVisible()
  await page.getByRole("button", { name: "Leave fullscreen (Esc)" }).click()
  await expect(page.getByRole("button", { name: "Fullscreen", exact: true })).toBeVisible()

  await mockProject(page, {
    normalized: true,
    runtime: { status: "available", observedAt: now, services: [] },
  })
  await page.goto("/deploy/7/console")
  await expect(page.getByText("No running container")).toBeVisible()
})

test.describe("the deployment shell on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("at 200% text the shell help identifies the full destination", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await mockProject(page, { showcase: true })
    await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/exec/, (socket) => {
      socket.send(Buffer.from("app $ "))
    })
    await page.goto("/deploy/7/console")
    const help = page.getByRole("button", { name: "What this shell reaches" })
    await expect(help).toBeVisible()
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    await help.tap()
    const detail = page.getByRole("dialog", { name: "What this shell reaches" })
    await expect(detail).toContainText("Inside api-production-r20 · release #2")
    await expect(detail).toContainText("not on the host")
    await expect(detail).toBeInViewport({ ratio: 1 })
  })

  for (const keyboard of ["resized", "panned"] as const) {
    test(`the prompt and keys fit a ${keyboard} viewport`, async ({ page }) => {
      await mockProject(page, { showcase: true })
      const input: string[] = []
      await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/exec/, (socket) => {
        socket.onMessage((message) => {
          if (typeof message !== "string") input.push(message.toString())
        })
        // The prompt can be on the final row after a long command.
        socket.send(Buffer.from("\x1b[999;1Happ $ "))
      })
      await page.goto("/deploy/7/console")
      await expect(page.locator(".xterm-helper-textarea")).toBeFocused()
      const screen = page.locator(".xterm-screen")
      const keys = page.locator("[data-slot=control-keys]")
      await expect(screen).toBeVisible()
      const footer = page.locator("[data-slot=pane-footer]").filter({
        has: page.getByRole("button", { name: "What this shell reaches" }),
      })
      await expectPressBox(footer.getByRole("button", { name: "What this shell reaches" }))
      await expectPressBox(footer.getByRole("link", { name: "Logs", exact: true }))
      const full = (await screen.boundingBox())!
      if (keyboard === "resized") {
        await page.setViewportSize({ width: 390, height: 480 })
      } else {
        // The keyboard can leave the 844px layout intact and pan only what is visible.
        await page.evaluate(() => {
          const viewport = window.visualViewport!
          Object.defineProperties(viewport, {
            height: { configurable: true, value: 375 },
            offsetTop: { configurable: true, value: 48 },
          })
          viewport.dispatchEvent(new Event("resize"))
        })
      }
      const bottom = keyboard === "resized" ? 480 : 423
      await expect
        .poll(() => keys.evaluate((el) => el.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual(bottom)
      // The emulator must refit its rows too. Clipping the old grid would hide the prompt.
      await expect
        .poll(() => screen.evaluate((el) => el.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual((await keys.boundingBox())!.y)
      await expect(screen).toBeVisible()
      for (const name of ["Ctrl+C", "Esc"]) {
        const button = keys.getByRole("button", { name, exact: true })
        await expect(button).toBeInViewport({ ratio: 1 })
        await button.tap()
        await expect(page.locator(".xterm-helper-textarea")).toBeFocused()
      }
      await expect.poll(() => input).toEqual(["\x03", "\x1b"])
      if (keyboard === "resized") {
        await page.setViewportSize({ width: 390, height: 844 })
      } else {
        await page.evaluate(() => {
          const viewport = window.visualViewport!
          Reflect.deleteProperty(viewport, "height")
          Reflect.deleteProperty(viewport, "offsetTop")
          viewport.dispatchEvent(new Event("resize"))
        })
      }
      await expect.poll(async () => (await screen.boundingBox())?.height).toBe(full.height)
    })
  }
})

test("Runtime hands a service straight to its own console preselected", async ({ page }) => {
  const runtime: DeploymentRuntimeServices = {
    status: "available",
    observedAt: now,
    services: [
      {
        containerId: "abc123",
        name: "jd-e12-r20",
        releaseId: 20,
        liveRelease: true,
        state: "running",
        health: "healthy",
        imageId: "sha256:abc",
      },
      {
        containerId: "def456",
        name: "jd-e12-r19",
        releaseId: 19,
        liveRelease: false,
        state: "running",
        health: "healthy",
        imageId: "sha256:def",
      },
    ],
  }
  await mockProject(page, { normalized: true, runtime })
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/(exec|stats\/stream)/, () => {})
  await page.goto("/deploy/7/runtime")
  const list = page.getByRole("list", { name: "Runtime services" })
  await list.getByRole("button", { name: "Actions for jd-e12-r19" }).click()
  await page.getByRole("menuitem", { name: "Console" }).click()
  await expect(page).toHaveURL(/\/deploy\/7\/console\?service=def456$/)
  await expect(page.getByText("jd-e12-r19 · deployment shell")).toBeVisible()
})

test("the game workspace sends commands, moderates players and edits only declared settings", async ({
  page,
}) => {
  const sent: string[] = []
  let written: Record<string, string> | null = null
  let players = {
    supported: true,
    status: "available",
    online: 1,
    maximum: 20,
    names: ["Notch"],
    observedAt: now,
  }
  await mockProject(page)
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    json(route, {
      project,
      running: false,
      deployment: { ...deployment, profile: "game", buildMethod: "image", activeRun: undefined },
    }),
  )
  await page.route("**/api/v1/deploy/7/game**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/deploy/7/game") {
      return json(route, {
        status: "available",
        blueprintId: "minecraft-java",
        edition: "java",
        containerId: "mc123",
        address: "play.example.test:25565",
        console: true,
        players,
        files: [],
      })
    }
    if (path === "/deploy/7/game/players" && request.method() === "GET") {
      return json(route, players)
    }
    if (path === "/deploy/7/game/console") {
      const body = request.postDataJSON() as { command: string }
      sent.push(body.command)
      return json(route, {
        command: body.command,
        output: "There are 1 of a max of 20 players online: Notch",
        exitCode: 0,
        executedAt: now,
      })
    }
    if (path.startsWith("/deploy/7/game/players/")) {
      const action = path.split("/").at(-1)
      sent.push(`${action}:${(request.postDataJSON() as { name: string }).name}`)
      players = { ...players, online: 0, names: [] }
      return json(route, { command: action, output: "", exitCode: 0, executedAt: now })
    }
    if (path === "/deploy/7/game/properties" && request.method() === "GET") {
      return json(route, {
        status: "available",
        path: "/data/server.properties",
        // What the API sends: only the declared keys, as the file writes them.
        raw: "motd=Old name\nmax-players=20\n",
        values: { motd: "Old name", "max-players": "20" },
        restartRequired: true,
        known: [
          { key: "motd", kind: "text", label: "Server list description" },
          {
            key: "max-players",
            kind: "number",
            label: "Maximum players",
            minimum: 1,
            maximum: 1000,
          },
          {
            key: "difficulty",
            kind: "choice",
            label: "Difficulty",
            choices: [
              { value: "easy", label: "Easy" },
              { value: "normal", label: "Normal" },
            ],
          },
        ],
      })
    }
    if (path === "/deploy/7/game/properties" && request.method() === "PUT") {
      written = (request.postDataJSON() as { changes: Record<string, string> }).changes
      return json(route, { applied: Object.keys(written), restartRequired: true })
    }
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "not_available", message: "Not mocked" } }),
    })
  })

  await page.goto("/deploy/7/console")
  await expect(page.getByRole("log", { name: "Console transcript" })).toBeVisible()
  // The game's identity line: where players join, and how full it is.
  await expect(page.getByText("play.example.test:25565")).toBeVisible()
  await expect(page.getByRole("meter", { name: "Players online" })).toBeVisible()
  const field = page.getByRole("textbox", { name: "Command" })
  await field.fill("list")
  await page.getByRole("button", { name: "Send" }).click()
  await expect(page.getByText("There are 1 of a max of 20 players online: Notch")).toBeVisible()
  expect(sent).toContain("list")
  // The previous command comes back with the up arrow rather than being retyped.
  await field.focus()
  await page.keyboard.press("ArrowUp")
  await expect(field).toHaveValue("list")
  // The footer is one line; what the console refuses is behind its mark.
  await expect(page.getByText("Plain game commands only")).toBeVisible()
  await expect(page.getByText(/Anything carrying a shell character/)).toHaveCount(0)
  await page.getByRole("button", { name: "What the console accepts" }).hover()
  await expect(page.getByRole("tooltip")).toContainText("Anything carrying a shell character")
  await expect(page.getByRole("button", { name: "Copy the transcript" })).toBeEnabled()

  await page.goto("/deploy/7/players")
  const list = page.getByRole("list", { name: "Online players" })
  await expect(list.getByText("Notch")).toBeVisible()
  // A player is drawn as the game draws one, and the page says since when it
  // has seen them on: found on at the first read, not seen to arrive.
  await expect(list.locator('[data-slot="player-face"]')).toHaveCount(1)
  await expect(list.getByText(/^on before \d\d:\d\d$/).last()).toBeVisible()
  // A ban is behind the menu and asks first; backing out sends nothing.
  await list.getByRole("button", { name: "Actions for Notch" }).click()
  await page.getByRole("menuitem", { name: /^Ban/ }).click()
  const ban = page.getByRole("dialog", { name: "Ban this player" })
  await expect(ban.getByText("play.example.test:25565")).toBeVisible()
  await ban.getByRole("button", { name: "Cancel" }).click()
  expect(sent).not.toContain("ban:Notch")
  await list.getByRole("button", { name: "Kick" }).click()
  await expect.poll(() => sent).toContain("kick:Notch")

  await page.goto("/deploy/7/game-settings")
  await expect(page.getByLabel("Server list description")).toHaveValue("Old name")
  // A settings page like the project's others: the strip of what is saved and
  // not live, then the declared keys in sections by what they are about, each
  // head saying what the section is.
  await expect(page.getByRole("region", { name: "Changes not live yet" })).toBeVisible()
  const sections = page.locator('[data-slot="setting"]')
  await expect(sections.getByRole("heading", { level: 2 })).toHaveText([
    "World",
    "Players",
    "Network",
    "The file on disk",
  ])
  await expect(sections.nth(1)).toContainText("20 players")
  await expect(sections.nth(2)).toContainText("Old name")
  // A closed choice is one segmented control, not a list behind a press.
  await expect(page.getByRole("radiogroup", { name: "Difficulty" }).getByRole("radio")).toHaveCount(
    2,
  )
  // The file's own word for a setting is not shown until asked for: on the
  // label's hover, and in the folded file view.
  await expect(page.getByText("max-players", { exact: true })).toBeHidden()
  await page.getByText("Maximum players", { exact: true }).hover()
  await expect(page.getByRole("tooltip")).toHaveText("max-players")
  // The declared lines as the file writes them, and no control for anything
  // the blueprint does not declare.
  await page.getByText("View the file on disk", { exact: true }).click()
  await expect(page.getByText("max-players=20")).toBeVisible()
  await expect(page.getByLabel("experimental")).toHaveCount(0)
  // A declared range is said inside the field, and a value outside it holds Save.
  await expect(page.getByText("1–1000")).toBeVisible()
  await page.getByLabel("Maximum players").fill("5000")
  await expect(page.getByText("Maximum players takes 1 to 1000")).toBeVisible()
  await expect(page.getByRole("button", { name: /^Save/ })).toBeDisabled()
  await page.getByLabel("Maximum players").fill("20")
  // An edit says what the field was on the label's own line, so the fields
  // under it stay where they are.
  const description = page.getByLabel("Server list description")
  const below = page.getByText("View the file on disk", { exact: true })
  await risen(page)
  const before = await below.boundingBox()
  await description.fill("New name")
  await expect(page.getByText("was “Old name”")).toBeVisible()
  await risen(page)
  expect((await below.boundingBox())?.y).toBe(before?.y)
  await expect(sections.nth(2)).toContainText("Unsaved changes")
  await expect(sections.nth(0)).not.toContainText("Unsaved changes")
  // When the save applies is the bar's line to say.
  await expect(saveBar(page)).toContainText("Server settings · Applies when the server restarts")
  await page.getByRole("button", { name: /^Save/ }).click()
  await expect.poll(() => written).toEqual({ motd: "New name" })
})

test("a game server's console and settings are where their outlines were once the game answers", async ({
  page,
}) => {
  let release = () => {}
  let gate = Promise.resolve()
  const hold = () => {
    gate = new Promise<void>((resolve) => {
      release = resolve
    })
  }
  await mockProject(page)
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    json(route, {
      project,
      running: false,
      deployment: { ...deployment, profile: "game", buildMethod: "image", activeRun: undefined },
    }),
  )
  await page.route("**/api/v1/deploy/7/game**", async (route) => {
    await gate
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/deploy/7/game")
      return json(route, {
        status: "available",
        blueprintId: "minecraft-java",
        edition: "java",
        containerId: "mc123",
        address: "play.example.test:25565",
        console: true,
        players: {
          supported: true,
          status: "available",
          online: 1,
          maximum: 20,
          names: ["Notch"],
          observedAt: now,
        },
        files: [],
      })
    if (path === "/deploy/7/game/properties")
      return json(route, {
        status: "available",
        path: "/data/server.properties",
        values: { difficulty: "easy", "max-players": "20" },
        restartRequired: true,
        known: [
          {
            key: "difficulty",
            kind: "choice",
            label: "Difficulty",
            choices: [
              { value: "easy", label: "Easy" },
              { value: "hard", label: "Hard" },
            ],
          },
          { key: "max-players", kind: "number", label: "Maximum players" },
        ],
      })
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" })
  })

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })

    hold()
    await page.goto("/deploy/7/console")
    await expect(page.locator('[data-slot="game-identity-skeleton"]')).toBeVisible()
    await risen(page)
    const outline = await page.locator('[data-slot="pane"]').boundingBox()
    release()
    await expect(page.getByRole("log", { name: "Console transcript" })).toBeVisible()
    await risen(page)
    const pane = await page.locator('[data-slot="pane"]').boundingBox()
    expect(pane?.y, `the console moved at ${width}`).toBe(outline?.y)
    expect(pane?.height).toBe(outline?.height)

    hold()
    await page.goto("/deploy/7/game-settings")
    const skeleton = page.locator('[data-slot="setting-skeleton"]').first()
    await expect(skeleton).toBeVisible()
    await risen(page)
    const before = await skeleton.boundingBox()
    release()
    const section = page.locator('[data-slot="setting"]').first()
    await expect(section.getByRole("heading", { name: "World" })).toBeVisible()
    await risen(page)
    expect((await section.boundingBox())?.y, `the settings moved at ${width}`).toBe(before?.y)
  }
})

test("a game server that is not running draws each page as what it waits for, not the daemon's words", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    json(route, {
      project,
      running: false,
      deployment: { ...deployment, profile: "game", buildMethod: "image", activeRun: undefined },
    }),
  )
  const reason = "the live release has no running container"
  await page.route("**/api/v1/deploy/7/game**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/deploy/7/game")
      return json(route, { status: "unavailable", reason, console: true, files: [] })
    if (path === "/deploy/7/game/players")
      return json(route, {
        supported: false,
        status: "unavailable",
        reason,
        online: 0,
        maximum: 0,
        names: [],
        observedAt: now,
      })
    if (path === "/deploy/7/game/properties")
      return json(route, { status: "unavailable", reason, known: [] })
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" })
  })

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [path, sentence, step] of [
      ["console", "No running server to send commands to", "Runtime"],
      ["players", "No running server to ask who is on", "Console"],
      ["game-settings", "The settings file cannot be read right now", "Runtime"],
    ]) {
      await page.goto(`/deploy/7/${path}`)
      const empty = page.locator('[data-slot="empty-state"]')
      await expect(empty).toContainText(sentence)
      // The backend's reason is under the sentence, never the headline.
      await expect(empty).toContainText(reason)
      await expect(empty.getByRole("link", { name: step })).toHaveAttribute(
        "href",
        `/deploy/7/${step.toLowerCase()}`,
      )
      // The project's own mark stands over it, and nothing is cut off.
      await expect(empty.locator("img, svg").first()).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }
  }
})

test("a read-only account reads a game's settings and players and is offered no control it cannot use", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"] }),
  )
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    json(route, {
      project,
      running: false,
      deployment: { ...deployment, profile: "game", buildMethod: "image", activeRun: undefined },
    }),
  )
  await page.route("**/api/v1/deploy/7/game**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    const players = {
      supported: true,
      status: "available",
      online: 1,
      maximum: 20,
      names: ["Notch"],
      observedAt: now,
    }
    if (path === "/deploy/7/game")
      return json(route, {
        status: "available",
        blueprintId: "minecraft-java",
        edition: "java",
        containerId: "mc123",
        address: "play.example.test:25565",
        console: true,
        players,
        files: [],
      })
    if (path === "/deploy/7/game/players") return json(route, players)
    if (path === "/deploy/7/game/properties")
      return json(route, {
        status: "available",
        path: "/data/server.properties",
        values: { pvp: "true", "max-players": "20" },
        restartRequired: true,
        known: [
          { key: "pvp", kind: "boolean", label: "Player versus player" },
          { key: "max-players", kind: "number", label: "Maximum players" },
        ],
      })
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" })
  })

  await page.goto("/deploy/7/players")
  const list = page.getByRole("list", { name: "Online players" })
  await expect(list.getByText("Notch")).toBeVisible()
  await expect(list.getByRole("button")).toHaveCount(0)

  await page.goto("/deploy/7/game-settings")
  await expect(page.getByRole("switch", { name: "Player versus player" })).toBeDisabled()
  await expect(page.getByLabel("Maximum players")).toBeDisabled()
  await expect(
    page.getByText("Changing these needs the system administrator capability."),
  ).toBeVisible()
  await expect(saveBar(page)).toHaveCount(0)

  await page.goto("/deploy/7/console")
  await expect(page.getByRole("log", { name: "Console transcript" })).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Command" })).toHaveCount(0)
  await expect(
    page.getByText("Sending commands needs the service control capability."),
  ).toBeVisible()
})

test("a game server says what stands between a player and it, and opens the firewall for its port", async ({
  page,
}) => {
  let reach: Record<string, unknown> = {
    port: 19132,
    protocol: "tcp+udp",
    bind: "127.0.0.1",
    public: false,
    firewall: "drops",
    editable: true,
  }
  const rules: Record<string, unknown>[] = []
  await mockProject(page)
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    json(route, {
      project,
      running: false,
      deployment: { ...deployment, profile: "game", buildMethod: "image", activeRun: undefined },
    }),
  )
  await page.route("**/api/v1/firewall/rules", async (route) => {
    rules.push(route.request().postDataJSON() as Record<string, unknown>)
    if (rules.length === 2) reach = { ...reach, firewall: "admits" }
    return json(route, { output: "Rule added", ruleId: "fw-1" })
  })
  await page.route("**/api/v1/deploy/7/game**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/deploy/7/game")
      return json(route, {
        status: "available",
        blueprintId: "minecraft-bedrock",
        edition: "bedrock",
        containerId: "bedrock1",
        address: "play.example.test:19132",
        console: false,
        consoleReason:
          "Minecraft (Bedrock Edition) has no remote console: its server reads commands only from its own input, which this dashboard does not attach to. Its log is on the Logs page.",
        reach,
        players: { supported: false, status: "unsupported", online: 0, maximum: 0, names: [] },
        files: [],
      })
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "not_available", message: "Not mocked" } }),
    })
  })

  // On loopback the page says only this server can connect, and where that
  // is changed.
  await page.goto("/deploy/7/console")
  const loopback = page.locator("p", { hasText: "Only this server can connect" })
  await expect(loopback).toContainText("19132/tcp+udp is published on 127.0.0.1")
  await expect(loopback.getByRole("link", { name: "Runtime" })).toHaveAttribute(
    "href",
    "/deploy/7/settings/runtime",
  )
  // Bedrock has no console of its own, and says why rather than offering a
  // field that would fail.
  await expect(page.getByText(/has no remote console/)).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Command" })).toHaveCount(0)

  // Published on every interface behind a firewall that drops it: the one
  // thing left, one press away, through the firewall's own rule route.
  reach = { ...reach, bind: "0.0.0.0", public: true }
  await page.reload()
  await expect(
    page.getByText("The firewall drops 19132/tcp+udp, so players cannot connect yet."),
  ).toBeVisible()
  await page.getByRole("button", { name: "Allow 19132/tcp+udp" }).click()
  await expect
    .poll(() => rules)
    .toEqual([
      // One rule per protocol, through the firewall's own route.
      {
        action: "allow",
        direction: "in",
        port: "19132",
        protocol: "tcp",
        comment: "just-dashboard game 19132/tcp",
      },
      {
        action: "allow",
        direction: "in",
        port: "19132",
        protocol: "udp",
        comment: "just-dashboard game 19132/udp",
      },
    ])
  await expect(
    page.getByText("The firewall drops 19132/tcp+udp, so players cannot connect yet."),
  ).toHaveCount(0)
})

test("a stopped project reads Stopped and starts from the primary button", async ({ page }) => {
  const dashboard = await mockProject(page)
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    json(route, {
      project,
      running: false,
      deployment: { ...deployment, stopped: true, activeRun: undefined },
    }),
  )
  await page.goto("/deploy/7")
  await expect(page.getByText("Stopped", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Start", exact: true }).click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/88$/)
  expect(dashboard.actions()).toEqual(["start"])
})

for (const normalized of [false, true]) {
  test(`delete project is accessible and confirmed for ${normalized ? "normalized" : "legacy"} deployments`, async ({
    page,
  }) => {
    await mockProject(page, { normalized })
    let deleted = 0
    await page.route("**/api/v1/deploy/7/archive", async (route) => {
      if (route.request().method() !== "POST") return route.fallback()
      deleted++
      await json(route, { ...project, archivedAt: now })
    })
    await page.goto("/deploy/7")
    await page.getByRole("button", { name: "Deployment actions", exact: true }).click()
    await page.getByRole("menuitem", { name: /Archive deployment/ }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("Running containers, routes, and persistent data remain")
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
    expect(deleted).toBe(0)

    await page.getByRole("button", { name: "Deployment actions", exact: true }).click()
    await page.getByRole("menuitem", { name: /Archive deployment/ }).click()
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Archive deployment", exact: true })
      .click()
    await expect(page).toHaveURL(/\/deploy$/)
    expect(deleted).toBe(1)
  })
}

test("delete project keeps the project open when the server refuses", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/archive", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "conflict", message: "Project is busy" } }),
    })
  })
  await page.goto("/deploy/7")
  await page.getByRole("button", { name: "Deployment actions", exact: true }).click()
  await page.getByRole("menuitem", { name: /Archive deployment/ }).click()
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Archive deployment", exact: true })
    .click()
  await expect(page.getByText("Project is busy.", { exact: true })).toBeVisible()
  await expect(page.getByRole("dialog")).toBeVisible()
  await expect(page).toHaveURL(/\/deploy\/7$/)
})

test("delete project is hidden without destructive capability", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"] }),
  )
  await page.goto("/deploy/7")
  await expect(page.getByRole("heading", { name: /api-production/ })).toBeVisible()
  await expect(page.getByText("Archive deployment")).toHaveCount(0)
})

test("Duplicate project names a copy and navigates to its resumed draft", async ({ page }) => {
  await mockProject(page)
  let posted: Record<string, unknown> | undefined
  await page.route("**/api/v1/deploy/7/duplicate", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    posted = route.request().postDataJSON() as Record<string, unknown>
    await json(route, { id: "new-draft-9", currentStep: "configuration" })
  })

  await page.goto("/deploy/7")
  await page.getByRole("button", { name: "Deployment actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Duplicate project…" }).click()

  const dialog = page.getByRole("dialog", { name: "Duplicate api-production" })
  await expect(dialog.getByLabel("Name")).toHaveValue("api-production-copy")
  // What crosses over and what does not, as two lists rather than a paragraph.
  await expect(dialog.getByRole("region", { name: "Copied" })).toContainText("Build settings")
  await expect(dialog.getByRole("region", { name: "Starts fresh" })).toContainText("Secret values")
  await dialog.getByRole("button", { name: "Duplicate project" }).click()

  await expect(page).toHaveURL(/\/deploy\/new\?draft=new-draft-9$/)
  expect(posted).toEqual({ name: "api-production-copy" })
})

test("Duplicate project refuses a name already in use", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/duplicate", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "name_taken", message: "That name is taken." } }),
    })
  })

  await page.goto("/deploy/7")
  await page.getByRole("button", { name: "Deployment actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Duplicate project…" }).click()
  await page
    .getByRole("dialog", { name: "Duplicate api-production" })
    .getByRole("button", { name: "Duplicate project" })
    .click()
  await expect(page.getByText("That name is already used.")).toBeVisible()
  await expect(page).toHaveURL(/\/deploy\/7$/)
})

test("Duplicate project is hidden for an archived project", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7?log=false", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, {
      project: { ...project, archivedAt: now },
      running: false,
      deployment: { ...deployment, activeRun: undefined },
    })
  })
  await page.goto("/deploy/7")
  await page.getByRole("button", { name: "Deployment actions", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Duplicate project…" })).toHaveCount(0)
})

test("overview, logs and runtime read cleanly at phone and desktop widths", async ({
  page,
}, testInfo) => {
  const runtime: DeploymentRuntimeServices = {
    status: "available",
    observedAt: now,
    services: [
      {
        containerId: "abc123",
        name: "web-live",
        releaseId: 20,
        liveRelease: true,
        state: "running",
        health: "healthy",
        imageId: "sha256:abc",
        startedAt: now,
      },
    ],
  }
  await mockProject(page, { normalized: true, runtime, operations: healthyOperations })
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})
  await page.route("**/api/v1/deploy/7/preview-frame", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>site</h1>" }),
  )

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })

    await page.goto("/deploy/7")
    await expect(page.getByRole("heading", { name: "Production", exact: true })).toBeVisible()
    // The four live readings under the picture, each a way to the page with the rest.
    for (const reading of ["Traffic on Logs", "Errors on Logs", "CPU on Runtime"])
      await expect(page.getByRole("link", { name: reading, exact: true })).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`overview-${width}.png`), fullPage: true })

    await page.goto("/deploy/7/logs")
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`logs-${width}.png`), fullPage: true })
  }
})

test("the identity line describes the project and its native state", async ({ page }) => {
  // The showcase's run in flight, ended: a project at rest leads to its findings.
  const dashboard = await mockProject(page, { showcase: true })
  dashboard.setRunState("succeeded")
  await page.goto("/deploy/7")
  // The title is the name alone; the state moved to the identity line's end.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("api-production")

  const identity = page.getByRole("region", { name: "About api-production" })
  await expect(identity.getByRole("link", { name: "api.example.test" })).toHaveAttribute(
    "href",
    "https://api.example.test/",
  )
  await expect(identity.getByText("acme/api", { exact: true })).toBeVisible()
  await expect(identity.getByText("Release #2", { exact: true })).toBeVisible()
  await expect(identity.getByText("Ready", { exact: true })).toBeVisible()
  await expect(
    identity.getByRole("link", { name: "Automatic deployment settings" }),
  ).toHaveAttribute("href", "/deploy/7/settings/general#automatic-deployment")
  await expect(identity.getByRole("link", { name: "1 needs attention" })).toHaveCount(0)
  await expect(page.locator("#attention")).toHaveCount(0)
})

test("the rail marks the settings page that holds a change not yet live", async ({ page }) => {
  await mockProject(page)
  await page.goto("/deploy/7")
  const pending = page.getByRole("img", { name: "Changes pending" })
  // The fixture's one saved change is a variable: the group and that page carry the mark.
  await expect(
    page.getByRole("link", { name: /^Variables/ }).getByRole("img", { name: "Changes pending" }),
  ).toBeVisible()
  await expect(
    page
      .getByRole("link", { name: "Build", exact: true })
      .getByRole("img", { name: "Changes pending" }),
  ).toHaveCount(0)
  await expect(pending).toHaveCount(2)
})

test("a setting saved on its own page marks that page in the rail without a reload", async ({
  page,
}) => {
  await mockProject(page)
  // Every configuration write moves the summary's desired revision; the rail
  // reads the configuration again when it does. The fixture's list of
  // changes is fixed, so the one this save made is added to it here.
  let saved = false
  let configuration: { pending: { changes: unknown[] } } | undefined
  page.on("response", async (response) => {
    if (configuration || response.request().method() !== "GET") return
    if (!response.url().endsWith("/deploy/7/environments/12/configuration")) return
    configuration = await response.json()
  })
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    route.request().method() !== "GET"
      ? route.fallback()
      : json(route, {
          project,
          running: true,
          deployment: { ...deployment, activeRun: undefined, desiredRevision: saved ? 4 : 3 },
        }),
  )
  await page.route("**/api/v1/deploy/7/environments/12/configuration", async (route) => {
    if (route.request().method() === "PUT") {
      saved = true
      return route.fallback()
    }
    if (!saved || !configuration) return route.fallback()
    await json(route, {
      ...configuration,
      pending: {
        ...configuration.pending,
        changes: [...configuration.pending.changes, { kind: "runtime", change: "changed" }],
      },
    })
  })

  await page.goto("/deploy/7/settings/runtime")
  const rail = page.locator('a[href="/deploy/7/settings/runtime"]')
  await expect(
    page.getByRole("link", { name: /^Variables/ }).getByRole("img", { name: "Changes pending" }),
  ).toBeVisible()
  await expect(rail.getByRole("img", { name: "Changes pending" })).toHaveCount(0)

  const runtimeCard = page.getByRole("form", { name: "Runtime" })
  await runtimeCard.getByLabel("Memory limit").fill("512")
  await saveSettings(page)
  await expectSaved(page)
  await expect(rail.getByRole("img", { name: "Changes pending" })).toBeVisible({ timeout: 15_000 })
})

test("a run in flight opens the overview as a card that follows it", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    route.request().method() !== "GET"
      ? route.fallback()
      : json(route, {
          project,
          running: true,
          deployment: {
            ...deployment,
            activeRun: {
              ...run,
              currentStep: { key: "verify_readiness", label: "Readiness checks", state: "running" },
            },
          },
        }),
  )
  await page.goto("/deploy/7")
  const card = page.getByRole("list", { name: "Deployment in progress" })
  await expect(card.getByRole("link", { name: "Open #1 Deploy" })).toHaveAttribute(
    "href",
    "/deploy/7/runs/84",
  )
  await expect(card.getByRole("img", { name: "Stage 6 of 7: Verify" })).toBeVisible()
  // The header's command follows the same run, and nothing starts a second one.
  await expect(page.getByRole("link", { name: /View deployment/ })).toHaveAttribute(
    "href",
    "/deploy/7/runs/84",
  )
})

test("the run in flight keeps its source and stage readable with enlarged text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/7")
  const card = page.getByRole("list", { name: "Deployment in progress" })
  await expect(card.getByRole("link", { name: "Open #14 Deploy" })).toHaveAttribute(
    "href",
    "/deploy/7/runs/84",
  )
  await page.evaluate(() => document.fonts.ready)
  for (const scale of [150, 200]) {
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size}%`
    }, scale)
    await card.scrollIntoViewIfNeeded()
    for (const text of [
      "#14 Deploy",
      "Retry checkout when the card network times out",
      "main",
      "a12bc34",
      "by operator",
      "Verifying",
      "Readiness checks",
    ]) {
      await expectTextFits(card.getByText(text, { exact: true }))
    }
    await expect(card.getByRole("img", { name: "Stage 6 of 7: Verify" })).toBeInViewport({
      ratio: 1,
    })
  }
})

test("Deploy a specific version offers what the project deployed and names what it will build", async ({
  page,
}) => {
  // A version is deployed while nothing else is: the showcase's run in flight, ended.
  const dashboard = await mockProject(page, { showcase: true })
  dashboard.setRunState("succeeded")
  const sha = "a12bc34d56ef7890a12bc34d56ef7890a12bc34d"
  // Newest first: a build that failed, then the run that put release 20 live.
  await page.route("**/api/v1/deploy/7/runs**", (route) => {
    if (new URL(route.request().url()).searchParams.get("view") !== "engine")
      return route.fallback()
    return json(route, {
      running: false,
      runs: [
        {
          ...run,
          id: 85,
          runNumber: 3,
          state: "failed",
          endedAt: now,
          metadata: { commit: { sha: "f".repeat(40), subject: "Break the build", author: "Dan" } },
        },
        {
          ...run,
          id: 83,
          runNumber: 2,
          state: "succeeded",
          releaseId: 20,
          endedAt: now,
          metadata: { commit: { sha, subject: "Retry checkout", author: "Alex" } },
        },
      ],
    })
  })
  let posted: Record<string, unknown> | undefined
  await page.route("**/api/v1/deploy/7/environments/12/runs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    posted = route.request().postDataJSON() as Record<string, unknown>
    await json(route, { ...run, id: 88, state: "queued" })
  })
  await page.goto("/deploy/7")
  await page.getByRole("button", { name: "Deployment actions", exact: true }).click()
  await page.getByRole("menuitem", { name: /Deploy a specific version/ }).click()

  const dialog = page.getByRole("dialog", { name: "Deploy a specific version" })
  await expect(dialog).toContainText("api-production · Production")
  const field = dialog.getByLabel("Branch, tag or commit")
  await expect(dialog.getByRole("button", { name: "Deploy", exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Use main", exact: true }).click()
  await expect(field).toHaveValue("main")
  await expect(dialog.getByRole("button", { name: "Deploy main", exact: true })).toBeVisible()

  // Only what went live here is offered: the failed build's commit is not.
  await expect(dialog.getByRole("button", { name: "Use fffffff" })).toHaveCount(0)
  // A shortened id is a name to the remote, and the command says it the same way.
  await field.fill("a12bc34d56ef")
  await expect(dialog.getByText("name", { exact: true })).toBeVisible()
  await expect(
    dialog.getByRole("button", { name: "Deploy a12bc34d56ef", exact: true }),
  ).toBeVisible()

  // The live commit, taken from its row, is deployed exactly.
  const live = dialog.getByRole("listitem").filter({ hasText: "Retry checkout" })
  await expect(live.getByText("Live", { exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: /use a12bc34$/i }).click()
  await expect(field).toHaveValue(sha)
  await expect(dialog.getByRole("button", { name: "Use a12bc34, selected" })).toBeVisible()
  await expect(dialog.getByText("commit", { exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Deploy a12bc34", exact: true }).click()
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/88$/)
  expect(posted).toEqual({ operation: "deploy", sourceRevision: sha })
})

test("the overview lists the repository's pull requests with the preview built from each", async ({
  page,
}, testInfo) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
    json(route, projectPullRequests(true)),
  )
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/deploy/7")
    await expect(page.getByRole("heading", { name: "Pull requests", exact: true })).toBeVisible()
    // The panel replaced the read-only preview list; the previews are on the
    // rows of the pull requests they were built from.
    await expect(page.getByRole("heading", { name: "Preview environments" })).toHaveCount(0)
    await expect(page.getByRole("link", { name: "Local Git page" })).toHaveAttribute(
      "href",
      "/git?repo=%2Fsrv%2Fapi-production",
    )

    const list = page.getByRole("list", { name: "Pull requests" })
    const tested = list.getByRole("listitem").filter({ hasText: "Add checkout retries" })
    await expect(tested.getByRole("button", { name: "Open pull request #42" })).toBeVisible()
    await expect(tested.getByText("Ready", { exact: true })).toBeVisible()
    await expect(tested.getByRole("button", { name: "Open preview" })).toBeVisible()
    const fork = list.getByRole("listitem").filter({ hasText: "Translate the checkout" })
    await expect(fork.getByText("fork", { exact: true })).toBeVisible()
    await expect(fork.getByRole("button", { name: "Open preview" })).toHaveCount(0)
    // The check and review readings yield the phone's width to the title.
    if (width > 390) {
      await expect(tested.getByText("checks passed", { exact: true })).toBeVisible()
      await expect(tested.getByText("approved", { exact: true })).toBeVisible()
      await expect(fork.getByText("checks failed", { exact: true })).toBeVisible()
    }
    await list.scrollIntoViewIfNeeded()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `horizontal viewport overflow at ${width}px`,
    ).toBe(true)
    await testInfo.attach(`overview-pull-requests-${width}`, {
      body: await page.screenshot({
        path: testInfo.outputPath(`overview-pull-requests-${width}.png`),
      }),
      contentType: "image/png",
    })
  }
})

test("Test this pull request posts the head, the variables choice and the fork acceptance, then opens the run", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
    json(route, projectPullRequests(true)),
  )
  let body: Record<string, unknown> | undefined
  await page.route("**/api/v1/deploy/7/pull-requests/45/preview", async (route) => {
    body = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        preview: { ...previewEnvironment, id: 53, number: 45, providerRef: "45" },
        runId: 530,
        copied: [],
        skipped: [],
        address: { kind: "tailnet", url: "https://jd-host.tail1234.ts.net:21001", port: 21001 },
        variablesFromProduction: false,
      }),
    })
  })
  await page.goto("/deploy/7")
  const list = page.getByRole("list", { name: "Pull requests" })
  await list
    .getByRole("listitem")
    .filter({ hasText: "Translate the checkout" })
    .getByRole("button", { name: "More actions for #45" })
    .click()
  await expect(page.getByRole("menuitem", { name: /^Merge/ })).toBeVisible()
  await page.getByRole("menuitem", { name: /Test this pull request/ }).click()

  const dialog = page.getByRole("dialog", { name: "Test #45" })
  await expect(dialog).toContainText("This pull request comes from a fork")
  // A fork's code has to be read before it runs here; the variables are
  // refused for it outright.
  const build = dialog.getByRole("button", { name: "Build preview" })
  await expect(build).toBeDisabled()
  await expect(
    dialog.getByRole("checkbox", { name: "Copy production variables into this preview" }),
  ).toBeDisabled()
  await dialog.getByRole("checkbox", { name: "I have reviewed this fork's changes" }).click()
  await build.click()

  await expect
    .poll(() => body)
    .toEqual({
      revision: forkPullRequest.headSha,
      copyVariables: false,
      acceptFork: true,
    })
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/530$/)
})

async function openComposePreview(page: import("@playwright/test").Page, width: number) {
  await mockProject(page)
  const service = (name: string, health: string) => ({
    containerId: `c-${name}`,
    name: `jd-e52-${name}-1`,
    service: name,
    stack: "jd-e52",
    releaseId: 520,
    liveRelease: true,
    state: "running",
    health,
    imageId: "sha256:aa",
  })
  const composePreview = {
    public: "web",
    services: [
      {
        name: "web",
        public: true,
        ports: ["80:3000"],
        volumes: ["/uploads"],
        checkout: ["/etc/nginx/conf.d/default.conf"],
        leftOut: ["/etc/localtime"],
      },
      {
        name: "db",
        public: false,
        ports: ["5432:5432"],
        volumes: ["/var/lib/postgresql/data"],
        checkout: [],
        leftOut: [],
      },
    ],
    refusals: [] as string[],
  }
  const listing = () => {
    const base = projectPullRequests(true)
    const preview = {
      ...previewEnvironment,
      services: {
        status: "available" as const,
        observedAt: now,
        services: [service("db", "unavailable"), service("web", "healthy")],
      },
    }
    return {
      ...base,
      compose: true,
      composePreview,
      previews: [preview],
      pulls: base.pulls.map((pull) => (pull.number === 42 ? { ...pull, preview } : pull)),
    }
  }
  await page.route("**/api/v1/deploy/7/pull-requests", (route) => json(route, listing()))
  await page.setViewportSize({ width, height: 900 })
  const requests = page.waitForResponse("**/api/v1/deploy/7/pull-requests")
  await page.goto("/deploy/7")
  await requests
  return composePreview
}

for (const width of [1280, 390]) {
  test(`a Compose stack's preview lists its services at ${width}px`, async ({ page }, testInfo) => {
    await openComposePreview(page, width)
    const row = page
      .getByRole("list", { name: "Pull requests" })
      .getByRole("listitem")
      .filter({ hasText: "Add checkout retries" })
    const services = row.getByRole("list", { name: "Services of the preview of #42" })
    await expect(services.getByRole("listitem")).toHaveCount(2)
    // The public service, which the preview's address reaches, comes first.
    await expect(services.getByRole("listitem").first()).toContainText("web")
    await expect(services.getByRole("listitem").first()).toContainText("public")
    await expect(services.getByRole("listitem").first()).toContainText("Healthy")
    await expect(services.getByRole("listitem").last()).toContainText("db")
    await expect(services.getByRole("listitem").last()).toContainText("Running")
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `horizontal viewport overflow at ${width}px`,
    ).toBe(true)
    await row.scrollIntoViewIfNeeded()
    await testInfo.attach(`overview-compose-preview-${width}`, {
      body: await page.screenshot({
        path: testInfo.outputPath(`overview-compose-preview-${width}.png`),
      }),
      contentType: "image/png",
    })
  })
}

test("a Compose stack's preview dialog says what each service gets and when it is refused", async ({
  page,
}, testInfo) => {
  const composePreview = await openComposePreview(page, 1280)
  await page
    .getByRole("list", { name: "Pull requests" })
    .getByRole("listitem")
    .filter({ hasText: "Translate the checkout" })
    .getByRole("button", { name: "More actions for #45" })
    .click()
  await page.getByRole("menuitem", { name: /Test this pull request/ }).click()
  const dialog = page.getByRole("dialog", { name: "Test #45" })
  await expect(dialog.getByText("Every service is isolated")).toBeVisible()
  const gets = dialog.getByRole("list", { name: "What each service gets" })
  await expect(gets.getByRole("listitem").first()).toContainText(
    "Answers the preview's route and tailnet address, on loopback only",
  )
  await expect(gets.getByRole("listitem").first()).toContainText(
    "/etc/localtime from this server left out",
  )
  await expect(gets.getByRole("listitem").last()).toContainText(
    "Reached only by the stack's own services. Publishes none of production's ports (5432:5432)",
  )
  await expect(dialog.getByText("This project cannot have a preview yet")).toHaveCount(0)
  await testInfo.attach("compose-preview-dialog", {
    body: await dialog.screenshot({ path: testInfo.outputPath("compose-preview-dialog.png") }),
    contentType: "image/png",
  })
  await dialog.getByRole("button", { name: "Cancel" }).click()

  // A stack that needs the server itself is refused before anything is built.
  composePreview.refusals = ["service web mounts the Docker socket"]
  await page.reload()
  await page
    .getByRole("list", { name: "Pull requests" })
    .getByRole("listitem")
    .filter({ hasText: "Translate the checkout" })
    .getByRole("button", { name: "More actions for #45" })
    .click()
  await page.getByRole("menuitem", { name: /Test this pull request/ }).click()
  await expect(dialog.getByText("This project cannot have a preview yet")).toBeVisible()
  await expect(dialog).toContainText(
    "A preview isolates every service of the stack, and service web mounts the Docker socket, which no preview gets.",
  )
  await expect(dialog.getByRole("button", { name: "Build preview" })).toBeDisabled()
  await testInfo.attach("compose-preview-refused", {
    body: await dialog.screenshot({ path: testInfo.outputPath("compose-preview-refused.png") }),
    contentType: "image/png",
  })
})

test("a preview's database branch is listed under its row and refreshed from the newest backup", async ({
  page,
}, testInfo) => {
  await mockProject(page)
  const branch = {
    id: 3,
    environmentId: 52,
    connectionId: 11,
    name: "orders-db",
    engine: "postgres",
    database: "orders",
    mode: "masked",
    maskedColumns: ["users.email", "users.phone"],
    state: "ready",
    source: { kind: "dump", backupRunId: 77, takenAt: now },
    host: "db-11-branch.jd.internal",
    port: 5432,
    maskedRows: 40,
    createdAt: now,
    readyAt: now,
  }
  const listing = () => {
    const base = projectPullRequests(true)
    const preview = { ...previewEnvironment, branches: [branch] }
    return {
      ...base,
      databaseBranches: [
        {
          connectionId: 11,
          name: "orders-db",
          driver: "postgres",
          mode: "masked",
          maskedColumns: ["users.email", "users.phone"],
        },
      ],
      previews: [preview],
      pulls: base.pulls.map((pull) => (pull.number === 42 ? { ...pull, preview } : pull)),
    }
  }
  await page.route("**/api/v1/deploy/7/pull-requests", (route) => json(route, listing()))
  let refreshed = ""
  await page.route(
    "**/api/v1/deploy/7/pull-requests/42/preview/branches/11/refresh",
    async (route) => {
      refreshed = route.request().method()
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({ branch: { ...branch, id: 4, state: "waiting" }, replaced: 3 }),
      })
    },
  )
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/deploy/7")
    const row = page
      .getByRole("list", { name: "Pull requests" })
      .getByRole("listitem")
      .filter({ hasText: "Add checkout retries" })
    const branches = row.getByRole("list", { name: "Database branches of the preview of #42" })
    await expect(branches.getByRole("listitem")).toHaveCount(1)
    await expect(branches).toContainText("orders-db")
    await expect(branches).toContainText("Ready")
    await expect(branches).toContainText("users.email, users.phone masked")
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `horizontal viewport overflow at ${width}px`,
    ).toBe(true)
    await row.scrollIntoViewIfNeeded()
    await testInfo.attach(`overview-preview-branch-${width}`, {
      body: await page.screenshot({
        path: testInfo.outputPath(`overview-preview-branch-${width}.png`),
      }),
      contentType: "image/png",
    })
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await page
    .getByRole("button", { name: "Refresh the branch of orders-db from the latest backup" })
    .click()
  const confirm = page.getByRole("dialog", { name: "Refresh the branch" })
  await expect(confirm).toContainText("Everything the preview wrote to it is gone.")
  await expect(confirm).toContainText("Its address and password stay the same.")
  await testInfo.attach("preview-branch-refresh", {
    body: await confirm.screenshot({ path: testInfo.outputPath("preview-branch-refresh.png") }),
    contentType: "image/png",
  })
  await confirm.getByRole("button", { name: "Restore from the newest backup" }).click()
  await expect.poll(() => refreshed).toBe("POST")

  // A fork's preview is told it gets none.
  await page
    .getByRole("list", { name: "Pull requests" })
    .getByRole("listitem")
    .filter({ hasText: "Translate the checkout" })
    .getByRole("button", { name: "More actions for #45" })
    .click()
  await page.getByRole("menuitem", { name: /Test this pull request/ }).click()
  const dialog = page.getByRole("dialog", { name: "Test #45" })
  await expect(dialog.getByText("No database branch")).toBeVisible()
  await expect(dialog).toContainText("A preview of a fork never gets a database branch")
})

test("merging from the overview pins the repository, base and head and re-reads the listing", async ({
  page,
}) => {
  await mockProject(page)
  let reads = 0
  await page.route("**/api/v1/deploy/7/pull-requests", (route) => {
    reads++
    return json(route, projectPullRequests(false))
  })
  let body: Record<string, unknown> | undefined
  await page.route("**/api/v1/deploy/7/pull-requests/42/merge", async (route) => {
    body = route.request().postDataJSON() as Record<string, unknown>
    await json(route, {
      merged: true,
      previewRunId: 531,
      production: { automatic: true, awaitingFirstDeployment: false },
    })
  })
  await page.goto("/deploy/7")
  const list = page.getByRole("list", { name: "Pull requests" })
  await expect(list.getByRole("listitem")).toHaveCount(1)
  const before = reads
  await list.getByRole("button", { name: "More actions for #42" }).click()
  await page.getByRole("menuitem", { name: /^Merge/ }).click()
  const dialog = page.getByRole("dialog", { name: "Merge #42" })
  await expect(dialog.getByRole("combobox", { name: "Merge method" })).toBeVisible()
  await dialog.getByRole("button", { name: "Merge on GitHub" }).click()

  await expect
    .poll(() => body)
    .toEqual({
      method: "merge",
      deleteBranch: true,
      repository: "https://github.com/acme/api",
      base: pullRequest.base,
      headSha: pullRequest.headSha,
    })
  await expect(
    page.getByText("Merged. The preview is closing and production redeploys automatically."),
  ).toBeVisible()
  await expect.poll(() => reads).toBeGreaterThan(before)
})

test("the overview holds a refused merge when only the pull request's base changed", async ({
  page,
}) => {
  await mockProject(page)
  let base = "release"
  let refreshed = false
  await page.route("**/api/v1/deploy/7/pull-requests", (route) => {
    const listing = projectPullRequests(false)
    if (base === "main") refreshed = true
    return json(route, { ...listing, pulls: [{ ...listing.pulls[0], base }] })
  })
  const submissions: unknown[] = []
  await page.route("**/api/v1/deploy/7/pull-requests/42/merge", (route) => {
    submissions.push(route.request().postDataJSON())
    base = "main"
    return route.fulfill({
      status: 409,
      json: { error: { code: "pull_request_changed", message: "Review the new base." } },
    })
  })
  await page.goto("/deploy/7")
  const list = page.getByRole("list", { name: "Pull requests" })
  await list.getByRole("button", { name: "More actions for #42" }).click()
  await page.getByRole("menuitem", { name: /^Merge/ }).click()
  const dialog = page.getByRole("dialog", { name: "Merge #42" })
  await expect(dialog).toContainText("into release")
  const confirm = dialog.getByRole("button", { name: "Merge on GitHub" })
  await confirm.click()
  await expect(dialog).toContainText("This request changed")
  await expect(confirm).toBeDisabled()
  await expect.poll(() => refreshed).toBe(true)
  await expect(dialog).toContainText("into release")
  expect(submissions).toEqual([
    {
      method: "merge",
      deleteBranch: true,
      repository: "https://github.com/acme/api",
      base: "release",
      headSha: pullRequest.headSha,
    },
  ])
})

test("Close preview asks first, then posts to the close route", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
    json(route, projectPullRequests(false)),
  )
  let closed = 0
  await page.route("**/api/v1/deploy/7/pull-requests/42/preview/close", async (route) => {
    closed++
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ runId: 532 }),
    })
  })
  await page.goto("/deploy/7")
  const list = page.getByRole("list", { name: "Pull requests" })
  await list.getByRole("button", { name: "More actions for #42" }).click()
  await page.getByRole("menuitem", { name: /^Close preview/ }).click()
  const dialog = page.getByRole("dialog", { name: "Close preview of #42" })
  await expect(dialog).toContainText("pr-42")
  // An ordinary confirmation, no phrase: the pull request stays open and a
  // second test builds the preview again.
  await expect(dialog.getByRole("textbox")).toHaveCount(0)
  expect(closed).toBe(0)
  await dialog.getByRole("button", { name: "Close preview" }).click()
  await expect.poll(() => closed).toBe(1)
  await expect(page.getByText("Close preview of #42 completed")).toBeVisible()
})

test("Test a pull request… in the header menu picks from the open pull requests", async ({
  page,
}) => {
  await mockProject(page)
  await page.goto("/deploy/7")
  await page.getByRole("button", { name: "Deployment actions" }).click()
  await page.getByRole("menuitem", { name: /Test a pull request/ }).click()
  const picker = page.getByRole("dialog", { name: "Test a pull request" })
  await picker
    .getByRole("list", { name: "Open pull requests" })
    .getByRole("button", { name: "Test pull request #42" })
    .click()
  // The preview already runs production's variables, so the choice is
  // whether to keep them; the address is the one it was published on.
  const dialog = page.getByRole("dialog", { name: "Test #42" })
  await expect(
    dialog.getByRole("checkbox", { name: "Keep production variables in this preview" }),
  ).toBeChecked()
  await expect(dialog).toContainText("https://jd-host.tail1234.ts.net:21000")
  // The picker lists every open pull request, held or not, so the dialog is
  // where a preview already ready at this commit is refused: the rows hold
  // the verb for the same reading, and building it again would only answer
  // with the run that built it.
  await expect(dialog).toContainText("This pull request already has a preview at this commit.")
  await expect(dialog.getByRole("button", { name: "Build preview" })).toBeDisabled()
})

test("a head that moved under the dialog is re-read, shown, and sent on the next press", async ({
  page,
}) => {
  await mockProject(page)
  const movedSha = "feed45".repeat(6) + "feed"
  let moved = false
  await page.route("**/api/v1/deploy/7/pull-requests", (route) => {
    const listing = projectPullRequests(true)
    return json(
      route,
      moved
        ? {
            ...listing,
            pulls: listing.pulls.map((pull) =>
              pull.number === 45 ? { ...pull, headSha: movedSha } : pull,
            ),
          }
        : listing,
    )
  })
  const posted: string[] = []
  await page.route("**/api/v1/deploy/7/pull-requests/45/preview", async (route) => {
    posted.push((route.request().postDataJSON() as { revision: string }).revision)
    if (!moved) {
      moved = true
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "pull_request_head_changed",
            message: `pull request #45 has moved on to ${movedSha}; review the new head before testing it`,
          },
        }),
      })
      return
    }
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        preview: { ...previewEnvironment, id: 53, number: 45, providerRef: "45" },
        runId: 540,
        copied: [],
        skipped: [],
        variablesFromProduction: false,
      }),
    })
  })
  await page.goto("/deploy/7")
  await page.getByRole("button", { name: "Deployment actions" }).click()
  await page.getByRole("menuitem", { name: /Test a pull request/ }).click()
  await page
    .getByRole("dialog", { name: "Test a pull request" })
    .getByRole("button", { name: "Test pull request #45" })
    .click()
  const dialog = page.getByRole("dialog", { name: "Test #45" })
  await expect(dialog.getByText(forkPullRequest.headSha!, { exact: true })).toBeVisible()
  await dialog.getByRole("checkbox", { name: "I have reviewed this fork's changes" }).click()
  await dialog.getByRole("button", { name: "Build preview" }).click()

  // Refused with the head the server sees now: the listing behind the picker
  // is re-read — it was switched off while the dialog was up, which made the
  // refresh a no-op — and the dialog shows that head, rather than keeping
  // the row it opened on and sending the same rejected commit again. A fork
  // was reviewed at one commit, so the new one wants reading again.
  await expect(dialog).toContainText("moved on to")
  await expect(dialog.getByText(movedSha, { exact: true })).toBeVisible()
  await expect(dialog.getByText(forkPullRequest.headSha!, { exact: true })).toHaveCount(0)
  await expect(dialog.getByRole("button", { name: "Build preview" })).toBeDisabled()
  await dialog.getByRole("checkbox", { name: "I have reviewed this fork's changes" }).click()
  await dialog.getByRole("button", { name: "Build preview" }).click()
  await expect.poll(() => posted).toEqual([forkPullRequest.headSha, movedSha])
  await expect(page).toHaveURL(/\/deploy\/7\/runs\/540$/)
})

test("a pull-request listing the server cannot answer hides the panel, and an unreadable one says why", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "not_available", message: "gh is busy" } }),
    }),
  )
  await page.goto("/deploy/7")
  await expect(page.getByRole("heading", { name: "Recent deployments" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Pull requests", exact: true })).toHaveCount(0)
  await expect(page.getByRole("alert").filter({ hasText: "gh is busy" })).toHaveCount(0)

  // Not signed in: the sentence names the fix, and the preview built before
  // is still listed by what the dashboard recorded of its pull request —
  // with nothing offering to test or merge what nobody here can read.
  await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
    json(route, {
      ...projectPullRequests(false),
      available: false,
      reason: "sign_in_required",
      pulls: [],
    }),
  )
  await page.goto("/deploy/7")
  await expect(page.getByRole("heading", { name: "Pull requests", exact: true })).toBeVisible()
  await expect(
    page.getByText(
      "Sign in to GitHub on the Local Git page to read this repository's pull requests.",
    ),
  ).toBeVisible()
  const list = page.getByRole("list", { name: "Pull requests" })
  const row = list.getByRole("listitem").filter({ hasText: "Add checkout retries" })
  await expect(row.getByText("Ready", { exact: true })).toBeVisible()
  await row.getByRole("button", { name: "More actions for #42" }).click()
  await expect(page.getByRole("menuitem", { name: /^Close preview/ })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /^Merge/ })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: /Test this pull request/ })).toHaveCount(0)
  await page.keyboard.press("Escape")

  // A Git project whose repository is not on GitHub has no panel, even with
  // a webhook preview recorded: there is no pull request here to draw it
  // under, and no repository to make its number a link or its head a fork.
  await page.route("**/api/v1/deploy/7/pull-requests", (route) =>
    json(route, {
      ...projectPullRequests(false),
      available: false,
      reason: "not_github",
      repository: "",
      pulls: [],
    }),
  )
  const answered = page.waitForResponse("**/api/v1/deploy/7/pull-requests")
  await page.goto("/deploy/7")
  await answered
  await expect(page.getByRole("heading", { name: "Recent deployments" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Pull requests", exact: true })).toHaveCount(0)
})

test("phone Runtime keeps service units, missing mounts and one next backup on screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/7/runtime")
  const services = page.getByRole("list", { name: "Runtime services" })
  await expect(services).toBeInViewport()
  const memory = services.locator(".numeric").filter({ hasText: /MB\s*\/\s*[\d.]+ [MG]B/ })
  await expect(memory).toHaveCount(2)
  await expect(memory).toHaveText([/200\.3 MB \/ 512\.0 MB/, /91\.6 MB \/ 1\.0 GB/])
  expect(
    await memory.evaluateAll((values) =>
      values.every((value) => value.scrollWidth <= value.clientWidth + 1),
    ),
  ).toBe(true)
  const missing = page
    .getByRole("list", { name: "Persistent storage" })
    .getByRole("listitem")
    .filter({ hasText: "/srv/uploads" })
  await expect(missing.getByText("Missing", { exact: true })).toBeVisible()
  await expect(missing.getByRole("link")).toHaveCount(0)
  const jobs = page.getByRole("list", { name: "Backups", exact: true })
  await expect(jobs.getByRole("link", { name: "Open the backup job api-nightly" })).toHaveAttribute(
    "href",
    "/backups/4",
  )
  await expect(jobs).toContainText(/next \d+h/)
  expect((await jobs.innerText()).match(/\bnext\b/g)).toHaveLength(1)
  await expect(jobs).not.toContainText(/daily|every day|03:00/i)
})

test("a project's usage reads as the Metrics page does", async ({ page }) => {
  await mockProject(page, { showcase: true })
  await page.goto("/deploy/7/runtime")
  const resources = page.locator("section", {
    has: page.getByRole("heading", { name: "Resources", exact: true }),
  })
  // Reading lines, as Metrics draws the host's: no row of tiles (§15 pass 2).
  const readings = resources.getByTestId("runtime-readings").locator("[data-slot=reading-line]")
  await expect(readings).toHaveCount(5)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  for (const name of ["CPU", "Memory", "Processes", "Network", "Disk I/O"]) {
    await expect(readings.filter({ hasText: name })).toBeVisible()
  }
  const cpu = readings.filter({ hasText: "CPU" })
  await cpu.scrollIntoViewIfNeeded()
  await expect(cpu).toContainText("12.4% of a 1-core quota")
  await expect(readings.locator('svg[role="img"]')).toHaveCount(0)
  for (const name of ["Processor and memory", "Network and disk", "Processes and data moved"]) {
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible()
  }
  await expect(page.getByRole("heading", { name: "Data moved", exact: true })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Since it started", exact: true })).toHaveCount(0)
  await expect(page.getByText(/Recorded every|Live from Docker's stats stream/)).toHaveCount(0)
})

test.describe("delivery charts on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("a tap on a day holds its reading until the next tap", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/deployments")
    const days = page.getByTestId("insights-daily").locator("li")
    const tooltip = page.getByRole("tooltip")
    await days.first().tap()
    await expect(tooltip).toHaveText(/Aug 4.*1 succeeded.*1 failed/)
    await days.nth(1).tap()
    await expect(tooltip).toHaveText(/Aug 5.*No releases/)
    await page.getByRole("heading", { name: "Delivery", exact: true }).tap()
    await expect(tooltip).toHaveCount(0)
  })
})
