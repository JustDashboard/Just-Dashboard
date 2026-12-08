import { expect, test } from "@playwright/test"
import { N8N, POSTGRES, RUNNER, STANDALONE, mockContainerPage } from "./container-page-fixture"
import { mockContainerStorage } from "./container-storage-fixture"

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
  // The image as a person quotes it, without the registry's host.
  await expect(identity.getByText("n8nio/n8n", { exact: true })).toBeVisible()
  await expect(identity.getByText(":1.98.2")).toBeVisible()
  await expect(identity.getByText(/docker\.n8n\.io/)).toHaveCount(0)
  await expect(identity.getByText(/^up 4d/)).toBeVisible()
  // Only the facts that are not the expected answer: a policy that brings it
  // back is what a service has, and the id is Copy id in the ⋯.
  await expect(identity.getByText("restarted unless stopped")).toHaveCount(0)
  await expect(identity.getByText("a1b2c3d4e5f6", { exact: true })).toHaveCount(0)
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

test("the overview says how it is reached in words and tables, not a picture", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=overview`)

  // The operator took the wiring picture out (8 Dec 2026), and How it runs
  // went to Configuration with the rest of its settings.
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(page.getByRole("list", { name: "Reached at" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "How it runs" })).toHaveCount(0)

  // The ports, read down a table with the firewall's answer beside each, and
  // what that answer means as one line rather than a paragraph.
  const ports = page.getByRole("table").filter({ hasText: "Firewall" })
  await expect(ports.getByRole("row").filter({ hasText: "9464" })).toContainText(
    "ufw denies it, and Docker goes around",
  )
  await expect(ports.getByRole("row").filter({ hasText: "5678" })).toContainText(
    "through automations.example.test",
  )
  await expect(page.getByText("The firewall cannot close a published port.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Trace the path to port 9464/tcp" })).toHaveText(
    "Trace",
  )
  const networks = page.getByRole("table").filter({ hasText: "Reached as" })
  await expect(networks.getByRole("row").filter({ hasText: "proxy" })).toContainText("172.18.0.7")

  // Recent says what happened without the container's name before each line.
  const recent = page.getByRole("list", { name: "Recent events" })
  await expect(recent.getByText("Healthy", { exact: true })).toBeVisible()
  await expect(recent.getByText(/^automations-n8n-1 /)).toHaveCount(0)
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
  await expect(page.getByRole("tab", { name: "Events", exact: true })).toHaveAttribute(
    "aria-selected",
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

  // The strip counts what the container was given; the image's six defaults fold away.
  await expect(page.getByRole("tab", { name: /Environment/ })).toContainText("15")
  const own = page.getByRole("table", { name: "Set for this container" })
  await expect(own.getByRole("row").filter({ hasText: "N8N_HOST" })).toContainText(
    "automations.example.test",
  )
  await expect(page.getByText("correct-horse-battery")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Reveal DB_POSTGRESDB_PASSWORD" })).toBeVisible()

  const filter = page.getByRole("textbox", { name: "Filter the environment" })
  await filter.fill("redis")
  await expect(own.getByRole("row")).toHaveCount(1)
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
  // The old address opens Inspect as a view of Configuration.
  await page.goto(`/docker/containers/${N8N}?tab=inspect`)
  await expect(page.getByRole("button", { name: "Reveal 4" })).toBeVisible()
  await expect(page.getByText("correct-horse-battery")).toHaveCount(0)
  await expect(page.getByText(/N8N_HOST=automations\.example\.test/)).toBeVisible()
  await page.getByRole("button", { name: /^State/ }).click()
  await expect(page.getByText('"running"').first()).toBeVisible()
})

test("a standalone container's configuration keeps the manual specification", async ({ page }) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await expect(page.locator(".monaco-editor")).toContainText("uptime-kuma:1", { timeout: 20_000 })
  await expect(page.getByRole("button", { name: "Preview", exact: true })).toBeVisible()
})

test("usage marks the restart loop on the runner's charts and says it is not running", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${RUNNER}?tab=usage`)
  await expect(page.getByText("Not running", { exact: true }).first()).toBeVisible()
  await expect(page.getByRole("heading", { name: "Utilisation", exact: true })).toBeVisible()
  // The loop's exits, counted where the readings are.
  await expect(
    page.getByTestId("usage-readings").locator("[data-slot=reading-line]", { hasText: "Exits" }),
  ).toContainText("Crashed 23 times")
})

