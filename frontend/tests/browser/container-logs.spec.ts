import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test"
import { N8N, RUNNER, STANDALONE, eventsOf, mockContainerPage } from "./container-page-fixture"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { boxesAlongTheWindow } from "./window-frame"

/**
 * A container's Logs and Shell tabs as workbenches (0.9.22), drawn as a
 * deployment's Logs page is: one strip of views, the source and its question
 * under it, then the lines — no readings over them, no frame round them.
 */

// The newest exit stayed down. The loop ends with the previous exit and its restart.
// Keep it on the same day as the page even when the worker spans midnight.
const [, restarted] = eventsOf(RUNNER).filter((event) => event.action === "die")
const runnerExit = Date.parse(restarted.time)

/** What the History pane asked `/logs/search` for, newest last. */
function searches(page: Page) {
  const asked: URLSearchParams[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith("/api/v1/logs/search")) asked.push(url.searchParams)
  })
  return asked
}

const workbench = (page: Page) => page.locator("[data-slot=logs-workbench]")

/**
 * Where a row stands and how tall it is, once it has stopped moving: read
 * while the list rises into place it is a fraction of a pixel off.
 */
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

/** One of n8n's events, `minutes` before now, in the shape `/docker/events` sends. */
function n8nEvent(minutes: number, action: string, extra: Record<string, unknown> = {}) {
  return {
    time: new Date(Date.now() - minutes * 60_000).toISOString(),
    type: "container",
    action,
    id: N8N,
    name: "automations-n8n-1",
    stack: "automations",
    service: "n8n",
    message: `automations-n8n-1 ${action}`,
    level: "notice",
    source: "daemon",
    ...extra,
  }
}

/** `/docker/events` answering these events, rather than the fixture's. */
async function eventsAre(page: Page, events: object[], listening = true) {
  await page.route(
    (url) => url.pathname === "/api/v1/docker/events",
    (route) =>
      route.fulfill({
        json: {
          events,
          listening,
          since: listening ? new Date(Date.now() - 7 * 86_400_000).toISOString() : null,
          buffered: events.length,
        },
      }),
  )
}

