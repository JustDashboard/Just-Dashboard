import { expect, test, type Locator, type Page } from "@playwright/test"
import { TOOL_FOOT } from "./detail-frame"
import { changedElsewhere, duringRefresh, INTERNAL, json } from "./instant-fixture"
import { risen } from "./risen"
import { expectRowIsOneStop } from "./row-name-stop"
import {
  CONTAINERS,
  DETAIL,
  EVENTS,
  idOf,
  mockStackDetail,
  NOW as fixtureTime,
  ROUTES,
  SPECS,
  statsFrame,
  user,
} from "./stack-detail-fixture"
import { showcaseFleet } from "./deploy-fixture"

/**
 * A stack's own page (`/docker/stacks/<name>`), over `shop`: six services,
 * one in a restart loop, one a step from its memory limit and one compose
 * never created, in a checkout with uncommitted changes.
 *
 * The Overview's tests read the services, the readings, the ways in and
 * Recent; the views after it have their own. At 768px of content width
 * the services are a table. Bindings join the row when it has 1024px.
 */

test("opens on the stack's identity line and says what is failing", async ({ page }) => {
  await mockStackDetail(page)
  await page.goto("/docker/stacks/shop")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("shop", { exact: true })).toBeVisible()
  await expect(identity.getByText("/srv/shop")).toBeVisible()
  await expect(identity.getByText("2 uncommitted")).toBeVisible()
  await expect(identity.getByText("1 behind")).toBeVisible()
  await expect(identity.getByText("4 of 6 running")).toBeVisible()

  // The verdict counts the restart loop, and pressing it narrows the table to it.
  const verdict = identity.getByRole("button", { name: "1 service failing" })
  await expect(verdict).toBeVisible()
  await verdict.click()
  const rows = page.getByRole("region", { name: "Services" }).locator("[data-workspace-item]")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toHaveAttribute("data-workspace-item", "worker")
  await expect(verdict).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("Escape")
  await expect(rows).toHaveCount(6)
})

test("the services are a table of live readings, under chips for the states they are in", async ({
  page,
}) => {
  // Workers can load these events long before this test reads the restart window.
  await page.clock.setFixedTime(fixtureTime)
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1900, height: 1000 })
  await page.goto("/docker/stacks/shop")

  const services = page.getByRole("region", { name: "Services" })
  const row = (name: string) => services.locator(`tr[data-workspace-item='${name}']`)
  // Worst first: the loop, then the service never created, then the rest by name.
  await expect(services.locator("tr[data-workspace-item]")).toHaveCount(6)
  expect(
    await services
      .locator("tr[data-workspace-item]")
      .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-workspace-item"))),
  ).toEqual(["worker", "search", "api", "cache", "db", "web"])

  await expect(row("worker").getByText("Restarting")).toBeVisible()
  await expect(row("worker").getByText(/^restarted ×5 in .+ · exit 1$/)).toBeVisible()
  await expect(row("api").getByText(/^up 26m/)).toBeVisible()
  await expect(row("cache").getByText(/no health check/)).toBeVisible()
  await expect(row("search").getByText("Not created")).toBeVisible()
  await expect(row("search").getByText("Compose only")).toBeVisible()
  await expect(row("search").getByRole("button", { name: "Create", exact: true })).toBeVisible()

  // Memory against its limit, amber near it; the ports each once, by the port on the server.
  const db = row("db")
  await expect(db.getByText("/ 512 MB")).toBeVisible()
  await expect(db.locator(".text-warning").first()).toBeVisible()
  await expect(row("web").getByText("80", { exact: true })).toBeVisible()
  await expect(row("api").getByText("127.0.0.1:3000")).toBeVisible()

  // A chip a state the services are in, and none for a state nobody is in.
  const chips = services.getByRole("group", { name: "State" }).getByRole("button")
  await expect(chips).toHaveText([/^Failing\s*1$/, /^Not created\s*1$/, /^Running\s*4$/])
  // No footer explaining the order or the verbs.
  await expect(services.getByText("failing first, then by name")).toHaveCount(0)

  // A running service's dot breathes: the row is fed by the containers socket.
  const breathing = await row("api").evaluate((el) =>
    [...el.querySelectorAll("span")].some((s) => getComputedStyle(s).animationName !== "none"),
  )
  expect(breathing).toBe(true)
})

test("the stack's share of the server is said in words, not drawn as a band", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1200 })
  await page.goto("/docker/stacks/shop")

  const readings = page.getByTestId("stack-readings")
  const processor = readings.locator("[data-slot=reading-line]").filter({ hasText: "Processor" })
  const memory = readings.locator("[data-slot=reading-line]").filter({ hasText: "Memory" })
  await expect(processor).toContainText(/\d\.\d\d of 4 cores/)
  await expect(processor).toContainText(/api the busiest, \d+\.\d% of a core/)
  await expect(memory).toContainText(/% of the server/)
  // Amber, as the service is near its limit.
  await expect(memory.getByText(/^db the heaviest, 9\d% of 512 MB$/)).toHaveClass(/text-warning/)
  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
})

test("memory arrives before CPU warms up and the readings recover after a disconnect", async ({
  page,
}) => {
  await mockStackDetail(page)
  let close: (() => Promise<void>) | undefined
  let resume!: () => void
  const held = new Promise<void>((resolve) => (resume = resolve))
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, async (socket) => {
    const first = !close
    if (first) close = () => socket.close()
    else await held
    socket.send(JSON.stringify({ type: "containers", data: CONTAINERS }))
    const frame = statsFrame(0).map((stat) => ({ ...stat, cpuReady: !first }))
    socket.send(JSON.stringify({ type: "stats", data: frame }))
  })
  await page.goto("/docker/stacks/shop")
  const readings = page.getByTestId("stack-readings")
  await expect(readings).toContainText("% of the server")
  await expect(readings).toContainText("Waiting for Docker")
  await expect(readings).not.toContainText("of 4 cores")
  await close!()
  await expect(page.getByText("Reconnecting…", { exact: true })).toBeVisible()
  await expect(readings).not.toContainText("% of the server")
  resume()
  await expect(readings).toContainText("of 4 cores")
  await expect(readings).toContainText("% of the server")
  await expect(page.getByText("Reconnecting…", { exact: true })).toHaveCount(0)
})

test("how the stack is reached is two tables, not a picture", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1400 })
  await page.goto("/docker/stacks/shop")

  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(page.locator("[data-slot='stack-map']")).toHaveCount(0)

  const ports = page.getByRole("region", { name: "Ports" })
  const rows = ports.locator("tbody tr")
  // web's port on every interface once, though Docker lists it for IPv4 and IPv6.
  await expect(rows).toHaveCount(3)
  const port = (published: string) =>
    rows.filter({ has: page.getByText(published, { exact: true }) })
  await expect(port("80")).toContainText("from anywhere")
  // Behind a site, but published on every interface: still reached from anywhere.
  await expect(port("443")).toContainText("from anywhere")
  await expect(port("127.0.0.1:3000")).toContainText("through api.shop.example.com")
  await expect(port("127.0.0.1:3000")).toContainText("port 3000")
  await expect(port("80").getByRole("button", { name: "web", exact: true })).toBeVisible()
  // That way around the site is said once, under the table; the firewall allows these ports,
  // so there is nothing to say about it closing them.
  await expect(page.getByText(/^Reachable around the proxy\./)).toHaveCount(1)
  await expect(page.getByText(/^The firewall cannot close/)).toHaveCount(0)

  const networks = page.getByRole("region", { name: "Networks" })
  const backend = networks.locator("tbody tr").filter({ hasText: "backend" })
  await expect(networks.locator("tbody tr")).toHaveCount(2)
  await expect(backend).toContainText("bridge")
  await expect(backend).toContainText("internal")
  await expect(backend).toContainText("api, cache, db, worker")
  await expect(networks.locator("tbody tr").filter({ hasText: "frontend" })).not.toContainText(
    "internal",
  )

  // A service opens from the table that names it.
  await port("80").getByRole("button", { name: "web", exact: true }).click()
  await expect(page).toHaveURL(/\/docker\/containers\/a1f0c3d2e4b5/)
})

// A port's reach is a line over its firewall word. An inferred route's tag is
// half a pixel taller than the words beside it (`text-micro leading-[1.5]`),
// which made its line half a pixel taller than one line, and on the container
// page made that port's row the one taller than the rest. The line is held to
// one line's height.
test("an inferred port's reach is one line's height", async ({ page }) => {
  await mockStackDetail(page, {
    routes: ROUTES.map((route, index) => (index === 0 ? { ...route, inferred: true } : route)),
  })
  await page.setViewportSize({ width: 1024, height: 1400 })
  await page.goto("/docker/stacks/shop")
  const tag = page
    .getByRole("region", { name: "Ports" })
    .locator("tbody tr")
    .first()
    .getByText("inferred", { exact: true })
  await expect(tag).toBeVisible()
  await risen(page)
  const [height, oneLine] = await tag
    .locator("..")
    .evaluate((line) => [
      line.getBoundingClientRect().height,
      parseFloat(getComputedStyle(line).lineHeight),
    ])
  expect(oneLine).toBeGreaterThan(0)
  expect(height).toBe(oneLine)
})

