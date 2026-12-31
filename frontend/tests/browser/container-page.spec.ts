import { expect, test } from "@playwright/test"
import { expectToolFrame } from "./detail-frame"
import {
  N8N,
  POSTGRES,
  RUNNER,
  STANDALONE,
  baseDetailOf,
  containers,
  mockContainerPage,
} from "./container-page-fixture"
import { mockContainerStorage } from "./container-storage-fixture"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { rowHeights } from "./row-heights"
import { risen, stillFrame } from "./risen"

test.use({ viewport: { width: 1440, height: 900 } })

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

  // Four reading lines off the container's own socket, the socket said to be
  // live: no row of tiles (§15 pass 2).
  const readings = page.getByTestId("container-readings")
  await expect(readings.locator("[data-slot=reading-line]")).toHaveCount(4)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.getByText("Live", { exact: true })).toBeVisible()
  await expect(readings.getByText("of 2.0 GB")).toBeVisible()
  await expect(readings.getByText("of 2 cores")).toBeVisible()
  await expect(readings.getByText(/^in .*\/s · out .*\/s$/)).toBeVisible()
  await expect(readings.getByRole("meter", { name: "CPU quota used" })).toBeVisible()
  await expect(readings.getByRole("meter", { name: "Memory limit used" })).toBeVisible()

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