test("the logs open on the lines with no readings over them", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}?tab=logs`)

  await expect(page.getByLabel("Log lines").getByText(/execution 88421 started/)).toBeVisible()
  // The four tiles (Exceptions, Errors, OOM, Startup failures) are gone, as
  // reading lines and as tiles.
  await expect(page.locator("[data-slot=reading-line]")).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  // Live and History; Insights is not offered.
  const modes = page.getByRole("navigation", { name: "Log mode" })
  await expect(modes.getByRole("button", { name: "Live" })).toBeVisible()
  await expect(modes.getByRole("button", { name: "History" })).toBeVisible()
  await expect(modes.getByRole("button", { name: "Insights" })).toHaveCount(0)
  await expect(modes.getByRole("button", { name: "Events" })).toHaveCount(0)

  // The strip is the two views, Output on.
  const strip = page.getByRole("tablist", { name: "Log view" })
  await expect(strip.getByRole("tab")).toHaveText(["Output", "Events"])
  await expect(strip.getByRole("tab", { name: "Output" })).toHaveAttribute("data-state", "active")

  // The workbench is the window's own surface: it draws no box along the edge.
  expect(await boxesAlongTheWindow(page)).toEqual([])
  const edge = await workbench(page).evaluate((el) => {
    const style = getComputedStyle(el)
    return [style.borderTopWidth, style.borderLeftWidth, style.borderRadius]
  })
  expect(edge).toEqual(["0px", "0px", "0px"])
})

test("Output and Events are the strip's two views, Events counting the hour's disruptions", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })

  // n8n's last exit was a clean one, days ago: no count.
  await page.goto(`/docker/containers/${N8N}?tab=logs`)
  const strip = page.getByRole("tablist", { name: "Log view" })
  await expect(strip.getByRole("tab", { name: "Events" })).toBeVisible()
  await expect(strip.locator("[data-slot=disruptions]")).toHaveCount(0)

  // The runner exited twenty-three times in the last twenty minutes.
  await page.goto(`/docker/containers/${RUNNER}?tab=logs`)
  const count = strip.locator("[data-slot=disruptions]")
  await expect(count).toHaveText("23")
  await expect(count).toHaveClass(/text-warning/)
  await expect(count).toHaveAttribute("title", "23 exits or restarts in the last hour")

  await strip.getByRole("tab", { name: "Events" }).click()
  const events = page.getByRole("region", { name: "Container events" })
  await expect(events.getByText(/^Restarted ×\d+ in/)).toBeVisible()
  await expect(page.getByLabel("Log lines")).toHaveCount(0)
  await strip.getByRole("tab", { name: "Output" }).click()
  await expect(page.getByLabel("Log lines")).toBeVisible()
})

test("an exit's Output around this opens History on the minute either side", async ({ page }) => {
  await page.clock.setFixedTime(runnerExit)
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const asked = searches(page)
  await page.goto(`/docker/containers/${RUNNER}?tab=logs`)
  await page.getByRole("tab", { name: "Events" }).click()

  const events = page.getByRole("region", { name: "Container events" })
  const loop = events.getByRole("listitem").filter({ hasText: /^Restarted ×/ })
  // Its rows keep their place and height: the loop's events and its last
  // lines open beside it.
  const before = await atRest(loop)
  await loop.getByRole("button", { name: /^Show the \d+ events$/ }).click()
  await expect(page.getByRole("dialog", { name: /^The \d+ events$/ })).toBeVisible()
  await page.keyboard.press("Escape")
  await loop.getByRole("button", { name: "Last lines" }).click()
  await expect(
    page.getByRole("dialog", { name: "Last lines, the minute before its last exit" }),
  ).toBeVisible()
  expect(await atRest(loop)).toEqual(before)
  await page.keyboard.press("Escape")

  await loop.getByRole("button", { name: "Output around this" }).click()
  await expect(page.getByRole("tab", { name: "Output" })).toHaveAttribute("data-state", "active")
  await expect(
    page.getByRole("navigation", { name: "Log mode" }).getByRole("button", { name: "History" }),
  ).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByText(/^Around \d/)).toBeVisible()
  await expect
    .poll(() => {
      const last = asked.filter((one) => one.get("limit") === "3000").at(-1)
      if (!last) return undefined
      return [last.get("source"), Date.parse(last.get("since")!), Date.parse(last.get("until")!)]
    })
    .toEqual([`docker:${RUNNER}`, runnerExit - 60_000, runnerExit + 60_000])

  // Live lets go of the moment.
  await page
    .getByRole("navigation", { name: "Log mode" })
    .getByRole("button", { name: "Live" })
    .click()
  await expect(page.getByText(/^Around \d/)).toHaveCount(0)
})

test("the sources are the container, its stack's services and the Docker daemon", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  // Each source is described by the server as it is opened.
  const described: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith("/logs/source")) described.push(url.searchParams.get("source") ?? "")
  })
  await page.goto(`/docker/containers/${N8N}?tab=logs`)
  await page.getByRole("combobox", { name: "Source" }).click()
  await expect(page.getByRole("option")).toHaveText([
    "automations-n8n-1",
    "All services",
    "Docker daemon",
  ])
  await page.getByRole("option", { name: "All services" }).click()
  await expect.poll(() => described.at(-1)).toBe("stack:automations")
  await page.getByRole("combobox", { name: "Source" }).click()
  await page.getByRole("option", { name: "Docker daemon" }).click()
  await expect.poll(() => described.at(-1)).toBe("journal:docker.service")

  // A container outside a stack has no stack to offer.
  await page.goto(`/docker/containers/${STANDALONE}?tab=logs`)
  await page.getByRole("combobox", { name: "Source" }).click()
  await expect(page.getByRole("option")).toHaveText(["uptime-kuma", "Docker daemon"])
})

test("on a phone the logs are one pane under a bar of the views", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/docker/containers/${RUNNER}?tab=logs`)

  const bar = page.getByRole("navigation", { name: "Log view" })
  await expect(bar).toBeVisible()
  await expect(page.getByRole("tablist", { name: "Log view" })).toHaveCount(0)
  await expect(bar.getByRole("button", { name: /^Output/ })).toHaveAttribute("aria-current", "page")
  await bar.getByRole("button", { name: /^Events/ }).click()
  await expect(page.getByRole("region", { name: "Container events" })).toBeVisible()
  await expect(bar.getByRole("button", { name: /^Events/ })).toHaveAttribute("aria-current", "page")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  const over = (await bar.boundingBox())!
  const pane = (await page.getByRole("region", { name: "Container events" }).boundingBox())!
  expect(Math.round(pane.y)).toBeGreaterThanOrEqual(Math.round(over.y + over.height))
})

