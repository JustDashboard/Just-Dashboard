import { expect, test, type Page } from "@playwright/test"
import { frameFoot, tabBar } from "./phone-frame"
import { expectPressBox } from "./press-box"
import { expectPhoneScreen } from "./phone-screen"
import { risen } from "./risen"
import { deploymentRequests, json, mockProject, user } from "./deploy-fixture"
import { navigationButton } from "./navigation-button"

/**
 * A project's Logs as a workbench (27 Nov 2026): no project header over it,
 * one strip with the way back and the views, the window's figures as one
 * sentence about the window on screen rather than tiles about the last hour,
 * a request read in an inspector beside the rows, and on a phone one pane
 * with its views on a bar.
 */

test.use({ timezoneId: "UTC", contextOptions: { reducedMotion: "reduce" } })

const PHONE = { width: 390, height: 844 }
const DESK = { width: 1440, height: 900 }

async function top(page: Page, selector: string) {
  await risen(page)
  const box = await page.locator(selector).first().boundingBox()
  return Math.round(box!.y)
}

/**
 * What the bars at the window's foot take of it, as the bottom stack
 * (`components/dock.tsx`) publishes it: a dock rises above this.
 */
async function occupied(page: Page) {
  return page.evaluate(() =>
    Math.round(
      Number.parseFloat(
        document.documentElement.style.getPropertyValue("--bottom-occupied") || "0",
      ),
    ),
  )
}

/** Holds the request record and the rules until released, so the page is seen waiting. */
async function held(page: Page) {
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  for (const path of ["**/api/v1/deploy/7/requests?*", "**/api/v1/deploy/7/alerts"]) {
    await page.route(path, async (route) => {
      await gate
      await route.fallback()
    })
  }
  return () => release()
}

/**
 * Every question the window asks of the request record, as the server
 * receives it — not the page's own read of the last hour, which asks for one
 * row to learn which proxy answers.
 */
async function asked(page: Page) {
  const urls: URL[] = []
  await page.route("**/api/v1/deploy/7/requests?*", async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get("limit") !== "1") urls.push(url)
    await route.fallback()
  })
  return urls
}

const headline = (page: Page) => page.locator("[data-slot=window-headline]")

