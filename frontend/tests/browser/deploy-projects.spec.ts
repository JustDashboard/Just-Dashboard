import { expect, test } from "@playwright/test"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"
import {
  archivedProject,
  deployment,
  json,
  mockNewProject,
  mockProject,
  now,
  run,
  user,
} from "./deploy-fixture"

/**
 * Projects, Archived and Notifications — the fleet-level screens.
 *
 * `mockProject` gives every test a working `/deploy/7` and `/deploy/notifications`
 * backend; each test overrides the fleet/archived list it actually exercises.
 */

test("fleet cards keep separate mouse targets for the project and its address", async ({
  page,
}) => {
  await mockProject(page, { showcase: true })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/deploy")
  const fleet = page.getByRole("list", { name: "Deployment projects" })
  await expect(fleet.getByRole("link", { name: "docs.example.test" })).toBeVisible()
  const cards = fleet.locator('[data-slot="project-card"]:has(a[target="_blank"])')
  for (const card of await cards.all()) {
    await expect(card).toHaveCSS("height", "168px")
    await expectPressBox(card.locator('a[href^="/deploy/"]'), 24)
    await expectPressBox(card.locator('a[target="_blank"]'), 24)
  }

  // Selecting a value leaves the fleet in place. A modified press on the
  // same surface follows the real project link in another tab.
  const card = cards.first()
  const link = card.locator('a[href^="/deploy/"]')
  const destination = await link.getAttribute("href")
  const surface = link.locator("..")
  await link.selectText()
  await surface.dispatchEvent("click")
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(await link.innerText())
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  const [tab] = await Promise.all([
    page.waitForEvent("popup"),
    surface.dispatchEvent("click", { ctrlKey: true }),
  ])
  await expect(tab).toHaveURL(destination!)
  await tab.close()
  await expect(page).toHaveURL(/\/deploy$/)
})

test("the fleet is cards only, a search narrows them, and they fit a phone", async ({
  page,
}, testInfo) => {
  await mockProject(page)
  const names = [
    "storefront",
    "payments-api",
    "background-worker",
    "documentation",
    "staging-site",
    "status-page",
  ]
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: names.map((name, index) => ({
        ...deployment,
        id: index + 1,
        name,
        endpoint: `${name}.example.test`,
        activeRun: undefined,
      })),
      activeWork: [],
      slots: { heavyUsed: 0, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.goto("/deploy")
  const projects = page.getByRole("list", { name: "Deployment projects" })
  await expect(projects.locator(":scope > li")).toHaveCount(6)
  // Cards only (25 Nov 2026): no switch to a list beside the search.
  await expect(page.getByRole("group", { name: "Deployment layout" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "List view" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Grid view" })).toHaveCount(0)
  // No row of figures over the cards: each card carries its own traffic, the
  // per-state counts are the chips', and a state nothing is in draws no chip.
  // Health nobody has observed is not a reason for attention.
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Changes pending/ })).toContainText("6")
  await expect(page.getByRole("button", { name: /^Deploying/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Attention/ })).toHaveCount(0)
  await testInfo.attach("fleet-grid-1280", {
    body: await page.screenshot({
      path: testInfo.outputPath("fleet-grid-1280.png"),
      fullPage: true,
    }),
    contentType: "image/png",
  })

  await page.getByRole("textbox", { name: "Search deployments" }).fill("payments")
  await expect(projects.locator(":scope > li")).toHaveCount(1)

  await expect(page.getByText("1 of 6", { exact: true })).toBeVisible()
  await expect(projects.getByText("payments-api", { exact: true })).toBeVisible()
  await expect(projects.getByText("storefront", { exact: true })).toHaveCount(0)

  await page.getByRole("textbox", { name: "Search deployments" }).fill("")
  await expect(projects.locator(":scope > li")).toHaveCount(6)

  await page.setViewportSize({ width: 390, height: 900 })
  await expect(projects).toBeVisible()
  await expect(projects.locator(":scope > li")).toHaveCount(6)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await testInfo.attach("fleet-cards-390", {
    body: await page.screenshot({
      path: testInfo.outputPath("fleet-cards-390.png"),
      fullPage: true,
    }),
    contentType: "image/png",
  })
})

test("deployment fleet stays useful across the responsive contract", async ({ page }, testInfo) => {
  await mockProject(page)
  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/deploy")
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { name: "In progress" })).toBeVisible()
    await expect(page.getByText("api-production", { exact: true }).first()).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `horizontal viewport overflow at ${width}px`,
    ).toBe(true)
    await testInfo.attach(`fleet-${width}`, {
      body: await page.screenshot({
        path: testInfo.outputPath(`fleet-${width}.png`),
        fullPage: true,
      }),
      contentType: "image/png",
    })
  }
})