// Rows in a list never grow: at 390px a loop's verbs wrapped Output to a
// line of its own and an exit's tag stood taller than the time beside it.
for (const width of [390, 1440]) {
  test(`every Events row is one height at ${width}px`, async ({ page }) => {
    await mockContainerPage(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/docker/containers/${RUNNER}?tab=logs`)
    if (width < 640) {
      await page
        .getByRole("navigation", { name: "Log view" })
        .getByRole("button", { name: /^Events/ })
        .click()
    } else {
      await page.getByRole("tab", { name: "Events" }).click()
    }
    const rows = page.getByRole("region", { name: "Container events" }).getByRole("listitem")
    const loop = rows.filter({ hasText: /^Restarted ×/ })
    await expect(loop).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await expect
      .poll(async () => {
        const heights = await rows.evaluateAll((all) =>
          all.map((row) => Math.round(row.getBoundingClientRect().height)),
        )
        return heights.length > 1 ? Math.max(...heights) - Math.min(...heights) : -1
      })
      .toBeLessThanOrEqual(1)
    expect(await rows.count()).toBeGreaterThan(1)
    // Its verbs are all there, by name.
    const show = loop.getByRole("button", { name: /^Show the \d+ events$/ })
    const output = loop.getByRole("button", { name: "Last lines" })
    await expect(show).toBeVisible()
    await expect(output).toBeVisible()
    await expect(loop.getByRole("button", { name: "Output around this" })).toBeVisible()

    if (width === 390) {
      await show.click()
      const folded = page.getByRole("dialog", { name: /^The \d+ events$/ })
      await expectPhoneScreen(folded, "task", width, 900)
      const oldest = folded.getByRole("listitem").last()
      await expect(oldest).toContainText("Exited with status 1")
      await oldest.scrollIntoViewIfNeeded()
      await expect(oldest).toBeInViewport()
      const back = await expectPhoneBack(folded, "Close")
      await back.click()
      await expect(show).toBeFocused()

      await output.click()
      const lines = page.getByRole("dialog", {
        name: "Last lines, the minute before its last exit",
      })
      await expectPhoneScreen(lines, "task", width, 900)
      await expect(lines).toContainText("ECONNRESET")
      await page.keyboard.press("Escape")
      await expect(output).toBeFocused()
    }
  })
}

test("the shell fills the tab with no frame of its own", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}?tab=shell`)

  const shell = page.locator("[data-slot=shell-workbench]")
  await expect(page.locator(".xterm-rows")).toBeVisible()
  await expect(shell.getByRole("textbox", { name: "Terminal input" })).toBeFocused()
  expect(await boxesAlongTheWindow(page)).toEqual([])
  const pane = shell.locator("[data-slot=pane]")
  await expect(pane).toHaveAttribute("data-flush", "")
  // The terminal runs to the tab's foot, not to a box with a floor.
  const tab = page.getByRole("tabpanel", { name: "Shell" })
  const [inner, outer] = [(await shell.boundingBox())!, (await tab.boundingBox())!]
  expect(Math.round(inner.y + inner.height)).toBe(Math.round(outer.y + outer.height))
  // The first commands share the keys' strip; the sentence about the host is gone.
  await expect(page.getByRole("button", { name: "Run ps aux" })).toBeVisible()
  await expect(page.getByText(/not the host/)).toHaveCount(0)
  await expect(shell.getByRole("link")).toHaveCount(0)
})

test("the keys' strip runs on past a phone's width with its edge shaded, every press reachable", async ({
  page,
}) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/docker/containers/${N8N}?tab=shell`)
  const strip = page.locator("[data-slot=control-keys]")
  const last = strip.getByRole("button", { name: "Run cat /etc/os-release" })
  await expect(last).toBeAttached()
  const read = () =>
    strip.evaluate((node) => ({
      over: node.scrollWidth > node.clientWidth,
      left: node.scrollLeft,
      atEnd: node.scrollLeft + node.clientWidth >= node.scrollWidth - 1,
      mask: getComputedStyle(node).maskImage,
      height: node.getBoundingClientRect().height,
    }))
  // No scrollbar to say there is more: the far edge fades instead.
  const before = await read()
  expect(before.over).toBe(true)
  // Chromium writes the shade's way in degrees: 90 fades the far end, 270 the near.
  expect(before.mask).toMatch(/^linear-gradient\(90deg, rgb\(0, 0, 0\) calc/)
  // A press the shade cuts is brought clear of it when Tab reaches it.
  const cut = await strip.evaluate((node) => {
    const edge = node.getBoundingClientRect().right - 32
    const presses = [...node.querySelectorAll("button")]
    return presses.findIndex(
      (one, i) => i < presses.length - 1 && one.getBoundingClientRect().right > edge,
    )
  })
  expect(cut).toBeGreaterThan(-1)
  const middle = strip.locator("button").nth(cut)
  await middle.focus()
  await expect
    .poll(async () => {
      const [press, box] = [(await middle.boundingBox())!, (await strip.boundingBox())!]
      return box.x + box.width - (press.x + press.width)
    })
    .toBeGreaterThanOrEqual(31)
  // The last press is in the Tab order too; there the strip has run out, and
  // only the edge it came from is shaded.
  expect(await last.getAttribute("tabindex")).not.toBe("-1")
  await last.focus()
  await expect.poll(async () => (await read()).atEnd).toBe(true)
  expect((await read()).mask).toMatch(/^linear-gradient\(270deg, rgb\(0, 0, 0\) calc/)
  const [press, box] = [(await last.boundingBox())!, (await strip.boundingBox())!]
  expect(press.x + press.width).toBeLessThanOrEqual(box.x + box.width)
  // And the strip is the same height scrolled as at rest.
  expect((await read()).height).toBe(before.height)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})

test("an exit after a reload's HUP is the program's own, on the Overview as on Events", async ({
  page,
}) => {
  await mockContainerPage(page)
  await eventsAre(page, [
    // A HUP to reload, and a fall a moment later that it did not ask for.
    n8nEvent(2, "die", {
      exitCode: "1",
      level: "error",
      message: "automations-n8n-1 exited with status 1",
    }),
    n8nEvent(2.2, "kill", { signal: "1" }),
    // Stopped: SIGTERM, by number, answered with 143.
    n8nEvent(5, "stop"),
    n8nEvent(5.05, "die", {
      exitCode: "143",
      level: "error",
      message: "automations-n8n-1 exited with status 143",
    }),
    n8nEvent(5.1, "kill", { signal: "15" }),
  ])
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}`)
  // The Overview's Recent reads them as the Logs tab does.
  const recent = page.getByRole("list", { name: "Recent events" })
  await expect(recent.getByText("exit 1", { exact: true })).toHaveClass(/text-destructive/)
  await expect(recent.getByText("exit 143", { exact: true })).toBeVisible()
  await expect(recent.getByText("exit 143", { exact: true })).not.toHaveClass(/text-destructive/)

  await page.goto(`/docker/containers/${N8N}?tab=logs`)
  const strip = page.getByRole("tablist", { name: "Log view" })
  await expect(strip.locator("[data-slot=disruptions]")).toHaveText("1")
  await strip.getByRole("tab", { name: "Events" }).click()
  const events = page.getByRole("region", { name: "Container events" })
  await expect(events.getByText("exit 1", { exact: true })).toHaveClass(/text-destructive/)
  await expect(events.getByText("exit 143", { exact: true })).not.toHaveClass(/text-destructive/)
})