test.describe("at a desk", () => {
  test.use({ viewport: DESK })

  test("the page is the logs: no project header, one strip, and the sheet's edges", async ({
    page,
  }) => {
    await mockProject(page)
    await page.goto("/deploy/7/logs")

    const strip = page.locator("[data-workbench-header]")
    await expect(strip).toBeVisible()
    await expect(page.locator('[data-slot="project-header"]')).toHaveCount(0)
    // The way back is to the project, which says everything the header did.
    await expect(strip.getByRole("link", { name: /^Back to / })).toHaveAttribute(
      "href",
      "/deploy/7",
    )
    // Four views, as tabs; the builds are the run pages', on Deployments.
    const views = strip.getByRole("tablist", { name: "Log view" })
    await expect(views.getByRole("tab")).toHaveText([/Requests/, /Insights/, /Output/, /Events/])
    await expect(views.getByRole("tab", { name: "Requests" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    // No tile, no reading line, no box inside the sheet.
    await expect(page.locator('[data-slot="stat-tile"]')).toHaveCount(0)
    await expect(page.locator('[data-slot="reading-line"]')).toHaveCount(0)
    await expect(page.locator('[data-slot="pane-bar"]')).toBeHidden()
    expect(await occupied(page)).toBe(0)

    // Requests is the rows and nothing over them: the window's sentence and
    // its chart are Insights'.
    await expect(page.getByRole("button").filter({ hasText: "/api/checkout" })).toBeVisible()
    await expect(headline(page)).toHaveCount(0)
    await expect(page.locator("[data-slot=metric-plot]")).toHaveCount(0)

    // Held to the window: the page does not scroll, the rows do.
    await risen(page)
    expect(
      await page.evaluate(() => {
        const frame = document.querySelector('[data-slot="page"]')!
        return frame.scrollHeight <= frame.clientHeight + 1
      }),
    ).toBe(true)
  })

  test("the window is one sentence, about the window chosen", async ({ page }) => {
    await mockProject(page)
    const urls = await asked(page)
    await page.goto("/deploy/7/logs?view=insights")

    const words = headline(page)
    await expect(words).toContainText("1,284 requests")
    await expect(words).toContainText("402 page views")
    await expect(words).toContainText("13 failed (1.0%)")
    await expect(words).toContainText("19 in 20 inside 412ms")
    await expect(words).toContainText("39.4 MB sent")
    await expect(words).toContainText("Over the last hour")
    // The alerts are its last words, with the way to the rules.
    await expect(words.getByText("1 firing")).toBeVisible()
    await expect(words.getByRole("link", { name: "Alerts" })).toHaveAttribute(
      "href",
      "/deploy/7/settings/automation#alerts",
    )

    // Seven days asks the server for seven days, and the sentence says so.
    await page.getByRole("button", { name: /^Time window: / }).click()
    await page
      .getByRole("group", { name: "Presets" })
      .getByRole("button", { name: "7 days" })
      .click()
    await expect(words).toContainText("Over the last 7 days")
    await expect(page).toHaveURL(/range=7d/)
    await expect
      .poll(() => {
        const week = urls.at(-1)
        if (!week) return 0
        return Math.round((Date.now() - Date.parse(week.searchParams.get("since")!)) / 3_600_000)
      })
      .toBe(7 * 24)
  })

  test("thirty days is offered, and a record younger than the window says where it starts", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/requests?*", (route) => {
      const window = deploymentRequests(new URL(route.request().url()))
      return json(route, {
        ...window,
        coverage: {
          ...window.coverage,
          history: {
            from: new Date(Date.now() - 2 * 86_400_000).toISOString(),
            days: 30,
            recording: true,
          },
        },
      })
    })
    await page.goto("/deploy/7/logs?view=insights&range=30d")
    await expect(headline(page)).toContainText("Over the last 30 days")
    await expect(headline(page)).toContainText(/Recorded since \w+ \d+, \d\d:\d\d/)

    // The tab remembers the window, so the hour is asked for by name.
    await page.goto("/deploy/7/logs?view=insights&range=1h")
    await expect(headline(page)).toContainText("Kept for 30 days")
    await expect(headline(page)).not.toContainText("Recorded since")
  })

  test("everyone, people or bots is one press, asked of the server", async ({ page }) => {
    await mockProject(page)
    const urls = await asked(page)
    await page.goto("/deploy/7/logs")
    const who = page.getByRole("radiogroup", { name: "Who sent them" })
    await expect(who.getByRole("radio", { name: "Everyone" })).toHaveAttribute(
      "aria-checked",
      "true",
    )

    await who.getByRole("radio", { name: "People" }).click()
    await expect.poll(() => urls.at(-1)?.searchParams.get("who")).toBe("people")
    await expect(page).toHaveURL(/who=people/)
    await who.getByRole("radio", { name: "Bots" }).click()
    await expect.poll(() => urls.at(-1)?.searchParams.get("who")).toBe("bots")
    await who.getByRole("radio", { name: "Everyone" }).click()
    await expect.poll(() => urls.at(-1)?.searchParams.has("who")).toBe(false)
    await expect(page).not.toHaveURL(/who=/)
  })

  test("a request opens beside the rows, and no row moves", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/logs")
    const row = (path: string) =>
      page.getByRole("button", { pressed: false }).filter({ hasText: path }).first()
    await expect(row("/api/items")).toBeVisible()
    await risen(page)
    const before = (await row("/api/items").boundingBox())!

    await page.getByRole("button").filter({ hasText: "/api/checkout" }).first().click()
    const inspector = page.locator("[data-slot=request-inspector]")
    await expect(inspector).toBeVisible()
    await expect(inspector).toContainText("500")
    await expect(inspector).toContainText("Server error")
    await expect(inspector).toContainText("2.84s")
    await expect(inspector.getByText("Person", { exact: true })).toBeVisible()
    await expect(
      inspector.getByRole("button", { name: "Every request to this path" }),
    ).toBeVisible()
    // The next row is where it was, at the height it was.
    const after = (await row("/api/items").boundingBox())!
    expect(Math.round(after.y)).toBe(Math.round(before.y))
    expect(Math.round(after.height)).toBe(Math.round(before.height))

    // ↓ walks to the older request, Escape closes.
    await page.keyboard.press("ArrowDown")
    await expect(inspector).toContainText("/api/items")
    await expect(inspector.getByText("Program", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(inspector).toHaveCount(0)
  })

  test("walking the requests with ↓ keeps the one inspected in the list's view", async ({
    page,
  }) => {
    await mockProject(page)
    // More requests than the pane shows, so walking them leaves its edge.
    await page.route("**/api/v1/deploy/7/requests?*", (route) => {
      const window = deploymentRequests(new URL(route.request().url()))
      const like = window.entries[1]
      const entries = Array.from({ length: 60 }, (_, i) => ({
        ...like,
        seq: 9000 - i,
        time: new Date(Date.parse("2026-09-03T11:59:00Z") - i * 10_000).toISOString(),
        path: `/api/walk/${i}`,
        query: undefined,
      }))
      return json(route, { ...window, entries })
    })
    await page.goto("/deploy/7/logs")
    await page.getByRole("button").filter({ hasText: "/api/walk/0" }).first().click()
    const inspector = page.locator("[data-slot=request-inspector]")
    await expect(inspector).toContainText("/api/walk/0")
    for (let i = 1; i <= 30; i++) {
      await page.keyboard.press("ArrowDown")
      await expect(inspector).toContainText(`/api/walk/${i}`)
    }
    // The row the inspector reads is the row lit in the list, and in view.
    const lit = page.getByRole("button", { pressed: true }).filter({ hasText: "/api/walk/30" })
    await expect(lit).toHaveCount(1)
    await expect(lit).toBeInViewport()
  })

  test("the page holds still while it reads", async ({ page }) => {
    await mockProject(page)
    const release = await held(page)
    await page.goto("/deploy/7/logs?view=insights")
    await expect(headline(page)).toBeVisible()
    const waiting = await top(page, "[data-slot=window-headline]")
    release()
    await expect(headline(page)).toContainText("1,284 requests")
    expect(await top(page, "[data-slot=window-headline]")).toBe(waiting)
  })
})

test.describe("the whole list, and the whole request", () => {
  test.use({ viewport: DESK })

  /** `count` requests ten seconds apart, the newest at `from` seconds before noon. */
  function rowsFrom(from: number, count: number) {
    const like = deploymentRequests(new URL("https://x.test/?limit=500")).entries[1]
    return Array.from({ length: count }, (_, i) => ({
      ...like,
      seq: undefined,
      time: new Date(Date.parse("2026-09-03T12:00:00Z") - (from + i) * 10_000).toISOString(),
      path: `/api/n/${from + i}`,
      query: undefined,
    }))
  }

  test("the rows read on past the window's newest, and back again", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/requests?*", (route) => {
      const window = deploymentRequests(new URL(route.request().url()))
      return json(route, {
        ...window,
        entries: rowsFrom(1, 100),
        summary: { ...window.summary, total: 130 },
      })
    })
    const pages: URL[] = []
    await page.route("**/api/v1/deploy/7/requests/rows?*", (route) => {
      pages.push(new URL(route.request().url()))
      return json(route, { entries: rowsFrom(101, 30), more: false })
    })
    await page.goto("/deploy/7/logs?range=30d")

    await expect(page.getByText("100 of 130 shown")).toBeVisible()
    expect(pages).toHaveLength(0)
    // Scrolled to the foot, the next page is asked for from the oldest row.
    await page.locator("[data-slot=request-list-end]").scrollIntoViewIfNeeded()
    // "130 shown" is also the end of "100 of 130 shown", so wait for that to go first.
    await expect(page.getByText("100 of 130 shown")).toHaveCount(0)
    await expect(page.getByText("130 shown")).toBeVisible()
    expect(pages).toHaveLength(1)
    expect(pages[0].searchParams.get("before")).toBe(rowsFrom(100, 1)[0].time)
    expect(pages[0].searchParams.get("skip")).toBe("1")
    expect(pages[0].searchParams.get("since")).toBeTruthy()

    const end = page.locator("[data-slot=request-list-end]")
    await end.scrollIntoViewIfNeeded()
    await expect(end).toContainText("That is every request in this window")
    await page.getByRole("button", { name: "Jump to the newest" }).click()
    await expect(page.getByRole("button").filter({ hasText: "/api/n/1" }).first()).toBeInViewport()
  })

  test("a window longer than the record says where it starts, under the oldest row", async ({
    page,
  }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/requests?*", (route) => {
      const window = deploymentRequests(new URL(route.request().url()))
      return json(route, {
        ...window,
        summary: { ...window.summary, total: window.entries.length },
        coverage: {
          ...window.coverage,
          history: {
            from: new Date(Date.now() - 2 * 86_400_000).toISOString(),
            days: 30,
            recording: true,
          },
        },
      })
    })
    await page.goto("/deploy/7/logs?range=30d")
    const end = page.locator("[data-slot=request-list-end]")
    await expect(end).toContainText(/Recorded since \w+ \d+, \d{4}/)
    await expect(end).toContainText("Kept for 30 days")
  })

  test("an opened request says everything the proxy's log held of it", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/logs")
    await page.getByRole("button").filter({ hasText: "/api/items" }).first().click()
    const inspector = page.locator("[data-slot=request-inspector]")
    const section = (name: string) => inspector.getByRole("region", { name, exact: true })

    await expect(section("Address")).toContainText("https://api.example.com/api/items?page=2")
    await expect(section("Query")).toContainText("page")
    await expect(section("Connection")).toContainText("TLS 1.3")
    await expect(section("Connection")).toContainText("198.51.100.7:51034")
    await expect(section("Request headers")).toContainText("application/json")
    await expect(section("Request headers")).toContainText("hidden — a credential")
    await expect(section("Response headers")).toContainText("Content-Type")
    await expect(section("In this window")).toContainText("402 requests")
    await expect(section("Details")).toContainText("2026-09-03 11:59:12.000 UTC")
    await section("Log entry").getByText("Show the entry as written").click()
    await expect(section("Log entry").locator("pre")).toContainText('"status": 500')
    // Long values wrap inside the pane rather than widening it.
    expect(await inspector.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  })

  test("a request the proxy's files dropped says so", async ({ page }) => {
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/requests/record?*", (route) =>
      json(route, { found: false }),
    )
    await page.goto("/deploy/7/logs")
    await page.getByRole("button").filter({ hasText: "/api/items" }).first().click()
    await expect(page.locator("[data-slot=request-inspector]")).toContainText(
      "log files no longer hold this request",
    )
  })
})