test("the empty state offers to start a project or clear the filters", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/?view=archived&log=false", (route) => json(route, []))
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [],
      activeWork: [],
      slots: { heavyUsed: 0, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  await page.goto("/deploy")
  await expect(page.getByText("Deploy your first project", { exact: true })).toBeVisible()
  // The empty fleet carries its own command, beside its next steps.
  const empty = page.locator('[data-slot="empty-state"]')
  await expect(empty.getByRole("link", { name: "New project", exact: true })).toBeVisible()
  await expect(
    empty.getByRole("link", { name: "See what is already running", exact: true }),
  ).toHaveAttribute("href", "/docker/stacks")
  await expect(page.getByRole("link", { name: "Browse stacks" })).toHaveAttribute(
    "href",
    "/deploy/new?source=stack",
  )

  // After archiving the last project the toolbar disappears. The archive must stay reachable.
  await page.route("**/api/v1/deploy/?view=archived&log=false", (route) =>
    json(route, [archivedProject]),
  )
  await page.goto("/deploy")
  await expect(page.getByText("No active projects", { exact: true })).toBeVisible()
  await empty.getByRole("link", { name: "Archived (1)" }).click()
  await expect(page.getByRole("list", { name: "Archived deployments" })).toBeVisible()

  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [{ ...deployment, id: 1, name: "storefront", health: "healthy" }],
      activeWork: [],
      slots: { heavyUsed: 0, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  await page.goto("/deploy")
  await page.getByRole("textbox", { name: "Search deployments" }).fill("nothing-like-this")
  await expect(page.getByText("No deployments match", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Clear filters", exact: true }).click()
  await expect(
    page.getByRole("list", { name: "Deployment projects" }).locator(":scope > li"),
  ).toHaveCount(1)
})

test("the Compose card opens the Docker tab, whatever tab was used last", async ({
  page,
}, testInfo) => {
  await mockProject(page)
  await mockNewProject(page)
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [],
      activeWork: [],
      slots: { heavyUsed: 0, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  await page.route("**/api/v1/docker/images", (route) => json(route, []))
  await page.route("**/api/v1/docker/containers/", (route) => json(route, []))
  await page.route("**/api/v1/docker/stacks/", (route) =>
    json(route, [
      {
        name: "shop",
        workingDir: "/srv/shop",
        configFiles: ["/srv/shop/compose.yaml"],
        services: [],
        running: 2,
        total: 2,
        managed: true,
        declared: ["web", "db"],
        containers: 2,
        deployed: true,
        orphans: [],
        state: "running",
      },
    ]),
  )
  await page.setViewportSize({ width: 1280, height: 900 })

  // The last source used is remembered for the session, and a link that names
  // no tab the strip has used to fall through to it.
  await page.goto("/deploy/new")
  await page.getByRole("button", { name: "Template", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Application templates" })).toBeVisible()

  await page.goto("/deploy")
  await page.getByRole("link", { name: /Deploy a Compose stack/ }).click()
  await expect(page).toHaveURL(/\/deploy\/new\?source=compose$/)
  await expect(page.getByRole("button", { name: "Docker", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByRole("heading", { name: "Choose from this server" })).toBeVisible()
  await expect(
    page
      .getByRole("list", { name: "Compose stacks on this server" })
      .getByRole("button", { name: "Deploy the shop stack" }),
  ).toBeVisible()
  await testInfo.attach("compose-card-docker-tab", {
    body: await page.screenshot({ path: testInfo.outputPath("compose-card-docker-tab.png") }),
    contentType: "image/png",
  })
})

test("New project is hidden for a read-only role", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"] }),
  )
  await page.goto("/deploy")
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "New project", exact: true })).toHaveCount(0)
})

test("the toolbar leaves Notifications and Credentials to the sidebar, and Archived to its ⋯", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/credentials", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    await json(route, [])
  })
  await page.goto("/deploy")
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible()
  await page.screenshot({ path: "test-results/deploy-list-context-1280.png", fullPage: true })
  // The sidebar's Deployments group carries them beside the page (PGD-02).
  const main = page.getByRole("main")
  await expect(main.getByRole("link", { name: "Notifications", exact: true })).toHaveCount(0)
  await expect(main.getByRole("link", { name: "Credentials", exact: true })).toHaveCount(0)
  const rail = page.getByRole("navigation", { name: "Sidebar" })
  await rail.getByRole("link", { name: "Credentials", exact: true }).click()
  await expect(page).toHaveURL(/\/deploy\/credentials$/)
  await expect(page.getByRole("heading", { name: "Credentials", exact: true })).toBeVisible()
})

