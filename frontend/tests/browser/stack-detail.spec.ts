import { expect, test } from "@playwright/test"
import { recordProgress } from "./progress-recording"
import { risen } from "./risen"
import { expectRowIsOneStop } from "./row-name-stop"
import { CONTAINERS, DETAIL, statsFrame, user } from "./stack-detail-fixture"
import { mockStackDetail } from "./stack-rail-fixture"

/**
 * A stack's own page (`/docker/stacks/<name>`), over `shop`: six services,
 * one in a restart loop, one a step from its memory limit and one compose
 * never created, in a checkout with uncommitted changes.
 *
 * The Overview's tests read the services, the readings, the ways in and
 * Recent; the views after it have their own. The services are a table from
 * 1280px, and the tests that read it ask for a window wider than that.
 */

test("opens on the stack's identity line and says what is failing", async ({ page }) => {
  await mockStackDetail(page)
  await page.goto("/docker/stacks/shop")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("shop", { exact: true })).toBeVisible()
  await expect(identity.getByText("compose.yaml")).toBeVisible()
  await expect(identity.getByText("/srv/shop")).toBeVisible()
  await expect(identity.getByText("2 uncommitted")).toBeVisible()
  await expect(identity.getByText("1 behind")).toBeVisible()
  await expect(identity.getByText("4 of 6 services running")).toBeVisible()
  await expect(identity.getByText("3 ports published")).toBeVisible()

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
  await expect(memory.getByText(/^db the heaviest, 9\d% of its 512 MB limit$/)).toHaveClass(
    /text-warning/,
  )
  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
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

test("Recent says what happened to each service, and a pressed restart is not a crash", async ({
  page,
}) => {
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
  await page.getByRole("button", { name: "1 service failing" }).click()
  await expect(table.locator("tr[data-workspace-item]")).toHaveCount(1)
  await expect(table).toBeInViewport()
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

test("a service's row is one Tab stop, its name, and Tab goes straight on to its next control", async ({
  page,
}) => {
  // RowLink dropped the ROW_NAME the table never gave it either, so the row
  // stayed a stop of its own beside the name: two presses of Tab a service.
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1900, height: 1000 })
  await page.goto("/docker/stacks/shop")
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
  await mockStackDetail(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/stacks/shop")

  const db = page.locator("li[data-workspace-item='db']")
  await expect(db.getByText("postgres:16-alpine")).toBeVisible()
  await expect(db.getByText(/^\d+\.\d% CPU$/)).toBeVisible()
  await expect(db.getByText(/^4\d\d\.\d MB$/)).toBeVisible()
  await expect(db.getByText(/^up 3d 4h · healthy$/)).toBeVisible()
  await expect(page.locator("li[data-workspace-item='web']").getByText("443")).toBeVisible()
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

test("beside the stacks rail the services are drawn down, every name whole", async ({ page }) => {
  await mockStackDetail(page)
  // A 1440 window leaves the page about 800 beside the rail: too narrow for the
  // table's fixed columns and a name, so the table answers to its column.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop")

  await expect(page.getByRole("navigation", { name: "Stacks" })).toBeVisible()
  await expect(page.locator("li[data-workspace-item]")).toHaveCount(6)
  await expect(page.locator("tr[data-workspace-item]")).toHaveCount(0)
  for (const name of ["api", "cache", "db", "web", "worker"]) {
    const button = page
      .locator(`li[data-workspace-item='${name}']`)
      .getByRole("button", { name, exact: true })
    const fits = await button.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
    expect(fits, name).toBe(true)
  }
})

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
  await expect(empty.getByText("The compose file does not parse.")).toBeVisible()
  await empty.getByRole("button", { name: "Open" }).click()
  await expect(page.getByRole("tab", { name: "Compose file" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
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
  await expect(services.getByText("None is in that state.")).toBeVisible()
  await services.getByRole("button", { name: "Show services in every state" }).click()
  await expect(services.locator("tr[data-workspace-item]")).toHaveCount(6)
})

test("Deploy preview says what Deploy will do to each service, and deploys", async ({ page }) => {
  const mocks = await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop?tab=preview")

  await expect(
    page.getByRole("heading", { name: "Deploy will recreate 2 services and create 1" }),
  ).toBeVisible()
  await expect(page.getByText("No volume is removed")).toBeVisible()
  // Most consequential first, each with what it is doing now.
  const rows = page.locator("tr[data-change]")
  expect(await rows.evaluateAll((r) => r.map((row) => row.getAttribute("data-change")))).toEqual([
    "recreate",
    "recreate",
    "create",
    "unchanged",
    "unchanged",
    "unchanged",
  ])
  const worker = rows.filter({ hasText: "worker" })
  await expect(worker.getByText("3.11-slim")).toBeVisible()
  await expect(worker.getByText("3.12-slim")).toBeVisible()
  await expect(rows.filter({ hasText: "api" }).getByText("down while it is replaced")).toBeVisible()
  // The file's changes are headed by the service they change.
  const changes = page.getByRole("region", { name: "Compose file changes" })
  await expect(changes.getByRole("region", { name: "api" })).toContainText("mem_limit: 1g")
  await expect(changes.getByRole("region", { name: "worker" })).toContainText("QUEUE_CONCURRENCY")
  await expect(page.getByText("shop_pgdata")).toBeVisible()

  await page.getByRole("button", { name: "Deploy", exact: true }).last().click()
  await expect.poll(() => mocks.runs).toEqual(["up"])
})

test("the compose file has an outline of its services and keeps an edit across views", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop?tab=compose")

  const outline = page.getByRole("navigation", { name: "Outline" })
  for (const service of ["web", "api", "worker", "db", "cache", "search"]) {
    await expect(outline.getByRole("button", { name: new RegExp(`^${service}`) })).toBeVisible()
  }
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()

  // Jumping to a service puts the cursor on its line and says where it is.
  await outline.getByRole("button", { name: /^db/ }).click()
  await expect(page.getByText(/^Ln \d+, Col 1/)).toBeVisible()
  await expect(page.locator("[data-slot='pane-footer']").getByText("services · db")).toBeVisible()

  // An edit is reviewable as a diff and survives a look at another view.
  await page.evaluate(() => {
    type Editor = { getValue(): string; setValue(v: string): void }
    const editor = (
      window as unknown as { monaco: { editor: { getEditors(): Editor[] } } }
    ).monaco.editor.getEditors()[0]
    editor.setValue(editor.getValue().replace("\n  db:\n", "\n  db:  # pinned\n"))
  })
  await expect(page.getByText("Unsaved changes")).toBeVisible()
  await page.getByRole("button", { name: /Review changes/ }).click()
  await expect(page.getByRole("region", { name: "db" })).toContainText("# pinned")
  await page.getByRole("tab", { name: /^Deploy preview/ }).click()
  await page.getByRole("tab", { name: /^Compose file/ }).click()
  await expect(page.getByText("Unsaved changes")).toBeVisible()
})

test("History lays the deployments on time and reads one against the file now", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop?tab=history")

  await expect(page.getByText("6 deployments")).toBeVisible()
  await expect(page.getByText(/of 3 compose files/)).toBeVisible()
  const rail = page.getByRole("list", { name: "Deployments" })
  await expect(rail.getByRole("button")).toHaveCount(6)
  await expect(page.getByRole("heading", { name: /^Restarted/ })).toBeVisible()
  // The newest record ran the worker on 3.11; the file on disk has moved on.
  const since = page.getByRole("region", { name: "Since then" })
  await expect(since).toContainText("python:3.12-slim")
  await expect(page.getByText(/can be brought back exactly/)).toBeVisible()

  // An older one lost an image; its file goes into the editor, unsaved.
  await rail.getByRole("button", { name: /Recreated/ }).click()
  await expect(page.getByText(/api is no longer on this server/)).toBeVisible()
  await page.getByRole("button", { name: "Edit from this version" }).click()
  await expect(page.getByRole("tab", { name: /^Compose file/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page.getByText(/^This is the file from the deployment/)).toBeVisible()
  await expect(page.getByText("Unsaved changes")).toBeVisible()
})

test("Files says what compose reads from the stack's directory", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop?tab=files")

  const reads = page.getByRole("region", { name: "What compose reads here" })
  const row = (path: string) => reads.locator(`[data-path='${path}']`)
  await expect(row("compose.yaml")).toContainText("every service is defined here")
  await expect(row("compose.yaml")).toContainText("modified")
  await expect(row("app")).toContainText("built from it")
  await expect(row("nginx")).toContainText("/etc/nginx/conf.d")
  await expect(row(".env")).toContainText("reads its variables")
  await expect(row("uploads")).toContainText("Missing: Docker creates it empty")
  // The same words follow the names into the browser below.
  await expect(page.getByRole("row", { name: /backups/ })).toContainText("untracked")
})

test("Logs lists the services that write into it and narrows to one", async ({ page }) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1680, height: 1000 })
  await page.goto("/docker/stacks/shop?tab=logs")

  const strip = page.getByRole("navigation", { name: "Services in this log" })
  await expect(strip.getByRole("button", { name: "Only worker" })).toContainText("46 errors")
  await expect(strip.getByRole("button", { name: "Every service" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await strip.getByRole("button", { name: "Only worker" }).click()
  await expect(strip.getByRole("button", { name: "Only worker" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

test("compose conflict keeps the draft until the current file is reviewed", async ({ page }) => {
  await mockStackDetail(page)
  let revision = "opened"
  let content = "name: shop\nservices:\n  web:\n    image: nginx:old\n"
  const writes: Record<string, unknown>[] = []
  await page.route("**/api/v1/docker/stacks/shop/config", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ path: "/srv/shop/compose.yaml", content, revision }),
      })
    const body = route.request().postDataJSON()
    writes.push(body)
    if (body.expectedRevision !== revision)
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "content_conflict", message: "Changed on disk" } }),
      })
    content = body.content
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ validation: { valid: true, services: ["web"] }, revision: "saved" }),
    })
  })
  await page.goto("/docker/stacks/shop?tab=compose")
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 20_000 })
  await page.locator(".monaco-editor").click()
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText("# MY DRAFT")
  revision = "external"
  content = "name: shop\nservices:\n  web:\n    image: nginx:native\n"
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("alert").filter({ hasText: "Your draft is kept" })).toContainText(
    "Your draft is kept",
  )
  await expect(page.locator(".monaco-editor")).toContainText("MY DRAFT")
  expect(writes[0].expectedRevision).toBe("opened")
  await page.getByRole("button", { name: "Review current file", exact: true }).click()
  await expect(page.getByText("nginx:native", { exact: false })).toBeVisible()
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect.poll(() => writes.length).toBe(2)
  expect(writes[1].expectedRevision).toBe("external")
})

