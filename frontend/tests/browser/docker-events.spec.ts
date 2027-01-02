import { expect, test } from "@playwright/test"
import { CONTAINERS, EVENTS, mockEvents, NOW as fixtureTime } from "./docker-events-fixture"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"

/**
 * The host's Docker Events page, read against a record with something in it:
 * a database looping for seven minutes, a worker killed for memory, an API
 * restarted from this dashboard, a container started from a shell nobody can
 * name. Each test is a claim the 2026-10-08 overhaul rests on.
 */

test.use({ viewport: { width: 1440, height: 900 } })

test.beforeEach(async ({ page }) => {
  // A reused worker can load the fixture more than a restart window before these tests run.
  await page.clock.setFixedTime(fixtureTime)
})

test("a restart loop is the verdict and one row, not sixteen", async ({ page }) => {
  await mockEvents(page)
  await page.goto("/docker/events")

  await expect(page.getByRole("button", { name: "shop-db-1 is in a restart loop" })).toBeVisible()

  const feed = page.getByRole("region", { name: "Event feed" })
  await expect(feed.getByText(/^shop-db-1 restarted ×8 in \d+ min$/)).toBeVisible()
  // Folded: none of its exits is a row of its own until it is opened.
  await expect(feed.getByText("shop-db-1 exited with status 1")).toHaveCount(0)
  // The row keeps its height: its events open in a popover off the button.
  const row = feed
    .getByRole("listitem")
    .filter({ hasText: /^.*shop-db-1 restarted/ })
    .first()
  const before = await row.boundingBox()
  await feed.getByRole("button", { name: "Show the 16 events" }).click()
  const folded = page.getByRole("dialog", { name: "The 16 events" })
  await expect(folded.getByText("shop-db-1 exited with status 1")).toHaveCount(8)
  expect((await row.boundingBox())!.height).toBe(before!.height)
})

test("the containers table reads each container's state, failures and who", async ({ page }) => {
  await mockEvents(page)
  await page.goto("/docker/events")

  const table = page.getByRole("table")
  const row = (name: string) => table.getByRole("row").filter({ hasText: name })

  await expect(row("shop-db-1").getByText("Restart loop")).toBeVisible()
  await expect(row("worker").getByText("Stopped")).toBeVisible()
  await expect(row("worker").getByText("out of memory · exit 137")).toBeVisible()
  await expect(row("worker").getByText(/^\d+m( \d+s)? ago$/)).toHaveCount(1)
  await expect(row("worker").getByText("oom")).toBeVisible()
  // Gone from Docker's listing, and the record saw it go.
  await expect(row("shop-migrate-1").getByText("Removed")).toBeVisible()
  // Nothing in the audit log or compose explains a `docker run` from a shell.
  await expect(
    row("uptime-kuma").getByRole("button", { name: "Where this event came from" }),
  ).toHaveText("External, where this event came from")
  // The polled copy, laid against the audit log, wins over the socket's.
  await expect(row("shop-api-1").getByText("operator")).toBeVisible()
  // A container Docker still lists is a link to its own page.
  await expect(row("shop-api-1").getByRole("link", { name: /shop-api-1/ })).toHaveAttribute(
    "href",
    `/docker/containers/${CONTAINERS[1].id}`,
  )

  // Worst first: the loop, then what failed.
  const names = await table
    .locator("tbody tr")
    .evaluateAll((rows) => rows.map((r) => r.querySelector("td")?.textContent ?? ""))
  expect(names[0]).toContain("shop-db-1")
  expect(names[1]).toContain("worker")
})

test("a reading narrows the table and the feed to what it counts", async ({ page }) => {
  await mockEvents(page)
  await page.goto("/docker/events")

  // The readings are chips in the containers' head, each counting what it narrows to.
  const containers = page.getByRole("region", { name: "Containers", exact: true })
  const failures = containers.getByRole("button", { name: /^Failures\s*\d+$/ })
  await failures.click()
  await expect(failures).toHaveAttribute("aria-pressed", "true")
  const feed = page.getByRole("region", { name: "Event feed" })
  await expect(feed.getByText("worker ran out of memory")).toBeVisible()
  await expect(feed.getByText("redis started")).toHaveCount(0)
  await expect(page.getByRole("table").getByRole("row").filter({ hasText: "redis" })).toHaveCount(0)

  await page.getByRole("button", { name: "Stop showing only failures" }).click()
  await expect(feed.getByText("redis started")).toBeVisible()
})