test.describe("touch request controls", () => {
  test.use({ hasTouch: true, viewport: PHONE })

  test("active filter chips leave the time controls and export a full tap", async ({ page }) => {
    await mockProject(page, { showcase: true })
    await page.goto(
      "/deploy/7/logs?view=requests&path=%2Fhealth&client=192.0.2.9&host=api.example.test&agent=Example&referer=docs.example.test",
    )
    const download = page.getByRole("link", { name: "Export", exact: true })
    await expectPressBox(download)
    await expectPressBox(page.getByRole("button", { name: /^Time window: / }))
    await expectPressBox(page.getByRole("button", { name: "Took", exact: true }))
    await expectPressBox(page.getByRole("button", { name: "Live", exact: true }))
  })

  test("the record's help and the views under it each keep a full tap", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/logs?view=events")
    await expectPressBox(page.getByRole("button", { name: "How long this record is kept" }))
    await expectPressBox(
      page.getByRole("navigation", { name: "Log view" }).getByRole("button", { name: "Events" }),
    )
  })

  test("filters, rows and the inspector stay usable on a rotated phone", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/logs")
    const pane = page.locator("[data-slot=request-rows]")
    const stop = page.getByRole("navigation", { name: "Log view" }).getByRole("button").first()
    const row = pane.getByRole("button").filter({ hasText: "/api/checkout" }).first()
    await expect(row).toBeVisible()
    for (const viewport of [
      { width: 844, height: 390 },
      { width: 568, height: 320 },
    ]) {
      await page.setViewportSize(viewport)
      if (viewport.width === 568) await expectPressBox(stop)
      await expect(pane.getByText(/of 1,284 shown/)).toHaveCount(1)
      await expectPressBox(page.getByRole("button", { name: "Colour", exact: true }))
      await expectPressBox(page.getByRole("button", { name: "Copy", exact: true }))
      await page.getByRole("button", { name: /^Filters/ }).tap()
      const filters = page.getByRole("dialog", { name: "Request filters" })
      await expect(filters.getByRole("radio", { name: "People" })).toBeVisible()
      await filters.getByRole("button", { name: "Done" }).tap()
      await expect(filters).toBeHidden()
      await expect(row).toBeInViewport({ ratio: 0.99 })
      await row.tap()
      const inspector = page.locator("[data-slot=request-inspector]")
      await inspector.getByRole("button", { name: "Back to the requests" }).tap()
      await expect(inspector).toHaveCount(0)
      await pane.evaluate((el) => (el.scrollTop = el.scrollHeight))
      await page.getByRole("button", { name: "Jump to the newest" }).tap()
      await expect(row).toBeInViewport({ ratio: 0.99 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)
    }
    await page.setViewportSize(PHONE)
    await expectPressBox(stop)
    await expect(row).toBeInViewport()
  })
})