test("progress: Compose output is visible inside the confirmation while the command runs", async ({
  page,
}) => {
  await mockStackDetail(page)
  let socket: { send: (message: string) => void } | undefined
  await page.routeWebSocket(/\/docker\/stacks\/shop\/run/, (ws) => {
    socket = ws
    ws.send(
      JSON.stringify({
        type: "output",
        data: [{ stream: "stdout", text: "Restarting api container" }],
      }),
    )
  })
  await page.setViewportSize({ width: 1680, height: 900 })
  await page.goto("/docker/stacks/shop")
  const api = page.locator("tr[data-workspace-item='api']")
  await api.hover()
  await api.getByRole("button", { name: "Restart", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await recordProgress(
    page,
    "docker-compose",
    async () => {
      await dialog.getByRole("button", { name: "Restart", exact: true }).click()
      await expect(dialog.getByText("Restarting api container", { exact: true })).toBeVisible()
      socket!.send(
        JSON.stringify({
          type: "output",
          data: [
            {
              stream: "stdout",
              text: "Waiting for the container to finish restarting. ".repeat(20),
            },
          ],
        }),
      )
      const progress = dialog.locator("[data-slot=operation-progress]")
      await expect(progress).toContainText("Waiting for the container")
      // The latest line shares the footer with the buttons: cut to one line
      // there rather than growing the footer as the command talks.
      const cancel = await dialog.getByRole("button", { name: "Cancel", exact: true }).boundingBox()
      const box = await progress.boundingBox()
      expect(box!.height).toBeLessThanOrEqual(cancel!.height + 2)
      const line = progress.locator("p").last()
      expect(await line.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
    },
    dialog.locator("[data-slot=operation-progress]"),
    async () => {
      socket!.send(JSON.stringify({ type: "done", data: { exitCode: 0 } }))
      await expect(dialog).toHaveCount(0)
    },
  )
})

test("the stacks stand beside the page, and Alt+↓ walks them with the view carried", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop?tab=history")

  const rail = page.locator("[data-slot=stack-rail]")
  await expect(rail).toBeVisible()
  const names = rail.getByRole("list", { name: "Stacks to open" }).getByRole("link")
  await expect(names).toHaveCount(5)
  // The list's own order: failing first, then running by name, then stopped, then never
  // deployed. Shop has a service failing.
  expect(
    await names.evaluateAll((all) => all.map((each) => each.getAttribute("aria-label"))),
  ).toEqual(["shop", "analytics", "monitoring", "mailserver", "wiki"])
  const current = rail.getByRole("link", { name: "shop", exact: true })
  await expect(current).toHaveAttribute("aria-current", "page")
  await expect(current).toContainText("4/6 up · failing")
  await expect(rail.getByRole("link", { name: "wiki", exact: true })).toContainText("2 defined")
  await expect(rail.getByText("5 stacks · failing first")).toBeVisible()

  // Every row is one height, whatever it has to say.
  const heights = await names.evaluateAll((all) =>
    all.map((each) => each.getBoundingClientRect().height),
  )
  expect(new Set(heights).size).toBe(1)

  // The first of the list has nothing before it.
  await expect(page.getByRole("button", { name: "Previous stack" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Next stack" })).toBeEnabled()
  await page.keyboard.press("Alt+ArrowDown")
  await expect(page).toHaveURL(/\/docker\/stacks\/analytics\?tab=history$/, { timeout: 15_000 })
  await page.goBack()
  await expect(page).toHaveURL(/\/docker\/stacks\/shop\?tab=history$/)
  await rail.getByRole("link", { name: "mailserver", exact: true }).click()
  await expect(page).toHaveURL(/\/docker\/stacks\/mailserver\?tab=history$/, { timeout: 15_000 })
})

test("the rail keeps the list's search and state, and still names the stack on screen", async ({
  page,
}) => {
  await mockStackDetail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop")

  const rail = page.locator("[data-slot=stack-rail]")
  const names = rail.getByRole("list", { name: "Stacks to open" }).getByRole("link")
  await expect(names).toHaveCount(5)
  await rail.getByPlaceholder("Stack, service or image").fill("grafana")
  await expect(names).toHaveCount(2)
  // The stack on screen stays, set apart from what the search found.
  await expect(names.first()).toHaveAttribute("aria-label", "shop")
  await expect(names.first()).toHaveAttribute("aria-current", "page")
  await expect(names.nth(1)).toHaveAttribute("aria-label", "monitoring")
  await expect(rail.getByText("1 of 5")).toBeVisible()

  // The search is the Stacks page's own: it is still there on the way back.
  await page.getByRole("link", { name: "Stacks" }).first().click()
  await expect(page.getByPlaceholder("Stack, service or image")).toHaveValue("grafana", {
    timeout: 15_000,
  })
})

test("the rail holds a remembered kind until the containers say who runs what", async ({
  page,
}) => {
  await mockStackDetail(page)
  // The containers socket says who owns a stack; this one waits to be let go.
  let release = () => {}
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (socket) => {
    release = () => socket.send(JSON.stringify({ type: "containers", data: CONTAINERS }))
  })
  // The list was left on Deployments.
  await page.addInitScript(() =>
    sessionStorage.setItem(
      `jd.session.state.entry.${encodeURIComponent("docker.stacks.kind")}`,
      JSON.stringify("deployment"),
    ),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/stacks/shop")

  const rail = page.locator("[data-slot=stack-rail]")
  const names = rail.getByRole("list", { name: "Stacks to open" }).getByRole("link")
  await expect(rail).toBeVisible()
  // The stacks are read, but not yet whose they are: only the stack on
  // screen is drawn, rather than every one for a moment.
  await expect(rail.getByText("Reading the stacks…")).toBeVisible()
  await expect(names).toHaveCount(1)
  await expect(names.first()).toHaveAttribute("aria-label", "shop")
  release()
  // None of these is a deployment's, so the kind is no filter once that is known.
  await expect(names).toHaveCount(5)
  await expect(rail.getByText("5 stacks · failing first")).toBeVisible()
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
  await expect(page.getByText("Administrator access required")).toBeVisible()
  // The rail and the walk are reading, and stay.
  await expect(page.locator("[data-slot=stack-rail]")).toBeVisible()
  await expect(page.getByRole("button", { name: "Next stack" })).toBeEnabled()
})