for (const width of [390, 1280]) {
  test(`the container page does not scroll sideways at ${width}px`, async ({ page }) => {
    await mockContainerPage(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/docker/containers/${N8N}?tab=overview`)
    await expect(page.getByRole("list", { name: "Recent events" })).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
}

test("the page is the container alone: no rail beside it and no walk", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=env`)

  // The operator took the Containers rail away on 8 Dec 2026; the list is
  // one press back, and the walk that followed its order went with it.
  await expect(page.locator("[data-slot=host-identity]")).toContainText("automations-n8n-1")
  await expect(page.locator("[data-slot=container-rail]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Next container" })).toHaveCount(0)
  await page.keyboard.press("Alt+ArrowDown")
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${N8N}\\?tab=env$`))
  await page.locator("[data-slot=page-context]").getByRole("link", { name: "Containers" }).click()
  await expect(page).toHaveURL(/\/docker\/containers$/)
})

test("the views are in the address, and an old Inspect link opens Configuration", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=inspect`)
  await expect(page.getByRole("tab", { name: "Configuration" })).toHaveAttribute(
    "data-state",
    "active",
  )
  await expect(page.getByRole("tab", { name: "Inspect" })).toHaveCount(0)
  await page.getByRole("tab", { name: "Usage" }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${N8N}\\?tab=usage$`))
  // The first view is the bare address.
  await page.getByRole("tab", { name: "Overview" }).click()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${N8N}$`))
})

/**
 * The working views run to the sheet's edges with the window's height, as a
 * deployment's Logs does: no box inside the page, no frame along the sheet.
 */
test("Logs, Storage and the shell take the window under the views", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const [tab, name] of [
    ["logs", /^Logs/],
    ["mounts", /^Storage/],
    ["shell", /^Shell/],
  ] as const) {
    await page.goto(`/docker/containers/${N8N}?tab=${tab}`)
    // The page's own panel: Logs holds a strip of views of its own.
    const panel = page.getByRole("tabpanel", { name })
    await expect(panel).toBeVisible()
    const sheet = (await page.locator("[data-slot=page]").boundingBox())!
    const box = (await panel.boundingBox())!
    expect(Math.round(box.x)).toBe(Math.round(sheet.x))
    expect(Math.round(box.width)).toBe(Math.round(sheet.width))
    expect(Math.round(box.y + box.height)).toBe(Math.round(sheet.y + sheet.height))
  }
})

test("on a phone the container's page is one pane with no rail", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/docker/containers/${N8N}?tab=overview`)

  await expect(page.locator("[data-slot=host-identity]")).toContainText("automations-n8n-1")
  await expect(page.locator("[data-slot=container-rail]")).toHaveCount(0)
  // The one command is its icon on a phone, and the line is one row.
  await expect(page.getByRole("button", { name: "Restart", exact: true })).toBeVisible()
})

// The line reads its exit by the container's own event log once that is read,
// and until then by Docker's flag off the page's own inspect: it said Stopped,
// in grey, and turned red a moment later, on every open of a container the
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
  await mockContainerPage(page, { killed: true })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${STANDALONE}`)

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("Out of memory", { exact: true })).toBeVisible()
  await expect(identity.getByText("killed for memory", { exact: true })).toBeVisible()
  // Past the event log's first read.
  await page.waitForTimeout(3_000)
  const said = await page.evaluate(() => (window as unknown as { lineSaid: string[] }).lineSaid)
  expect(said.filter((word) => /Stopped/.test(word))).toEqual([])
  expect(said.at(-1)).toContain("Out of memory")
})