// The Failures reading counts what its filter shows. A health check that
// turned unhealthy is one of those, so a record whose only failure is one
// still offers the reading rather than leaving the event in the feed alone.
test("an unhealthy check alone is a failure the chip counts and narrows to", async ({ page }) => {
  const start = EVENTS.find((e) => e.name === "redis" && e.action === "start")!
  const sick = {
    ...start,
    time: new Date(fixtureTime - 5 * 60_000).toISOString(),
    action: "health_status: unhealthy",
    message: "redis is failing its health check",
    level: "error" as const,
    source: "daemon" as const,
  }
  await mockEvents(page, { events: [sick, start] })
  await page.goto("/docker/events")

  const containers = page.getByRole("region", { name: "Containers", exact: true })
  const failures = containers.getByRole("button", { name: /^Failures\s*1$/ })
  await expect(failures).toBeVisible()
  await expect(page.getByRole("button", { name: "1 container failed" })).toBeVisible()
  await expect(page.getByRole("table").locator("tbody td").nth(3)).toHaveText("1")
  // Only what has data: nothing restarted, was made or came from outside.
  await expect(containers.getByRole("button", { name: /^Restarts/ })).toHaveCount(0)
  await failures.click()
  const feed = page.getByRole("region", { name: "Event feed" })
  await expect(feed.getByText("redis is failing its health check")).toBeVisible()
  await expect(feed.getByText("redis started")).toHaveCount(0)
})

test("a container's row narrows the feed to its events", async ({ page }) => {
  await mockEvents(page)
  await page.goto("/docker/events")

  const events = page.getByRole("region", { name: "Events", exact: true })
  const count = events.locator("[data-slot=panel-count]")
  await expect(events.getByRole("button", { name: /^All\s*\d+$/ })).toBeVisible()
  await expect(count).toHaveCount(0)
  await expect(events.locator("[data-slot=panel-footer]")).toContainText("the last day")
  await page.getByRole("table").getByRole("row").filter({ hasText: "redis" }).click()
  const feed = page.getByRole("region", { name: "Event feed" })
  await expect(feed.getByText("redis started")).toBeVisible()
  await expect(count).toHaveText("1 event")
  await expect(feed.getByText("worker ran out of memory")).toHaveCount(0)

  await page.getByRole("button", { name: "Show every container's events" }).click()
  await expect(count).toHaveCount(0)
  await expect(feed.getByText("worker ran out of memory")).toBeVisible()

  // The loop occupies a single row but contributes all its events.
  await page.getByRole("button", { name: "shop-db-1 is in a restart loop" }).click()
  await expect(count).toHaveText(
    `${EVENTS.filter((event) => event.name === "shop-db-1").length} events`,
  )
})

test("the window narrows everything, and an arriving event is drawn", async ({ page }) => {
  const mock = await mockEvents(page)
  await page.goto("/docker/events")

  // The whole buffer is read once, not a page of it.
  await expect.poll(() => mock.asked.some((q) => q.get("limit") === "2000")).toBe(true)

  const feed = page.getByRole("region", { name: "Event feed" })
  await expect(feed.getByText("redis started")).toBeVisible()
  // The outcome chips count the window, so a shorter one counts fewer, and a
  // kind it has none of has no chip.
  const chips = page
    .getByRole("region", { name: "Containers", exact: true })
    .getByRole("group", { name: "Outcome" })
    .getByRole("button")
  const read = async () =>
    Object.fromEntries(
      (await chips.allTextContents()).map((text) => {
        const [, kind, count] = /^(.*?)\s*(\d+)$/.exec(text.trim())!
        return [kind, Number(count)]
      }),
    ) as Record<string, number>
  await expect(chips.first()).toBeVisible()
  const day = await read()
  await page.getByRole("radio", { name: "1h" }).click()
  await expect(feed.getByText("redis started")).toHaveCount(0)
  await expect(feed.getByText("worker ran out of memory")).toBeVisible()
  await expect.poll(read).not.toEqual(day)
  const hour = await read()
  for (const [kind, count] of Object.entries(hour)) {
    expect(count, kind).toBeGreaterThan(0)
    expect(count, kind).toBeLessThanOrEqual(day[kind] ?? 0)
  }

  mock.emit([
    {
      time: new Date(fixtureTime).toISOString(),
      type: "container",
      action: "start",
      name: "worker",
      id: EVENTS.find((e) => e.name === "worker")!.id,
      image: "python:3.12-slim",
      message: "worker started",
      level: "notice",
      source: "docker",
    },
  ])
  await expect(feed.getByText("worker started")).toBeVisible()
})

