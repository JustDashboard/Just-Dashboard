import { expect, test } from "@playwright/test"
import {
  N8N,
  POSTGRES,
  RUNNER,
  STANDALONE,
  WORKER,
  inventory,
  mockContainerPage,
} from "./container-page-fixture"
import { mockContainerStorage } from "./container-storage-fixture"
import { box, released } from "./docker-containers-bulk-fixture"
import { showcaseFleet } from "./deploy-fixture"

/**
 * One container's page after the 2026-10-08 overhaul, against n8n in a
 * compose project of five with a crash-looping task runner beside it.
 */

test("a container opens on its identity, its live readings and the project it runs in", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=overview`)

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("automations-n8n-1", { exact: true })).toBeVisible()
  // The tab says which container, not only "Docker".
  await expect(page).toHaveTitle("automations-n8n-1 · Containers · Just Dashboard")
  await expect(identity.getByText(":1.98.2")).toBeVisible()
  await expect(identity.getByText("restarted unless stopped")).toBeVisible()
  await expect(identity.getByText(/^up 4d/)).toBeVisible()
  // The verdict, with what qualifies it.
  await expect(identity.getByText("Running", { exact: true })).toBeVisible()
  await expect(identity.getByText("healthy", { exact: true })).toBeVisible()

  // Four readings off the container's own socket, the socket said to be live.
  const readings = page.getByTestId("container-readings")
  await expect(readings.locator("[data-slot=stat-tile]")).toHaveCount(4)
  await expect(page.getByText("Live", { exact: true })).toBeVisible()
  await expect(readings.getByText("of 2.0 GB")).toBeVisible()
  await expect(readings.getByText("of 2 cores")).toBeVisible()
  await expect(readings.getByText(/^in .*\/s · out .*\/s$/)).toBeVisible()

  // Its project, as a live table with this container marked and not a link.
  const company = page.getByRole("region", { name: "Containers beside it" })
  await expect(company.getByText("4 of 5 running")).toBeVisible()
  const self = company.locator("tr[aria-current=page]")
  await expect(self.getByText("this one")).toBeVisible()
  await expect(self.getByRole("link", { name: "n8n", exact: true })).toHaveCount(0)
  await expect(company.getByRole("row").filter({ hasText: "runner" })).toContainText("Restarting")
  await company.getByRole("link", { name: "postgres", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${POSTGRES}\\?tab=overview$`))
})

test("the picture draws how it is reached and what it keeps", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=overview`)

  const ways = page.getByRole("list", { name: "Reached at" })
  await expect(ways.getByRole("link", { name: "automations.example.test" })).toBeVisible()
  await expect(ways.getByText("Every interface")).toBeVisible()
  await expect(ways.getByText(/the firewall's deny does not apply/)).toBeVisible()
  await expect(ways.getByText("proxy", { exact: true })).toBeVisible()

  const keeps = page.getByRole("list", { name: "Keeps" })
  await expect(keeps.getByText("automations_n8n_data")).toBeVisible()
  await expect(keeps.getByText("/srv/automations/files")).toBeVisible()
  await expect(keeps.getByText("gone when it stops")).toBeVisible()

  // The same ports, read down a table with the firewall's answer beside each.
  const ports = page.getByRole("table").filter({ hasText: "Firewall" })
  await expect(ports.getByRole("row").filter({ hasText: "9464" })).toContainText(
    "ufw denies it, and Docker goes around",
  )
  await expect(page.getByText("The firewall does not apply to these ports")).toBeVisible()
})

test("a crash loop remains visible in native state and events", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${RUNNER}?tab=overview`)

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("Restarting", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Read those lines" })).toHaveCount(0)

  // Twenty-three exits and starts are one line in Recent, not forty-six.
  const recent = page.getByRole("list", { name: "Recent events" })
  await expect(recent.getByText(/^Restarted ×\d+ in/)).toBeVisible()
  await expect(recent.getByRole("listitem")).toHaveCount(4)

  // Not running, so the readings say so rather than show a stale frame.
  await expect(page.getByText("Not running", { exact: true }).first()).toBeVisible()
})