test("Recent says what happened to each service, and a pressed restart is not a crash", async ({
  page,
}) => {
  await page.clock.setFixedTime(fixtureTime)
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1600 })
  await page.goto("/docker/stacks/shop")

  const recent = page.getByRole("list", { name: "Recent changes" })
  await expect(recent.getByRole("listitem")).toHaveCount(6)
  const first = recent.getByRole("listitem").first()
  await expect(first).toContainText("worker")
  await expect(first).toContainText("exited 1")
  await expect(recent.getByText(/^restarted ×5 in \d+ min · exit 1$/)).toBeVisible()
  await expect(recent.getByRole("listitem").filter({ hasText: "db" }).first()).toContainText(
    "passing its check again",
  )
  // web's 143 answered the restart somebody pressed: a stop, never "exited 143".
  const web = recent.getByRole("listitem").filter({ hasText: "web" })
  await expect(web.first()).toContainText("started")
  await expect(recent.getByText("exited 143")).toHaveCount(0)
  await expect(web.getByText("stopped", { exact: true })).toBeVisible()

  // Every event is the Logs view's.
  await page.getByRole("button", { name: "All events" }).click()
  await expect(page.getByRole("tab", { name: "Logs" })).toHaveAttribute("aria-selected", "true")
})

test("the Overview holds still as the containers' readings land", async ({ page }) => {
  await mockStackDetail(page)
  let land!: () => void
  const held = new Promise<void>((resolve) => (land = resolve))
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, async (socket) => {
    await held
    socket.send(JSON.stringify({ type: "containers", data: CONTAINERS }))
    socket.send(JSON.stringify({ type: "stats", data: statsFrame(-2) }))
    socket.send(JSON.stringify({ type: "stats", data: statsFrame(0) }))
  })
  await page.setViewportSize({ width: 1680, height: 1600 })
  await page.goto("/docker/stacks/shop")

  const services = page.getByRole("region", { name: "Services" })
  const rows = services.locator("tr[data-workspace-item]")
  await expect(rows).toHaveCount(6)
  await expect(page.getByTestId("stack-readings")).toContainText("Waiting for Docker")
  const measure = async () => ({
    rows: await rows.evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height)),
    ports: await page
      .getByRole("region", { name: "Ports" })
      .evaluate((el) => el.getBoundingClientRect().top),
  })
  await risen(page)
  const before = await measure()
  // Every row is one height in every state (the last has no rule under it).
  expect(Math.max(...before.rows) - Math.min(...before.rows)).toBeLessThanOrEqual(1)

  land()
  await expect(page.getByTestId("stack-readings")).toContainText("of 4 cores")
  await expect(services.locator("tr[data-workspace-item='db']")).toContainText("/ 512 MB")
  await risen(page)
  expect(await measure()).toEqual(before)
})

// D11 below 2xl, where Recent is under the ways in rather than beside them:
// the Networks table is read off the containers' socket, and Recent drawn
// before it was pushed down by the table's height as the socket landed.
test("Recent waits for the containers' socket, so the Networks table lands under nothing", async ({
  page,
}) => {
  await mockStackDetail(page)
  let land!: () => void
  const held = new Promise<void>((resolve) => (land = resolve))
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, async (socket) => {
    await held
    socket.send(JSON.stringify({ type: "containers", data: CONTAINERS }))
    socket.send(JSON.stringify({ type: "stats", data: statsFrame(-2) }))
    socket.send(JSON.stringify({ type: "stats", data: statsFrame(0) }))
  })
  await page.setViewportSize({ width: 1440, height: 1600 })
  await page.goto("/docker/stacks/shop")

  const ports = page.getByRole("region", { name: "Ports" })
  const recent = page.getByRole("region", { name: "Recent" })
  await expect(ports).toBeVisible()
  await expect(page.getByRole("region", { name: "Networks" })).toHaveCount(0)
  await expect(recent).toHaveCount(0)
  await risen(page)
  const top = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().top)
  const before = await top(ports)

  land()
  const networks = page.getByRole("region", { name: "Networks" })
  await expect(networks).toBeVisible()
  await expect(recent).toBeVisible()
  await risen(page)
  expect(await top(ports)).toBe(before)
  const under = await networks.evaluate((el) => el.getBoundingClientRect().bottom)
  expect(await top(recent)).toBeGreaterThanOrEqual(under)
})

test("Recent is drawn anyway when the containers' socket never answers", async ({ page }) => {
  await mockStackDetail(page)
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, () => {})
  await page.setViewportSize({ width: 1440, height: 1600 })
  await page.goto("/docker/stacks/shop")
  await expect(page.getByRole("region", { name: "Ports" })).toBeVisible()
  await expect(page.getByRole("region", { name: "Recent" })).toBeVisible({ timeout: 15_000 })
})

test("the Overview reads top down: the services, the readings, the ways in, then Recent", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")

  const table = page.getByRole("region", { name: "Services" })
  await expect(table.locator("tr[data-workspace-item]")).toHaveCount(6)
  await expect(page.getByRole("list", { name: "Recent changes" })).toBeVisible()
  await risen(page)
  const top = (locator: ReturnType<typeof page.locator>) =>
    locator.evaluate((el) => el.getBoundingClientRect().top)
  const order = [
    await top(table),
    await top(page.getByTestId("stack-readings")),
    await top(page.getByRole("region", { name: "Ports" })),
    await top(page.getByRole("region", { name: "Recent" })),
  ]
  expect([...order].sort((a, b) => a - b)).toEqual(order)

  // The verdict narrows the table and brings it to the reader.
  await page.getByRole("region", { name: "Recent" }).scrollIntoViewIfNeeded()
  await page.getByRole("button", { name: "1 service failing" }).click()
  await expect(table.locator("tr[data-workspace-item]")).toHaveCount(1)
  await expect(table).toBeInViewport({ ratio: 0.99 })
})

test("Create stays visible while Docker checks running jobs and after a failed check", async ({
  page,
}) => {
  const mocks = await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")
  const create = page
    .locator("tr[data-workspace-item='search']")
    .getByRole("button", { name: "Create", exact: true })
  await expect(create).toBeEnabled()
  const api = page.locator("tr[data-workspace-item='api']")
  const restart = api.getByRole("button", { name: "Restart", exact: true })
  const deploy = page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: "Deploy", exact: true })
  const jobs = "**/api/v1/jobs/"
  await page.route(jobs, (route) => json(route, INTERNAL, 503))
  await duringRefresh(page, "/jobs/", async () => {
    await expect(create).toBeVisible()
    await expect(create).toBeDisabled()
    await expect(create).toHaveAttribute("title", "Waiting for Docker to confirm running jobs.")
    await expect(restart).toHaveAccessibleDescription("Waiting for Docker to confirm running jobs.")
  })
  await expect(create).toHaveAttribute("title", "Docker could not confirm running jobs.")
  await expect(create).toHaveAccessibleDescription("Docker could not confirm running jobs.")
  await expect(create).toBeDisabled()
  const message = "Docker could not confirm running jobs."
  const notice = page.getByRole("status").filter({ hasText: message })
  await expect(notice).toBeVisible()
  await expect(deploy).toBeDisabled()
  await expect(deploy).toHaveAccessibleDescription(message)
  await expect(restart).toBeDisabled()
  await expect(restart).toHaveAccessibleDescription("Docker could not confirm running jobs.")
  await restart.hover()
  await expect(page.getByRole("tooltip")).toHaveText(
    "Restart. Docker could not confirm running jobs.",
  )
  await api.getByRole("button", { name: "More actions for api" }).click()
  const recreate = page.getByRole("menuitem", { name: "Recreate" })
  await expect(recreate).toBeDisabled()
  await expect(recreate).toHaveAttribute(
    "aria-description",
    "Docker could not confirm running jobs.",
  )
  await page.keyboard.press("Escape")
  await page.unroute(jobs)
  await changedElsewhere(page, "/docker/networks/prune")
  await expect(create).toBeEnabled()
  await expect(restart).toBeEnabled()
  await expect(deploy).toBeEnabled()
  await expect(notice).toBeHidden()
  expect(mocks.runs).toEqual([])
})