test("the page opens on its own name with Docker's line, and the window on the containers' head", async ({
  page,
}) => {
  await mockEvents(page)
  await page.goto("/docker/events")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toHaveAttribute("data-layout", "project")
  await expect(identity).toContainText("Docker 28.5.1")
  await expect(identity).not.toContainText("Docker Engine")
  await expect(
    identity.getByRole("button", { name: "shop-db-1 is in a restart loop" }),
  ).toBeVisible()
  await expect(identity.getByText("Events", { exact: true })).toBeVisible()
  await expect(identity.getByText("Live", { exact: true })).toBeVisible()
  // The window is the first head's under the line (PGH-27), and no band sits between them.
  await expect(identity.getByLabel("Window")).toHaveCount(0)
  await expect(
    page.getByRole("region", { name: "Containers", exact: true }).getByLabel("Window"),
  ).toBeVisible()
  await expect(page.locator("[data-slot=bar-reading]")).toHaveCount(0)
  await expect(identity.getByText(/^\d+ events kept$/)).toBeVisible()
})

test("the feed has dividers between rows and scrolls with the page", async ({ page }) => {
  await mockEvents(page)
  await page.goto("/docker/events")

  const events = page.getByRole("region", { name: "Events", exact: true })
  await expect(events).toHaveAttribute("data-plain", "")
  const pull = page
    .getByRole("region", { name: "Event feed" })
    .getByRole("listitem")
    .filter({ hasText: "pulled grafana/grafana:11.2.0" })
  await expect(pull.locator('img[src="/logos/grafana.svg"]')).toBeVisible()
  // The containers are a table, in a group of its own under the section's head.
  const containers = page.getByRole("region", { name: "Containers", exact: true })
  const group = containers.locator("[data-slot=panel][data-framed]")
  await expect(group.getByRole("table")).toBeVisible()
  await expect(group.locator("[data-slot=panel-header]")).toHaveCount(0)
  const feed = page.getByRole("region", { name: "Event feed" })
  await expect(feed.getByText("worker ran out of memory")).toBeVisible()
  // A hairline between every two rows of an hour, whichever of the two draws it.
  // (Which hour holds how many rows depends on the clock, so every hour is read.)
  const rules = await feed.evaluate((el) =>
    [...el.querySelectorAll(":scope > div > ul")].flatMap((list) => {
      const rows = [...list.children]
      return rows.slice(1).map((row, index) => {
        const above = getComputedStyle(rows[index]).borderBottomWidth
        return above === "1px" || getComputedStyle(row).borderTopWidth === "1px"
      })
    }),
  )
  expect(rules.length).toBeGreaterThan(0)
  expect(rules.every(Boolean)).toBe(true)
  // No scroll region of its own: a frame's privilege, and the feed has none.
  const boxed = await feed.evaluate((el) => {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      if (node.matches("[data-slot=panel]")) return false
      if (/auto|scroll/.test(getComputedStyle(node).overflowY)) return true
    }
    return false
  })
  expect(boxed).toBe(false)
})

test("an empty record says why rather than claiming a quiet host", async ({ page }) => {
  await mockEvents(page, { events: [] })
  await page.goto("/docker/events")
  await expect(page.getByText("Docker has been quiet")).toBeVisible()
  await expect(page.getByRole("heading", { level: 1 })).toHaveClass(/sr-only/)
})

for (const width of [320, 390, 768, 1024, 1280]) {
  test(`the events page fits ${width}px without scrolling sideways`, async ({ page }) => {
    await mockEvents(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/docker/events")
    await expect(page.getByRole("region", { name: "Event feed" })).toBeVisible()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)

    const unnamed = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("button")]
        .filter((el) => el.offsetParent !== null && !(el.textContent ?? "").trim())
        .filter((el) => !el.getAttribute("aria-label") && !el.querySelector(".sr-only"))
        .map((el) => el.outerHTML.slice(0, 120)),
    )
    expect(unnamed).toEqual([])
  })
}

test("the line is there while the record is read, and stays where it is when it lands", async ({
  page,
}) => {
  await mockEvents(page)
  let land!: () => void
  const held = new Promise<void>((resolve) => (land = resolve))
  await page.route("**/api/v1/docker/events**", async (route) => {
    await held
    await route.fallback()
  })
  await page.goto("/docker/events")

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("Reading what Docker did…")
  await expect(identity).toContainText("Docker 28.5.1")
  await risen(page)
  const before = await identity.boundingBox()

  land()
  await expect(page.getByRole("region", { name: "Event feed" })).toBeVisible()
  await risen(page)
  const after = await identity.boundingBox()
  expect([after!.x, after!.y, after!.height]).toEqual([before!.x, before!.y, before!.height])
})