test.describe("enlarged project logs", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 770 } })

  test("the filter owns its bottom edge above the event kinds", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/logs?view=events")
    const input = page.getByLabel("Filter container events")
    await expectPressBox(input)
    const bounds = (await input.boundingBox())!
    await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height - 1)
    await expect(input).toBeFocused()
  })

  test("at 200% text a path, the request and its actions stay within reach", async ({ page }) => {
    await mockProject(page, { showcase: true })
    await page.goto("/deploy/7/logs")
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    const rows = page.locator("[data-slot=request-rows]")
    const first = rows.getByRole("button").filter({ hasText: "/api/checkout" }).first()
    await expect(first).toBeVisible()
    await risen(page)
    const workbench = page.locator("[data-slot=logs-workbench]")
    expect(await workbench.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    expect((await rows.boundingBox())!.height).toBeGreaterThan(150)
    const field = page.getByLabel("Filter requests by path")
    expect((await field.boundingBox())!.width).toBeGreaterThan(120)
    await expect(field).toHaveAttribute("placeholder", "Path")
    await expectPressBox(page.getByRole("button", { name: "Pages only" }))
    await expect(first.getByText("/api/checkout", { exact: true })).toBeInViewport({ ratio: 0.98 })
    await first.tap()
    const inspector = page.locator("[data-slot=request-inspector]")
    const action = inspector.getByRole("button", { name: "Show every request from this client" })
    await action.scrollIntoViewIfNeeded()
    await expect(action).toBeInViewport({ ratio: 0.98 })
    expect(await action.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await inspector.getByRole("button", { name: "Back to the requests" }).tap()
    await expect(first).toBeVisible()
    const bar = page.getByRole("navigation", { name: "Log view" })
    await bar.getByRole("button", { name: "Output" }).tap()
    const lines = page.getByLabel("Log lines")
    await expect(lines).toBeVisible()
    expect((await lines.boundingBox())!.height).toBeGreaterThan(150)
    await bar.getByRole("button", { name: "Events" }).tap()
    const events = page.getByRole("region", { name: "Container events" })
    await expect(events).toBeVisible()
    expect(
      await events.locator("..").evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1)
    const last = events.getByRole("button", { name: "Last lines", exact: true }).first()
    await expect(last).toHaveAttribute("aria-expanded", "false")
    await last.scrollIntoViewIfNeeded()
    await expectPressBox(last)
    await last.tap()
    const sample = page.getByRole("dialog", { name: /Last lines/ })
    await expectPhoneScreen(sample, "task", 320, 770)
    // The opener is outside the modal's accessibility tree while it is open.
    const opener = page.locator(`[aria-controls="${await sample.getAttribute("id")}"]`)
    await expect(opener).toHaveAttribute("aria-expanded", "true")
    const back = sample.getByRole("button", { name: "Back to events" })
    await expectPressBox(back)
    await back.tap()
    await expect(last).toHaveAttribute("aria-expanded", "false")
    await expect(last).toBeFocused()
  })
})

