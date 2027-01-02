import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test"
import { json, mockProject, now } from "./deploy-fixture"
import { PG, mockLensLogs, sources, type LensMocks } from "./logs-lens-fixture"
import { expectPressBox, expectPressBoxes } from "./press-box"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { risen } from "./risen"
import { fadedText } from "./faded"

/**
 * `/logs` reading a source through its lens: the lines by what they record,
 * a record's continuation folded under it, a repeat counted rather than
 * printed, the lens's questions one press each and sent to the server, a line
 * opened where it is, and Insights ranking what the window adds up to. The
 * lens's own rules are unit-tested (`src/lib/log/lenses.test.js`,
 * `log-insights.test.js`); this checks what reaches the reader and what
 * reaches the server.
 */

const pgLog = `/logs?source=${encodeURIComponent(PG)}`

/** The questions about lines: the lens's readings ask for counts (`limit=1`) each minute. */
const lineSearches = (mocks: LensMocks) => mocks.searches.filter((s) => s.get("limit") !== "1")

test("EOF releases the held batch, retires Pause and reconnects only when asked", async ({
  page,
}) => {
  const connections: WebSocketRoute[] = []
  await mockLensLogs(page, (socket) => {
    connections.push(socket)
  })
  await page.goto(pgLog)
  const state = page.locator("[data-slot=status]").filter({ hasText: "Log stream:" })
  const pulse = state.locator(".animate-breathe")
  const lines = page.getByLabel("Log lines")
  const pause = page.getByRole("button", { name: "Pause", exact: true })
  const reconnect = page.getByRole("button", { name: "Reconnect", exact: true })
  const send = (type: string, data?: unknown) =>
    connections.at(-1)!.send(JSON.stringify({ type, data, ts: Date.now() }))
  const first = { text: "first batch" }
  const last = { text: "last batch" }

  // A transport can be open before the source accepts the request.
  await expect.poll(() => connections.length).toBe(1)
  await expect(state).toContainText("Connecting")
  await expect(pause).toHaveCount(0)
  send("meta", { lens: "postgres" })
  send("logs", [first])
  await expect(lines).toContainText(first.text)
  await expect(state).toContainText("Live")
  await expect(pulse).toHaveCount(1)
  await pause.click()
  await expect(state).toContainText("Paused")
  await expect(pulse).toHaveCount(0)
  send("logs", [last])
  send("eof")
  await expect(state).toContainText("Stopped")
  await expect(lines).toContainText(last.text)
  await expect(pulse).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Pause|Resume|Live)$/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Time window:/ })).toHaveText("Latest lines")
  await expect(reconnect).toBeInViewport()
  expect(connections).toHaveLength(1)

  await reconnect.click()
  await expect.poll(() => connections.length).toBe(2)
  await expect(state).toContainText("Connecting")
  await expect(pause).toHaveCount(0)
  send("meta", { lens: "postgres" })
  send("logs", [first, last, { text: "new batch" }])
  await expect(lines).toContainText("new batch")
  await expect(lines.locator("[data-row-key]")).toHaveCount(3)
  await expect(state).toContainText("Live")
  await expect(pause).toBeVisible()
  await expect(reconnect).toHaveCount(0)

  // A transport drop, unlike EOF, is retried automatically.
  await connections[1].close()
  await expect.poll(() => connections.length).toBe(3)
  await expect(state).toContainText("Connecting")
  await expect(pause).toHaveCount(0)
  send("meta", { lens: "postgres" })
  await expect(state).toContainText("Live")
})