test("Recent's way to every event opens the logs on Events", async ({ page }) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=overview`)
  await page.getByRole("button", { name: "All events" }).click()
  await expect(page.getByRole("tab", { name: "Logs" })).toHaveAttribute("data-state", "active")
  await expect(page.getByRole("button", { name: "Events", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

test("every verb is on the container's own page", async ({ page }) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=overview`)
  // One command on the identity line, the rest behind its ⋯ (PGH-02).
  await expect(page.getByRole("button", { name: "Restart", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for automations-n8n-1" }).click()
  await expect(page.getByRole("menuitem", { name: "Stop" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Open stack" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Rename…" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Pause" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Copy container id" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Remove" })).toBeVisible()
})

test("the environment is a table that keeps credentials hidden from its filter", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=env`)

  await expect(page.getByRole("tab", { name: /Environment/ })).toContainText("17")
  const table = page.getByRole("table")
  await expect(table.getByRole("row").filter({ hasText: "N8N_HOST" })).toContainText(
    "automations.example.test",
  )
  await expect(page.getByText("correct-horse-battery")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Reveal DB_POSTGRESDB_PASSWORD" })).toBeVisible()

  // The kinds count and narrow, as the deployment Variables page's do.
  const kinds = page.getByLabel("Kinds of value")
  await kinds.getByRole("button", { name: /^Credentials/ }).click()
  await expect(table.getByRole("row")).toHaveCount(5)
  await kinds.getByRole("button", { name: /^All/ }).click()

  const filter = page.getByRole("textbox", { name: "Filter the environment" })
  await filter.fill("redis")
  await expect(table.getByRole("row")).toHaveCount(2)
  // A hidden value is not searched: a match would say what it contains.
  await filter.fill("correct-horse")
  await expect(page.getByText("Nothing in the environment matches.")).toBeVisible()
})

test("storage is the file manager held inside the mounts", async ({ page }) => {
  await mockContainerStorage(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=mounts`)

  // The mounts are the manager's places; the volume is open with the tab.
  const mounts = page.getByRole("navigation", { name: "Mounts" })
  await expect(mounts.getByRole("listitem")).toHaveCount(5)
  await expect(mounts.getByText("Memory", { exact: true })).toBeVisible()
  await expect(mounts.locator("[aria-current=location]")).toContainText("/home/node/.n8n")
  await expect(page.getByRole("button", { name: "database.sqlite" })).toBeVisible()
  await mounts
    .getByRole("button")
    .filter({ hasText: /^\/files/ })
    .click()
  await expect(mounts.locator("[aria-current=location]")).toContainText("/files")
  // What it wrote where nothing keeps it is a place under the mounts.
  await expect(mounts.getByRole("button").filter({ hasText: "Not kept" })).toBeVisible()
})

/**
 * The terminal's palette is read off the page's tokens through a probe. The
 * root reduced-motion rule gives every element a 0.01ms transition, and one
 * probe reused for each token was read on its way from the last colour, so
 * the ground came back as the foreground and the shell drew white.
 */
test("the shell keeps its dark ground for a reader who asks for less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=shell`)
  const ground = page.locator(".xterm-scrollable-element").first()
  await expect(ground).toBeVisible()
  const lightness = await ground.evaluate((el) => {
    const [r, g, b] = getComputedStyle(el).backgroundColor.match(/\d+/g)!.map(Number)
    return (r + g + b) / 3
  })
  expect(lightness).toBeLessThan(60)

  // A quick command types itself into the session and the session answers.
  await page.getByRole("button", { name: "Run id" }).click()
  await expect(page.locator(".xterm-rows")).toContainText("uid=1000(node)")
})

test("inspect reads the document a section at a time, coloured and still masked", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=inspect`)
  await expect(page.getByText(/are hidden here too/)).toBeVisible()
  await expect(page.getByText("correct-horse-battery")).toHaveCount(0)
  await expect(page.getByText(/N8N_HOST=automations\.example\.test/)).toBeVisible()
  await page.getByRole("button", { name: /^State/ }).click()
  await expect(page.getByText('"running"')).toBeVisible()
})

test("a standalone container's configuration keeps the manual specification", async ({ page }) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  await expect(page.getByText("uptime-kuma follows the moving tag :1")).toHaveCount(0)
  await expect(page.getByLabel("Replacement specification", { exact: true })).toHaveValue(
    /louislam\/uptime-kuma:1/,
  )
  await expect(page.getByRole("button", { name: "Preview replacement", exact: true })).toBeVisible()
})

test("usage marks the restart loop on the runner's charts and says it is not running", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${RUNNER}?tab=usage`)
  await expect(page.getByText("Not running", { exact: true }).first()).toBeVisible()
  await expect(page.getByRole("heading", { name: "Utilisation", exact: true })).toBeVisible()
})