test("a stop or a restart somebody asked for is no crash, in the count or on its row", async ({
  page,
}) => {
  await mockContainerPage(page)
  const asked = (minutes: number) =>
    n8nEvent(minutes, "die", {
      exitCode: "143",
      level: "error",
      message: "automations-n8n-1 exited with status 143",
    })
  await eventsAre(page, [
    // Stopped five minutes ago: SIGTERM, answered with 143.
    n8nEvent(5, "stop"),
    asked(5.05),
    n8nEvent(5.1, "kill"),
    // Restarted ten minutes ago: one restart, not an exit as well.
    n8nEvent(10, "restart"),
    n8nEvent(10.05, "start"),
    n8nEvent(10.1, "stop"),
    asked(10.15),
    n8nEvent(10.2, "kill"),
  ])
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}?tab=logs`)

  const strip = page.getByRole("tablist", { name: "Log view" })
  const count = strip.locator("[data-slot=disruptions]")
  await expect(count).toHaveText("1")
  await expect(count).toHaveAttribute("title", "1 exit or restart in the last hour")

  await strip.getByRole("tab", { name: "Events" }).click()
  const events = page.getByRole("region", { name: "Container events" })
  const tags = events.getByText("exit 143", { exact: true })
  await expect(tags).toHaveCount(2)
  // Its status still said, but not in a crash's red.
  for (const tag of await tags.all()) await expect(tag).not.toHaveClass(/text-destructive/)
})

test("an empty record is no claim that nothing happened while the stream is not followed", async ({
  page,
}) => {
  await mockContainerPage(page)
  await eventsAre(page, [], false)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}?tab=logs`)
  await page.getByRole("tab", { name: "Events" }).click()

  await expect(page.getByText("The Docker event stream is not connected")).toHaveCount(1)
  await expect(page.getByText(/^Nothing has happened/)).toHaveCount(0)
})