for (const width of [1280, 1440]) {
  test(`the Compose table keeps a whole port and memory limit at ${width}px`, async ({ page }) => {
    await mockContainerPage(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/docker/containers/${POSTGRES}?tab=overview`)
    const company = page.getByRole("region", { name: "Containers beside it" })
    const n8n = company.getByRole("row").filter({ hasText: "automations-n8n-1" })
    const ports = n8n.getByRole("cell").filter({ hasText: "9464 → 9464" })
    const more = ports.getByRole("button", { name: "+1 more published port" })
    await expect(more).toHaveText("+1")
    await more.scrollIntoViewIfNeeded()
    const limit = company.getByText("/ 256.0 MB", { exact: true })
    await expect(limit).toBeVisible()
    expect(
      await limit.evaluate((el) => el.parentElement!.scrollWidth <= el.parentElement!.clientWidth),
    ).toBe(true)
    expect(
      await ports.evaluate((cell) => {
        const bounds = cell.getBoundingClientRect()
        return [...cell.querySelectorAll("button, a")].every((control) => {
          const box = control.getBoundingClientRect()
          return (
            box.left >= bounds.left && box.right <= bounds.right && box.right <= window.innerWidth
          )
        })
      }),
    ).toBe(true)

    // The overflow belongs to the neighbouring container. Opening it must
    // leave the reader on postgres and keep the second port actionable.
    await more.press("Enter")
    const overflow = page.getByRole("dialog", { name: "+1 more published port" })
    await expect(overflow.getByText("5678 → 5678")).toBeVisible()
    // A local link is reached by Tab. A remote share is a button and
    // receives focus as the popover opens.
    const port = overflow.locator("a, button")
    await expect(port).toBeEnabled()
    if (await port.evaluate((el) => el.matches("a"))) {
      await page.keyboard.press("Tab")
      // The binding is in the count's popover. A delayed hover card used to
      // open on top of it, consuming Escape after a pause on the link.
      await expect(overflow.getByText("This server only", { exact: true })).toBeVisible()
      await expect(overflow.getByText(/Bound to 127\.0\.0\.1:5678/)).toBeVisible()
      await expect(port).not.toHaveAttribute("data-slot", "hover-card-trigger")
    }
    await expect(port).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(more).toBeFocused()
    await expect(page).toHaveURL(new RegExp(`/docker/containers/${POSTGRES}\\?tab=overview$`))
  })
}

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
  const ports = page.getByRole("table", { name: "Published ports" })
  await expect(ports.getByRole("row").filter({ hasText: "9464" })).toContainText("Bypasses ufw")
  await expect(ports).toContainText("External access possible")
  await expect(ports).not.toContainText("from anywhere")
  const proxied = ports.getByRole("row").filter({ hasText: "5678" })
  await expect(proxied).toContainText("through automations.example.test")
  // Two sites forward to 5678: the second is a quiet +1 that opens the list,
  // and the row keeps its height and its one line.
  const height = (await proxied.boundingBox())!.height
  const more = proxied.getByRole("button", {
    name: "+1 more. 2 proxy sites forward to port 5678/tcp",
    exact: true,
  })
  await expect(more).toHaveText("+1")
  await more.click()
  const sites = page.getByRole("list", { name: "Proxy sites for port 5678/tcp" })
  await expect(sites.getByRole("link")).toHaveCount(2)
  await expect(sites.getByRole("link", { name: /hooks\.example\.test/ }).first()).toHaveAttribute(
    "href",
    "/proxy/sites/hooks.example.test",
  )
  await expect(sites.getByRole("link").first()).not.toHaveAttribute("target", /.*/)
  expect((await proxied.boundingBox())!.height).toBe(height)
  await page.keyboard.press("Escape")
  await expect(sites).toHaveCount(0)
  // One site is said on the row alone.
  await expect(
    ports
      .getByRole("row")
      .filter({ hasText: "9464" })
      .getByRole("button", { name: /proxy sites/ }),
  ).toHaveCount(0)
  await expect(page.getByText("Docker can bypass a firewall deny rule.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Trace the path to port 9464/tcp" })).toHaveText(
    "Trace",
  )
  const networks = page.getByRole("table", { name: "Networks" })
  await expect(networks.getByRole("row").filter({ hasText: "proxy" })).toContainText("172.18.0.7")

  await expect(networks.getByRole("link", { name: "proxy" })).toHaveAttribute(
    "href",
    "/docker/networks/proxy",
  )
  await expect(networks.getByRole("columnheader", { name: "Aliases" })).toBeVisible()

  // Recent says what happened without the container's name before each line.
  const recent = page.getByRole("list", { name: "Recent events" })
  await expect(recent.getByText("Healthy", { exact: true })).toBeVisible()
  await expect(recent.getByText(/^automations-n8n-1 /)).toHaveCount(0)
})

test("a phone keeps the bridge gateway and both addresses without an empty alias column", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockContainerPage(page)
  const detail = baseDetailOf(containers[0])
  const ipv6Address = "2001:db8:1111:2222:3333:4444:5555:6666"
  await page.route(`**/api/v1/docker/containers/${N8N}`, (route) =>
    route.fulfill({
      json: {
        ...detail,
        networkDetails: [
          { ...detail.networkDetails[0], name: "bridge", ipv6Address, aliases: [N8N.slice(0, 12)] },
        ],
      },
    }),
  )
  await page.goto(`/docker/containers/${N8N}`)
  const networks = page.getByRole("table", { name: "Networks" })
  await expect(networks.getByRole("columnheader", { name: "Aliases" })).toHaveCount(0)
  await expect(
    networks.getByText("172.20.0.1", { exact: true }).filter({ visible: true }),
  ).toBeVisible()
  const addresses = networks.getByRole("button", { name: /172\.20\.0\.4/ })
  await addresses.click()
  const panel = page.getByRole("dialog", { name: "Addresses on bridge" })
  await expect(panel.getByText(ipv6Address)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${N8N}$`))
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

  // Not running, so the readings say so rather than show a stale frame: the
  // head says it once, and each line says only what it lacks.
  await expect(page.getByText("Not running", { exact: true }).first()).toBeVisible()
  const readings = page.getByTestId("container-readings")
  await expect(readings.getByText("Nothing now")).toHaveCount(4)
  await expect(readings.getByText(/Not running/)).toHaveCount(0)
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
  // The old address opens Configuration with Docker inspect expanded.
  await page.goto(`/docker/containers/${N8N}?tab=inspect`)
  const inspect = page.locator("[data-slot=docker-inspect]")
  await expect(inspect.getByRole("button", { name: "Reveal 4" })).toBeVisible()
  await expect(inspect.getByText("correct-horse-battery")).toHaveCount(0)
  await expect(inspect.getByText(/N8N_HOST=automations\.example\.test/)).toBeVisible()
  await inspect
    .getByRole("navigation", { name: "Sections of the inspect document" })
    .getByRole("button", { name: /^State/ })
    .click()
  await expect(inspect.getByText('"running"').first()).toBeVisible()
})