test.describe("on a narrow touch screen", () => {
  test.use({ viewport: { width: 320, height: 770 }, hasTouch: true, isMobile: true })

  test("at 200% the timeline stays aligned and the whole folded record is reachable", async ({
    page,
  }) => {
    await mockEvents(page)
    await page.goto("/docker/events")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const feed = page.getByRole("region", { name: "Event feed" })
    const show = feed.getByRole("button", { name: "Show the 16 events" })
    await expect(show).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await risen(page)

    // The shell clips overflow, so a document-width check alone missed the button.
    const state = page.locator('[data-slot="identity-state"]')
    await expect(
      state.getByRole("button", { name: "Restart loop for shop-db-1", exact: true }),
    ).toBeVisible()
    await expect(state.getByText("Live")).toBeVisible()
    const activity = page.getByRole("region", { name: "Containers", exact: true })
    const detail = activity.getByText(/^×8 in .+ · exit 1$/).locator("..")
    for (const box of [page.locator('[data-slot="page"]'), state, detail]) {
      expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }

    const axis = activity.getByText("now", { exact: true }).locator("..")
    const lane = activity.getByRole("img", { name: /^shop-db-1:/ })
    const { x, width } = (await lane.boundingBox())!
    expect(await axis.boundingBox()).toMatchObject({ x, width })
    const labels = await axis
      .locator("span")
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()))
    expect(labels.length).toBeGreaterThan(1)
    for (let i = 1; i < labels.length; i++)
      expect(labels[i].left).toBeGreaterThanOrEqual(labels[i - 1].right)

    await show.scrollIntoViewIfNeeded()
    await expectPressBox(show)
    await show.tap()
    const folded = page.getByRole("dialog", { name: "The 16 events" })
    await expectPhoneScreen(folded, "task", 320, 770)
    const lines = folded.getByRole("listitem")
    await expect(lines).toHaveCount(16)
    await lines.last().scrollIntoViewIfNeeded()
    await expect(lines.last()).toBeInViewport({ ratio: 0.99 })
    const back = await expectPhoneBack(folded, "Close")
    await back.tap()
    await expect(show).toBeFocused()
  })
})

test.describe("under a finger", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("one age accompanies the exit cause, failure count and actor", async ({ page }) => {
    await mockEvents(page)
    await page.goto("/docker/events")
    const activity = page.getByRole("region", { name: "Containers", exact: true })
    const worker = activity.getByRole("listitem").filter({ hasText: "worker" })
    await expect(worker.getByText("out of memory · exit 137")).toBeVisible()
    await expect(worker.getByText("1 failure", { exact: true })).toBeVisible()
    expect((await worker.innerText()).match(/\d+m( \d+s)? ago/g)).toHaveLength(1)
    const loop = activity.getByRole("listitem").filter({ hasText: "shop-db-1" })
    await expect(loop.getByText(/^×8 in .+ · exit 1$/)).toBeVisible()
    await expect(activity.getByText("operator", { exact: true }).first()).toBeVisible()
    const source = loop.getByRole("button", { name: /where this event came from/ })
    await expectPressBox(loop.getByRole("link", { name: /shop-db-1/ }))
    await expectPressBox(source)
    const box = (await source.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 20)
    await expect(page.getByRole("dialog", { name: "Where this event came from" })).toBeVisible()
  })

  // The outcome chips wrap on a phone rather than scroll, so they have the
  // room for a finger's 44px press box: each presses 22px above and below its
  // centre, and the lines stand far enough apart that no chip's box takes a
  // press meant for the chip above or below it.
  test("the outcome chips press as 44px and never take each other's presses", async ({ page }) => {
    await mockEvents(page)
    await page.goto("/docker/events")
    const chips = page.getByRole("group", { name: "Outcome" }).getByRole("button")
    await expect(chips.first()).toBeVisible()
    await risen(page)
    const presses = await chips.evaluateAll((all) =>
      all.map((chip) => {
        const box = chip.getBoundingClientRect()
        const x = box.left + box.width / 2
        const centre = box.top + box.height / 2
        const at = (y: number) => document.elementFromPoint(x, y)?.closest("button") === chip
        return {
          name: chip.textContent,
          top: box.top,
          reach: [at(centre - 21), at(centre + 21)],
        }
      }),
    )
    expect(new Set(presses.map((press) => press.top)).size).toBeGreaterThan(1)
    for (const press of presses)
      expect(press.reach, `${press.name} presses as 44px`).toEqual([true, true])
    // The strip stands in the panel's head with no gutter beside it, so no
    // chip's press box reaches past its edges into the head.
    const outside = await page.getByRole("group", { name: "Outcome" }).evaluate((strip) => {
      const box = strip.getBoundingClientRect()
      const first = strip.querySelector("button")!.getBoundingClientRect()
      const y = first.top + first.height / 2
      return document.elementFromPoint(box.left - 4, y)?.closest("[role=group]") === strip
    })
    expect(outside, "a press left of the strip lands in it").toBe(false)
  })
})