for (const width of [390, 1280]) {
  test(`the container page does not scroll sideways at ${width}px`, async ({ page }) => {
    await mockContainerPage(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/docker/containers/${N8N}?tab=overview`)
    await expect(page.getByRole("list", { name: "Keeps" })).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
}

test("the containers stand beside the page, and Alt+↓ walks them with the view carried", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=env`)

  const rail = page.locator("[data-slot=container-rail]")
  await expect(rail).toBeVisible()
  const rows = rail.getByRole("list", { name: "Containers to open" }).getByRole("link")
  await expect(rows).toHaveCount(6)
  // The table's own order: what is failing first, then by name.
  expect(
    await rows.evaluateAll((all) => all.map((each) => each.getAttribute("aria-label"))),
  ).toEqual([
    "automations-runner-1",
    "automations-n8n-1",
    "automations-postgres-1",
    "automations-redis-1",
    "automations-worker-1",
    "uptime-kuma",
  ])
  const current = rail.getByRole("link", { name: "automations-n8n-1", exact: true })
  await expect(current).toHaveAttribute("aria-current", "page")
  await expect(current).toContainText("automations")
  await expect(rail.getByRole("link", { name: "automations-runner-1" })).toContainText("restarting")
  await expect(rail.getByText("6 containers · failing first")).toBeVisible()

  // A running row with readings and a restarting one without are one height.
  const heights = await rows.evaluateAll((all) =>
    all.map((each) => each.getBoundingClientRect().height),
  )
  expect(new Set(heights).size).toBe(1)

  await page.keyboard.press("Alt+ArrowDown")
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${POSTGRES}\\?tab=env$`), {
    timeout: 15_000,
  })
  await expect(
    rail.getByRole("link", { name: "automations-postgres-1", exact: true }),
  ).toHaveAttribute("aria-current", "page")
  await page.getByRole("button", { name: "Previous container" }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${N8N}\\?tab=env$`))
  await rail.getByRole("link", { name: "automations-worker-1" }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${WORKER}\\?tab=env$`))
})

test("the rail keeps the table's filters, and still names the container on screen", async ({
  page,
}) => {
  await mockContainerPage(page)
  // The Containers table was left on its Failing chip.
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "jd.session.state.entry.docker.containers.state.075",
      JSON.stringify("failing"),
    ),
  )
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=overview`)

  const rail = page.locator("[data-slot=container-rail]")
  const rows = rail.getByRole("list", { name: "Containers to open" }).getByRole("link")
  await expect(rows).toHaveCount(2)
  // The container on screen first, set apart from what the filter holds.
  await expect(rows.first()).toHaveAttribute("aria-label", "automations-n8n-1")
  await expect(rows.first()).toHaveAttribute("aria-current", "page")
  await expect(rows.nth(1)).toHaveAttribute("aria-label", "automations-runner-1")
  await expect(rail.getByText("1 of 6 · failing")).toBeVisible()

  await rail.getByRole("button", { name: "Clear filters" }).click()
  await expect(rows).toHaveCount(6)
  // Each row names whose it is as the list does: a compose project with its
  // service, a container of nobody's by its image; its processor in cores.
  const postgres = rail.getByRole("link", { name: "automations-postgres-1", exact: true })
  await expect(postgres).toContainText("automations/postgres")
  // In cores, with the word in the figure's title rather than beside it.
  await expect(postgres).toContainText(/\d\.\d+|idle/)
  await expect(
    postgres.locator('[title$=" cores of processor"], [title="Processor idle"]'),
  ).toHaveCount(1)
  await expect(rail.getByRole("link", { name: "uptime-kuma", exact: true })).toContainText(
    "louislam/uptime-kuma:1",
  )
  await expect(rail.getByRole("list", { name: "Containers to open" })).not.toContainText("%")
  await rail.getByPlaceholder("Name, image or project").fill("kuma")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(1)).toHaveAttribute("aria-label", "uptime-kuma")
  await rail.getByPlaceholder("Name, image or project").fill("no-such-container")
  await expect(rows).toHaveCount(1)
})

test("on a phone the container's page is one pane with no rail", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/docker/containers/${N8N}?tab=overview`)

  await expect(page.locator("[data-slot=host-identity]")).toContainText("automations-n8n-1")
  await expect(page.locator("[data-slot=container-rail]")).toBeHidden()
  await expect(page.getByRole("button", { name: "Next container" })).toBeHidden()
})

test("beside the rail at 1280 the overview's blocks stack rather than squeeze", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=overview`)

  await expect(page.locator("[data-slot=container-rail]")).toBeVisible()
  const recent = page.getByRole("heading", { name: "Recent" })
  const how = page.getByRole("heading", { name: "How it runs" })
  await expect(how).toBeVisible()
  // One under the other: side by side they had 330px each for a list of dates and paths.
  expect((await how.boundingBox())!.y).toBeGreaterThan((await recent.boundingBox())!.y + 100)
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
})