test("a standalone container's configuration keeps the manual specification", async ({ page }) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${STANDALONE}?tab=configure`)
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await expect(page.locator(".monaco-editor")).toContainText("uptime-kuma:1", { timeout: 20_000 })
  await expect(page.getByRole("button", { name: "Preview", exact: true })).toBeVisible()
})

for (const width of [390, 1440]) {
  test(`scrolling through Usage stops at the last chart at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockContainerPage(page)
    await page.goto(`/docker/containers/${N8N}?tab=usage`)
    await expect(page.getByRole("heading", { name: "Utilisation", exact: true })).toBeVisible()
    const usage = page.locator('[data-slot="tabs-content"][data-state="active"]')
    await expect(usage.getByText("Series", { exact: true }).first()).toBeAttached()
    const pane = page.locator("[data-workspace-shell-scroll]")
    await usage.evaluate((el) => (el.scrollTop = el.scrollHeight))
    await expect.poll(() => usage.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    // A hidden chart heading used to create a second, empty page below the tab.
    await pane.evaluate((el) => (el.scrollTop = el.scrollHeight))
    await expect(pane).toHaveJSProperty("scrollTop", 0)
    await expect(usage).toBeInViewport({ ratio: 1 })
  })
}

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

// The tables follow their panel's width, not the window's: at 768 the panel
// is narrower than a phone's frame plus the rail, at 1024 and 1600 (beside
// Networks) a wrapped firewall word made one row taller than the other, and
// at 768 the networks scrolled sideways for their gateway.
for (const width of [390, 768, 1024, 1280, 1600]) {
  test(`the container page does not scroll sideways at ${width}px`, async ({ page }) => {
    await mockContainerPage(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/docker/containers/${N8N}?tab=overview`)
    await expect(page.getByRole("list", { name: "Recent events" })).toBeVisible()
    await expect(page.getByRole("row").filter({ hasText: "through" })).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    // Nor do its tables inside their frames: on a phone the ports and the
    // networks scrolled sideways for their own columns, and a wrapped
    // firewall word made a row three lines.
    await page.getByRole("table", { name: "Networks" }).scrollIntoViewIfNeeded()
    for (const name of ["Published ports", "Networks"]) {
      const table = page.getByRole("table", { name })
      const sideways = await table.evaluate((el) => {
        const scroller = el.parentElement!
        return scroller.scrollWidth - scroller.clientWidth
      })
      expect(sideways, `${name}'s table at ${width}px`).toBeLessThanOrEqual(0)
      const heights = await rowHeights(table.locator("tbody tr"))
      expect(new Set(heights).size, `${name}'s rows at ${width}px: ${heights}`).toBe(1)
    }
    // A network's name stays in its own column: on a phone it ran up to the
    // address beside it, and takes the row's second line instead.
    const names = page.getByRole("table", { name: "Networks" }).locator("tbody a > span")
    expect(
      await names.evaluateAll((all) => all.map((el) => el.scrollWidth - el.clientWidth)),
    ).toEqual([0, 0])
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

test("the container's own events are one read, and none where no part of the page says them", async ({
  page,
}) => {
  await mockContainerPage(page, { killed: true })
  const reads: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname === "/api/v1/docker/events" && url.searchParams.get("limit") === "200")
      reads.push(url.searchParams.get("container") ?? "")
  })
  // The head (a kill for memory) and Usage (the exits) read the same feed.
  await page.goto(`/docker/containers/${STANDALONE}?tab=usage`)
  await expect(page.getByTestId("usage-readings")).toContainText("Killed for memory once")
  await expect(page.locator("[data-slot=host-identity]")).toContainText("Out of memory")
  expect(reads).toEqual([STANDALONE])

  // A running container's line has nothing to ask of it, and Storage shows none.
  reads.length = 0
  await page.goto(`/docker/containers/${N8N}?tab=mounts`)
  await expect(page.getByRole("tab", { name: /Storage/ })).toHaveAttribute("data-state", "active")
  await expect(page.locator("[data-slot=host-identity]")).toContainText("Running")
  // Fixed wait for a non-event: a running container's Storage asks nothing.
  await page.waitForTimeout(500)
  expect(reads).toEqual([])
})