test("a source picked on a moment stays picked when Output is opened again", async ({ page }) => {
  await page.clock.setFixedTime(runnerExit)
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${RUNNER}?tab=logs`)
  const strip = page.getByRole("tablist", { name: "Log view" })
  await strip.getByRole("tab", { name: "Events" }).click()
  const loop = page
    .getByRole("region", { name: "Container events" })
    .getByRole("listitem")
    .filter({ hasText: /^Restarted ×/ })
  await loop.getByRole("button", { name: "Output around this" }).click()

  const source = page.getByRole("combobox", { name: "Source" })
  await expect(source).toHaveText(/automations-runner-1/)
  await source.click()
  await page.getByRole("option", { name: "All services" }).click()
  await expect(source).toHaveText(/All services/)

  await strip.getByRole("tab", { name: "Events" }).click()
  await strip.getByRole("tab", { name: "Output" }).click()
  await expect(source).toHaveText(/All services/)
  // Still on the moment, in History.
  await expect(page.getByText(/^Around \d/)).toBeVisible()
  await expect(
    page.getByRole("navigation", { name: "Log mode" }).getByRole("button", { name: "History" }),
  ).toHaveAttribute("aria-pressed", "true")
})

test("a moment that is not today's says its day", async ({ page }) => {
  await mockContainerPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${N8N}?tab=logs`)
  await page.getByRole("tab", { name: "Events" }).click()
  // n8n's last exit, four days ago.
  await page
    .getByRole("region", { name: "Container events" })
    .getByRole("listitem")
    .filter({ hasText: "Exited cleanly" })
    .getByRole("button", { name: "Output around this" })
    .click()
  await expect(page.getByText(/^Around [A-Z][a-z]{2} \d{1,2}, \d/)).toBeVisible()
})