test("the rail names a staging environment's container by its project, as the list does", async ({
  page,
}) => {
  await mockContainerPage(page)
  const created = new Date().toISOString()
  const staging = box("jd-e120-r3", 40, { labels: released(120, 3) })
  const production = box("jd-e110-r7", 41, { labels: released(110, 7) })
  // Killed for memory, known by Docker's flag on the listing: the fixture's
  // event log has nothing of it.
  const eater = box("eater", 42, {
    state: "exited",
    status: "Exited (137) 3 minutes ago",
    oomKilled: true,
  })
  // Over the page's own socket: its containers, and a release of a project's
  // production and of its staging beside them.
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (socket) => {
    socket.send(
      JSON.stringify({ type: "containers", data: [...inventory, production, staging, eater] }),
    )
  })
  await page.route(/\/api\/v1\/deploy\/\?view=fleet$/, (route) =>
    route.fulfill({
      json: {
        deployments: showcaseFleet,
        activeWork: [],
        slots: { heavyUsed: 0, heavyCapacity: 1, lightUsed: 0, lightCapacity: 4 },
      },
    }),
  )
  await page.route(/\/api\/v1\/deploy\/(\d+)\/(environments|previews)$/, (route) => {
    const [, id, kind] = new URL(route.request().url()).pathname.match(
      /\/deploy\/(\d+)\/(environments|previews)$/,
    )!
    const staged =
      id === "10" && kind === "environments"
        ? [
            {
              id: 110,
              name: "Production",
              slug: "production",
              kind: "production",
              createdAt: created,
            },
            { id: 120, name: "Staging", slug: "staging", kind: "staging", createdAt: created },
          ]
        : []
    return route.fulfill({ json: staged })
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=overview`)

  const rail = page.locator("[data-slot=container-rail]")
  await expect(rail.getByRole("link", { name: "jd-e120-r3", exact: true })).toContainText(
    "status-page · Staging",
  )
  // Production by the fleet's name, as the list says it.
  await expect(rail.getByRole("link", { name: "jd-e110-r7", exact: true })).toContainText(
    "status-page",
  )
  // The listing's verdict where the log has none, as the list reads it.
  await expect(rail.getByRole("link", { name: "eater", exact: true })).toContainText(
    "out of memory",
  )
})

test("the rail says when the containers' feed stops", async ({ page }) => {
  await mockContainerPage(page)
  let beats = 0
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (socket) => {
    // Four beats two seconds apart, then an open socket that sends nothing.
    const send = () => {
      socket.send(JSON.stringify({ type: "containers", data: inventory }))
      beats += 1
    }
    send()
    const timer = setInterval(() => {
      if (beats >= 4) return clearInterval(timer)
      send()
    }, 2_000)
    socket.onClose(() => clearInterval(timer))
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=overview`)

  const rail = page.locator("[data-slot=container-rail]")
  await expect(rail.getByText("6 containers · failing first")).toBeVisible()
  await expect(rail.getByText("not updating")).toBeVisible({ timeout: 30_000 })
  expect(beats).toBe(4)
})

// The line reads its exit by the rail's set once the rail has its list, and
// until then by Docker's flag off the page's own inspect: it said Stopped, in
// grey, and turned red a moment later, on every open of a container the
// kernel killed for memory.
test("a container killed for memory opened directly never reads as stopped", async ({ page }) => {
  // Every word the line's state says, from the first paint.
  await page.addInitScript(() => {
    const said: string[] = []
    Object.assign(window, { lineSaid: said })
    new MutationObserver(() => {
      const word = document
        .querySelector("[data-slot=host-identity] [data-slot=status]")
        ?.textContent?.trim()
      if (word && said.at(-1) !== word) said.push(word)
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })
  // The rail's feed answers two seconds after the page's own inspect.
  await mockContainerPage(page, { killed: true, hold: 2_000 })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${STANDALONE}`)

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("Out of memory", { exact: true })).toBeVisible()
  await expect(identity.getByText("killed for memory", { exact: true })).toBeVisible()
  // Past the feed's first frame, two seconds after the page opened.
  await page.waitForTimeout(3_000)
  const said = await page.evaluate(() => (window as unknown as { lineSaid: string[] }).lineSaid)
  expect(said.filter((word) => /Stopped/.test(word))).toEqual([])
  expect(said.at(-1)).toContain("Out of memory")
})