test("the ports' routes are read when the page opens, so the Overview lands on them", async ({
  page,
}) => {
  await mockContainerPage(page)
  // The first read is answered; any after it never is, so the Overview can
  // only say how 5678 is reached from the read the page made on Usage.
  let reads = 0
  await page.route(`**/api/v1/docker/containers/${N8N}/routes`, async (route) => {
    reads++
    if (reads === 1) await route.fallback()
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/docker/containers/${N8N}?tab=usage`)
  await expect.poll(() => reads).toBe(1)
  await page.getByRole("tab", { name: "Overview" }).click()
  const ports = page.getByRole("table", { name: "Published ports" })
  const proxied = ports.getByRole("row").filter({ hasText: "5678" })
  // Never the guess from the binding ("from every interface", amber) first.
  await expect(proxied).toContainText("through automations.example.test")
  await expect(proxied).toContainText("ufw has no rule for it")
  await expect(page.getByText("Docker can bypass a firewall deny rule.")).toBeVisible()
})

/**
 * The working views run to the sheet's edges with the window's height, as a
 * deployment's Logs does: no box inside the page, no frame along the sheet.
 */
test("an unknown view opens the Overview, and the shell only where it can open", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${N8N}?tab=settings`)
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("data-state", "active")
  // The runner is between two of its starts: nothing to open a shell in.
  await page.goto(`/docker/containers/${RUNNER}?tab=shell`)
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("data-state", "active")
  await expect(page.getByRole("tab", { name: "Shell" })).toHaveCount(0)
})

test("a read-only reader has no Shell view and no command in the brand face", async ({ page }) => {
  await mockContainerPage(page, { readonly: true })
  await page.goto(`/docker/containers/${STANDALONE}?tab=shell`)
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity).toContainText("uptime-kuma")
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("data-state", "active")
  await expect(page.getByRole("tab", { name: "Shell" })).toHaveCount(0)
  // Copy id is not the page's next step: with no lifecycle verb to offer,
  // every verb is behind the ⋯ and nothing takes the brand face.
  await expect(identity.getByRole("button", { name: "Copy container id" })).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for uptime-kuma" }).click()
  await expect(page.getByRole("menuitem", { name: "Copy container id" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Remove" })).toHaveCount(0)
})

test("a crash loop is offered Restart and Stop, never a Start that does nothing", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.goto(`/docker/containers/${RUNNER}`)
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("Restarting", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Restart", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Start", exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for automations-runner-1" }).click()
  await expect(page.getByRole("menuitem", { name: "Stop" })).toBeVisible()
  await page.keyboard.press("Escape")
  // Its restarts are amber from five; one is said in the plain ink.
  const fact = (text: RegExp) => identity.locator("[data-slot=fact]", { hasText: text })
  await expect(fact(/\b23 restarts$/)).toHaveClass(/text-warning/)
  await page.goto(`/docker/containers/${N8N}`)
  await expect(fact(/\b1 restart$/)).toBeVisible()
  await expect(fact(/\b1 restart$/)).not.toHaveClass(/text-warning/)
})

test("a container that goes away sends the page back to the list; a bad address says so", async ({
  page,
}) => {
  await mockContainerPage(page)
  let gone = false
  await page.route(`**/api/v1/docker/containers/${N8N}`, (route) =>
    gone
      ? route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "not_found", message: "No such container" } }),
        })
      : route.fallback(),
  )
  await page.goto(`/docker/containers/${N8N}?tab=env`)
  await expect(page.locator("[data-slot=host-identity]")).toContainText("automations-n8n-1")
  gone = true
  // The page's refresh key reads it again at once rather than in ten seconds.
  await page.keyboard.press("F5")
  await expect(page).toHaveURL(/\/docker\/containers$/)

  // An address that never named a container stays, and says so.
  const missing = "0".repeat(64)
  await page.route(`**/api/v1/docker/containers/${missing}`, (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "not_found", message: "No such container" } }),
    }),
  )
  await page.goto(`/docker/containers/${missing}`)
  await expect(
    page.getByRole("status").filter({ hasText: "It may have been removed or renamed" }),
  ).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/docker/containers/${missing}$`))
  await expect(page.locator("[data-page-views=focus]")).toHaveCount(0)
})

// D11: the active view lands where its placeholder stood.
for (const width of [390, 1440]) {
  test(`the content holds still while the container is read at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockContainerPage(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(`**/api/v1/docker/containers/${N8N}`, async (route) => {
      await held
      await route.fallback()
    })
    await page.goto(`/docker/containers/${N8N}`)
    const waiting = page.locator("[data-slot=page-views-waiting] > div").last()
    await expect(waiting).toBeVisible()
    const before = (await waiting.boundingBox())!
    const identity = page.locator("[data-slot=host-identity]")
    const head = await identity.boundingBox()
    release()
    const panel = page.locator("[data-page-views=focus] > [data-state=active]")
    await expect(panel).toBeVisible()
    // Live readings keep changing long after the panel has reached its final position.
    await risen(page)
    // The scrollport includes the row hover gutter. Compare the actual
    // reading column to the placeholder, including both horizontal edges.
    const after = (await panel.locator(":scope > div").boundingBox())!
    expect(await identity.boundingBox()).toEqual(head)
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(Math.round(after.y)).toBe(Math.round(before.y))
    expect(Math.round(after.x)).toBe(Math.round(before.x))
    expect(Math.round(after.width)).toBe(Math.round(before.width))
  })
}