test.describe("on a phone", () => {
  test.use({ viewport: PHONE })

  test("the active method, path, response codes and first request fit above 300 px", async ({
    page,
  }) => {
    await mockProject(page)
    const urls = await asked(page)
    await page.goto("/deploy/7/logs")
    const path = page.getByLabel("Filter requests by path")
    const filters = page.getByRole("button", { name: /^Filters/ })
    const row = page.getByRole("button").filter({ hasText: "/api/checkout" }).first()
    await expect(row).toBeVisible()
    await expect(page.getByRole("radiogroup", { name: "Who sent them" })).toHaveCount(0)
    await filters.click()
    const choices = page.getByRole("dialog", { name: "Request filters" })
    await choices.getByRole("radio", { name: "People" }).click()
    await expect.poll(() => urls.at(-1)?.searchParams.get("who")).toBe("people")
    await choices.getByRole("button", { name: "POST" }).click()
    await expect.poll(() => urls.at(-1)?.searchParams.get("methods")).toBe("POST")
    await choices.getByRole("button", { name: "Done" }).click()
    await expect(choices).toBeHidden()
    await expect(filters).toContainText("POST · People")
    await expect(path).toBeInViewport()
    await expect(page.getByRole("button", { name: /5xx/ })).toBeInViewport()
    await expect(row).toBeInViewport()
    await risen(page)
    expect((await filters.boundingBox())!.y).toBeLessThan(300)
    expect((await row.boundingBox())!.y).toBeLessThan(300)
    await filters.click()
    await expect(choices.getByRole("button", { name: "POST" })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await choices.getByRole("button", { name: "POST" }).click()
    await expect.poll(() => urls.at(-1)?.searchParams.has("methods")).toBe(false)
    await page.keyboard.press("Escape")
    await expect(filters).toContainText("People")
  })

  test("the page is one pane the height of the window, with its views on a bar", async ({
    page,
  }) => {
    await mockProject(page)
    await page.goto("/deploy/7/logs")

    const bar = page
      .getByRole("navigation", { name: "Log view" })
      .and(page.locator("[data-slot=pane-bar]"))
    await expect(bar).toBeVisible()
    await expect(bar.getByRole("button")).toHaveText(
      ["Requests", "Insights", "Output", "Events"].map((name) => new RegExp(name)),
    )
    await expect(bar.getByRole("button", { name: "Requests" })).toHaveAttribute(
      "aria-current",
      "page",
    )
    // The strip's tabs are not drawn twice: the bar is the views on a phone.
    await expect(page.getByRole("tablist", { name: "Log view" })).toHaveCount(0)
    await expect(page.locator('[data-slot="stat-tile"]')).toHaveCount(0)

    await risen(page)
    const frame = (await page.locator('[data-slot="logs-workbench"]').boundingBox())!
    expect(Math.round(frame.x)).toBe(0)
    expect(Math.round(frame.width)).toBe(PHONE.width)
    expect(Math.round(frame.y + frame.height)).toBe(await frameFoot(page))
    // The page's own bar takes nothing of the foot: the product's tabs do.
    const tabs = (await tabBar(page).boundingBox())!
    expect((await bar.boundingBox())!.y).toBeLessThan(PHONE.height / 4)
    await expect.poll(() => occupied(page)).toBe(PHONE.height - Math.round(tabs.y))
    expect(
      await page.evaluate(() => {
        const frame = document.querySelector('[data-slot="page"]')!
        return (
          frame.scrollHeight <= frame.clientHeight + 1 &&
          document.documentElement.scrollWidth <= window.innerWidth
        )
      }),
    ).toBe(true)

    await bar.getByRole("button", { name: "Insights" }).click()
    await expect(page.getByText("Pages", { exact: true })).toBeVisible()
    await expect(page).toHaveURL(/view=insights/)
    await bar.getByRole("button", { name: "Output" }).click()
    await expect(page).toHaveURL(/view=output/)
    await bar.getByRole("button", { name: "Events" }).click()
    await expect(page.getByLabel("Filter container events")).toBeVisible()
    await expect(page).toHaveURL(/view=events/)
    await expect(bar.getByRole("button", { name: "Events" })).toHaveAttribute(
      "aria-description",
      "1",
    )
  })

  test("Requests is the rows alone, with the sentence a stop away", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/logs")
    await expect(page.getByRole("button").filter({ hasText: "/api/checkout" })).toBeVisible()
    await expect(headline(page)).toHaveCount(0)
    await expect(page.locator("[data-slot=metric-plot]")).toHaveCount(0)
    await page
      .getByRole("navigation", { name: "Log view" })
      .and(page.locator("[data-slot=pane-bar]"))
      .getByRole("button", { name: "Insights" })
      .click()
    await expect(headline(page)).toContainText("1,284 requests")
  })

  test("a request is the pane, with the way back to the rows", async ({ page }) => {
    await mockProject(page)
    await page.goto("/deploy/7/logs")
    await page.getByRole("button").filter({ hasText: "/api/checkout" }).first().click()
    const inspector = page.locator("[data-slot=request-inspector]")
    await expect(inspector).toBeVisible()
    await expect(page.getByRole("button").filter({ hasText: "/api/items" })).toHaveCount(0)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    await inspector.getByRole("button", { name: "Back to the requests" }).click()
    await expect(inspector).toHaveCount(0)
    await expect(page.getByRole("button").filter({ hasText: "/api/items" }).first()).toBeVisible()
  })
})