test("a held service action keeps the phone on the stack and explains the wait", async ({
  page,
}) => {
  const mocks = await mockStackDetail(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/stacks/shop")
  const restart = page
    .locator("li[data-workspace-item='api']")
    .getByRole("button", { name: "Restart", exact: true })
  await expect(restart).toBeEnabled()
  await risen(page)
  const top = () => restart.evaluate((button) => button.getBoundingClientRect().top)
  const before = await top()
  await duringRefresh(page, "/jobs/", async () => {
    await expect(restart).toBeDisabled()
    await expect(restart).toHaveCSS("pointer-events", "auto")
    const notice = page.getByRole("status", { name: "Waiting for Docker to confirm running jobs." })
    await expect(notice.getByText("Checking jobs…")).toBeInViewport()
    expect(await top()).toBeCloseTo(before, 0)
    await restart.click({ force: true })
    await expect(page).toHaveURL(/\/docker\/stacks\/shop$/)
  })
  await expect(restart).toBeEnabled()
  expect(mocks.runs).toEqual([])
})

test("a service confirmation waits for the current jobs before sending its command", async ({
  page,
}) => {
  const mocks = await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")
  const api = page.locator("tr[data-workspace-item='api']")
  await api.hover()
  await api.getByRole("button", { name: "Restart", exact: true }).click()
  const dialog = page.getByRole("dialog")
  const restart = dialog.getByRole("button", { name: "Restart", exact: true })
  await expect(restart).toBeEnabled()
  await duringRefresh(page, "/jobs/", async () => {
    await expect(restart).toBeDisabled()
    await expect(dialog).toContainText("Waiting for Docker to confirm running jobs.")
    expect(mocks.runs).toEqual([])
  })
  await expect(restart).toBeEnabled()
  await restart.click()
  await expect.poll(() => mocks.runs).toEqual(["restart:api"])
})

test("a service's compose verbs run for that service", async ({ page }) => {
  const mocks = await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")

  const api = page.locator("tr[data-workspace-item='api']")
  await api.hover()
  await api.getByRole("button", { name: "Restart", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("docker compose restart api")).toBeVisible()
  await dialog.getByRole("button", { name: "Restart", exact: true }).click()
  await expect.poll(() => mocks.runs).toEqual(["restart:api"])

  // The menu's items are words.
  await api.getByRole("button", { name: "More actions for api" }).click()
  await expect(page.getByRole("menuitem")).toHaveText(["Recreate", "Redeploy", "Logs", "Shell"])
  await page.getByRole("menuitem", { name: "Recreate" }).click()
  await expect(
    page.getByRole("dialog").getByText(/--force-recreate --remove-orphans api$/),
  ).toBeVisible()
  await page.getByRole("dialog").getByRole("button", { name: "Recreate", exact: true }).click()
  await expect.poll(() => mocks.runs).toEqual(["restart:api", "recreate:api"])

  await page
    .locator("tr[data-workspace-item='search']")
    .getByRole("button", { name: "Create", exact: true })
    .click()
  await expect.poll(() => mocks.runs).toEqual(["restart:api", "recreate:api", "up:search"])
})

/** Layout and focus checks start with the stack response. The shell can render
 * its title while it is still waiting for the list of services. */
async function openServices(page: Page) {
  const read = page.waitForResponse("**/api/v1/docker/stacks/shop")
  await page.goto("/docker/stacks/shop")
  await read
}

test("a service's row is one Tab stop, its name, and Tab goes straight on to its next control", async ({
  page,
}) => {
  // RowLink dropped the ROW_NAME the table never gave it either, so the row
  // stayed a stop of its own beside the name: two presses of Tab a service.
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1900, height: 1000 })
  await openServices(page)
  const row = page.locator("tr[data-workspace-item='api']")
  await expect(row).toBeVisible()
  await expectRowIsOneStop(page, row)
})

test("a row opens its container", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")
  // The socket's readings landing says the page is live, not a server render a click would miss.
  await expect(page.getByTestId("stack-readings")).toContainText("of 4 cores")
  await page
    .locator("tr[data-workspace-item='db']")
    .getByRole("button", { name: "db", exact: true })
    .click()
  await expect(page).toHaveURL(/\/docker\/containers\/a3c8e2f4a6b8/)
})

test("on a phone each service is drawn down the row, with nothing dropped", async ({ page }) => {
  await page.clock.setFixedTime(fixtureTime)
  await mockStackDetail(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/stacks/shop")

  const db = page.locator("li[data-workspace-item='db']")
  await expect(db.getByText("postgres:16-alpine")).toBeVisible()
  await expect(db.getByText(/^\d+\.\d% CPU$/)).toBeVisible()
  await expect(db.getByText(/^4\d\d\.\d MB$/)).toBeVisible()
  await expect(db.getByText(/^up 3d 4h · healthy$/)).toBeVisible()
  await expect(page.locator("li[data-workspace-item='web']").getByText("443")).toBeVisible()
  const missing = page.locator("li[data-workspace-item='search']")
  await expect(missing.getByText("Not created")).toBeVisible()
  await expect(missing.getByText("Compose only")).toBeVisible()
  await expect(missing.getByRole("button", { name: "Create", exact: true })).toBeEnabled()
  await expect(
    page.locator("li[data-workspace-item='worker']").getByText(/· exit 1$/),
  ).toBeVisible()
  await expect(page.locator("tr[data-workspace-item]")).toHaveCount(0)
  // The ways in are still tables, held to the window.
  await expect(page.getByRole("region", { name: "Ports" }).locator("tbody tr")).toHaveCount(3)
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
  for (const region of ["Services", "Ports", "Networks"]) {
    const box = await page.getByRole("region", { name: region }).boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(391)
  }
})

for (const width of [320, 390]) {
  test(`on a phone a service's figures run on under its verbs at ${width}px`, async ({ page }) => {
    // Beside the verbs the line was cut at 240px: the memory mid-unit at 320,
    // the port at 390, with the column under the verbs left empty.
    await mockStackDetail(page)
    await page.setViewportSize({ width, height: 844 })
    await page.goto("/docker/stacks/shop")

    const api = page.locator("li[data-workspace-item='api']")
    const line = api.locator("p").filter({ hasText: /% CPU/ })
    const memory = line.getByText(/^\d+\.\d MB$/)
    await expect(memory).toBeVisible()
    await risen(page)
    const lineBox = (await line.boundingBox())!
    const memoryBox = (await memory.boundingBox())!
    const verbsBox = (await api.getByRole("button").last().boundingBox())!
    expect(lineBox.x + lineBox.width).toBeGreaterThan(verbsBox.x + verbsBox.width / 2)
    expect(memoryBox.x + memoryBox.width).toBeLessThanOrEqual(lineBox.x + lineBox.width)
    if (width === 390) {
      expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    // The services' count stays on the chips' line rather than one of its own.
    const head = page.getByRole("region", { name: "Services" }).locator("[data-slot=panel-header]")
    const chips = (await head.getByRole("group", { name: "State" }).boundingBox())!
    const count = (await head.locator("[data-slot=panel-count]").boundingBox())!
    expect(count.y).toBeLessThan(chips.y + chips.height)
  })
}

test("on a phone every service's row is one height, however many figures it has", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/stacks/shop")

  const rows = page.locator("li[data-workspace-item]")
  await expect(rows).toHaveCount(6)
  // The api's figures (processor, memory, its port on one address) are the
  // longest; they are one line, cut short, not a second line under it.
  await expect(page.locator("li[data-workspace-item='api']")).toContainText(
    /% CPU.*127\.0\.0\.1:3000/,
  )
  await risen(page)
  const heights = await rows.evaluateAll((all) =>
    all.map((row) => Math.round(row.getBoundingClientRect().height)),
  )
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1)
})

for (const widths of [
  [820, 1280, 1366],
  [820, 1440, 1680],
]) {
  test(`service names fit as the list becomes a table beside the view menu at ${widths.join(", ")}`, async ({
    page,
  }) => {
    await mockStackDetail(page, { live: false })
    await page.setViewportSize({ width: 1440, height: 900 })
    await openServices(page)
    const services = page.getByRole("region", { name: "Services" })
    for (const width of widths) {
      const tag = width === 820 ? "li" : "tr"
      await page.setViewportSize({ width, height: 900 })
      await expect(services.locator(`${tag}[data-workspace-item]`)).toHaveCount(6)
      if (tag === "tr") {
        await expect(page.getByTestId("stack-readings")).toBeInViewport({ ratio: 0.99 })
        const db = services.locator("tr[data-workspace-item='db']")
        await expect(db.getByText("/ 512 MB")).toBeVisible()
        const cpu = db.getByText(/^[0-9.]+%$/)
        const mem = db.locator("td").nth(3)
        const space = await mem.evaluate((cell) => {
          const right = cell.previousElementSibling!.getBoundingClientRect().right
          const left = cell.firstElementChild!.lastElementChild!.getBoundingClientRect().left
          return left - right
        })
        await expect(cpu).toBeVisible()
        expect(space).toBeGreaterThanOrEqual(4)
      }
      await Promise.all(
        ["api", "cache", "db", "web", "worker"].map(async (name) => {
          const button = services
            .locator(`${tag}[data-workspace-item='${name}']`)
            .getByRole("button", { name, exact: true })
          const fits = await button.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
          expect(fits, name).toBe(true)
        }),
      )
    }
  })
}

test("a stack nothing has been created for says so, and deploys", async ({ page }) => {
  const mocks = await mockStackDetail(page, {
    containers: [],
    detail: {
      ...DETAIL,
      services: DETAIL.services.map((s) => ({
        ...s,
        container: "",
        state: "missing",
        status: "",
        missing: true,
        ports: [],
      })),
      running: 0,
      containers: 0,
      deployed: false,
      state: "not-deployed",
      summary: "Not deployed · 6 services defined",
      git: undefined,
    },
  })
  await page.goto("/docker/stacks/shop")
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("Not deployed")).toBeVisible()
  const empty = page.locator("[data-slot=empty-state]")
  await expect(empty.getByText("Its 6 services are not created yet.")).toBeVisible()
  await expect(page.getByRole("region", { name: "Services" })).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Ports" })).toHaveCount(0)
  await empty.getByRole("button", { name: "Deploy" }).click()
  await expect.poll(() => mocks.runs).toEqual(["up"])
})