test("Credentials is hidden for a read-only role, unlike Notifications", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"] }),
  )
  await page.goto("/deploy")
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible()
  // The rail seals it, from the same capability the backend does.
  const rail = page.getByRole("navigation", { name: "Sidebar" })
  await expect(rail.getByRole("link", { name: "Notifications", exact: true })).toBeVisible()
  await expect(rail.getByRole("link", { name: "Credentials", exact: true })).toHaveCount(0)
})

test("on a phone the related pages sit behind one menu beside New project", async ({ page }) => {
  await mockProject(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/deploy")
  const main = page.getByRole("main")
  await expect(main.getByRole("link", { name: "New project", exact: true })).toBeVisible()
  // One render per shape: the links are not also drawn and hidden.
  await expect(main.getByRole("link", { name: "Notifications", exact: true })).toHaveCount(0)
  await main.getByRole("button", { name: "More deployment pages", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: /^Credentials/ })).toBeVisible()
  await page.getByRole("menuitem", { name: /^Archived/ }).click()
  await expect(page).toHaveURL(/\/deploy\?view=archived$/)
})

test("a stopped project reads Stopped", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [
        {
          ...deployment,
          id: 1,
          name: "paused-app",
          activeRun: undefined,
          stopped: true,
          health: "healthy",
        },
      ],
      activeWork: [],
      slots: { heavyUsed: 0, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  await page.goto("/deploy")
  await expect(page.getByText("Stopped", { exact: true })).toBeVisible()
})