test("Logs, Storage and the shell fill the panel and expand in Focus", async ({ page }) => {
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
    await expectToolFrame(page, panel, { group: true })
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

  const more = page.getByRole("button", { name: /2 proxy sites forward to port 5678\/tcp/ })
  await more.click()
  const sites = page.getByRole("dialog", { name: "Proxy sites for port 5678/tcp" })
  await expectPhoneScreen(sites, "task", 390, 844)
  await expect(sites.getByRole("link")).toHaveCount(2)
  await expect(sites.getByRole("link", { name: /hooks\.example\.test/ })).toHaveAttribute(
    "href",
    "/proxy/sites/hooks.example.test",
  )
  const back = await expectPhoneBack(sites, "Close")
  await back.click()
  await expect(more).toBeFocused()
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
  const eventLog = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/docker/events",
  )
  await page.goto(`/docker/containers/${STANDALONE}`)

  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("Out of memory", { exact: true })).toBeVisible()
  await expect(identity.getByText("killed for memory", { exact: true })).toBeVisible()
  // Past the event log's first read, and the line drawn from it.
  await eventLog
  await stillFrame(page)
  const said = await page.evaluate(() => (window as unknown as { lineSaid: string[] }).lineSaid)
  expect(said.filter((word) => /Stopped/.test(word))).toEqual([])
  expect(said.at(-1)).toContain("Out of memory")
})

test("Essentials keeps active deep links while folding secondary views", async ({ page }) => {
  await mockContainerPage(page, { compact: true })
  await page.goto(`/docker/containers/${N8N}?tab=env`)
  const strip = page.getByRole("tablist", { name: /Views of/ })
  await expect(strip.getByRole("tab", { name: /Environment/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(strip.getByRole("tab", { name: "Usage" })).toHaveCount(0)
  await page.getByRole("button", { name: "More tabs" }).click()
  await strip.getByRole("tab", { name: "Usage" }).click()
  await page.getByRole("button", { name: "Fewer tabs" }).click()
  await expect(strip.getByRole("tab", { name: "Usage" })).toHaveAttribute("aria-selected", "true")
  await expect(strip.getByRole("tab", { name: /Environment/ })).toHaveCount(0)
  const rail = page.getByRole("navigation", { name: "Sidebar", exact: true })
  await expect(rail.getByRole("link", { name: "Events", exact: true })).toHaveCount(0)
  await rail.getByRole("button", { name: "More pages" }).click()
  await expect(rail.getByRole("link", { name: "Events", exact: true })).toBeVisible()
})

test("Back from a container restores the status link and local search", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/docker/containers?status=running")
  const search = page.getByPlaceholder("Name, image or project")
  await search.fill("automations-n8n-1")
  await page
    .locator('[data-workspace-name="automations-n8n-1"]')
    .getByRole("button", { name: "automations-n8n-1", exact: true })
    .click()
  await expect(page.locator("[data-slot=host-identity]")).toContainText("automations-n8n-1")
  await page.locator("[data-slot=page-context]").getByRole("link", { name: "Containers" }).click()
  await expect(search).toHaveValue("automations-n8n-1")
  await expect(
    page.getByRole("group", { name: "Filters" }).getByRole("button", { name: /^Running/ }),
  ).toHaveAttribute("aria-pressed", "true")
  await page.getByRole("button", { name: "Clear the search", exact: true }).click()
  await expect(search).toHaveValue("")
  await expect(search).toBeFocused()
})