test("a stack with nothing running has no Resources: the services say it", async ({ page }) => {
  const exited = { state: "exited", status: "Exited (0) 2 hours ago", health: undefined }
  await mockStackDetail(page, {
    detail: {
      ...DETAIL,
      services: DETAIL.services.map((s) => ("missing" in s ? s : { ...s, ...exited })),
      running: 0,
      state: "stopped",
    },
    containers: CONTAINERS.map((c) => ({
      ...c,
      ...exited,
      startedAt: undefined,
      uptimeSeconds: 0,
      inspected: false,
    })),
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop")

  await expect(page.locator("[data-workspace-item]")).toHaveCount(6)
  await expect(page.getByRole("region", { name: "Ports" })).toBeVisible()
  await expect(page.getByTestId("stack-readings")).toHaveCount(0)
  await expect(page.getByText("Nothing running")).toHaveCount(0)
})

test("a scaled service is one service on the identity line and one source in Logs", async ({
  page,
}) => {
  // web runs a second replica, which has no port of its own.
  const second = {
    ...CONTAINERS[0],
    id: idOf({ ...SPECS[0], id: "b1f0c3d2e4b5" }),
    name: "shop-web-2",
    names: ["shop-web-2"],
    ports: [],
  }
  await mockStackDetail(page, {
    detail: {
      ...DETAIL,
      services: [...DETAIL.services, { ...DETAIL.services[0], container: second.id, ports: [] }],
    },
    containers: [...CONTAINERS, second],
  })
  const asked = sourcesAsked(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop")

  // Two rows for web, and still four of the six services running, not five.
  await expect(page.locator("[data-workspace-item='web #2']")).toBeVisible()
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("4 of 6 running")).toBeVisible()

  await page
    .getByRole("tablist", { name: "Views of shop" })
    .getByRole("tab", { name: "Logs" })
    .click()
  const source = page.getByRole("combobox", { name: "Source" })
  await source.click()
  // All services, web, api, worker, db, cache, the daemon: no "web #2",
  // which names no service compose can read the logs of.
  await expect(page.getByRole("option")).toHaveCount(7)
  await expect(page.getByRole("option", { name: /#2/ })).toHaveCount(0)
  await page.getByRole("option", { name: /^web/ }).click()
  await expect(source).toHaveText("web")
  await expect.poll(() => asked).toContain("stack:shop/web")
})

test("with no compose file to read, a scaled service is still one service on the line", async ({
  page,
}) => {
  // The server counts containers when it has no file (`total` is 3 here):
  // web's two replicas up and db down was "1 of 3 running".
  const up = { state: "running", status: "Up 2 hours", ports: [] }
  await mockStackDetail(page, {
    detail: {
      ...DETAIL,
      configFiles: [],
      configPath: "",
      managed: false,
      declared: [],
      declaredSource: "",
      total: 3,
      containers: 3,
      git: undefined,
      services: [
        { ...up, name: "web", container: "w1", image: "nginx:1.27-alpine" },
        { ...up, name: "web", container: "w2", image: "nginx:1.27-alpine" },
        {
          name: "db",
          container: "d1",
          state: "exited",
          status: "Exited (0) 1 hour ago",
          image: "postgres:16-alpine",
          ports: [],
        },
      ],
    },
    containers: [],
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(page.locator("[data-workspace-item]")).toHaveCount(3)
  await expect(identity.getByText("1 of 2 running")).toBeVisible()
  // The verdict counts services too.
  await expect(identity.getByText("1 of 2 stopped")).toBeVisible()
  await expect(identity).not.toContainText("of 3")
})

test("Resources comes back without a reload once a service starts", async ({ page }) => {
  const exited = { state: "exited", status: "Exited (0) 2 hours ago", health: undefined }
  const stopped = CONTAINERS.map((c) => ({
    ...c,
    ...exited,
    startedAt: undefined,
    uptimeSeconds: 0,
    inspected: false,
  }))
  await mockStackDetail(page, {
    detail: {
      ...DETAIL,
      services: DETAIL.services.map((s) => ("missing" in s ? s : { ...s, ...exited })),
      running: 0,
      state: "stopped",
    },
  })
  let start!: () => void
  const started = new Promise<void>((resolve) => (start = resolve))
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, async (socket) => {
    socket.send(JSON.stringify({ type: "containers", data: stopped }))
    await started
    socket.send(JSON.stringify({ type: "containers", data: CONTAINERS }))
    socket.send(JSON.stringify({ type: "stats", data: statsFrame(-2) }))
    socket.send(JSON.stringify({ type: "stats", data: statsFrame(0) }))
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop")

  await expect(page.getByRole("region", { name: "Ports" })).toBeVisible()
  await expect(page.getByTestId("stack-readings")).toHaveCount(0)
  start()
  await expect(page.getByTestId("stack-readings")).toContainText("of 4 cores")
})

test("a replica's change in Recent is named by its replica and opens it", async ({ page }) => {
  const second = {
    ...CONTAINERS[0],
    id: idOf({ ...SPECS[0], id: "b1f0c3d2e4b5" }),
    name: "shop-web-2",
    names: ["shop-web-2"],
    ports: [],
  }
  await mockStackDetail(page, {
    detail: {
      ...DETAIL,
      services: [...DETAIL.services, { ...DETAIL.services[0], container: second.id, ports: [] }],
    },
    containers: [...CONTAINERS, second],
  })
  // The second replica crashed a minute ago: its event carries the service's name.
  await page.route(
    (url) => url.pathname === "/api/v1/docker/events",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          listening: true,
          since: new Date(Date.now() - 86_400_000).toISOString(),
          buffered: 1,
          events: [
            {
              time: new Date(Date.now() - 60_000).toISOString(),
              type: "container",
              action: "die",
              name: "shop-web-2",
              id: second.id,
              image: "nginx:1.27-alpine",
              stack: "shop",
              service: "web",
              exitCode: "1",
              message: "web exited with code 1",
              level: "error",
              source: "compose",
            },
          ],
        }),
      }),
  )
  await page.setViewportSize({ width: 1440, height: 1600 })
  await page.goto("/docker/stacks/shop")

  const recent = page.getByRole("region", { name: "Recent" })
  const row = recent.getByRole("listitem").first()
  await expect(row).toContainText("web #2")
  await row.getByRole("button", { name: "web #2" }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${second.id}$`))
})

// D11 below 2xl: the routes add the Ports table's proxy and firewall lines
// under it, which pushed the Networks table and Recent down as they landed.
test("the Networks table and Recent wait for the ports' routes as well as the socket", async ({
  page,
}) => {
  await mockStackDetail(page)
  let trace!: () => void
  const traced = new Promise<void>((resolve) => (trace = resolve))
  await page.route("**/api/v1/docker/stacks/shop/routes", async (route) => {
    await traced
    await route.fallback()
  })
  await page.setViewportSize({ width: 1440, height: 1600 })
  await page.goto("/docker/stacks/shop")

  const ports = page.getByRole("region", { name: "Ports" })
  const networks = page.getByRole("region", { name: "Networks" })
  const recent = page.getByRole("region", { name: "Recent" })
  await expect(ports).toBeVisible()
  // The socket has answered: the services read their containers' frames.
  await expect(page.getByTestId("stack-readings")).toContainText("of 4 cores")
  await expect(networks).toHaveCount(0)
  await expect(recent).toHaveCount(0)
  await risen(page)
  const top = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().top)
  const before = await top(ports)

  trace()
  const around = page.getByText("Reachable around the proxy.", { exact: false })
  await expect(around).toBeVisible()
  await expect(networks).toBeVisible()
  await expect(recent).toBeVisible()
  await risen(page)
  expect(await top(ports)).toBe(before)
  const under = await around.evaluate((el) => el.getBoundingClientRect().bottom)
  expect(await top(networks)).toBeGreaterThanOrEqual(under)
})

test("a containers' socket that closes before its first frame holds nothing back", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (socket) => socket.close())
  await page.setViewportSize({ width: 1440, height: 1600 })
  await openServices(page)
  await expect(page.getByRole("region", { name: "Ports" })).toBeVisible()
  // Well inside the five seconds a socket that opens and says nothing is given.
  await expect(page.getByRole("region", { name: "Recent" })).toBeVisible({ timeout: 3_500 })
})

test("a stack whose compose file does not parse says so, and opens the file", async ({ page }) => {
  await mockStackDetail(page, {
    containers: [],
    detail: {
      ...DETAIL,
      services: [],
      running: 0,
      containers: 0,
      deployed: false,
      state: "not-deployed",
      declared: [],
      declaredError: "services.web.ports must be a list",
      git: undefined,
    },
  })
  await page.goto("/docker/stacks/shop")
  const empty = page.locator("[data-slot=empty-state]")
  await expect(page.getByText("The compose file does not parse", { exact: true })).toHaveCount(1)
  await empty.getByRole("button", { name: "Open Compose" }).click()
  await expect(page.locator("[data-slot=page-view-picker]")).toContainText("Compose")
  // Compose's own words are the page's one notice over the views.
  await expect(page.getByText("services.web.ports must be a list")).toBeVisible()
})

test("a filter that leaves nothing says so, and lets go", async ({ page }) => {
  await mockStackDetail(page)
  // The table was left narrowed to the paused services, and none is paused now.
  await page.addInitScript(() =>
    sessionStorage.setItem(
      `jd.session.state.entry.${encodeURIComponent("docker.stack.shop.state")}`,
      JSON.stringify("paused"),
    ),
  )
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")
  const services = page.getByRole("region", { name: "Services" })
  await expect(services.getByText("No services match this filter.")).toBeVisible()
  await services.getByRole("button", { name: "Show all", exact: true }).click()
  await expect(services.locator("tr[data-workspace-item]")).toHaveCount(6)
})

test("Files is the file manager held inside the stack's directory", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=files")

  // What compose reads is where Files has its places: each path once, with
  // the services that read it, Missing where it is not, and git's mark.
  const reads = page.getByRole("navigation", { name: "What compose reads" })
  const read = (name: string) => reads.locator(`[data-stack-read="${name}"]`)
  await expect(read(".")).toContainText("/srv/shop")
  await expect(read("compose.yaml")).toContainText("modified")
  await expect(read(".env")).toContainText("read by api")
  await expect(read("app")).toContainText("built into api")
  await expect(read("nginx")).toContainText("mounted into web")
  await expect(read("uploads")).toContainText("Missing")
  await expect(read("uploads")).toHaveAttribute("aria-disabled", "true")
  await read("uploads").hover()
  await expect(page.getByRole("tooltip")).toContainText("Docker creates it empty, owned by root")
  await expect(read("/srv/media")).toContainText("mounted into web")
  await expect(read("${CERTS_DIR}/live")).toHaveAttribute("aria-disabled", "true")
  // Every row is one height, whatever it says.
  const heights = await reads
    .locator("[data-stack-read]")
    .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)))
  expect(new Set(heights).size).toBe(1)

  // The directory is open with the view, in the manager itself.
  const listing = page.locator("[data-file-listing]")
  const entry = (path: string) => listing.locator(`[data-entry-path="${path}"]`)
  await expect(read(".")).toHaveAttribute("aria-current", "location")
  await expect(entry("/srv/shop/backups")).toBeVisible()
  const parent = page.getByRole("button", { name: "Go to parent folder" })
  await expect(parent).toBeDisabled()

  // A folder compose reads opens as the listing; the crumbs start at the
  // directory and the way up stops there.
  await read("nginx").click()
  await expect(entry("/srv/shop/nginx/default.conf")).toBeVisible()
  await expect(read("nginx")).toHaveAttribute("aria-current", "location")
  await page.getByRole("button", { name: "Show the details" }).click()
  const details = page.getByRole("dialog", { name: "Details" })
  await expect(details.getByRole("navigation", { name: "Location" })).toContainText(/shop.*nginx/)
  await page.keyboard.press("Escape")
  await expect(details).toBeHidden()
  await entry("/srv/shop/nginx/default.conf").locator("[data-file-name]").focus()
  await page.keyboard.press("Alt+ArrowUp")
  await expect(entry("/srv/shop/nginx")).toBeVisible()
  await page.keyboard.press("Alt+ArrowUp")
  await expect(entry("/srv/shop/nginx")).toBeVisible()
  await expect(parent).toBeDisabled()

  // A file is chosen in its folder, as Files' own address does it.
  await read(".env").click()
  await expect(entry("/srv/shop/.env")).toHaveAttribute("tabindex", "0")

  // A bind mount out of the directory is a place of its own.
  await read("/srv/media").click()
  await expect(entry("/srv/media/banner.png")).toBeVisible()
  await expect(read("/srv/media")).toHaveAttribute("aria-current", "location")
  await read(".").click()
  await expect(entry("/srv/shop/backups")).toBeVisible()

  // The view takes the window under the strip, down to the sheet's foot.
  const box = await reads.boundingBox()
  expect(box!.y + box!.height).toBeGreaterThan(900 - 48)
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(900)
})

// D11: the reads land at once under the directory and the compose file,
// rather than the .env coming in between rows already drawn.
test("what compose reads lands together, under the directory and the compose file", async ({
  page,
}) => {
  await mockStackDetail(page)
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route("**/api/v1/files/stat**", async (route) => {
    await held
    await route.fallback()
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  const configRead = page.waitForResponse("**/api/v1/docker/stacks/shop/config")
  await page.goto("/docker/stacks/shop?tab=files")

  const reads = page.getByRole("navigation", { name: "What compose reads" })
  const rows = reads.locator("[data-stack-read]")
  await expect(rows.first()).toBeVisible()
  // The compose file is read and drawn from; the disk has not answered for
  // anything yet.
  await configRead
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  await risen(page)
  await expect(rows).toHaveCount(2)
  const names = () =>
    rows.evaluateAll((all) => all.map((row) => row.getAttribute("data-stack-read")))
  expect(await names()).toEqual([".", "compose.yaml"])
  const tops = () =>
    rows.evaluateAll((all) => all.slice(0, 2).map((row) => row.getBoundingClientRect().top))
  const before = await tops()

  answer()
  await expect(reads.locator('[data-stack-read=".env"]')).toBeVisible()
  expect((await names()).slice(0, 2)).toEqual([".", "compose.yaml"])
  expect(await tops()).toEqual(before)
})

test("a path the disk never answers for holds what compose reads only so long", async ({
  page,
}) => {
  // A stat on a mount that no longer answers is held open as long as the
  // kernel holds it: the column listed the directory and the file forever.
  await mockStackDetail(page)
  await page.route("**/api/v1/files/stat**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("path") === "/srv/shop/.env") return
    await route.fallback()
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=files")

  const reads = page.getByRole("navigation", { name: "What compose reads" })
  await expect(reads.locator('[data-stack-read="compose.yaml"]')).toBeVisible()
  await expect(reads.locator('[data-stack-read="app"]')).toBeVisible({ timeout: 15_000 })
  await expect(reads.locator('[data-stack-read="nginx"]')).toBeVisible()
  // The file names the one the disk never answered for, so it is listed, and
  // not said to be missing from a disk that never said so.
  const env = reads.locator('[data-stack-read=".env"]')
  await expect(env).toBeVisible()
  await expect(env).not.toContainText(
    /Compose (cannot|refuses)|Not on this server|creates it empty/,
  )
  await expect(env).toContainText("Unknown")
  // The slow path must not keep a folder that answered from opening.
  await reads.locator('[data-stack-read="nginx"]').click()
  await expect(
    page.locator('[data-file-listing] [data-entry-path="/srv/shop/nginx/default.conf"]'),
  ).toBeVisible()
})

test("the compose file opens in the Compose view, not the plain editor", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=files")
  const reads = page.getByRole("navigation", { name: "What compose reads" })
  const compose = page.getByRole("tab", { name: /^Compose/ })
  await reads.locator('[data-stack-read="compose.yaml"]').click()
  await expect(compose).toHaveAttribute("aria-selected", "true")

  await page.goto("/docker/stacks/shop?tab=files")
  await page
    .locator('[data-file-listing] [data-entry-path="/srv/shop/compose.yaml"] [data-file-name]')
    .dblclick()
  await expect(compose).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("a stack's directory the dashboard may not open says so in the listing", async ({ page }) => {
  await mockStackDetail(page)
  await page.route("**/api/v1/files/{list,stat}**", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "outside_root", message: "outside the file roots" } }),
    }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=files")
  await expect(page.getByText("Outside the folders this dashboard may open")).toBeVisible()
  const reads = page.getByRole("navigation", { name: "What compose reads" })
  await expect(reads.locator('[data-stack-read="nginx"]')).toHaveAttribute("aria-disabled", "true")
  // The compose file still goes to its own view.
  await expect(reads.locator('[data-stack-read="compose.yaml"]')).not.toHaveAttribute(
    "aria-disabled",
    "true",
  )
})

test("on a phone, what compose reads and the folder are panes", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const opened = page.waitForResponse("**/api/v1/files/list?**")
  await page.goto("/docker/stacks/shop?tab=files")
  await opened
  const bar = page.getByRole("navigation", { name: "Files" })
  const listing = page.locator("[data-file-listing]")
  await expect(listing.locator('[data-entry-path="/srv/shop/backups"]')).toBeVisible()
  const reads = page.getByRole("navigation", { name: "What compose reads" })
  await expect(reads).toBeHidden()

  await bar.getByRole("button", { name: "Reads" }).click()
  await expect(reads).toBeVisible()
  await expect(listing).toBeHidden()
  await reads.locator('[data-stack-read="nginx"]').click()
  await expect(listing.locator('[data-entry-path="/srv/shop/nginx/default.conf"]')).toBeVisible()
  await expect(reads).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

/** The sources the page asked the server to describe and to stream, in order. */
function sourcesAsked(page: Page) {
  const asked: string[] = []
  const note = (raw: string) => {
    const url = new URL(raw)
    if (/\/api\/v1\/logs\/(source|stream)$/.test(url.pathname)) {
      asked.push(url.searchParams.get("source") ?? "")
    }
  }
  page.on("request", (request) => note(request.url()))
  page.on("websocket", (socket) => note(socket.url()))
  return asked
}

/** The searches the page made, by their parameters. */
function searches(page: Page) {
  const asked: URLSearchParams[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith("/api/v1/logs/search")) asked.push(url.searchParams)
  })
  return asked
}

/** Where a row stands and how tall it is, once it has stopped moving. */
async function atRest(row: Locator) {
  let last = ""
  await expect
    .poll(async () => {
      const box = await row.boundingBox()
      const now = JSON.stringify(box && [box.y, box.height])
      const still = now === last
      last = now
      return still
    })
    .toBe(true)
  const box = (await row.boundingBox())!
  return { y: box.y, height: box.height }
}

test("Logs is a workbench of Output and Events, with a source for each service", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const asked = sourcesAsked(page)
  await page.goto("/docker/stacks/shop?tab=logs")

  // No grid of service cards over the lines: the strip, then the lines.
  await expect(page.getByRole("navigation", { name: "Services in this log" })).toHaveCount(0)
  const strip = page.getByRole("tablist", { name: "Log view" })
  await expect(strip.getByRole("tab", { name: "Output" })).toHaveAttribute("data-state", "active")
  await expect(strip.getByRole("tab", { name: "Events" })).toBeVisible()
  await expect(page.getByLabel("Log lines")).toContainText("checkpoint complete")
  await expect(page.getByText(/^Errors$/)).toHaveCount(0)

  // The source picker: the stack, each service with a container (never
  // the one compose never created), then the daemon. A service's errors in
  // the last hour are beside its name in the list, not in the trigger.
  const source = page.getByRole("combobox", { name: "Source" })
  await expect(source).toHaveText("All services")
  await source.click()
  const options = page.getByRole("option")
  await expect(options.first()).toHaveText("All services")
  await expect(options.last()).toHaveText("Docker daemon")
  await expect(options).toHaveCount(7)
  await expect(page.getByRole("option", { name: /^search/ })).toHaveCount(0)
  await expect(page.getByRole("option", { name: /^worker/ })).toHaveAccessibleName(
    /^worker ?, 46 errors$/,
  )
  await expect(page.getByRole("option", { name: /^web/ })).toHaveAccessibleName("web")

  await page.getByRole("option", { name: /^worker/ }).click()
  await expect(source).toHaveText("worker")
  await expect.poll(() => asked).toContain("stack:shop/worker")
  const lines = page.getByLabel("Log lines")
  await expect(lines).toContainText("could not reach the queue")
  await expect(lines).not.toContainText("checkpoint complete")
})

test("Events names each row by its service, rows keep their height, and an exit opens its minute", async ({
  page,
}) => {
  // The newest exit stayed down. Open the last completed restart on its own
  // day, even when the worker loaded the fixture before midnight.
  const [, restarted] = EVENTS.filter((e) => e.service === "worker" && e.action === "die")
  const exit = Date.parse(restarted.time)
  await page.clock.setFixedTime(exit)
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const asked = searches(page)
  await page.goto("/docker/stacks/shop?tab=logs")
  const strip = page.getByRole("tablist", { name: "Log view" })
  await strip.getByRole("tab", { name: "Events" }).click()

  const events = page.getByRole("region", { name: "Stack events" })
  const loop = events.getByRole("listitem").filter({ hasText: /^Restarted ×/ })
  await expect(loop).toContainText("worker")
  // An exit somebody asked for is not a crash: api's clean stop is no red tag.
  await expect(events.getByRole("listitem").filter({ hasText: "api exited" })).not.toContainText(
    /exit \d/,
  )
  const before = await atRest(loop)
  await loop.getByRole("button", { name: "Last lines" }).click()
  const lastLines = page.getByRole("dialog", { name: /^Last lines/ })
  await expect(lastLines).toBeVisible()
  expect(await atRest(loop)).toEqual(before)
  await page.keyboard.press("Escape")
  await expect(lastLines).toHaveCount(0)

  // With All services open, the minute around the exit is the whole stack's.
  await loop.getByRole("button", { name: "Output around this" }).click()
  await expect(strip.getByRole("tab", { name: "Output" })).toHaveAttribute("data-state", "active")
  await expect(
    page.getByRole("navigation", { name: "Log mode" }).getByRole("button", { name: "History" }),
  ).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByText(/^Around \d/)).toBeVisible()
  const source = page.getByRole("combobox", { name: "Source" })
  await expect(source).toHaveText("All services")
  const lastHistory = () => {
    const last = asked.filter((one) => one.get("limit") === "3000").at(-1)
    return (
      last && [last.get("source"), Date.parse(last.get("since")!), Date.parse(last.get("until")!)]
    )
  }
  await expect.poll(lastHistory).toEqual(["stack:shop", exit - 60_000, exit + 60_000])

  // With another service open, it is the service that exited.
  await source.click()
  await page.getByRole("option", { name: /^api/ }).click()
  await expect(source).toHaveText("api")
  await strip.getByRole("tab", { name: "Events" }).click()
  await loop.getByRole("button", { name: "Output around this" }).click()
  await expect(source).toHaveText("worker")
  await expect.poll(lastHistory).toEqual(["stack:shop/worker", exit - 60_000, exit + 60_000])
})

// Rows in a list never grow: a loop's verbs wrapped Output to a line of its
// own at 390px, and a row with verbs stood taller than one without at 1440.
for (const width of [390, 1440]) {
  test(`every Events row is one height at ${width}px`, async ({ page }) => {
    await mockStackDetail(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker/stacks/shop?tab=logs")
    if (width < 640) {
      await page
        .getByRole("navigation", { name: "Log view" })
        .getByRole("button", { name: /^Events/ })
        .click()
    } else {
      await page
        .getByRole("tablist", { name: "Log view" })
        .getByRole("tab", { name: "Events" })
        .click()
    }
    const events = page.getByRole("region", { name: "Stack events" })
    const rows = events.getByRole("listitem")
    await expect(rows.filter({ hasText: /^Restarted ×/ })).toBeVisible()
    await expect(rows.filter({ hasText: "web exited with code 143" })).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await risen(page)
    const heights = await rows.evaluateAll((all) =>
      all.map((row) => Math.round(row.getBoundingClientRect().height)),
    )
    expect(heights.length).toBeGreaterThan(4)
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1)
    // Every verb is still there, by its name, with nothing scrolling sideways.
    const loop = rows.filter({ hasText: /^Restarted ×/ })
    await expect(loop.getByRole("button", { name: /^Show the \d+ events$/ })).toBeVisible()
    await expect(loop.getByRole("button", { name: "Last lines" })).toBeVisible()
    await expect(loop.getByRole("button", { name: "Output around this" })).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
}

test("Logs takes the window under the views", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=logs")
  const workbench = page.locator("[data-slot=logs-workbench]")
  await expect(page.getByLabel("Log lines")).toBeVisible()
  // The view runs to the foot of the box the page gives it, across its
  // width, and owns its scrolling: the page itself does not scroll.
  const panel = (await page.getByRole("tabpanel", { name: "Logs" }).boundingBox())!
  const box = (await workbench.boundingBox())!
  expect(Math.round(box.x)).toBe(Math.round(panel.x))
  expect(Math.round(box.width)).toBe(Math.round(panel.width))
  expect(Math.round(box.y + box.height)).toBe(Math.round(panel.y + panel.height))
  // The workbench is one group: it stands clear of the sheet's foot.
  const sheet = (await page.locator("[data-slot=page]").boundingBox())!
  expect(box.width).toBe(sheet.width - 2 * 32 - 176 - 24)
  expect(Math.round(box.y + box.height)).toBe(Math.round(sheet.y + sheet.height - TOOL_FOOT))
  expect(
    await page.evaluate(() => {
      const root = document.scrollingElement!
      return root.scrollHeight <= root.clientHeight
    }),
  ).toBe(true)
})

test("on a phone the stack's logs are one pane under a bar of the views", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/stacks/shop?tab=logs")

  const bar = page.getByRole("navigation", { name: "Log view" })
  await expect(bar).toBeVisible()
  await expect(page.getByRole("tablist", { name: "Log view" })).toHaveCount(0)
  await expect(bar.getByRole("button", { name: /^Output/ })).toHaveAttribute("aria-current", "page")
  await expect(page.getByRole("combobox", { name: "Source" })).toBeVisible()
  // Nothing scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await bar.getByRole("button", { name: /^Events/ }).click()
  await expect(page.getByRole("region", { name: "Stack events" })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("Compose resumes at its last line, survives reload and reopens a failed transcript without a second start", async ({
  page,
}) => {
  const mocks = await mockStackDetail(page)
  const offsets: (string | null)[] = []
  let disconnect!: () => Promise<void>
  let finish!: () => void
  await page.routeWebSocket(/\/jobs\/compose-1\/stream/, (socket) => {
    offsets.push(new URL(socket.url()).searchParams.get("after"))
    disconnect = () => socket.close()
    const first = {
      seq: 1,
      stream: "stdout",
      text: "Restarting api container",
      at: new Date().toISOString(),
    }
    const second = { ...first, seq: 2, text: "Waiting for the container" }
    mocks.lines = offsets.length === 1 ? [first] : [first, second]
    // Even a repeated line at the resume boundary must appear just once.
    socket.send(JSON.stringify({ type: "output", data: mocks.lines }))
    finish = () => {
      mocks.job = {
        ...mocks.job!,
        status: "failed",
        lines: 2,
        exitCode: 7,
        error: "Compose exited with status 7",
        endedAt: new Date().toISOString(),
      }
      socket.send(JSON.stringify({ type: "job", data: mocks.job }))
    }
  })
  await page.setViewportSize({ width: 1680, height: 900 })
  await page.goto("/docker/stacks/shop")
  const api = page.locator("tr[data-workspace-item='api']")
  await api.hover()
  await api.getByRole("button", { name: "Restart", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "Restart", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  const first = page.getByText("Restarting api container", { exact: true })
  await expect(first).toBeVisible()
  await expect(page.getByText("Keeps running if you leave")).toBeVisible()
  await disconnect()
  await expect(page.getByText("Waiting for the container", { exact: true })).toBeVisible()
  await expect(first).toHaveCount(1)
  expect(offsets).toEqual([null, "1"])
  await page.reload()
  await expect(first).toBeVisible()
  expect(offsets).toEqual([null, "1", null])
  finish()
  await expect(page.getByText("Compose exited with status 7")).toBeVisible()
  await page.getByRole("button", { name: "Dismiss", exact: true }).click()
  await expect(first).toHaveCount(0)
  await page.getByRole("button", { name: "restart api", exact: true }).click()
  await expect(first).toBeVisible()
  await expect(page.getByText("Compose exited with status 7")).toBeVisible()
  expect(mocks.runs).toEqual(["restart:api"])
  expect(offsets).toHaveLength(3)
})

test("an already running Compose job can be stopped and read back when the socket is unavailable", async ({
  page,
}) => {
  const mocks = await mockStackDetail(page)
  const job = {
    id: "compose-9",
    target: "shop",
    kind: "docker.compose.shop.up",
    title: "Compose · shop · up",
    status: "running" as const,
    capability: "system.admin" as const,
    exitCode: 0,
    lines: 0,
    startedAt: new Date().toISOString(),
  }
  mocks.job = job
  await page.routeWebSocket(/\/jobs\/compose-9\/stream/, () => {})
  let stops = 0
  await page.route("**/api/v1/jobs/compose-9/cancel", (route) => {
    expect(route.request().method()).toBe("POST")
    stops++
    mocks.lines = [
      {
        seq: 1,
        stream: "status",
        text: "Cancelled from the dashboard.",
        at: new Date().toISOString(),
      },
    ]
    mocks.job = {
      ...job,
      status: "cancelled",
      exitCode: -1,
      lines: 1,
      endedAt: new Date().toISOString(),
    }
    return route.fulfill({ status: 204 })
  })
  await page.goto("/docker/stacks/shop")
  const console = page.getByRole("log", { name: job.title })
  await expect(console).toBeVisible()
  await page
    .getByRole("button", { name: "Stop", exact: true })
    .filter({ visible: true })
    .first()
    .click()
  await expect(console).toContainText("Cancelled from the dashboard.", { timeout: 15000 })
  expect(stops).toBe(1)
  expect(mocks.runs).toEqual([])
})

test("Down sends the typed stack name in the POST header and leaves only after success", async ({
  page,
}) => {
  const mocks = await mockStackDetail(page)
  let finish!: () => void
  await page.routeWebSocket(/\/jobs\/compose-1\/stream/, (ws) => {
    ws.send(
      JSON.stringify({
        type: "output",
        data: [{ seq: 1, stream: "stdout", text: "Stopping shop", at: new Date().toISOString() }],
      }),
    )
    finish = () =>
      ws.send(
        JSON.stringify({
          type: "job",
          data: { ...mocks.job, status: "succeeded", lines: 1, endedAt: new Date().toISOString() },
        }),
      )
  })
  await page.setViewportSize({ width: 1680, height: 900 })
  await page.goto("/docker/stacks/shop")
  await page.getByRole("button", { name: "More actions for shop", exact: true }).click()
  await page.getByRole("menuitem", { name: "Stop & remove stack" }).click()
  const dialog = page.getByRole("dialog")
  const submit = dialog.getByRole("button", { name: "Stop", exact: true })
  await expect(submit).toBeDisabled()
  await dialog.getByRole("textbox").fill("shop")
  const req = page.waitForRequest(/\/docker\/stacks\/shop\/down\?/)
  await submit.click()
  const sent = await req
  expect(sent.method()).toBe("POST")
  expect(sent.headers()["x-confirm"]).toBe("shop")
  expect(new URL(sent.url()).searchParams.has("confirm")).toBe(false)
  await expect(page.getByText("Stopping shop", { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/shop$/)
  finish()
  await expect(page).toHaveURL(/\/docker\/stacks$/)
  expect(mocks.runs).toEqual(["down"])
})

test("a read-only account reads the stack and is offered no compose verb", async ({ page }) => {
  await mockStackDetail(page)
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...user,
        capabilities: ["read"],
        user: { ...user.user, role: "readonly" },
      }),
    }),
  )
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")

  await expect(page.locator("tr[data-workspace-item]")).toHaveCount(6)
  await expect(page.getByRole("button", { name: "Deploy", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Restart", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Create", exact: true })).toHaveCount(0)
  // Why, on the line rather than as a paragraph over the page.
  await expect(
    page.locator("[data-slot=host-identity]").getByTitle(/Only an administrator/),
  ).toHaveText("Read-only")
})

test("an address kept from before names the stack's folder, and moves to the stack's name", async ({
  page,
}) => {
  await mockStackDetail(page)
  // The server finds the stack by its folder (Shop.Old, which compose names
  // shop) for the page alone, and sends the stack as it is named.
  await page.route("**/api/v1/docker/stacks/Shop.Old", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(DETAIL) }),
  )
  await page.goto("/docker/stacks/Shop.Old?tab=compose")

  await expect(page).toHaveURL(/\/docker\/stacks\/shop\?tab=compose$/)
  await expect(
    page.locator("[data-slot='host-identity']").getByText("shop", { exact: true }),
  ).toBeVisible()
  await expect(page.locator("[data-slot=stack-compose]")).toBeVisible()
})

test("the dashboard's own stack is read, never run, as the Stacks list holds it", async ({
  page,
}) => {
  const containers = CONTAINERS.map((c) => ({
    ...c,
    labels: { ...c.labels, "io.just-dashboard.role": "dashboard" },
  }))
  await mockStackDetail(page, { containers })
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByTitle(/dashboard's own stack/)).toHaveText("Read-only")
  await expect(page.locator("tr[data-workspace-item]")).toHaveCount(6)
  for (const verb of ["Deploy", "Restart", "Stop", "Create", "Recreate"]) {
    await expect(page.getByRole("button", { name: verb, exact: true })).toHaveCount(0)
  }
  // The one way in it keeps is its directory's shell, and there is no menu
  // of the rest.
  await expect(identity.getByRole("button", { name: "Open a shell here" })).toBeVisible()
  await expect(identity.getByRole("button", { name: "More actions for shop" })).toHaveCount(0)

  // Its compose file is read, never saved or restored, by a link straight to it too.
  await page.goto("/docker/stacks/shop?tab=compose")
  const compose = page.locator("[data-slot=stack-compose]")
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await page.locator(".monaco-editor .view-lines").click()
  await page.keyboard.type("# edited")
  await expect(compose.getByText("Unsaved changes")).toHaveCount(0)
  await expect(compose.getByRole("button", { name: "Save", exact: true })).toHaveCount(0)
  await expect(page.getByRole("tab", { name: /^Compose/ })).not.toContainText("Unsaved")
  await page.goto("/docker/stacks/shop?tab=history")
  await page
    .getByRole("list", { name: "Deployments" })
    .getByRole("button", { name: /Recreated/ })
    .click()
  await expect(page.getByText("api is no longer on this server")).toBeVisible()
  await expect(page.getByRole("button", { name: "Restore", exact: true })).toHaveCount(0)
})

test("the dashboard run under another name is read-only from its first read", async ({ page }) => {
  // No label yet, the socket holding its first frame: the backend service's
  // image says whose stack it is.
  await mockStackDetail(page, {
    detail: {
      ...DETAIL,
      services: [
        ...DETAIL.services,
        {
          name: "backend",
          container: "b1",
          state: "running",
          status: "Up 2 hours",
          image: "ghcr.io/justdashboard/just-dashboard-backend:0.9.22",
          ports: [],
        },
      ],
    },
  })
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, () => {})
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByTitle(/dashboard's own stack/)).toHaveText("Read-only")
  await expect(page.locator("tr[data-workspace-item]")).toHaveCount(7)
  for (const verb of ["Deploy", "Restart", "Stop", "Create", "Recreate"]) {
    await expect(page.getByRole("button", { name: verb, exact: true })).toHaveCount(0)
  }
})

test("a stack the server says is the dashboard's own is read-only, though nothing listed says so", async ({
  page,
}) => {
  // Known to the server by the data directory it mounts: no role label, no
  // dashboard image. Its routes refuse the verbs, so the page offers none.
  await mockStackDetail(page, { detail: { ...DETAIL, own: true } })
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByTitle(/dashboard's own stack/)).toHaveText("Read-only")
  await expect(page.locator("tr[data-workspace-item]")).toHaveCount(6)
  for (const verb of ["Deploy", "Restart", "Stop", "Create", "Recreate"]) {
    await expect(page.getByRole("button", { name: verb, exact: true })).toHaveCount(0)
  }
})

test("a refused Compose start shows the server reason and never opens a console", async ({
  page,
}) => {
  await mockStackDetail(page)
  const refusal =
    "shop is the dashboard's own stack: its updater moves it, and Restart the dashboard on its Configuration page restarts it"
  await page.route(/\/api\/v1\/docker\/stacks\/shop\/(restart|up)\?/, (route) =>
    route.fulfill({ status: 409, json: { error: { code: "compose_refused", message: refusal } } }),
  )
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")
  const api = page.locator("tr[data-workspace-item='api']")
  await api.hover()
  await api.getByRole("button", { name: "Restart", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Restart", exact: true }).click()
  await expect(page.getByText("Keeps running if you leave")).toHaveCount(0)
  await expect(page.getByText(/connection lost/)).toHaveCount(0)
  // Its toast says the same, not that compose exited with a status it never had.
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Restart api failed" })
  await expect(toast).toContainText("the dashboard's own stack")
  await expect(toast).not.toContainText("status -1")
  // In the error's own words, not as `String(err)` says an Error.
  await expect(toast).not.toContainText("Error:")
})

test("a verb run without a confirmation says what failed and why, in the error's words", async ({
  page,
}) => {
  // Deploy and a service's Create ask nothing first, so their own toast is
  // the only place a failure is said: what failed, and why under it.
  await mockStackDetail(page)
  const reason = "pull access denied for registry.example.com/shop/search"
  await page.route(/\/api\/v1\/docker\/stacks\/shop\/(restart|up)\?/, (route) =>
    route.fulfill({ status: 409, json: { error: { code: "compose_refused", message: reason } } }),
  )
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")
  await page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: "Deploy", exact: true })
    .click()
  const deploy = page.locator("[data-sonner-toast]").filter({ hasText: "Deploy failed" })
  await expect(deploy).toContainText("Pull access denied for registry.example.com/shop/search")
  await expect(deploy).not.toContainText("Error:")
  await page
    .locator("tr[data-workspace-item='search']")
    .getByRole("button", { name: "Create", exact: true })
    .click()
  const create = page.locator("[data-sonner-toast]").filter({ hasText: "Create search failed" })
  await expect(create).toContainText("Pull access denied")
  await expect(create).not.toContainText("Error:")
})

/** The shop with a migration that ran and exited 0 unasked, settled by the
 * server from the whole event log: four states on the services' chips. */
function withFinishedJob() {
  const migrate = {
    ...CONTAINERS[0],
    id: "a6f0e5c9d3e7".padEnd(64, "0"),
    name: "shop-migrate-1",
    names: ["shop-migrate-1"],
    image: "busybox:1.36",
    state: "exited",
    status: "Exited (0) 2 hours ago",
    health: undefined,
    startedAt: undefined,
    uptimeSeconds: 0,
    ports: [],
    exposure: [],
    labels: { ...CONTAINERS[0].labels, "com.docker.compose.service": "migrate" },
    composeService: "migrate",
    inspected: false,
  }
  return {
    containers: [...CONTAINERS, migrate],
    detail: {
      ...DETAIL,
      declared: [...DETAIL.declared, "migrate"],
      total: 7,
      services: [
        ...DETAIL.services,
        {
          name: "migrate",
          container: migrate.id,
          state: "exited",
          status: "Exited (0) 2 hours ago",
          image: "busybox:1.36",
          ports: [],
          finished: true,
        },
      ],
    },
  }
}

test("a finished job is counted under a Finished chip, as its row says it", async ({ page }) => {
  // Its row says Finished, and so does its chip.
  await mockStackDetail(page, withFinishedJob())
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")

  const chips = page.getByRole("group", { name: "State" })
  await expect(chips.getByRole("button", { name: /^Finished/ })).toContainText("1")
  await expect(chips.getByRole("button", { name: /^Stopped/ })).toHaveCount(0)
  await chips.getByRole("button", { name: /^Finished/ }).click()
  await expect(page.locator("tr[data-workspace-item]")).toHaveCount(1)
  await expect(page.locator("tr[data-workspace-item='migrate']")).toContainText("Finished")
})

test("on a tablet the services' count stays on the title's line when the chips run long", async ({
  page,
}) => {
  // At tablet widths the global sidebar is in a drawer and the page uses a picker.
  await mockStackDetail(page, withFinishedJob())
  await page.setViewportSize({ width: 820, height: 1180 })
  await page.goto("/docker/stacks/shop")
  await expect(page.locator("[data-slot=sidebar-container]")).toBeHidden()
  await expect(page.locator("[data-slot=page-view-picker]")).toBeVisible()

  const head = page.getByRole("region", { name: "Services" }).locator("[data-slot=panel-header]")
  await expect(head.getByRole("group", { name: "State" }).getByRole("button")).toHaveCount(4)
  await risen(page)
  const title = (await head.getByRole("heading", { name: "Services" }).boundingBox())!
  const count = (await head.locator("[data-slot=panel-count]").boundingBox())!
  expect(count.y).toBeLessThan(title.y + title.height)
  expect(count.y + count.height).toBeGreaterThan(title.y)
})

test("a folder whose file names the project otherwise says so on the line", async ({ page }) => {
  await mockStackDetail(page, { detail: { ...DETAIL, namedInFile: "shop-staging" } })
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop")

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("/srv/shop", { exact: true })).toBeVisible()
  await expect(
    identity.getByText("named shop-staging in its file", { exact: true }),
  ).toHaveAttribute(
    "title",
    /runs as shop: docker compose up there without -p shop starts a second copy/,
  )
})

test("a deployment's stack is named by its project on its line, as the Stacks list names it", async ({
  page,
}) => {
  const labels = {
    "io.just-dashboard.managed": "true",
    "io.just-dashboard.environment-id": "111",
    "io.just-dashboard.release-number": "12",
  }
  const containers = CONTAINERS.map((c) => ({
    ...c,
    composeStack: "jd-e111",
    labels: { ...c.labels, ...labels, "com.docker.compose.project": "jd-e111" },
  }))
  await mockStackDetail(page, { containers })
  const detail = { ...DETAIL, name: "jd-e111", git: undefined }
  await page.route(
    (url) => url.pathname === "/api/v1/docker/stacks/jd-e111",
    (route) => route.fulfill({ json: detail }),
  )
  await page.route(
    (url) => url.pathname === "/api/v1/deploy/" && url.searchParams.get("view") === "fleet",
    (route) =>
      route.fulfill({
        json: {
          deployments: showcaseFleet,
          activeWork: [],
          slots: { heavyUsed: 0, heavyCapacity: 1, lightUsed: 0, lightCapacity: 4 },
        },
      }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/jd-e111")

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("shop-stack", { exact: true })).toBeVisible()
  const deployment = identity.getByRole("link", { name: "Deployment", exact: true })
  await expect(deployment).toHaveAttribute("href", "/deploy/11")
  await expect(identity.getByTitle("The compose project jd-e111")).toHaveText("jd-e111")
  // Its compose verbs stay, as on the list.
  await expect(identity.getByRole("button", { name: "More actions for shop-stack" })).toBeVisible()
})

test("without the fleet, a deployment's stack keeps its compose name on its line", async ({
  page,
}) => {
  const containers = CONTAINERS.map((c) => ({
    ...c,
    composeStack: "jd-e111",
    labels: {
      ...c.labels,
      "io.just-dashboard.managed": "true",
      "io.just-dashboard.environment-id": "111",
    },
  }))
  await mockStackDetail(page, { containers })
  await page.route(
    (url) => url.pathname === "/api/v1/docker/stacks/jd-e111",
    (route) => route.fulfill({ json: { ...DETAIL, name: "jd-e111" } }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/jd-e111")
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("jd-e111", { exact: true })).toBeVisible()
  await expect(identity.getByRole("link", { name: "Deployment", exact: true })).toHaveCount(0)
})

test("an evicted Compose job cannot hold a stack after its socket disconnects", async ({
  page,
}) => {
  const mocks = await mockStackDetail(page)
  const job = {
    id: "old-compose",
    target: "shop",
    kind: "docker.compose.shop.up",
    title: "Compose · shop · up",
    status: "running" as const,
    capability: "system.admin" as const,
    exitCode: 0,
    lines: 0,
    startedAt: new Date().toISOString(),
  }
  mocks.job = job
  await page.routeWebSocket(/\/jobs\/(old-compose|new-compose)\/stream/, () => {})
  await page.route("**/api/v1/jobs/old-compose", (route) =>
    route.fulfill({ status: 404, json: { error: { code: "not_found", message: "No such job" } } }),
  )
  await page.goto("/docker/stacks/shop")
  await expect(page.getByRole("log", { name: job.title })).toBeVisible()
  mocks.job = {
    ...job,
    id: "new-compose",
    kind: "docker.compose.shop.restart",
    title: "Compose · shop · restart",
  }
  await expect(page.getByRole("log", { name: mocks.job.title })).toBeVisible({ timeout: 20000 })
  expect(mocks.runs).toEqual([])
})