for (const viewport of [DESK, PHONE]) {
  test(`Logs follows the sidebar link, Back and Forward at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await mockProject(page)
    await page.goto("/deploy/7/logs?view=insights")
    const phone = viewport === PHONE
    const selected = async (name: string) => {
      const views = page.getByRole(phone ? "navigation" : "tablist", { name: "Log view" })
      await expect(
        views.getByRole(phone ? "button" : "tab", { name, exact: true }),
      ).toHaveAttribute(phone ? "aria-current" : "aria-selected", phone ? "page" : "true")
    }
    await selected("Insights")
    if (phone) await navigationButton(page).click()
    const sidebar = page.getByRole("navigation", { name: "Sidebar" })
    await sidebar.locator('a[href="/deploy/7/logs"]').click()
    await expect(page).toHaveURL(/\/deploy\/7\/logs$/)
    await selected("Requests")
    await page.goBack()
    await expect(page).toHaveURL(/\/deploy\/7\/logs\?view=insights$/)
    await selected("Insights")
    await page.goForward()
    await expect(page).toHaveURL(/\/deploy\/7\/logs$/)
    await selected("Requests")
  })

  test(`a read-only account is offered no rule to add, at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await mockProject(page)
    await page.route("**/api/v1/auth/session", (route) =>
      json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
    )
    await page.route("**/api/v1/deploy/7/alerts", (route) => json(route, { alerts: [] }))
    await page.goto("/deploy/7/logs?view=insights")

    await expect(headline(page).getByText("No alerts", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Add alert" })).toHaveCount(0)
    // The rules are still a link away, to be read.
    await expect(headline(page).getByRole("link", { name: "Alerts" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Block" })).toHaveCount(0)
  })
}

test("the first rule is added from the window's line", async ({ page }) => {
  await page.setViewportSize(DESK)
  await mockProject(page)
  await page.route("**/api/v1/deploy/7/alerts", async (route) =>
    route.request().method() === "GET" ? json(route, { alerts: [] }) : route.fallback(),
  )
  await page.goto("/deploy/7/logs?view=insights")
  await headline(page).getByRole("button", { name: "Add alert" }).click()
  const sheet = page.getByRole("dialog", { name: "Add alert" })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByLabel("Alert limit")).toBeVisible()
})

test("Insights says how long things took in one sentence, and each figure still narrows", async ({
  page,
}) => {
  await mockProject(page)
  const urls = await asked(page)
  await page.goto("/deploy/7/logs?view=insights")

  const times = page.locator('[data-slot="latency-readings"]')
  await expect(times).toHaveText(
    "Half inside 24ms, 19 in 20 inside 412ms, 99 in 100 inside 2.84s; the slowest took 3.12s.",
  )
  // No tile anywhere on Insights: the window's figures are the sentence over the chart.
  await expect(page.locator('[data-slot="stat-tile"]')).toHaveCount(0)
  await expect(headline(page)).toContainText("1,284 requests")
  for (const name of ["Half: 24ms", "19 in 20: 412ms", "99 in 100: 2.84s", "Slowest: 3.12s"]) {
    await expect(times.getByRole("button", { name: new RegExp(`^${name}`) })).toBeVisible()
  }
  await expect(times.getByRole("button", { name: /^99 in 100/ })).toHaveClass(/text-warning/)
  await expect(times.getByRole("button", { name: /^Half/ })).not.toHaveClass(/text-warning/)

  await times.getByRole("button", { name: /^99 in 100/ }).click()
  await expect.poll(() => urls.some((url) => url.searchParams.get("minMs") === "2840")).toBe(true)
  await expect(page.getByRole("button", { name: "Clear the slow filter" })).toBeVisible()
})

test("what was served is a line under Pages, and the heaviest pages keep their list", async ({
  page,
}) => {
  await mockProject(page)
  await page.goto("/deploy/7/logs?view=insights")

  const pages = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Pages", exact: true }),
  })
  await expect(pages).toContainText("39.4 MB sent")
  await expect(pages).toContainText("each on average")
  await expect(page.getByRole("heading", { name: "Served", exact: true })).toHaveCount(0)
})

for (const viewport of [DESK, PHONE]) {
  test(`a record that cannot be read is said as that, not as still reading, at ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    await mockProject(page)
    await page.route("**/api/v1/deploy/7/requests?*", (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "unavailable", message: "the log is not readable" },
        }),
      }),
    )
    await page.goto("/deploy/7/logs")
    await expect(page.getByText("Could not read the request record")).toBeVisible()
    await expect(page.locator("[data-slot=skeleton]").filter({ visible: true })).toHaveCount(0)
  })
}

test("the page has one name, as every page does", async ({ page }) => {
  await page.setViewportSize(DESK)
  await mockProject(page)
  await page.goto("/deploy/7/logs")
  await expect(page.locator("[data-workbench-header]")).toBeVisible()
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toHaveCount(1)
})

test("an old link to Builds opens the page's own view", async ({ page }) => {
  await mockProject(page)
  await page.goto("/deploy/7/logs?view=builds")
  await expect(page.getByRole("tab", { name: "Requests" })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("tab", { name: "Builds" })).toHaveCount(0)
})