test("the loop verdict reflects its container and an empty search can be reset", async ({
  page,
}) => {
  await mockEvents(page)
  await page.goto("/docker/events")
  const verdict = page.getByRole("button", { name: "shop-db-1 is in a restart loop" })
  await verdict.press("Enter")
  await expect(verdict).toHaveAttribute("aria-pressed", "true")
  const search = page.getByRole("searchbox", { name: "Search events" })
  await search.fill("no-such-container")
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect(search).toHaveValue("")
  await expect(verdict).toHaveAttribute("aria-pressed", "false")
  await expect(page.getByText("redis started")).toBeVisible()
})

test("a failed listing leaves events readable and can be retried", async ({ page }) => {
  await mockEvents(page)
  await page.route(
    "**/api/v1/docker/containers/",
    (route) => route.fulfill({ status: 503, json: { error: { message: "Unavailable" } } }),
    { times: 1 },
  )
  await page.goto("/docker/events")
  await expect(page.getByText("Some Docker data may be out of date")).toBeVisible()
  await expect(page.getByText("redis started")).toBeVisible()
  await page.getByRole("button", { name: "Retry", exact: true }).click()
  await expect(page.getByRole("link", { name: "shop-api-1" })).toBeVisible()
  await expect(page.getByText("Some Docker data may be out of date")).toHaveCount(0)
})

test("a quiet window offers the rest of the record", async ({ page }) => {
  await mockEvents(page, { events: EVENTS.filter((e) => e.name === "redis") })
  await page.goto("/docker/events")
  await page.getByRole("radio", { name: "1h" }).click()
  await page.getByRole("button", { name: "Show all time" }).click()
  await expect(page.getByText("redis started")).toBeVisible()
})

test("phone filters and long project names stay inside the page", async ({ page }) => {
  const long = "project-".repeat(16)
  await mockEvents(page, {
    events: EVENTS.map((e) => ({
      ...e,
      stack: long,
      service: long,
      name: e.name === "shop-db-1" ? long : e.name,
    })),
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/docker/events")
  const kinds = page.getByRole("group", { name: "Kind" })
  await expect(kinds).toBeVisible()
  const bounds = await page
    .locator(
      '[aria-label="Kind"] button, [data-slot="identity-state"], [aria-label="Containers"] li p',
    )
    .evaluateAll((nodes) =>
      nodes
        .map((node) => node.getBoundingClientRect())
        .filter((box) => box.left < 0 || box.right > 390),
    )
  expect(bounds).toEqual([])
  await kinds.getByRole("button", { name: /Networks/ }).click()
  await expect(page.getByText("created network monitoring_default")).toBeVisible()
})

test("a compact timeline jumps to search before Kind and keeps the chosen container", async ({
  page,
}) => {
  await mockEvents(page)
  await page.goto("/docker/events")
  const containers = page.getByRole("region", { name: "Containers", exact: true })
  await expect(containers.getByRole("table")).toBeVisible()
  const jump = containers.getByRole("link", { name: "Jump to events" })
  await expect(jump).toHaveCount(0)
  await page.addStyleTag({ content: "html {font-size:200% !important}" })
  const redis = containers.getByRole("listitem").filter({ hasText: "redis" })
  await expect(redis).toBeVisible()
  await expect(containers.getByRole("table")).toHaveCount(0)
  await redis.press("Enter")
  await expect(redis).toHaveAttribute("data-state", "selected")
  await page.setViewportSize({ width: 390, height: 844 })
  await jump.click()
  const feed = page.getByRole("region", { name: "Events", exact: true })
  const search = feed.getByRole("searchbox", { name: "Search events" })
  await expect(search).toBeInViewport()
  await expect(feed.getByRole("button", { name: "Show every container's events" })).toContainText(
    "redis",
  )
  const kind = feed.getByRole("group", { name: "Kind", exact: true })
  expect((await search.boundingBox())!.y).toBeLessThan((await kind.boundingBox())!.y)
  await search.fill("started")
  await expect(
    page.getByRole("region", { name: "Event feed" }).getByText("redis started"),
  ).toBeVisible()
  await expect(redis).toHaveAttribute("data-state", "selected")
})
