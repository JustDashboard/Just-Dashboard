import { expect, test, type Page } from "@playwright/test"
import { DOCKER_CONTAINERS, DOCKER_STACKS } from "./docker-fixture"
import { mockDockerEngine } from "./docker-engine-fixture"
import { risen } from "./risen"

/**
 * The Docker overview: the engine's identity line with its verdict, then the
 * containers worth naming beside what happened to them lately, then the
 * compose projects beside the disk or the cleanup. Four lists, no band and no
 * picture: the operator found the band of bars and the engine drawn as a
 * picture too much for this page (30 Nov 2026).
 *
 * The host behind it has two things wrong — the shop's worker was killed for
 * memory and Uptime Kuma is failing its health check — and one container
 * stopped by hand, which is not a problem and must not read as one.
 */

const id = (name: string) => DOCKER_CONTAINERS.find((c) => c.name === name)!.id

const cards = (page: Page) =>
  page.getByRole("list", { name: "Containers" }).locator("[data-slot=choice-row]")
const card = (page: Page, name: string) =>
  cards(page).filter({ has: page.getByRole("link", { name: `Open ${name}`, exact: true }) })
const activity = (page: Page) => page.getByRole("list", { name: "Recent changes" })
const names = (page: Page) =>
  cards(page)
    .getByRole("link")
    .evaluateAll((all) => all.map((link) => link.getAttribute("aria-label")))

/** A press that leaves the page loads the next route's code first. */
const NAVIGATION = { timeout: 15_000 }

test("the overview opens on the engine and its verdict, with no tiles, band, picture or table", async ({
  page,
}) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toHaveAttribute("data-layout", "project")
  await expect(identity).toContainText("Docker 29.2.0")
  await expect(identity.getByText("srv-1")).toBeVisible()
  await expect(identity.getByText("overlay2 on cgroup v2")).toBeVisible()
  await expect(identity.getByText("10 of 12 containers running")).toBeVisible()
  await expect(identity.getByText("3 of 4 projects up")).toBeVisible()
  await expect(identity.getByText("2 containers failing")).toBeVisible()
  await expect(identity.getByRole("link", { name: "Open Deployments" })).toBeVisible()

  await expect(cards(page)).toHaveCount(5)
  await expect(page.locator("[data-slot='stat-tile']")).toHaveCount(0)
  await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
  await expect(page.locator("[data-slot='bar-reading']")).toHaveCount(0)
  await expect(page.locator("[data-slot='wire-flow']")).toHaveCount(0)
  // The table of every container is the Containers page's, not a second copy here.
  await expect(page.getByRole("table")).toHaveCount(0)
})

// The operator, 30 Nov 2026: "remove the arrows on all of them … it's self
// explanatory that you can click it". The compose projects' cards too.
test("no card or row on the overview draws an arrow", async ({ page }) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  await expect(cards(page)).toHaveCount(5)
  await expect(activity(page).locator("[data-slot=row]")).toHaveCount(4)
  await expect(page.getByRole("list", { name: "Compose projects" })).toBeVisible()

  // A card's arrow stands after its readings, a row's at the end of its link.
  await expect(page.locator("[data-slot=choice-row] span.shrink-0 > svg")).toHaveCount(0)
  await expect(page.locator("[data-slot=row] a > svg")).toHaveCount(0)
})

test("the verdict opens the containers table narrowed to what is failing", async ({ page }) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  await page.getByRole("button", { name: "2 containers failing" }).click()
  await expect(page).toHaveURL(/\/docker\/containers$/, NAVIGATION)
  await expect(page.getByRole("button", { name: /^Failing/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(2)
})

test("the containers' head says what they hold together and leads to every container", async ({
  page,
}) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const section = page.getByRole("region", { name: "Containers" })
  await expect(section.getByRole("heading")).toContainText("Containers")
  // Summed over the ten running, against the machine's eight cores and 16 GB.
  await expect(section.locator("[data-slot=panel-count]")).toHaveText(
    "0.93 of 8 cores · 2.6 GB of 16 GB",
  )
  await section.getByRole("link", { name: "All containers" }).click()
  await expect(page).toHaveURL(/\/docker\/containers$/, NAVIGATION)
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(12)
})

test("the containers lead with what is failing, then the busiest by memory, and open", async ({
  page,
}) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  await expect(cards(page)).toHaveCount(5)
  expect(await names(page)).toEqual([
    "Open monitoring-uptime-kuma",
    "Open shop-worker",
    "Open monitoring-prometheus",
    "Open shop-db",
    "Open automation-n8n",
  ])
  // How each fell over, said once: the word, then only what it does not say.
  await expect(card(page, "monitoring-uptime-kuma")).toContainText("Unhealthy")
  await expect(card(page, "monitoring-uptime-kuma")).toContainText("for 6h")
  await expect(card(page, "monitoring-uptime-kuma")).not.toContainText("· unhealthy")
  await expect(card(page, "shop-worker")).toContainText("Out of memory")
  await expect(card(page, "shop-worker")).toContainText("12 minutes ago")
  // Stopped by hand is not trouble, and five busier containers leave it out.
  await expect(card(page, "mailhog")).toHaveCount(0)

  const prometheus = card(page, "monitoring-prometheus")
  await expect(prometheus).toContainText("prom/prometheus:v3.1.0")
  await expect(prometheus).toContainText("Running")
  await expect(prometheus).toContainText("890.0 MB")
  await expect(prometheus).toContainText("0.23 cores")

  await prometheus.getByRole("link", { name: "Open monitoring-prometheus" }).click()
  await expect(page).toHaveURL(
    new RegExp(`/docker/containers/${id("monitoring-prometheus")}$`),
    NAVIGATION,
  )
})