test.describe("the touch log workbench", () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true })

  test("tapping the left edge of Stream keeps the sources open", async ({ page }) => {
    await mockLensLogs(page)
    await page.goto(`${pgLog}&mode=search`)
    const toggle = page.getByRole("button", { name: "Hide the sources" })
    const stream = page.getByRole("button", { name: "Stream", exact: true })
    await expect(stream).toHaveAttribute("aria-pressed", "false")
    await expectPressBox(toggle)

    // The toggle's press area used to cover the first four pixels of Stream.
    const box = (await stream.boundingBox())!
    await page.touchscreen.tap(Math.floor(box.x) + 2, Math.floor(box.y + box.height / 2))
    await expect(stream).toHaveAttribute("aria-pressed", "true")
    await expect(toggle).toBeVisible()
  })

  test("touch targets keep neighboring event filters separate in Logs Insights", async ({
    page,
  }) => {
    const mocks = await mockLensLogs(page)
    await page.goto(`${pgLog}&mode=insights`)
    const events = page.getByRole("button", { name: /^Only lines where event is / })
    await expect(events).toHaveCount(5)
    await events
      .nth(2)
      .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await expectPressBoxes(events)

    // A tap near the bottom of checkpoint used to pick the following event,
    // authorized. Use a whole pixel so Chromium cannot round into the next row.
    const checkpoint = page.getByRole("button", { name: "Only lines where event is checkpoint" })
    const box = (await checkpoint.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, Math.floor(box.y + box.height / 2 + 21))
    await expect
      .poll(() => mocks.searches.find((s) => s.getAll("f").includes("event:checkpoint")))
      .toBeTruthy()
  })

  test("touch targets keep the log match controls separate from clear and search", async ({
    page,
  }) => {
    await mockLensLogs(page)
    await page.goto(pgLog)
    const regex = page.getByRole("button", { name: "Regular expression", exact: true })
    const matchCase = page.getByRole("button", { name: "Match case", exact: true })
    const group = page.locator("[data-slot=input-group]", { has: regex })
    await expectPressBoxes(group.getByRole("button"))
    await page.getByRole("textbox", { name: "Filter the stream" }).fill("checkpoint")
    await regex.tap()
    await expect(regex).toHaveAttribute("aria-pressed", "true")
    await expect(matchCase).toHaveAttribute("aria-pressed", "false")
    await matchCase.tap()
    await expect(matchCase).toHaveAttribute("aria-pressed", "true")
    await page.getByRole("button", { name: "History", exact: true }).tap()
    await expect(group.getByRole("button", { name: "Search", exact: true })).toBeEnabled()
    await expect(group.getByRole("button", { name: "Clear the search" })).toBeVisible()
    for (const viewport of [
      { width: 844, height: 390 },
      { width: 1366, height: 1024 },
    ]) {
      await page.setViewportSize(viewport)
      await group.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      await expectPressBoxes(group.getByRole("button"))
    }
  })

  async function shortStream(page: Page) {
    await page.setViewportSize({ width: 568, height: 320 })
    await mockLensLogs(page, (socket) => {
      socket.send(
        JSON.stringify({
          type: "logs",
          data: Array.from({ length: 12 }, (_, i) => ({ text: `checkpoint ${i}`, level: "info" })),
          ts: Date.now(),
        }),
      )
    })
    await page.goto(pgLog)
    const lines = page.getByLabel("Log lines")
    const latest = lines.locator("[data-row-key]").last()
    await expect(latest).toContainText("checkpoint 11")
    return { lines, latest, mode: page.getByRole("combobox", { name: "Log mode" }) }
  }

  test("short touch Logs keeps the latest lines and the controls in reach", async ({ page }) => {
    const { lines, latest, mode } = await shortStream(page)
    const pane = page.getByRole("navigation", { name: "Logs", exact: true })
    const controls = page.getByRole("button", {
      name: /^(Source details for postgresql.*|Export|Time window: Latest lines|Filters|Pause|View)$/,
    })
    const search = page.getByRole("textbox", { name: "Filter the stream" })
    for (const viewport of [
      { width: 568, height: 320 },
      { width: 667, height: 375 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport)
      await expect.poll(() => lines.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(88)
      await expectPressBox(latest)
      await expect(controls).toHaveCount(6)
      await expectPressBoxes(controls.or(mode).or(search))
      await expectPressBoxes(pane.getByRole("button"))
      expect(await lines.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }

    await lines.evaluate((el) => {
      el.scrollTop = 0
    })
    const jump = page.getByRole("button", { name: "Jump to the end" })
    await expectPressBox(jump)
    // The tail follows a resize only if the reader was already following.
    await page.setViewportSize({ width: 667, height: 375 })
    await expectPressBox(jump)
    await expect(lines.getByText("checkpoint 0", { exact: true })).toBeInViewport()
    await jump.tap()
    await expectPressBox(latest)
  })

  test("short touch Logs opens the timeline on its own screen and returns to the stream", async ({
    page,
  }) => {
    const { latest, mode } = await shortStream(page)
    const window = page.getByRole("button", { name: /^Time window:/ })
    await window.tap()
    await page.getByRole("button", { name: "6 hours", exact: true }).tap()
    await expect(mode).toHaveText("History")
    const timeline = page.getByRole("button", { name: "Timeline", exact: true })
    await expectPressBox(timeline)
    await timeline.tap()
    const chart = page.getByRole("dialog", { name: "Timeline" })
    await expectPhoneScreen(chart, "task", 568, 320)
    await expectPressBox(chart.getByRole("button", { name: "Close", exact: true }))
    await page.keyboard.press("Escape")
    await expect(chart).toBeHidden()
    await window.tap()
    await page.getByRole("button", { name: "Latest lines", exact: true }).tap()
    await expect(mode).toHaveText("Stream")
    await expectPressBox(latest)
    await latest.tap()
    await expect(latest).toHaveAttribute("aria-current", "true")
  })

  test("short touch Logs keeps the source, filter and paused stream through pane changes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 844, height: 390 })
    const mocks = await mockLensLogs(page)
    await page.goto(pgLog)
    const pause = page.getByRole("button", { name: "Pause", exact: true })
    await expect(pause).toBeVisible()
    const search = page.getByRole("textbox", { name: "Filter the stream" })
    await search.fill("checkpoint")
    await expect.poll(() => mocks.sockets.at(-1)?.get("q")).toBe("checkpoint")
    await pause.tap()
    const before = mocks.sockets.length
    const pane = page.getByRole("navigation", { name: "Logs", exact: true })
    await pane.getByRole("button", { name: "Sources" }).tap()
    await expect(page.getByLabel("Log lines")).toBeHidden()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByLabel("Log sources")).toBeVisible()
    await pane.getByRole("button", { name: "Log", exact: true }).tap()
    await page.setViewportSize({ width: 568, height: 320 })
    await expect(search).toHaveValue("checkpoint")
    await expectPressBox(page.getByRole("button", { name: "Resume", exact: true }))
    expect(mocks.sockets).toHaveLength(before)
    const details = page.getByRole("button", { name: /^Source details for postgresql/ })
    await details.tap()
    const source = page.getByRole("dialog", { name: "Source details" })
    await expectPhoneScreen(source, "task", 568, 320)
    await expect(source).toContainText(PG.slice(5))
    await page.keyboard.press("Escape")
    await expect(details).toBeFocused()
    await expect(search).toHaveValue("checkpoint")
    expect(mocks.sockets).toHaveLength(before)
    await page.getByRole("button", { name: "Export", exact: true }).tap()
    const download = page.getByRole("link", { name: "Download" })
    await expect(download).toHaveAttribute("href", /\/logs\/download/)
    const params = new URL((await download.getAttribute("href"))!, page.url()).searchParams
    expect(params.get("source")).toBe(PG)
    expect(params.get("q")).toBe("checkpoint")
    await page.keyboard.press("Escape")
    await pane.getByRole("button", { name: "Sources" }).tap()
    await page.getByLabel("Log sources").getByRole("button").filter({ hasText: "syslog" }).tap()
    await expect(page.getByRole("button", { name: "Source details for syslog" })).toBeInViewport()
    await expect.poll(() => mocks.sockets.at(-1)?.get("source")).toBe("file:/var/log/syslog")
  })
})