test.describe("in-progress runs on touch", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 770 } })

  test("enlarged text keeps the run, stage and Cancel in the card", async ({ page }) => {
    await mockProject(page, { showcase: true })
    await page.goto("/deploy")
    const row = page.getByRole("region", { name: "In progress" }).getByRole("listitem")
    const link = row.getByRole("link", { name: "View api-production" })
    const cancel = row.getByRole("button", { name: "Cancel", exact: true })
    await expect(link).toHaveAttribute("href", "/deploy/7/runs/84")
    await page.evaluate(() => document.fonts.ready)
    await expect(row).toHaveCSS("height", "84px")
    for (const scale of [150, 200]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`
      }, scale)
      await expectPressBox(cancel)
      for (const text of ["api-production", "#14 Deploy · Production", "Readiness checks"]) {
        await expectTextFits(row.getByText(text, { exact: true }))
      }
      await expectTextFits(row.locator("[data-run-clock]"))
      await expect(row.getByRole("img", { name: /^Stage 6 of 7/ })).toBeVisible()
      expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await link.focus()
      await page.keyboard.press("Tab")
      await expect(cancel).toBeFocused()
    }
    await link.press("Enter")
    await expect(page).toHaveURL(/\/deploy\/7\/runs\/84$/)
  })
})

test("in-progress Cancel is hidden once the engine would refuse it", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [{ ...deployment, activeRun: run, lastRun: run }],
      activeWork: [
        {
          run: { ...run, state: "activating" },
          projectName: "api-production",
          environment: "Production",
          currentStep: "activate",
        },
      ],
      slots: { heavyUsed: 1, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  await page.goto("/deploy")
  const row = page
    .getByRole("region", { name: "In progress" })
    .getByRole("listitem")
    .filter({ hasText: "api-production" })
  await expect(row).toBeVisible()
  await expect(row.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0)
  // The row is the destination: its title opens the run, named for it.
  await expect(row.getByRole("link", { name: "View api-production", exact: true })).toHaveAttribute(
    "href",
    "/deploy/7/runs/84",
  )
  await expect(row.getByRole("img", { name: /^Stage \d of 7/ })).toBeVisible()
})

test("in-progress Cancel disables itself after the first click", async ({ page }) => {
  await mockProject(page)
  let cancelCalls = 0
  let releaseCancel = () => {}
  const cancelGate = new Promise<void>((resolve) => {
    releaseCancel = resolve
  })
  await page.route("**/api/v1/deploy/7/runs/84/cancel", async (route) => {
    cancelCalls++
    await cancelGate
    await json(route, { ...run, state: "cancelling" })
  })
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [{ ...deployment, activeRun: run, lastRun: run }],
      activeWork: [
        {
          run: { ...run, state: "running" },
          projectName: "api-production",
          environment: "Production",
          currentStep: "build_artifact",
        },
      ],
      slots: { heavyUsed: 1, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  await page.goto("/deploy")
  const cancelButton = page
    .getByRole("region", { name: "In progress" })
    .getByRole("listitem")
    .filter({ hasText: "api-production" })
    .getByRole("button", { name: "Cancel", exact: true })
  await expect(cancelButton).toBeEnabled()
  await cancelButton.click()
  await expect(cancelButton).toBeDisabled()
  await cancelButton.click({ force: true })
  releaseCancel()
  await expect(page.getByText("Cancelling api-production", { exact: true })).toBeVisible()
  expect(cancelCalls).toBe(1)
})

test("the in-progress live region announces the count, not every second's elapsed time", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [{ ...deployment, activeRun: run, lastRun: run }],
      activeWork: [
        {
          run: { ...run, state: "running" },
          projectName: "api-production",
          environment: "Production",
          currentStep: "build_artifact",
        },
      ],
      slots: { heavyUsed: 1, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  await page.goto("/deploy")
  const region = page.getByRole("region", { name: "In progress" })
  await expect(region.getByText("1 deployment in progress", { exact: true })).toHaveCount(1)
  // Exactly one live region — the summary line — and the row list underneath
  // carries neither `aria-live` nor `aria-atomic` of its own.
  await expect(region.locator('[aria-live="polite"]')).toHaveCount(1)
  await expect(region.getByRole("list")).not.toHaveAttribute("aria-live")
  await expect(region.getByRole("list")).not.toHaveAttribute("aria-atomic")
})

test("a Compose deployment with more than one service reports how many", async ({ page }) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [
        {
          ...deployment,
          id: 1,
          name: "stack-app",
          profile: "compose",
          sourceKind: "compose",
          sourceRef: "docker-compose.yml",
          serviceCount: 3,
          activeRun: undefined,
        },
      ],
      activeWork: [],
      slots: { heavyUsed: 0, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  await page.goto("/deploy")
  await expect(page.getByText(/3 services/)).toBeVisible()
  await expect(page.getByText("docker-compose.yml", { exact: true })).toHaveCount(0)
})

test("a card draws no pull requests, commit or arrow, keeps its height, and the chip still narrows", async ({
  page,
}) => {
  await mockProject(page)
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [
        {
          ...deployment,
          id: 1,
          name: "storefront",
          activeRun: undefined,
          lastRun: {
            ...run,
            metadata: {
              commit: { sha: "ccf670e1", subject: "Bind production server", author: "Ion" },
            },
          },
        },
        { ...deployment, id: 2, name: "worker", activeRun: undefined },
      ],
      activeWork: [],
      slots: { heavyUsed: 0, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  await page.route("**/api/v1/deploy/pull-requests", (route) =>
    json(route, { projects: { "1": { open: 3, previews: 1 } } }),
  )
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.goto("/deploy")
  const projects = page.getByRole("list", { name: "Deployment projects" })
  const cards = projects.locator(":scope > li")
  await expect(cards).toHaveCount(2)
  // The count of pull requests and the last commit are the project's
  // Overview's to say, not a card's: a card with them is the height and the
  // shape of one without.
  await expect(projects.getByText(/pull request|preview/)).toHaveCount(0)
  await expect(projects.getByText("Bind production server")).toHaveCount(0)
  await expect(projects.getByText("ccf670e")).toHaveCount(0)
  // No arrow beside the name (25 Nov 2026): the card and its name open the
  // project, and the only thing on the name's line is the ⋯ menu.
  await expect(cards.locator("a + span > svg")).toHaveCount(0)
  await expect(cards.first().getByRole("button", { name: "Actions for storefront" })).toBeVisible()
  const [first, second] = await Promise.all(
    [cards.nth(0), cards.nth(1)].map((c) => c.boundingBox()),
  )
  expect(first!.height).toBe(second!.height)
  expect(first!.y).toBe(second!.y)

  const chip = page.getByRole("button", { name: /^Pull requests/ })
  await expect(chip).toContainText("1")
  await chip.click()
  await expect(projects.locator(":scope > li")).toHaveCount(1)
  await expect(projects.getByText("storefront", { exact: true })).toBeVisible()
})

test("a card says its last hour in words, with no chart, at one height in every state", async ({
  page,
}) => {
  await mockProject(page)
  const card = (id: number, name: string, endpoint?: string) => ({
    ...deployment,
    id,
    name,
    endpoint,
    activeRun: undefined,
  })
  await page.route("**/api/v1/deploy/?view=fleet", (route) =>
    json(route, {
      deployments: [
        card(1, "storefront", "storefront.example.test"),
        card(2, "payments-api", "payments.example.test"),
        card(3, "status-page", "status.example.test"),
        { ...card(4, "queue-worker"), profile: "worker", liveReleaseId: undefined },
      ],
      activeWork: [],
      slots: { heavyUsed: 0, heavyCapacity: 2, lightUsed: 0, lightCapacity: 4 },
    }),
  )
  const hour = Array.from({ length: 60 }, (_, i) => (i === 20 ? 3 : 0))
  await page.route("**/api/v1/deploy/traffic", (route) =>
    json(route, {
      "1": { status: "available", perMinute: 0.05, errorRate: 0, pages: 2, points: hour },
      "2": { status: "available", perMinute: 3.2, errorRate: 0.07, pages: 40, points: hour },
    }),
  )
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.goto("/deploy")
  const projects = page.getByRole("list", { name: "Deployment projects" })
  const cards = projects.locator(":scope > li")
  await expect(cards).toHaveCount(4)
  // The fleet orders its cards by state, so each is found by its name.
  const traffic = (name: string) =>
    cards
      .filter({ has: page.getByRole("link", { name, exact: true }) })
      .locator("[data-slot=project-traffic]")
  // The figure and the views are kept; the hour's chart is not (25 Nov 2026).
  await expect(traffic("storefront")).toHaveText("0.05 requests a minute · 2 views")
  await expect(traffic("payments-api")).toHaveText(
    "3.20 requests a minute · 7.0% failing · 40 views",
  )
  await expect(traffic("payments-api").getByText("7.0% failing")).toHaveClass(/text-destructive/)
  await expect(traffic("status-page")).toHaveText("— requests a minute")
  await expect(traffic("queue-worker")).toHaveText("No web traffic")
  await expect(projects.getByRole("img", { name: "Requests per minute, last hour" })).toHaveCount(0)
  await expect(projects.locator("[data-slot=project-traffic] svg")).toHaveCount(0)

  // Every card is one height, and nothing in it is stretched or spills: the
  // footer starts the body's padding under the traffic line on each of them.
  // Read once everything has landed: the traffic line rises into place when
  // its figure arrives and each card slides in, so a box read during either
  // put the gap a hair off 14 (14.000015, then 13.99971 on CI).
  await risen(page)
  const boxes = await cards.evaluateAll((all) =>
    all.map((li) => {
      const line = li.querySelector("[data-slot=project-traffic]")!
      const footer = line.parentElement!.nextElementSibling!
      return {
        height: li.getBoundingClientRect().height,
        gap: footer.getBoundingClientRect().top - line.getBoundingClientRect().bottom,
        spill: li.getBoundingClientRect().bottom - footer.getBoundingClientRect().bottom,
      }
    }),
  )
  for (const box of boxes) {
    expect(box.height).toBe(boxes[0].height)
    expect(box.gap).toBe(14)
    expect(box.spill).toBeGreaterThanOrEqual(0)
    expect(box.spill).toBeLessThanOrEqual(1)
  }
})

test("archived list can be permanently deleted with confirmation and errors remain reviewable", async ({
  page,
}, testInfo) => {
  await mockProject(page)
  let deleted = false
  let refuse = true
  let calls = 0
  await page.route("**/api/v1/deploy/?view=archived&log=false", (route) =>
    json(route, deleted ? [] : [{ ...archivedProject, archivedAt: now }]),
  )
  let purgeUrl = ""
  await page.route("**/api/v1/deploy/9/permanent**", (route) => {
    calls++
    purgeUrl = route.request().url()
    if (refuse) {
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "already_running", message: "A deployment run is still active" },
        }),
      })
    }
    deleted = true
    return route.fulfill({ status: 204 })
  })
  await page.goto("/deploy")
  await page.getByRole("button", { name: "More deployment pages", exact: true }).click()
  await page.getByRole("menuitem", { name: /^Archived/ }).click()
  await expect(page).toHaveURL(/\/deploy\?view=archived$/)
  await expect(page.getByRole("heading", { name: "Archived", exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "retired-api" })).toBeVisible()
  // What deleting it would take with it is on the row.
  const archived = page.getByRole("list", { name: "Archived deployments" })
  await expect(archived.getByText("4 variables", { exact: true })).toBeVisible()
  await expect(archived.getByText("acme/retired-api", { exact: true })).toBeVisible()
  await testInfo.attach("archived-1280", {
    body: await page.screenshot({ path: testInfo.outputPath("archived-1280.png"), fullPage: true }),
    contentType: "image/png",
  })
  await page.setViewportSize({ width: 390, height: 900 })
  await testInfo.attach("archived-390", {
    body: await page.screenshot({ path: testInfo.outputPath("archived-390.png"), fullPage: true }),
    contentType: "image/png",
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.setViewportSize({ width: 1280, height: 720 })

  // Restore is the row's named act; deleting for good is in its menu.
  const purge = async () => {
    await archived.getByRole("button", { name: "Actions for retired-api" }).click()
    await page.getByRole("menuitem", { name: /Delete permanently/ }).click()
  }
  await purge()
  const dialog = page.getByRole("dialog", { name: "Delete retired-api permanently" })
  await expect(dialog).toContainText("persistent data remain on the server")
  await expect(dialog.getByText("Deleted for good", { exact: true })).toBeVisible()
  await expect(dialog.getByText("Stays on the server", { exact: true })).toBeVisible()
  await expect(dialog.getByText("4 variables", { exact: true })).toBeVisible()
  // Its routes go with it unless unticked: a route kept after its project
  // went on answering the domain and refused the next deployment of it.
  await expect(dialog.getByRole("checkbox", { name: "Remove its routes too" })).toBeChecked()
  await expect(dialog.getByText("Its routes, so its domains are free")).toBeVisible()
  await dialog.getByRole("checkbox", { name: "Remove its routes too" }).click()
  await expect(dialog.getByText("Its routes, so its domains are free")).toHaveCount(0)
  await expect(dialog.getByText("Running containers and routes")).toBeVisible()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  expect(calls).toBe(0)

  await purge()
  // Rare and unrecoverable, so the name is typed first, as on the Danger zone.
  await expect(dialog.getByRole("button", { name: "Delete permanently" })).toBeDisabled()
  await dialog.getByRole("textbox").fill("retired-api")
  await dialog.getByRole("button", { name: "Delete permanently" }).click()
  await expect(page.getByText("A deployment run is still active.", { exact: true })).toBeVisible()
  await expect(dialog).toBeVisible()

  refuse = false
  await dialog.getByRole("button", { name: "Delete permanently" }).click()
  await expect(page.getByText("No archived deployments", { exact: true })).toBeVisible()
  expect(calls).toBe(2)
  expect(new URL(purgeUrl).searchParams.get("routes")).toBe("remove")
})

test("a restored project clears a name conflict, then returns to the fleet", async ({ page }) => {
  await mockProject(page)
  let restored = false
  let refused = true
  const unarchiveCalls: string[] = []
  await page.route("**/api/v1/deploy/?view=archived&log=false", (route) =>
    json(route, restored ? [] : [{ ...archivedProject, archivedAt: now }]),
  )
  await page.route("**/api/v1/deploy/9/unarchive", (route) => {
    unarchiveCalls.push(route.request().method())
    if (refused) {
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "name_taken", message: "retired-api is already used by another project" },
        }),
      })
    }
    restored = true
    return json(route, { ...deployment, id: 9, name: "retired-api" })
  })
  await page.goto("/deploy?view=archived")
  await expect(page.getByRole("link", { name: "retired-api" })).toBeVisible()

  await page.getByRole("button", { name: "Restore", exact: true }).click()
  await expect(page.getByText("Could not restore the project", { exact: true })).toBeVisible()
  await expect(
    page.getByText("retired-api is already used by another project.", { exact: true }),
  ).toBeVisible()
  await expect(page).toHaveURL(/\/deploy\?view=archived$/)

  refused = false
  await page.getByRole("button", { name: "Restore", exact: true }).click()
  await expect(page.getByText("Restored retired-api", { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/deploy\/9$/)
  expect(unarchiveCalls).toEqual(["POST", "POST"])
})

test("Discord channel creation, pause, test delivery, history and removal", async ({
  page,
}, testInfo) => {
  const dashboard = await mockProject(page)
  await page.goto("/deploy/notifications")
  await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Add channel", exact: true }).click()
  // The kinds are cards named by their service; Discord is the one chosen.
  await expect(
    page.getByRole("radiogroup", { name: "Deliver to" }).getByRole("radio", { name: /^Discord/ }),
  ).toHaveAttribute("aria-checked", "true")
  await page.getByLabel("Name").fill("Ops room")
  await page
    .getByLabel("Discord webhook URL")
    .fill("https://discord.com/api/webhooks/123456/secret-token-value")
  // Screenshot before toggling the switch: it shows the defaults (Succeeded
  // and Failed pre-checked) settled, rather than a still-animating thumb.
  await testInfo.attach("notifications-form-1280", {
    body: await page.screenshot({
      path: testInfo.outputPath("notifications-form-1280.png"),
      fullPage: true,
    }),
    contentType: "image/png",
  })
  await page.getByRole("switch", { name: "Started" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Add channel", exact: true }).click()

  // The channel's card, not the messages beside it, which name the channel too.
  const row = page
    .getByRole("list", { name: "Notification channels" })
    .getByRole("listitem")
    .filter({ hasText: "Ops room" })
  await expect(row).toBeVisible()
  await testInfo.attach("notifications-list-1280", {
    body: await page.screenshot({
      path: testInfo.outputPath("notifications-list-1280.png"),
      fullPage: true,
    }),
    contentType: "image/png",
  })
  await page.setViewportSize({ width: 390, height: 900 })
  await testInfo.attach("notifications-list-390", {
    body: await page.screenshot({
      path: testInfo.outputPath("notifications-list-390.png"),
      fullPage: true,
    }),
    contentType: "image/png",
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect(row).toContainText("https://discord.com/api/webhooks/123456/••••")
  await expect(row).not.toContainText("secret-token-value")
  await expect(row).toContainText("Started, Succeeded, Failed")
  // The card says how the last message went, not "Enabled": nothing yet.
  await expect(row.getByText("Never sent", { exact: true })).toBeVisible()
  await expect(page.getByText("one-time-notification-secret")).toHaveCount(0)

  await row.getByRole("button", { name: "Send test", exact: true }).click()
  await expect(page.getByText("Test message sent to Ops room")).toBeVisible()
  expect(dashboard.notificationTests()).toBe(1)

  await row.getByRole("button", { name: "Actions for Ops room" }).click()
  await page.getByRole("menuitem", { name: "Pause channel" }).click()
  await expect(row.getByText("Paused", { exact: true })).toBeVisible()

  await row.getByRole("button", { name: "Actions for Ops room" }).click()
  await page.getByRole("menuitem", { name: "Delivery history" }).click()
  await expect(page.getByRole("heading", { name: "Ops room · history" })).toBeVisible()
  const sheet = page.getByRole("dialog", { name: "Ops room · history" })
  await expect(sheet.getByText(/run\.failed/)).toBeVisible()
  await expect(sheet.getByText("Delivered", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")

  await row.getByRole("button", { name: "Actions for Ops room" }).click()
  await page.getByRole("menuitem", { name: "Remove channel" }).click()
  await page.getByRole("button", { name: "Remove channel", exact: true }).click()
  // Empty again, the page asks an administrator where the first one goes.
  await expect(
    page.getByRole("group", { name: "Add a channel" }).getByRole("button", { name: "Discord" }),
  ).toBeVisible()
})