test("a loop's last lines stay on the exit they were opened on as it restarts", async ({
  page,
}) => {
  await mockContainerPage(page)
  // The event stream, to say the runner went round once more.
  let feed: WebSocketRoute | undefined
  await page.routeWebSocket(/\/api\/v1\/docker\/events\/stream/, (socket) => {
    feed = socket
  })
  const asked = searches(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${RUNNER}?tab=logs`)
  await page.getByRole("tab", { name: "Events" }).click()

  const events = page.getByRole("region", { name: "Container events" })
  const loop = events.getByRole("listitem").filter({ hasText: /^Restarted ×/ })
  await expect(loop.getByText(/^Restarted ×22 in/)).toBeVisible()
  await loop.getByRole("button", { name: "Last lines" }).click()
  const lines = page.getByRole("dialog", { name: "Last lines, the minute before its last exit" })
  await expect(lines).toBeVisible()
  const lastLines = () => asked.filter((one) => one.get("limit") === "20")
  await expect.poll(() => lastLines().length).toBe(1)
  const opened = lastLines()[0].get("until")

  await expect.poll(() => feed !== undefined).toBe(true)
  const runner = (seconds: number, action: string, extra: Record<string, unknown> = {}) => ({
    time: new Date(Date.now() - seconds * 1000).toISOString(),
    type: "container",
    action,
    id: RUNNER,
    name: "automations-runner-1",
    stack: "automations",
    service: "runner",
    message: `automations-runner-1 ${action}`,
    level: "info",
    source: "daemon",
    ...extra,
  })
  feed!.send(
    JSON.stringify({
      type: "events",
      data: [
        runner(2, "die", {
          exitCode: "1",
          level: "error",
          message: "automations-runner-1 exited with status 1",
        }),
        runner(4, "start"),
      ],
    }),
  )
  await expect(loop.getByText(/^Restarted ×23 in/)).toBeVisible()
  // The popover is still the minute it was opened on, not read again for the
  // next attempt, and says when that exit was now that it is not the last.
  const held = page.getByRole("dialog", {
    name: /^Last lines, the minute before its exit at \d{1,2}:\d{2}/,
  })
  await expect(held).toBeVisible()
  // Fixed wait for a non-event: the popover is not read again for the next attempt.
  await page.waitForTimeout(500)
  expect(lastLines().map((one) => one.get("until"))).toEqual([opened])
})

test("what is open on a loop stays open as the loop goes on past the hour", async ({ page }) => {
  await mockContainerPage(page)
  const asked = searches(page)
  const lastLines = () => asked.filter((one) => one.get("limit") === "20")
  // The loop's restarts straddle the top of an hour (browsers run in UTC):
  // its row moves to the next hour's group as it goes on.
  const top = Math.floor((Date.now() - 3 * 60_000) / 3_600_000) * 3_600_000
  const runner = (at: number, action: string, extra: Record<string, unknown> = {}) => ({
    time: new Date(at).toISOString(),
    type: "container",
    action,
    id: RUNNER,
    name: "automations-runner-1",
    stack: "automations",
    service: "runner",
    message: `automations-runner-1 ${action}`,
    level: "info",
    source: "daemon",
    ...extra,
  })
  const cycle = (at: number) => [
    runner(at, "die", {
      exitCode: "1",
      level: "error",
      message: "automations-runner-1 exited with status 1",
    }),
    runner(at + 2_000, "start"),
  ]
  await page.route(/\/api\/v1\/docker\/events(\?|$)/, (route) =>
    route.fulfill({
      json: {
        listening: true,
        since: new Date(top - 3_600_000).toISOString(),
        buffered: 6,
        events: [-90_000, -60_000, -30_000].flatMap((d) => cycle(top + d)).reverse(),
      },
    }),
  )
  let feed: WebSocketRoute | undefined
  await page.routeWebSocket(/\/api\/v1\/docker\/events\/stream/, (socket) => {
    feed = socket
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/docker/containers/${RUNNER}?tab=logs`)
  await page.getByRole("tab", { name: "Events" }).click()

  const events = page.getByRole("region", { name: "Container events" })
  const loop = events.getByRole("listitem").filter({ hasText: /^Restarted ×/ })
  await expect(loop.getByText(/^Restarted ×3 in/)).toBeVisible()
  await loop.getByRole("button", { name: "Last lines" }).click()
  await expect(
    page.getByRole("dialog", { name: "Last lines, the minute before its last exit" }),
  ).toBeVisible()
  const output = page.getByRole("dialog").getByText(/Pruned 214 executions/)
  await expect(output).toBeVisible()
  expect(lastLines()).toHaveLength(1)

  await expect.poll(() => feed !== undefined).toBe(true)
  feed!.send(JSON.stringify({ type: "events", data: cycle(top + 5_000).reverse() }))
  await expect(loop.getByText(/^Restarted ×4 in/)).toBeVisible()
  // Drawn under the next hour now, and still open on the exit it was opened on.
  await expect(
    page.getByRole("dialog", { name: /^Last lines, the minute before its exit at \d{1,2}:\d{2}/ }),
  ).toBeVisible()
  // Moving the row must not discard an exit's output and read it again.
  await expect(output).toBeVisible()
  expect(lastLines()).toHaveLength(1)
  // Closed, it stays closed when the loop goes round once more.
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  feed!.send(JSON.stringify({ type: "events", data: cycle(top + 35_000).reverse() }))
  await expect(loop.getByText(/^Restarted ×5 in/)).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
})