test("the cards keep their order while the readings move", async ({ page }) => {
  await mockDockerEngine(page, { tick: 200 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")
  await expect(cards(page)).toHaveCount(5)

  // A dozen frames that each wobble a figure: nobody swaps places over a wobble.
  const first = await names(page)
  await page.waitForTimeout(2400)
  expect(await names(page)).toEqual(first)
})

test("Activity names the last thing each container did, and opens the ones still there", async ({
  page,
}) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const section = page.getByRole("region", { name: "Activity" })
  await expect(section.locator("[data-slot=panel-count]")).toHaveText("4 changes in the last day")
  const rows = activity(page).locator("[data-slot=row]")
  await expect(rows).toHaveCount(4)
  // An OOM kill and its exit are one line, and the crash before it is counted.
  await expect(rows.nth(0)).toContainText("shop-worker")
  await expect(rows.nth(0)).toContainText("ran out of memory · 2 crashes")
  // The fixture's clock was read when its worker loaded it, so the age is a pattern.
  await expect(rows.nth(0)).toContainText(/\d+m ago/)
  await expect(rows.nth(1)).toContainText("failing its health check")
  // Two days ago is not recent.
  await expect(activity(page)).not.toContainText("mailhog")

  await rows.nth(0).getByRole("link").click()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${id("shop-worker")}$`), NAVIGATION)
})

test("an event that lands while the page is open joins Activity", async ({ page }) => {
  const mocks = await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const rows = activity(page).locator("[data-slot=row]")
  await expect(rows).toHaveCount(4)
  mocks.emit({
    time: new Date().toISOString(),
    type: "container",
    action: "restart",
    name: "monitoring-grafana",
    id: id("monitoring-grafana"),
    image: "grafana/grafana:11.4.0",
    stack: "monitoring",
    message: "monitoring-grafana restarted",
    level: "notice",
    source: "compose",
  })
  await expect(rows.nth(0)).toContainText("monitoring-grafana")
  await expect(rows.nth(0)).toContainText("restarted")
  await expect(rows.nth(0)).toContainText("just now")
})

test("a change to a container that has gone is a line that opens nothing", async ({ page }) => {
  const mocks = await mockDockerEngine(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker")

  const rows = activity(page).locator("[data-slot=row]")
  await expect(rows).toHaveCount(4)
  mocks.emit({
    time: new Date().toISOString(),
    type: "container",
    action: "destroy",
    name: "shop-migrate",
    id: "0".repeat(64),
    image: "node:22-alpine",
    stack: "shop",
    message: "shop-migrate was removed",
    level: "info",
    source: "compose",
  })
  await expect(rows.nth(0)).toContainText("shop-migrate")
  await expect(rows.nth(0)).toContainText("removed")
  await expect(rows.nth(0).getByRole("link")).toHaveCount(0)
  await expect(rows.nth(1).getByRole("link")).toHaveCount(1)
})

for (const width of [1280, 390]) {
  test(`the page has its shape before anything is read, and nothing moves when it lands at ${width}px`, async ({
    page,
  }) => {
    await mockDockerEngine(page)
    let land!: () => void
    const held = new Promise<void>((resolve) => (land = resolve))
    for (const path of ["containers/", "stacks/"]) {
      await page.route(`**/api/v1/docker/${path}`, async (route) => {
        await held
        await route.fallback()
      })
    }
    await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, async (socket) => {
      await held
      socket.send(JSON.stringify({ type: "containers", data: DOCKER_CONTAINERS, ts: 0 }))
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker")

    const identity = page.locator("[data-slot='host-identity']")
    const first = page
      .getByRole("region", { name: "Containers" })
      .locator("[data-slot=choice-list-skeleton] > li, [data-slot=choice-row]")
      .first()
    const changes = page.getByRole("heading", { name: "Activity" })
    const projects = page.getByRole("heading", { name: /Compose projects/ })
    await expect(
      page.getByRole("region", { name: "Containers" }).locator("[data-slot=choice-list-skeleton]"),
    ).toBeVisible()
    await risen(page)
    const place = async () => {
      const at = await Promise.all([identity, first, changes, projects].map((l) => l.boundingBox()))
      return at.map((box) => [box!.x, box!.y, box!.height])
    }
    const before = await place()

    land()
    await expect(identity.getByText("2 containers failing")).toBeVisible()
    await expect(cards(page)).toHaveCount(5)
    await expect(page.getByRole("list", { name: "Compose projects" })).toBeVisible()
    await risen(page)
    const after = await place()
    // On a phone Activity stands between the containers and the projects,
    // and how many changes it lists is not known while it waits.
    const watched = width === 390 ? 3 : 4
    expect(after.slice(0, watched)).toEqual(before.slice(0, watched))
  })
}

for (const width of [1280, 390]) {
  test(`the compose projects are cards of one height that open their stack at ${width}px`, async ({
    page,
  }) => {
    await mockDockerEngine(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker")

    const projects = page
      .getByRole("list", { name: "Compose projects" })
      .locator("[data-slot=choice-row]")
    await expect(projects).toHaveCount(DOCKER_STACKS.length)
    await risen(page)
    // A project with five services, one with one and one never deployed: one height.
    const boxes = await projects.evaluateAll((all) =>
      all.map((each) => {
        const box = each.getBoundingClientRect()
        return { height: box.height, top: box.top }
      }),
    )
    expect(new Set(boxes.map((box) => box.height)).size).toBe(1)
    const steps = boxes.slice(1).map((box, index) => Math.round(box.top - boxes[index].top))
    expect(new Set(steps).size).toBe(1)
    // The containers' cards above them are drawn at the same height.
    const containerHeights = await cards(page).evaluateAll((all) =>
      all.map((each) => each.getBoundingClientRect().height),
    )
    expect(new Set([...containerHeights, boxes[0].height]).size).toBe(1)

    const shop = projects.filter({ hasText: "shop" })
    // The strip of its services' states is drawn where there is room for it.
    await expect(shop.getByRole("img", { name: /worker/ })).toHaveCount(width === 390 ? 0 : 1)
    await expect(shop).toContainText("Partially running")
    await shop.getByRole("link", { name: "Open shop" }).click()
    await expect(page).toHaveURL(/\/docker\/stacks\/shop$/, NAVIGATION)
  })
}

test("on a phone each card keeps its state and nothing is cut off", async ({ page }) => {
  await mockDockerEngine(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker")
  await expect(cards(page)).toHaveCount(5)

  await expect(card(page, "shop-worker")).toContainText("Out of memory")
  await expect(card(page, "monitoring-prometheus")).toContainText("890.0 MB")
  await expect(page.locator("[data-slot='host-identity']")).toContainText("2 containers failing")
  for (const each of [cards(page).first(), activity(page).locator("[data-slot=row]").first()]) {
    const box = await each.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
})

test("a read-only account sees no command it cannot use", async ({ page }) => {
  await mockDockerEngine(page)
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read"],
        user: {
          id: 2,
          username: "reader",
          role: "readonly",
          totpEnabled: true,
          disabled: false,
          mustChangePassword: false,
          lastLoginAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        },
      }),
    }),
  )
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")
  await expect(cards(page)).toHaveCount(5)

  await expect(page.getByRole("link", { name: "Open Deployments" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Clean up|Reclaim/ })).toHaveCount(0)
  // Reading is still whole: the containers, what happened to them and the projects.
  await expect(page.getByRole("link", { name: "Open shop-db", exact: true })).toBeVisible()
  await expect(activity(page)).toBeVisible()
  await expect(page.getByRole("list", { name: "Compose projects" })).toBeVisible()
})

test("a server with nothing on it teaches rather than reports", async ({ page }) => {
  await mockDockerEngine(page, { containers: [], stacks: [] })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")

  await expect(page.getByText("Nothing is running on this server yet")).toBeVisible()
  await expect(page.getByText("Start from a template")).toBeVisible()
  await expect(page.getByRole("list", { name: "Containers" })).toHaveCount(0)
})

test("a host where nothing is failing says so", async ({ page }) => {
  await mockDockerEngine(page, {
    containers: DOCKER_CONTAINERS.filter(
      (c) => c.name !== "shop-worker" && c.name !== "monitoring-uptime-kuma",
    ),
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("Nothing failing")).toBeVisible()
  await expect(identity.getByRole("button", { name: /failing/ })).toHaveCount(0)
  // Nothing in trouble: the busiest lead.
  expect((await names(page))[0]).toBe("Open monitoring-prometheus")
})

test("containers that cannot be read leave the page on Docker's line with a way to try again", async ({
  page,
}) => {
  await mockDockerEngine(page)
  let failing = true
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, () => {})
  await page.route("**/api/v1/docker/containers/", async (route) => {
    if (!failing) return route.fallback()
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal", message: "docker: timeout" } }),
    })
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/docker")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("Docker")
  await expect(identity).toContainText("The containers could not be read")
  await expect(page.locator("[data-slot=error-state]")).toContainText("docker: timeout")

  failing = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(cards(page)).toHaveCount(5)
  await expect(identity).toContainText("10 of 12 containers running")
})