test.describe("the phone log workbench", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("journal unit search returns to Filters or opens the chosen unit", async ({ page }) => {
    const mocks = await mockLensLogs(page)
    await page.route("**/api/v1/logs/sources", (route) =>
      json(route, {
        ...sources,
        units: [
          { name: "cron.service", description: "Scheduler", active: "active" },
          { name: "nginx.service", description: "Web server", active: "active" },
        ],
      }),
    )
    await page.goto("/logs?source=journal%3A")
    const filters = page.getByRole("button", { name: "Filters", exact: true })
    await filters.tap()
    const sheet = page.getByRole("dialog", { name: "Filters" })
    const unit = sheet.getByRole("button", { name: "Unit", exact: true })
    await unit.tap()
    const picker = page.getByRole("dialog", { name: "Find a unit" })
    await expectPhoneScreen(picker, "task", 390, 844)
    const search = picker.getByPlaceholder("Find a unit…")
    await expect(search).toBeFocused()
    await search.fill("cron")
    const close = await expectPhoneBack(picker, "Close")
    await close.tap()
    await expect(unit).toBeFocused()
    await expect(unit).toHaveText("Every unit")

    await unit.tap()
    await search.fill("web server")
    await picker.getByRole("option", { name: /nginx\.service/ }).tap()
    await expect.poll(() => mocks.sockets.at(-1)?.get("source")).toBe("journal:nginx.service")
    await filters.tap()
    await expect(unit).toHaveText("nginx.service")
  })

  test("a dense timeline keeps every spike in view and zooms only the tapped interval", async ({
    page,
  }) => {
    await mockLensLogs(page)
    const start = (minute: number) => new Date(Date.UTC(2026, 8, 27, 10, minute)).toISOString()
    const histogram = Array.from({ length: 60 }, (_, i) => {
      const total = i === 59 ? 20 : 1
      return { start: start(i), total, counts: { slow: total } }
    })
    const windows: URLSearchParams[] = []
    await page.route(
      (url) =>
        url.pathname === "/api/v1/logs/search" &&
        url.searchParams.get("facets")?.split(",").includes("pattern") === true,
      (route) => {
        windows.push(new URL(route.request().url()).searchParams)
        return json(route, {
          lines: [],
          scanned: 79,
          matched: 79,
          complete: true,
          files: [],
          histogram,
          histogramBy: "event",
          bucketSeconds: 60,
          tookMillis: 1,
        })
      },
    )
    await page.goto(`${pgLog}&mode=insights`)
    const chart = page.getByRole("group", { name: "Events over time" })
    const columns = chart.getByRole("button")
    await expect(columns).toHaveCount(60)
    await chart.evaluate((el) => el.scrollIntoView({ block: "center" }))
    const overview = page.locator("[data-slot=log-overview]")
    const bars = overview.locator(":scope > div")
    await expect(bars).toHaveCount(60)
    await expect(bars.last()).toBeInViewport({ ratio: 1 })
    await expect(bars.last().locator("span")).toHaveCSS("height", "20px")
    await expect(columns.last()).not.toBeInViewport()
    await expectPressBox(columns.first())
    await expect(page.getByText(/^Swipe · 1–\d+ of 60$/)).toBeVisible()

    // Keyboard focus must reveal even the last interval without zooming.
    await columns.nth(58).focus()
    await page.keyboard.press("Tab")
    await expect(columns.last()).toBeFocused()
    await expectPressBox(columns.last())
    await expect(page.getByText(/^Swipe · \d+–60 of 60$/)).toBeVisible()
    expect(windows.some((params) => params.has("until"))).toBe(false)
    const last = (await columns.last().boundingBox())!
    await page.touchscreen.tap(Math.ceil(last.x + last.width / 2 - 21), last.y + last.height / 2)
    await expect.poll(() => windows.at(-1)?.get("since")).toBe(start(59))
    expect(windows.at(-1)?.get("until")).toBe(start(60))
  })

  test("at 200% text the filter, pane controls and stream remain usable", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 770 })
    await mockLensLogs(page)
    await page.goto(pgLog)
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const lines = page.getByLabel("Log lines")
    const filter = page.getByLabel("Filter the stream")
    await expect(lines).toBeVisible()
    await risen(page)
    expect((await lines.boundingBox())!.height).toBeGreaterThan(150)
    await filter.fill("postgres")
    const clear = page.getByRole("button", { name: "Clear the search" })
    await expect(clear).toBeVisible()
    expect((await filter.boundingBox())!.width).toBeGreaterThan(80)
    await clear.tap()
    await expect(filter).toHaveValue("")
    await page.getByRole("button", { name: "View", exact: true }).tap()
    await expectPhoneScreen(page.getByRole("menu"), "destinations", 320, 770)
    await expect(page.getByRole("menuitem", { name: "Copy all lines" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(lines).toBeInViewport()
  })

  test("the log has first claim on the screen and every control is still reachable", async ({
    page,
  }) => {
    const streams: WebSocketRoute[] = []
    await mockLensLogs(page, (socket) => {
      streams.push(socket)
      socket.send(
        JSON.stringify({
          type: "logs",
          data: [
            { text: "first message", timestamp: "2026-09-27T10:00:00Z", level: "info" },
            { text: "a".repeat(160), timestamp: "2026-09-27T10:00:01Z", level: "error" },
          ],
          ts: Date.now(),
        }),
      )
    })
    await page.goto(pgLog)
    const lines = page.getByLabel("Log lines")
    const message = lines.getByText("first message", { exact: true })
    await expect(message).toBeInViewport()
    await risen(page)
    // The name, the panes and the filters stand above the first line; nothing else may.
    expect((await message.boundingBox())!.y).toBeLessThan(310)
    expect((await lines.boundingBox())!.height).toBeGreaterThan(400)
    expect(await lines.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await expect(page.getByRole("button", { name: "Export", exact: true })).toBeInViewport()
    const details = page.getByRole("button", { name: /^Source details for postgresql/ })
    await details.tap()
    const source = page.getByRole("dialog", { name: "Source details" })
    await expectPhoneScreen(source, "task", 390, 844)
    await expect(source).toContainText("/var/log/postgresql/postgresql-16-main.log")
    await expect(source).toContainText("3 rotated")
    const close = await expectPhoneBack(source, "Close")
    await close.tap()
    await expect(details).toBeFocused()

    const filters = page.getByRole("button", { name: /^Filters\b/ })
    await filters.tap()
    const sheet = page.getByRole("dialog", { name: "Filters" })
    await expect(sheet.getByRole("group", { name: "Levels" })).toBeVisible()
    await expect(sheet.getByRole("button", { name: /^Fields/ })).toBeVisible()
    await sheet.getByRole("button", { name: /^Slow\b/ }).tap()
    await sheet.getByRole("switch", { name: "Match case" }).tap()
    await sheet.getByRole("button", { name: "Done" }).tap()
    await expect(filters).toContainText("2")
    await expect.poll(() => new URL(streams.at(-1)!.url()).searchParams.get("f")).toBe("event:slow")
    await expect
      .poll(() => new URL(streams.at(-1)!.url()).searchParams.get("ignoreCase"))
      .toBe("false")

    await page.getByRole("button", { name: "View", exact: true }).tap()
    await expectPhoneScreen(page.getByRole("menu"), "destinations", 390, 844)
    await expect(page.getByRole("menuitemcheckbox", { name: "Wrap" })).toBeChecked()
    await expect(page.getByRole("menuitem", { name: "Copy all lines" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Clear lines" })).toBeVisible()
    await expect(page.getByRole("menuitemradio", { name: "Local time" })).toBeChecked()
    await page.keyboard.press("Escape")

    const mode = page.getByRole("combobox", { name: "Log mode" })
    await expect(mode).toHaveText("Stream")
    await page.getByRole("button", { name: "Time window: Latest lines" }).tap()
    await page.getByRole("button", { name: "6 hours", exact: true }).tap()
    await expect(mode).toHaveText("History")
    await expect(page.getByRole("button", { name: "Timeline" })).toHaveAttribute(
      "aria-expanded",
      "false",
    )
    await mode.tap()
    const modes = page.getByRole("dialog", { name: "Log mode" })
    await expect.poll(() => modes.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 })
    await modes.getByRole("button", { name: "Back", exact: true }).tap()
    await expect(mode).toBeFocused()
    await expect(mode).toHaveText("History")
    await mode.tap()
    await modes.getByRole("option", { name: "Stream", exact: true }).tap()
    await expect(message).toBeInViewport()
  })
})

test("native log export discloses its cap, scan limit and implicit journal window", async ({
  page,
}) => {
  await mockLensLogs(page)
  await page.goto("/logs?source=journal%3A")
  await page.getByRole("button", { name: "Export", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("first 20,000 selected lines")
  await expect(dialog).toContainText("five-minute scan limit")
  await expect(dialog).toContainText("last 48 hours")
  await expect(dialog).toContainText("downloaded file records caps")
  await expect(dialog).not.toContainText("every line, on disk")
  await expect(dialog.getByRole("combobox", { name: "Window" })).toContainText("Available history")
})

test("custom log export validates native extended years and date order without crashing", async ({
  page,
}) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await mockLensLogs(page)
  await page.goto(pgLog)
  await page.getByRole("button", { name: "Export", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("combobox", { name: "Window" }).click()
  await page.getByRole("option", { name: "Custom range", exact: true }).click()
  await expect(dialog.getByRole("button", { name: "Download", exact: true })).toBeDisabled()
  const from = dialog.getByLabel("From", { exact: true })
  // The second day of the year, so the instant it names is past 9999 in the
  // browser's own zone as much as in UTC: the window's year is judged in UTC,
  // and local midnight on the first is still 9999 anywhere east of it.
  const input = await from.evaluate((element) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    setter.call(element, "10000-01-02T00:00")
    element.dispatchEvent(new Event("input", { bubbles: true }))
    element.dispatchEvent(new Event("change", { bubbles: true }))
    return (element as HTMLInputElement).value
  })
  expect(input).toBe("10000-01-02T00:00")
  await expect(dialog.getByText("Log windows support years up to 9999.")).toBeVisible()
  await expect(from).toHaveAttribute("aria-invalid", "true")
  await expect(dialog.getByRole("button", { name: "Download", exact: true })).toBeDisabled()
  await expect(page.getByText("This page stopped rendering")).toHaveCount(0)
  await from.fill("2026-10-14T12:00")
  await dialog.getByLabel("To", { exact: true }).fill("2026-10-14T11:00")
  await expect(
    dialog.getByText("The start of the log window must be before its end."),
  ).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Download", exact: true })).toBeDisabled()
  await dialog.getByLabel("To", { exact: true }).fill("2026-10-14T13:00")
  await expect(dialog.getByRole("link", { name: "Download", exact: true })).toBeVisible()
  const href = await dialog
    .getByRole("link", { name: "Download", exact: true })
    .getAttribute("href")
  // The fields are local time in the browser's zone, so the instant they
  // name is read there too, rather than written as the UTC string it is only
  // in UTC.
  const since = await page.evaluate(() => new Date(2026, 9, 14, 12, 0).toISOString())
  expect(new URL(href!, page.url()).searchParams.get("since")).toBe(since)
  expect(errors).toEqual([])
})

test("the shared log time window disables Apply for unsupported native years", async ({ page }) => {
  await mockLensLogs(page)
  await page.goto(pgLog)
  await page.getByRole("button", { name: /^Time window:/ }).click()
  // The second day, for the same reason as above: past 9999 in any zone.
  await page.locator("#window-from").evaluate((element) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    setter.call(element, "10000-01-02T00:00")
    element.dispatchEvent(new Event("input", { bubbles: true }))
    element.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await expect(page.getByText("Log windows support years up to 9999.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeDisabled()
})

test("a lensed log reads as its events, folds a record and counts a repeat", async ({ page }) => {
  await mockLensLogs(page)
  await page.goto(pgLog)
  const lines = page.getByLabel("Log lines")

  // The event word takes the level's place, in its verdict's colour.
  await expect(lines.getByText("deadlock", { exact: true })).toHaveClass(/text-destructive/)
  await expect(lines.getByText("slow", { exact: true })).toHaveClass(/text-warning/)
  await expect(lines.getByText("auth failed", { exact: true })).toBeVisible()

  // Three checkpoints in a row are one line that says how many.
  await expect(lines.getByText("×3", { exact: true })).toBeVisible()

  // The deadlock's six continuation lines: three shown, the rest one press away.
  const fold = lines.getByRole("button", { name: "3 more lines" })
  await expect(fold).toBeVisible()
  await expect(lines.getByText(/while updating tuple/)).toHaveCount(0)
  await fold.click()
  await expect(lines.getByText(/while updating tuple/)).toBeVisible()
  await expect(lines.getByRole("button", { name: "Fold the last 3" })).toBeVisible()
})

test("a quick view and a field's value narrow the stream on the server", async ({ page }) => {
  const mocks = await mockLensLogs(page)
  await page.goto(pgLog)
  await expect(page.getByLabel("Log lines").getByText("slow", { exact: true })).toBeVisible()
  expect(mocks.sockets.at(-1)?.getAll("f")).toEqual([])

  const slow = page.getByRole("button", { name: /^Slow\b/ })
  await slow.click()
  await expect(slow).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => mocks.sockets.at(-1)?.getAll("f")).toEqual(["event:slow"])
  await expect(page).toHaveURL(/[?&]f=event%3Aslow/)

  await page.getByRole("button", { name: /^Fields/ }).click()
  await page.getByRole("option", { name: /^postgres/ }).click()
  await expect
    .poll(() => mocks.sockets.at(-1)?.getAll("f"))
    .toEqual(["event:slow", "user:postgres"])
  await page.keyboard.press("Escape")
  // The question is no longer the quick view's, so it shows as what it is.
  await expect(page.getByRole("button", { name: "Clear the user filter" })).toBeVisible()
  await expect(slow).toHaveAttribute("aria-pressed", "false")
  expect(lineSearches(mocks)).toHaveLength(0)
})

test("a value that is left out and the lines around a match step back in ink, not in opacity", async ({
  page,
}) => {
  await mockLensLogs(page)
  await page.goto(`${pgLog}&f=user%3A%21postgres`)
  await expect(page.getByLabel("Log lines").getByText("slow", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: /^Fields/ }).click()
  const left = page.getByRole("option", { name: /^postgres/ })
  await expect(left.getByText("postgres", { exact: true })).toHaveCSS("opacity", "1")
  await expect(left.locator(".line-through")).toHaveCount(1)
  expect(await fadedText(page)).toEqual([])
  await page.keyboard.press("Escape")

  // Every line but the last is there for the one beside it.
  await page.route("**/api/v1/logs/search**", async (route) => {
    await route.fulfill({
      json: {
        lines: [
          { text: "connection received", level: "info", timestamp: "2026-09-27T10:00:58Z" },
          { text: "could not open file", level: "error", timestamp: "2026-09-27T10:00:59Z" },
          { text: "checkpoint starting", level: "info", timestamp: "2026-09-27T10:01:00Z" },
        ].map((line, at) => ({ ...line, context: at < 2 })),
        scanned: 3,
        matched: 1,
        truncated: false,
        complete: true,
        files: [],
        histogram: [],
        tookMillis: 1,
      },
    })
  })
  await page.goto(`${pgLog}&mode=search`)
  const lines = page.getByLabel("Log lines")
  const beside = lines.getByText("could not open file")
  const match = lines.getByText("checkpoint starting")
  await expect(beside).toBeVisible()
  const ink = (line: Locator) => line.evaluate((el) => getComputedStyle(el).color)
  expect(await ink(beside)).not.toBe(await ink(match))
  expect(await fadedText(page)).toEqual([])
})

test("paused, a new question's lines are held, and the pane says so rather than that none match", async ({
  page,
}) => {
  await mockLensLogs(page)
  await page.goto(pgLog)
  const lines = page.getByLabel("Log lines")
  await expect(lines.getByText("slow", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Pause" }).click()
  await page.getByRole("button", { name: /^Slow\b/ }).click()
  await expect(lines.getByText(/ lines? arrived while paused$/)).toBeVisible()
  await expect(page.getByText("Nothing in the recent window matches")).toHaveCount(0)
  await lines.getByRole("button", { name: "Resume" }).click()
  await expect(lines.getByText("slow", { exact: true })).toBeVisible()
})

test("a line opens in place, and the lines around it are two searches either side", async ({
  page,
}) => {
  const mocks = await mockLensLogs(page)
  await page.goto(pgLog)
  await page.getByLabel("Log lines").getByText("slow", { exact: true }).click()

  // The values the lens read, each a press from narrowing to it.
  await expect(page.getByRole("button", { name: "Only lines where user is postgres" })).toHaveCount(
    1,
  )
  await expect(page.getByRole("button", { name: "Only this event" })).toBeVisible()
  // Nothing is fetched for the context until it is asked for.
  expect(lineSearches(mocks)).toHaveLength(0)

  await page.getByRole("button", { name: "Lines around this" }).click()
  await expect.poll(() => lineSearches(mocks).length).toBe(2)
  const before = lineSearches(mocks).find((s) => s.has("until"))!
  const after = lineSearches(mocks).find((s) => s.get("order") === "asc")!
  expect(before.get("until")).toBe("2026-09-27T10:01:03.221Z")
  expect(before.get("limit")).toBe("25")
  expect(after.get("since")).toBe("2026-09-27T10:01:03.221Z")
  expect(after.get("limit")).toBe("25")
  for (const search of [before, after]) {
    expect(search.get("source")).toBe(PG)
    expect(search.has("f")).toBe(false)
    expect(search.has("levels")).toBe(false)
    expect(search.has("q")).toBe(false)
  }
  await expect(page.getByText("4 lines", { exact: true })).toBeVisible()

  await page.keyboard.press("Escape")
})

test("a pointer can still drag across the full log timeline", async ({ page }) => {
  const mocks = await mockLensLogs(page)
  await page.goto(`${pgLog}&mode=search`)
  const chart = page.getByRole("group", { name: "Matches over time" })
  const columns = chart.getByRole("button")
  await expect(columns).toHaveCount(4)
  await expect(page.locator("[data-slot=log-overview]")).toHaveCount(0)
  await columns.first().hover()
  await page.mouse.down()
  await columns.last().hover()
  await page.mouse.up()
  await expect.poll(() => lineSearches(mocks).at(-1)?.get("since")).toBe("2026-09-27T10:00:00.000Z")
  expect(lineSearches(mocks).at(-1)?.get("until")).toBe("2026-09-27T10:08:00.000Z")
})

test("Insights ranks the window's values and a press narrows it in place", async ({ page }) => {
  const mocks = await mockLensLogs(page)
  await page.goto(`${pgLog}&mode=insights`)
  const insights = page.getByRole("button", { name: "Insights", exact: true })
  await expect(insights).toHaveAttribute("aria-pressed", "true")

  // A list per key the lens ranks — events, levels, users, databases,
  // clients, applications, codes — but not the query shape, which is read
  // through its group's sample.
  await expect(page.getByRole("heading", { name: "Events", exact: true })).toBeVisible()
  // Each as figures and shares rather than a bar per row, as the request
  // record's lists are; the events and the levels each a whole, in one strip.
  // A group of one or two values is ranked lines too, not a framed table over a row (D7):
  // every table left holds three rows or more.
  await expect(page.locator("[data-slot=rank-list]")).toHaveCount(11)
  for (const rows of await page
    .locator("table")
    .evaluateAll((tables) => tables.map((table) => table.querySelectorAll("tbody tr").length)))
    expect(rows).toBeGreaterThanOrEqual(3)
  await expect(page.locator("[data-slot=bar-list]")).toHaveCount(0)
  await expect(page.locator("[data-slot=split-bar]")).toHaveCount(2)
  await expect(page.getByRole("heading", { name: "Query shape" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Statement time" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Slow statements" })).toBeVisible()
  await expect(page.getByText(/JOIN customers c ON/)).toBeVisible()
  await expect(page.getByRole("heading", { name: "Patterns" })).toBeVisible()
  // Insights opens on what the window adds up to, in words: its lines, the
  // errors and warnings among them, its busiest minute and the clients that
  // spoke. The measure's tail is the block under the chart, not a tile that
  // said its p95 a second time. The lens's own readings stay the chips' counts.
  const tiles = page.getByTestId("insights-readings").locator("[data-slot=reading-line]")
  await expect(tiles).toHaveCount(5)
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.getByTestId("insights-readings").getByRole("img")).toHaveCount(0)
  await expect(tiles.filter({ hasText: "Errors" })).toContainText("2")
  await expect(tiles.filter({ hasText: "Warnings" })).toContainText("Nothing to look at")
  await expect(tiles.filter({ hasText: "Client" })).toContainText("busiest 172.18.0.5")
  await expect(tiles.filter({ hasText: "p95" })).toHaveCount(0)

  const overview = mocks.searches.find((s) => s.get("facets")?.includes("pattern"))!
  expect(overview.get("limit")).toBe("1")
  expect(overview.get("measure")).toBe("duration_ms")
  expect(overview.get("histogramBy")).toBe("event")
  const slowGroup = mocks.searches.find((s) => s.get("facets") === "fp")!
  expect(slowGroup.get("facetLimit")).toBe("20")
  expect(slowGroup.get("sample")).toBe("query")
  expect(slowGroup.getAll("f")).toEqual(["event:slow"])

  const asked = mocks.searches.length
  await page.getByRole("button", { name: "Only lines where user is postgres" }).click()
  await expect
    .poll(() =>
      mocks.searches
        .slice(asked)
        .find((s) => s.get("facets") === "fp")
        ?.getAll("f"),
    )
    .toEqual(["event:slow", "user:postgres"])
  await expect(insights).toHaveAttribute("aria-pressed", "true")
  await expect(page).toHaveURL(/mode=insights/)
  await expect(page.getByRole("button", { name: "Clear the user filter" })).toBeVisible()
})

test("an Insights filter keeps its selection under the pointer and clears on Space", async ({
  page,
}) => {
  const mocks = await mockLensLogs(page)
  await page.goto(`${pgLog}&mode=insights`)
  const readings = page.getByTestId("insights-readings")
  const row = readings.locator("[data-slot=reading-line]", { hasText: "Errors" })
  const errors = readings.getByRole("button", { name: "Show only the errors", exact: true })
  const fill = () =>
    row.evaluate(async (node) => {
      await Promise.allSettled(node.getAnimations().map((animation) => animation.finished))
      return getComputedStyle(node).backgroundColor
    })
  const levels = () =>
    mocks.searches.findLast((params) => params.get("facets")?.includes("pattern"))?.get("levels")

  await expect(errors).toHaveAttribute("aria-pressed", "false")
  await expect(readings.getByRole("button")).toHaveCount(2)
  await page.mouse.move(0, 0)
  const idle = await fill()
  await errors.hover()
  const hover = await fill()
  expect(hover).not.toBe(idle)
  await errors.click()
  await expect(errors).toHaveAttribute("aria-pressed", "true")
  await expect.poll(levels).toBe("critical,error")
  await page.mouse.move(0, 0)
  const selected = await fill()
  expect(selected).not.toBe(idle)
  expect(selected).not.toBe(hover)
  await errors.hover()
  expect(await fill()).toBe(selected)

  await errors.press("Space")
  await expect(errors).toHaveAttribute("aria-pressed", "false")
  await expect.poll(levels).toBeNull()
  expect(await fill()).toBe(hover)
})

test("a filter changes Insights' figures in place, and its readings are one height", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await mockLensLogs(page)
  let hold: (() => void) | undefined
  await page.route("**/api/v1/logs/search?**", async (route) => {
    const params = new URL(route.request().url()).searchParams
    const overview = (params.get("facets") ?? "").split(",").includes("pattern")
    if (overview && params.getAll("f").includes("user:postgres")) {
      await new Promise<void>((resolve) => (hold = resolve))
    }
    await route.fallback()
  })
  await page.goto(`${pgLog}&mode=insights`)
  const tiles = page.getByTestId("insights-readings").locator("[data-slot=reading-line]")
  await expect(tiles).toHaveCount(5)
  await risen(page)
  // Every reading is one line's height, so a figure landing moves nothing under it.
  const heights = await tiles.evaluateAll((all) =>
    all.map((line) => line.getBoundingClientRect().height),
  )
  for (const height of heights) expect(Math.abs(height - heights[0])).toBeLessThanOrEqual(0.5)
  // A list's figures end on its head's right edge.
  // The facet is a section under a plain section head; the head's right edge is the header's.
  const events = page
    .getByRole("heading", { name: "Events", exact: true })
    .locator("xpath=ancestor::section[1]")
  const head = await events.locator("header").first().boundingBox()
  const share = await events.locator("[data-slot=rank-share]").first().boundingBox()
  expect(Math.abs(share!.x + share!.width - (head!.x + head!.width))).toBeLessThanOrEqual(1)

  // Only the levels the window holds are chips, as the record's classes are.
  const levels = page.getByRole("group", { name: "Levels" })
  await expect(levels.getByRole("button")).toHaveText([/^error/, /^info/])

  const lead = tiles.first()
  await lead.evaluate((node) => node.setAttribute("data-kept", ""))
  await page.getByRole("button", { name: "Only lines where user is postgres" }).click()
  await expect.poll(() => Boolean(hold)).toBe(true)
  // While the answer is on its way the last one stays, a little quieter: no
  // skeleton, and the very same elements rather than new ones.
  await expect(page.locator("[data-slot=skeleton]")).toHaveCount(0)
  await expect(page.locator("[aria-busy=true]")).toHaveCount(1)
  await expect(page.locator("[data-kept]")).toContainText("22")
  hold!()
  await expect(page.locator("[aria-busy=true]")).toHaveCount(0)
  await expect(page.locator("[data-kept]")).toHaveCount(1)

  // A response time pressed is a floor, said as the figure it is.
  await page.getByRole("button", { name: /^19 in 20: 1\.84s/ }).click()
  await expect(page.getByRole("button", { name: "Clear the duration filter" })).toContainText(
    "≥ 1.84s",
  )
})

test("each pattern row in the table is titled by its own pattern, as the ranked lines are", async ({
  page,
}) => {
  await mockLensLogs(page)
  await page.goto(`${pgLog}&mode=insights`)
  const patterns = page
    .getByRole("heading", { name: "Patterns", exact: true })
    .locator("xpath=ancestor::section[1]")
  // Four patterns are a table; one title for every row said none of their words.
  const rows = patterns.locator("tbody tr")
  await expect(rows).toHaveCount(4)
  await expect(rows.first()).toHaveAttribute(
    "title",
    "checkpoint starting: time: show its lines in History",
  )
  const titles = await rows.evaluateAll((all) => all.map((row) => row.getAttribute("title")))
  expect(new Set(titles).size).toBe(4)
  expect(titles).toContain("deadlock detected: show its lines in History")
  // What a screen reader is given is Chrome's tree, not Playwright's reckoning
  // (which names a row by its cells): there the title is the focusable row's
  // name, read once, with no description to repeat it, and the tip on the
  // pattern's own words is not read at all.
  await rows.first().evaluate((row) => row.setAttribute("data-probe", "row"))
  await rows
    .first()
    .locator("td span[title]")
    .first()
    .evaluate((tip) => tip.setAttribute("data-probe", "tip"))
  const cdp = await page.context().newCDPSession(page)
  const { root } = await cdp.send("DOM.getDocument", { depth: -1 })
  const read = async (probe: string) => {
    const { nodeId } = await cdp.send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: `[data-probe=${probe}]`,
    })
    const { nodes } = await cdp.send("Accessibility.getPartialAXTree", {
      nodeId,
      fetchRelatives: false,
    })
    return { name: nodes[0].name?.value, description: nodes[0].description?.value }
  }
  expect(await read("row")).toEqual({
    name: "checkpoint starting: time: show its lines in History",
    description: undefined,
  })
  expect(await read("tip")).toEqual({ name: "", description: undefined })
})

test("a log whose lines carry no time or level says so rather than nothing", async ({ page }) => {
  await mockLensLogs(page)
  await page.route("**/api/v1/logs/search?**", (route) => {
    const params = new URL(route.request().url()).searchParams
    if (!(params.get("facets") ?? "").split(",").includes("pattern")) return route.fallback()
    const value = (v: string, count: number) => ({ value: v, count, errors: 0 })
    return route.fulfill({
      json: {
        lines: [],
        scanned: 17,
        matched: 3,
        truncated: false,
        complete: true,
        files: [],
        histogram: [],
        tookMillis: 0,
        facets: {
          level: { values: [value("unknown", 3)], distinct: 1, other: 0, missing: 0 },
          user: { values: [value("postgres", 3)], distinct: 1, other: 0, missing: 0 },
        },
      },
    })
  })
  await page.goto(`${pgLog}&mode=insights`)
  const readings = page.getByTestId("insights-readings")
  const busiest = readings.locator("[data-slot=reading-line]").filter({ hasText: "Busiest" })
  // Matched lines with no time have no column to be busiest: that is not
  // "nothing in the window".
  await expect(busiest).toContainText("these lines carry no time")
  // No reading has a picture to draw, so none draws an empty one.
  await expect(readings.getByRole("img")).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Events over time" })).toHaveCount(0)
  // A level list of one "other" said nothing, and so did a chip of it.
  await expect(page.getByRole("heading", { name: "Levels", exact: true })).toHaveCount(0)
  await expect(page.getByRole("group", { name: "Levels" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "User", exact: true })).toBeVisible()
})

test("the source is named over the workbench, and the strip is its views", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const mocks = await mockLensLogs(page)
  await page.goto(pgLog)

  // What is being read, as the page's opening line, with its verbs at its end.
  const identity = page.locator("[data-slot=host-identity]")
  await expect(identity.getByText("postgresql-16-main.log", { exact: true })).toBeVisible()
  await expect(identity.getByText("/var/log/postgresql/postgresql-16-main.log")).toBeVisible()
  await expect(identity.getByRole("button", { name: "Export" })).toBeVisible()
  await expect(identity.getByRole("button", { name: "Logs shortcuts" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Export" })).toHaveCount(1)

  // The strip is the views alone, from its leading edge, as a deployment's is.
  const strip = page.getByRole("navigation", { name: "Log mode" })
  const toggle = await page.getByRole("button", { name: "Hide the sources" }).boundingBox()
  const stream = await strip.getByRole("button", { name: "Stream", exact: true }).boundingBox()
  expect(stream!.x - (toggle!.x + toggle!.width)).toBeLessThan(16)

  // No tiles over the frame: the lens's readings are the counts on its row's
  // chips, at every width, and the lines keep the height.
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  const slow = page.getByRole("button", { name: /^Slow\b/ })
  await expect(slow).toContainText("4")

  // A press narrows the lines to what it counts, and a second lets it go.
  await slow.click()
  await expect.poll(() => mocks.sockets.at(-1)?.getAll("f")).toEqual(["event:slow"])
  await expect(slow).toHaveAttribute("aria-pressed", "true")
  await slow.click()
  await expect.poll(() => mocks.sockets.at(-1)?.getAll("f")).toEqual([])
})

test("the rail draws a stack as what it runs and offers the journal's readings a host lacks", async ({
  page,
}) => {
  await mockLensLogs(page)
  await page.goto(pgLog)
  const rail = page.locator('[aria-label="Log sources"]')
  const stack = rail.getByRole("button", { name: /^shop/ })
  await expect(stack.locator('img[src="/logos/postgresql.svg"]')).toBeVisible()
  await expect(stack.locator('img[src="/logos/redis.svg"]')).toBeVisible()
  // No kern.log and no cron file: the journal reads them by program. The
  // host has an auth.log, so an SSH log from the journal would be a second
  // row for the same lines.
  await expect(rail.getByRole("button", { name: /^Kernel ring/ })).toBeVisible()
  await expect(rail.getByRole("button", { name: /^Cron/ })).toBeVisible()
  await expect(rail.getByRole("button", { name: /^SSH log/ })).toHaveCount(0)
})

test("a service page's logs open on the lens's defaults and drop them for another vocabulary", async ({
  page,
}) => {
  // A deployment's Output is the service logs every page embeds, one source
  // per container its release runs.
  const container = (containerId: string, name: string, image: string) => ({
    containerId,
    name,
    releaseId: 20,
    liveRelease: true,
    state: "running",
    health: "healthy",
    imageId: `sha256:${containerId.padEnd(64, "0")}`,
    image,
  })
  await mockProject(page, {
    runtime: {
      status: "available",
      observedAt: now,
      services: [
        container("gate", "ssh-gate", "linuxserver/openssh-server"),
        container("db", "shop-db", "postgres:16"),
      ],
    },
  })
  const sockets: URLSearchParams[] = []
  await page.routeWebSocket(/\/api\/v1\/logs\/stream/, (socket) => {
    const params = new URL(socket.url()).searchParams
    sockets.push(params)
    socket.send(
      JSON.stringify({
        type: "logs",
        data: [{ text: `hello from ${params.get("source")}`, level: "info" }],
        ts: Date.now(),
      }),
    )
  })
  const searches: URL[] = []
  await page.route("**/api/v1/logs/**", (route) => {
    const url = new URL(route.request().url())
    // The page names no lens; the server describes each container as its image reads.
    if (url.pathname.endsWith("/logs/source")) {
      return json(route, {
        lens: url.searchParams.get("source") === "docker:gate" ? "auth" : "postgres",
      })
    }
    if (url.pathname.endsWith("/logs/search")) searches.push(url)
    return json(route, {})
  })

  await page.goto("/deploy/7/logs?view=output&service=gate")
  await expect(page.getByText("hello from docker:gate")).toBeVisible()
  // The auth lens hides its scans and cron sessions from the first socket —
  // not a second one after the fact — and says so as a chip.
  await expect(
    page.getByRole("button", { name: "Clear the scans and cron sessions hidden filter" }),
  ).toBeVisible()
  expect(sockets).toHaveLength(1)
  expect(sockets[0].getAll("f")).toEqual(["event:!cron_session", "event:!ssh_scan"])

  await page.getByRole("combobox", { name: "Service" }).click()
  await page.getByRole("option", { name: "shop-db" }).click()
  await expect(page.getByText("hello from docker:db")).toBeVisible()
  expect(sockets.at(-1)!.getAll("f")).toEqual([])
  expect(searches).toHaveLength(0)
})

test("the window is one control, and a preset picked on the stream opens History over it", async ({
  page,
}) => {
  const mocks = await mockLensLogs(page)
  await page.goto(pgLog)
  await expect(page.getByLabel("Log lines").getByText("slow", { exact: true })).toBeVisible()

  // The window names the selected range. Only the connection can say Live.
  const window = page.getByRole("button", { name: /^Time window: / })
  await expect(window).toHaveText("Latest lines")
  await expect(window.locator("[data-slot=status-dot]")).toHaveCount(0)
  await window.click()
  await expect(page.getByRole("button", { name: "Latest lines", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await page.getByRole("button", { name: "6 hours", exact: true }).click()

  await expect(page.getByRole("button", { name: "History", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(window).toHaveText(/Last 6 hours/)
  await expect.poll(() => lineSearches(mocks).at(-1)?.get("since")).toBeTruthy()
  const since = Date.parse(lineSearches(mocks).at(-1)!.get("since")!)
  expect(Math.abs(Date.now() - since - 6 * 3_600_000)).toBeLessThan(120_000)

  // A span typed into the same popover is the window too, and its bounds go to the server.
  await window.click()
  await page.getByLabel("From", { exact: true }).fill("2026-09-27T10:00")
  await page.getByLabel("To", { exact: true }).fill("2026-09-27T10:30")
  await page.getByRole("button", { name: "Apply", exact: true }).click()
  // The bound is local time in the browser's zone, which the config pins and
  // this process's clock need not share, so the instant is read there.
  const until = await page.evaluate(() => new Date("2026-09-27T10:30").toISOString())
  await expect.poll(() => lineSearches(mocks).at(-1)?.get("until")).toBe(until)
  await expect(window).not.toHaveText(/Last/)

  // And back to the stream from the same place.
  await window.click()
  await page.getByRole("button", { name: "Latest lines", exact: true }).click()
  await expect(page.getByRole("button", { name: "Stream", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

test("what Options sets is drawn in the filter row, and every narrowing has one way back", async ({
  page,
}) => {
  const mocks = await mockLensLogs(page)
  await page.goto(pgLog)
  await expect(page.getByLabel("Log lines").getByText("slow", { exact: true })).toBeVisible()

  const options = page.getByRole("button", { name: "Options", exact: true })
  await options.click()
  await page.getByLabel("Hide lines containing").fill("checkpoint")
  await page.keyboard.press("Escape")
  await expect(options).toContainText("1")
  const hiding = page.getByRole("button", { name: "Stop hiding lines", exact: true })
  await expect(hiding).toContainText("checkpoint")
  await expect.poll(() => mocks.sockets.at(-1)?.get("exclude")).toBe("checkpoint")

  // The levels lead the same row, each with its count, and Clear filters
  // lets every narrowing go at once.
  const levels = page.getByRole("group", { name: "Levels" })
  await levels.getByRole("button", { name: /^error/ }).click()
  await expect.poll(() => mocks.sockets.at(-1)?.get("levels")).toBe("error")
  await page.getByRole("button", { name: "Clear filters", exact: true }).click()
  await expect(hiding).toHaveCount(0)
  await expect(levels.getByRole("button", { name: /^error/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  )
  await expect.poll(() => mocks.sockets.at(-1)?.has("exclude")).toBe(false)
  await expect(page.getByRole("button", { name: "Clear filters", exact: true })).toHaveCount(0)
})

test("the stream says how busy it is, and the view switches are one group", async ({ page }) => {
  await mockLensLogs(page)
  await page.routeWebSocket("**/api/v1/logs/stream**", (socket) => {
    const at = (ago: number) => new Date(Date.now() - ago).toISOString()
    socket.send(
      JSON.stringify({ type: "meta", data: { kind: "app", lens: "postgres" }, ts: Date.now() }),
    )
    socket.send(
      JSON.stringify({
        type: "logs",
        data: [
          { text: "a", level: "info", timestamp: at(30_000) },
          { text: "b", level: "error", timestamp: at(4_000) },
          { text: "c", level: "info", timestamp: at(1_000) },
        ],
        ts: Date.now(),
      }),
    )
  })
  await page.goto(pgLog)
  await expect(page.getByTitle("3 lines written in the last minute")).toBeVisible()
  await expect(page.getByText("3 a minute", { exact: true })).toBeVisible()

  const view = page.getByRole("group", { name: "How the lines are drawn" })
  await expect(view.getByRole("button", { name: "Wrap" })).toBeVisible()
  await expect(view.getByRole("button", { name: "Colour" })).toHaveAttribute("aria-pressed", "true")
})

test.describe("log readings in the available space", () => {
  test.use({ hasTouch: true })

  for (const width of [1280, 1440]) {
    test(`enlarged text keeps log lines, the selected source and filter reachable at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      const mocks = await mockLensLogs(page)
      await page.goto(pgLog)
      const filter = page.getByRole("textbox", { name: "Filter the stream" })
      const lines = page.getByLabel("Log lines")
      await expect(lines.locator("[data-row-key]").first()).toBeVisible()
      await filter.fill("checkpoint")
      await expect.poll(() => mocks.sockets.at(-1)?.get("q")).toBe("checkpoint")
      const zoom = await page.addStyleTag({ content: "html { font-size: 200% !important }" })
      const bar = page.getByRole("navigation", { name: "Logs", exact: true })
      await expect(bar).toBeVisible()
      await expect(page.getByLabel("Log sources")).toBeHidden()
      await expect.poll(() => lines.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(88)
      await expect(filter).toHaveValue("checkpoint")
      await expect(lines.locator("[data-row-key]").last()).toBeInViewport()
      await lines.evaluate((el) => {
        el.scrollTop = 0
      })
      await expect(lines.locator("[data-row-key]").first()).toBeInViewport()
      await bar.getByRole("button", { name: "Sources" }).tap()
      const rail = page.getByLabel("Log sources")
      await expect(rail).toBeVisible()
      await expect(rail.locator("[aria-current=true]")).toContainText("postgresql")
      await bar.getByRole("button", { name: "Log", exact: true }).tap()
      await expect(filter).toHaveValue("checkpoint")
      await zoom.evaluate((el) => {
        el.parentNode?.removeChild(el)
      })
      await expect(rail).toBeVisible()
      await expect(filter).toHaveValue("checkpoint")
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0)
    })
  }

  test("a sparse peak and a long pattern keep their figures and their own actions", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const mocks = await mockLensLogs(page)
    const word = "orders".repeat(46)
    const pattern = `[warning] ${word} <*> (literal).`
    const at = new Date(Date.parse(now) - 12_000).toISOString()
    const values = [
      { value: pattern, count: 4, errors: 1, first: at, last: at },
      { value: "second", count: 2, errors: 0 },
      { value: "third", count: 1, errors: 0 },
    ]
    await page.route("**/api/v1/logs/search?**", (route) => {
      const params = new URL(route.request().url()).searchParams
      const keys = params.get("facets")?.split(",") ?? []
      const overview = keys.includes("pattern")
      if (!overview && !(keys.length === 1 && keys[0] === "fp")) return route.fallback()
      const rows = overview
        ? values
        : values.map((v, i) => ({
            ...v,
            value: `shape-${i}`,
            samples: { query: `SELECT ${i}` },
            ...(i === 1 ? {} : { sum: 40, max: 25 }),
          }))
      return json(route, {
        lines: [],
        scanned: 200,
        matched: 7,
        truncated: false,
        complete: true,
        files: [],
        histogram: [{ start: at, total: 7, counts: { info: 7 } }],
        bucketSeconds: 3600,
        tookMillis: 2,
        facets: {
          [overview ? "pattern" : "fp"]: {
            values: rows,
            distinct: rows.length,
            missing: 0,
            other: 0,
          },
        },
      })
    })
    await page.goto(`${pgLog}&mode=insights`)
    const readings = page.getByTestId("insights-readings")
    await expect(readings).toContainText("<1/min")
    const patterns = page
      .getByRole("heading", { name: "Patterns", exact: true })
      .locator("xpath=ancestor::section[1]")
    const table = patterns.locator("tbody tr")
    await expect(table).toHaveCount(3)
    await expect(table.first()).toHaveAttribute("title", `${pattern}: show its lines in History`)
    const queries = page.locator("table", { hasText: "SELECT 1" })
    await expect(queries.locator("tbody tr").nth(1).locator("td")).toHaveText([
      "SELECT 1",
      "2",
      "—",
      "—",
      "—",
      "—",
      "—",
    ])

    await page.setViewportSize({ width: 390, height: 844 })
    const read = patterns.getByRole("button", { name: "Read pattern 1", exact: true })
    const apply = patterns.getByRole("button", { name: `${pattern}: show its lines in History` })
    await read.scrollIntoViewIfNeeded()
    await expectPressBox(read)
    await expectPressBox(apply)
    const neighbour = patterns.locator("[data-slot=rank-row]").nth(1)
    const y = (await neighbour.boundingBox())!.y
    await read.tap()
    const detail = page.getByRole("dialog", { name: "Pattern" })
    await expectPhoneScreen(detail, "task", 390, 844)
    await expect(detail).toContainText(pattern)
    const back = detail.getByRole("button", { name: "Back to the ranking" })
    await expectPressBox(back)
    await back.tap()
    await expect(read).toBeFocused()
    expect((await neighbour.boundingBox())!.y).toBe(y)
    await apply.tap()
    await expect.poll(() => lineSearches(mocks).at(-1)?.get("regex")).toBe("true")
    expect(lineSearches(mocks).at(-1)?.get("q")).toBe(`\\[warning\\] ${word} .*? \\(literal\\)\\.`)
  })
})
