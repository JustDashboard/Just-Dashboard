import { expect, test, type Page } from "@playwright/test"
import { hold, mockDatabases } from "./database-fixture"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { risen } from "./risen"

/**
 * The Databases section's shell: the frame every page of a database is drawn
 * in, checked without any of the pages.
 *
 * A database is an address (`/databases/<id>/…`), the rail drills into it a
 * level below Databases with the engine's own pages in the engine's own
 * words, and every page opens on a line that says which database this is:
 * the database's header, the frame's own head on a workbench, a one-line
 * strip over the page of one item. These are the claims that makes — the
 * ones the areas built inside it rely on and none of them can check for
 * itself: a page is never mounted on an engine that lacks it, a stale or
 * mistyped address never opens another database, the reader's table survives
 * a trip through a page that cannot hold it, the header is in one place at
 * one height on every page, and nothing on it is drawn over anything else at
 * any width.
 */

const rail = (page: Page) => page.getByRole("navigation", { name: "Sidebar" })
const strip = (page: Page) => page.locator("[data-slot=database-strip]")
const where = (page: Page) => new URL(page.url()).pathname + new URL(page.url()).search
const railPages = (page: Page) =>
  rail(page)
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.textContent?.trim()))

test("Redis and MongoDB have only their own pages, under their own names", async ({ page }) => {
  await mockDatabases(page)

  await page.goto("/databases/4")
  await expect(rail(page).getByText("cache", { exact: true })).toBeVisible()
  expect(await railPages(page)).toEqual([
    "Home",
    "Assistant",
    "Keys",
    "Console",
    "Performance",
    "Logs",
    "Access",
    "Backups",
    "Import",
    "Alerts",
    "General",
    "Network",
    "Resources",
    "Parameters",
    "Modules",
    "Danger zone",
  ])

  await page.goto("/databases/5")
  await expect(rail(page).getByText("app", { exact: true })).toBeVisible()
  expect(await railPages(page)).toEqual([
    "Home",
    "Assistant",
    "Documents",
    "Aggregations",
    "Schema",
    "Performance",
    "Logs",
    "Access",
    "Backups",
    "Import",
    "Alerts",
    // A document database's parameters are status counters, which are Performance's.
    "General",
    "Network",
    "Resources",
    "Danger zone",
  ])
})

test("a page the engine lacks says so and asks the server nothing", async ({ page }) => {
  const { asked } = await mockDatabases(page)
  await page.goto("/databases/4/schema")

  await expect(page.getByText("Redis has no schema")).toBeVisible()
  await expect(page.getByRole("link", { name: "Open Keys" })).toHaveAttribute(
    "href",
    "/databases/4/data",
  )
  await page.waitForLoadState("networkidle")
  // The shell's own reads and nothing of a schema browser's.
  expect(asked.filter((request) => request.includes("/databases/4/"))).toEqual([])
})

test("the pages wait for what the server is, and are never mounted on its driver's product", async ({
  page,
}) => {
  // A MariaDB server is dialled with the `mysql` driver; only its summary
  // says what answered, and this one has no dumps.
  const summary = hold()
  const { asked } = await mockDatabases(page, {
    summaryHeld: summary.until,
    summaries: { 2: { capabilities: { dump: false, roles: false } } },
  })
  await page.goto("/databases/2/backups")

  // Until the summary answers there is no strip and no page of MySQL's.
  await expect.poll(() => asked).toContain("GET /databases/2")
  await expect(page.locator("[data-slot=page]").first()).toBeVisible()
  await expect(strip(page)).toHaveCount(0)
  await expect(rail(page).getByRole("link", { name: "Backups", exact: true })).toHaveCount(0)

  summary.release()
  await expect(page.getByText("MariaDB has no dumps")).toBeVisible()
  await expect(strip(page)).toContainText("MariaDB 11.8.9")
  expect(await railPages(page)).not.toContain("Backups")
  expect(await railPages(page)).not.toContain("Access")
  expect(asked.filter((request) => request.includes("/databases/2/"))).toEqual([])

  // The next arrival in this tab draws the rail as the engine it learned.
  await page.goto("/databases/2/logs")
  await expect(rail(page).getByText("blog", { exact: true })).toBeVisible()
  expect(await railPages(page)).not.toContain("Backups")
})

test("the exact summary starts with the list but cannot open a database by itself", async ({
  page,
}) => {
  const list = hold()
  const { asked } = await mockDatabases(page, {
    summaries: { 2: { capabilities: { dump: false, roles: false } } },
  })
  await page.route("**/api/v1/databases/", async (route) => {
    await list.until
    return route.fallback()
  })
  await page.goto("/databases/2/backups")
  await expect.poll(() => asked).toContain("GET /databases/2")
  await expect(strip(page)).toHaveCount(0)
  expect(asked.filter((request) => request.includes("/databases/2/"))).toEqual([])
  list.release()
  await expect(page.getByText("MariaDB has no dumps")).toBeVisible()
  expect(asked.filter((request) => request === "GET /databases/2")).toHaveLength(1)
  expect(asked.filter((request) => request.includes("/databases/2/"))).toEqual([])
})

test("a mismatched summary cannot select an engine or mount a workbench", async ({ page }) => {
  const { asked } = await mockDatabases(page, { summaries: { 2: { id: 4 } } })
  await page.goto("/databases/2/data")
  await expect(page.getByText("The server details do not match this saved database.")).toBeVisible()
  await expect(strip(page)).toHaveCount(0)
  expect(asked.filter((request) => request.includes("/databases/2/"))).toEqual([])
})

test("an address that names no database says so and opens no other", async ({ page }) => {
  await mockDatabases(page)

  for (const path of ["/databases/999/data", "/databases/007/data", "/databases/constructor"]) {
    await page.goto(path)
    await expect(page.getByRole("heading", { name: "Database not found" })).toBeVisible()
    await expect(page.getByRole("link", { name: "All databases" })).toHaveAttribute(
      "href",
      "/databases",
    )
    await expect(strip(page)).toHaveCount(0)
    // The rail stays on the section: no pages of a database that is not there.
    expect(await railPages(page), path).toEqual(["Databases", "Database map", "Add a database"])
    expect(where(page)).toBe(path)
  }
})

test("an address under a database that is none of its pages stays inside it", async ({ page }) => {
  await mockDatabases(page)
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/databases/1/no-such-page")
    await expect(page.getByText("Page not found").last()).toBeVisible()
    await expect(page.getByText("shop has no page at this address.", { exact: true })).toBeVisible()
    if (width === 1280) {
      await expect(strip(page)).toContainText("shop")
      await expect(rail(page).getByRole("link", { name: "General", exact: true })).toBeVisible()
    }
    const home = page.getByRole("link", { name: "Open the database's Home" })
    await expect(home).toHaveAttribute("href", "/databases/1")
    await home.click()
    await expect(page).toHaveURL(/\/databases\/1$/)
  }
})

test("recovery from an unknown nested page keeps a second database selected", async ({ page }) => {
  await mockDatabases(page)
  await page.goto("/databases/2/not-a-database-view")
  await expect(page.getByText("blog has no page at this address.", { exact: true })).toBeVisible()
  await page.getByRole("link", { name: "Open the database's Home" }).click()
  await expect(page).toHaveURL(/\/databases\/2$/)
  await expect(page.getByRole("button", { name: /Database: blog. Switch database/ })).toBeVisible()
})

test("addresses from before the connection moved into the path land on the page that took their work", async ({
  page,
}) => {
  await mockDatabases(page)

  await page.goto("/databases")
  await page.goto("/databases/browse?conn=1&schema=public&table=orders")
  await expect(page).toHaveURL(/\/databases\/1\/data\?schema=public&table=orders$/)
  await expect(strip(page)).toContainText("shop")
  // Replaced, not pushed: Back does not return to the address that redirects.
  await page.goBack()
  await expect(page).toHaveURL(/\/databases$/)

  await page.goto("/databases/logs?conn=1&view=queries")
  await expect(page).toHaveURL(/\/databases\/1\/logs\?view=queries$/)
  await page.goto("/databases/connection?conn=4")
  await expect(page).toHaveURL(/\/databases\/4\/settings$/)
  await page.goto("/databases/topology")
  await expect(page).toHaveURL(/\/databases\/map$/)
  // An old page with no connection named opens the list, not a guess.
  await page.goto("/databases/overview")
  await expect(page).toHaveURL(/\/databases$/)
})

test("the reader's table survives a trip through a page that cannot hold it", async ({ page }) => {
  await mockDatabases(page)
  await page.goto("/databases/1/data?schema=public&table=orders")
  const link = (name: string) => rail(page).getByRole("link", { name, exact: true })

  // Query can hold the schema; Settings can hold neither.
  await expect(link("Query")).toHaveAttribute("href", "/databases/1/query?schema=public")
  await expect(link("General")).toHaveAttribute("href", "/databases/1/settings")
  await expect(link("Danger zone")).toHaveAttribute("href", "/databases/1/settings/danger")
  await link("General").click()
  await expect(page).toHaveURL(/\/databases\/1\/settings$/)
  await expect(link("Data")).toHaveAttribute("href", "/databases/1/data?schema=public&table=orders")
  await link("Data").click()
  await expect(page).toHaveURL(/\/databases\/1\/data\?schema=public&table=orders$/)

  // A bare link — the palette's, a bookmark of the page — is completed.
  await page.goto("/databases/1/schema")
  await expect(page).toHaveURL(/\/databases\/1\/schema\?schema=public&table=orders$/)

  // A table does not follow the reader into another schema.
  await page.goto("/databases/1/query?schema=sales")
  await expect(link("Data")).toHaveAttribute("href", "/databases/1/data?schema=sales")

  // And one database's place is not another's.
  await page.goto("/databases/2/data")
  await expect(strip(page)).toContainText("blog")
  expect(where(page)).toBe("/databases/2/data")
})

test("two changes to the address made by one press both land", async ({ page }) => {
  // "Server log around this" changes the source and the view together. Each
  // write used to start from the address as rendered, so the second undid
  // the first; the context's writer makes one change of the two.
  const file = "/var/log/postgresql/postgresql-17-main.log"
  const journal = "journal:postgresql@17-main.service"
  const base = { kind: "journal", lens: "postgres", rotated: false }
  await mockDatabases(page, {
    logSources: {
      sources: [
        {
          ...base,
          id: `file:${file}`,
          label: "postgresql-17-main.log",
          kind: "app",
          primary: true,
        },
        { ...base, id: journal, label: "postgresql@17-main.service" },
      ],
    },
    queryLog: {
      supported: true,
      source: "log",
      truncated: false,
      entries: [
        {
          at: "2026-09-27T10:01:03.221Z",
          durationMs: 1843.2,
          query: "SELECT o.id, o.total FROM orders o JOIN customers c ON c.id = o.customer_id",
          fp: "3f2a9c1d0b7e",
          user: "postgres",
          db: "shop",
        },
      ],
    },
  })
  await page.goto(`/databases/1/logs?source=${encodeURIComponent(journal)}&view=queries`)

  await page.getByRole("button", { name: /SELECT o\.id, o\.total FROM orders/ }).click()
  await page.getByRole("button", { name: "Server log around this" }).click()

  await expect(page).toHaveURL(/source=file%3A%2Fvar%2Flog%2Fpostgresql/)
  await expect(page).toHaveURL(/view=search/)
  await expect(page.getByRole("combobox", { name: "Server log" })).toContainText(
    "postgresql-17-main.log",
  )

  await page.getByRole("button", { name: "Back to Queries" }).click()
  await expect(page).toHaveURL(/view=queries/)
  await expect(page.getByRole("combobox", { name: "Server log" })).toContainText(
    "postgresql@17-main.service",
  )
  await expect(page.getByRole("button", { name: "Server log around this" })).toBeFocused()

  // Opening the statement creates a draft. No intermediate history entry
  // or request URL may carry the SQL, even if the editor rewrites the URL.
  const visited: string[] = []
  page.on("framenavigated", (frame) => visited.push(frame.url()))
  page.on("request", (request) => visited.push(request.url()))
  await page.getByRole("button", { name: "Open in Query" }).click()
  await expect(page).toHaveURL(/\/databases\/1\/query/)
  await expect(page.locator("[data-slot=sql-editor] .view-lines")).toContainText(
    "SELECT o.id, o.total FROM orders",
    { timeout: 45_000 },
  )
  expect(visited.filter((url) => /[?&]sql=|customer_id/.test(url))).toEqual([])
})

test("empty query logs say which window is empty once and keep the server log's availability", async ({
  page,
}) => {
  await mockDatabases(page, {
    logSources: {
      sources: [],
      reason: "This server runs on another machine, so its log is not here.",
    },
  })
  await page.route(/\/databases\/1\/statements\?/, (route) =>
    route.fulfill({ json: { supported: true, statements: [], totalMs: 0 } }),
  )
  await page.goto("/databases/1/logs")
  const ranges = page.getByRole("group", { name: "Window" })
  const empty = page.locator("[data-slot=page] [data-slot=empty-state]")
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(page.getByText(/its log is not here/)).toBeVisible()
    await expect(ranges.getByRole("button")).toHaveText(["1h", "24h", "7d"])
    for (const range of ["24h", "1h", "7d"]) {
      const chip = ranges.getByRole("button", { name: range, exact: true })
      await expect(chip).toBeInViewport()
      await chip.click()
      await expect(empty).toHaveText(`No slow statements in the last ${range}`)
    }
    await page.getByRole("button", { name: "Top statements", exact: true }).click()
    await expect(page.getByText(/Nothing has been counted yet/)).toBeVisible()
    await expect(ranges).toHaveCount(0)
    await page.getByRole("button", { name: "Latest", exact: true }).click()
    await expect(ranges.getByRole("button", { name: "7d" })).toHaveAttribute("aria-pressed", "true")
  }
})

test("on a phone a server's log is the screen's width, under a bar of its views", async ({
  page,
}) => {
  const journal = "journal:postgresql@17-main.service"
  await mockDatabases(page, {
    logSources: {
      sources: [
        {
          id: journal,
          label: "postgresql@17-main.service",
          kind: "journal",
          lens: "postgres",
          rotated: false,
          primary: true,
        },
        {
          id: "file:/var/log/postgresql/postgresql-17-main.log",
          label: "postgresql-17-main.log",
          kind: "app",
          lens: "postgres",
          rotated: false,
        },
      ],
    },
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/databases/1/logs")
  const bar = page.getByRole("navigation", { name: "Log views" })
  await expect(bar.getByRole("button")).toHaveText([
    "Live",
    "History",
    "Insights",
    "Queries",
    "Runs",
  ])
  const over = (await bar.boundingBox())!
  expect([over.x, over.width]).toEqual([0, 390])
  expect(over.y).toBeLessThan(844 / 4)
  // The strip's own views give way to the bar, and the pane draws no frame.
  await expect(page.getByRole("navigation", { name: "Log mode" })).toBeHidden()
  await bar.getByRole("button", { name: "History" }).click()
  await expect(page).toHaveURL(/view=search/)
  await expect(bar.getByRole("button", { name: "History" })).toHaveAttribute("aria-current", "page")
  await bar.getByRole("button", { name: "Queries" }).click()
  await expect(page).toHaveURL(/view=queries/)
  await expect(bar.getByRole("button", { name: "Queries" })).toHaveAttribute("aria-current", "page")

  const source = page.getByRole("combobox", { name: "Server log" })
  await source.click()
  const sources = page.getByRole("dialog", { name: "Server log" })
  await expect(sources).toHaveAttribute("data-phone-screen", "destinations")
  await sources.getByRole("option", { name: "postgresql-17-main.log", exact: true }).click()
  await expect(source).toContainText("postgresql-17-main.log")
  await expect(page).toHaveURL(/source=file%3A%2Fvar%2Flog%2Fpostgresql/)
  await expect(page).toHaveURL(/view=queries/)
  await expect(bar.getByRole("button", { name: "Runs" })).toHaveCount(0)
})

test("the switcher groups by engine, reads a stopped server as stopped and keeps the place on the one already open", async ({
  page,
}) => {
  await mockDatabases(page, {
    fleet: {
      2: { ok: false, state: "stopped", error: undefined },
      4: { ok: false, state: "unreachable", error: "dial tcp 127.0.0.1:6379: connection refused" },
    },
  })
  await page.goto("/databases/1/data?schema=public&table=orders")
  await page.getByRole("button", { name: /^Database: shop/ }).click()

  const row = (name: string) => page.getByRole("option", { name: new RegExp(name) })
  await expect(row("blog").getByRole("img", { name: "stopped" })).toBeVisible()
  // Somebody stopped it: that is a fact, not a failure, and takes no red.
  await expect(row("blog").getByRole("img").locator("span")).toHaveClass(/bg-muted-foreground/)
  await expect(row("cache").getByRole("img", { name: "unreachable" })).toBeVisible()
  await expect(row("cache").getByRole("img").locator("span")).toHaveClass(/bg-destructive/)
  await expect(row("shop").getByRole("img", { name: "connected" })).toBeVisible()
  await expect(page.locator("[cmdk-group-heading]")).toHaveText([
    "MariaDB",
    "MongoDB",
    "PostgreSQL",
    "Redis",
    "SQLite",
  ])
  await expect(page.getByRole("link", { name: "All databases" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Add a database" })).toBeVisible()

  // Choosing where you already are changes nothing, the table included.
  await row("shop").click()
  await expect(page.getByRole("option")).toHaveCount(0)
  expect(where(page)).toBe("/databases/1/data?schema=public&table=orders")

  // Another database opens on the same page where its engine has one, and
  // the keyboard's place goes with it.
  await page.getByRole("button", { name: /^Database: shop/ }).click()
  await page.keyboard.type("blog")
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/databases\/2\/data$/)
  await expect(page.getByRole("button", { name: /^Database: blog/ })).toBeFocused()

  // The control center reads the same server the same way.
  await page.goto("/databases")
  const card = page.locator("[data-slot=choice-row]", { hasText: "blog" })
  await expect(card.locator("[data-slot=database-status]")).toHaveText("stopped")
})

test("a password asked for is not shown once the popover it was asked in has closed", async ({
  page,
}) => {
  const read = hold()
  const { asked } = await mockDatabases(page, { urlHeld: read.until })
  await page.goto("/databases/1/performance")
  const reads = () => asked.filter((request) => request === "GET /databases/1/url").length
  const string = page.locator("[data-slot=connection-string]")
  const show = page.getByRole("button", { name: "Show the password" })

  await page.getByRole("button", { name: "Connect" }).click()
  await expect(string).toContainText("••••••")
  // Drawing the masked string reads nothing audited.
  expect(reads()).toBe(0)

  // Asked for, and closed while the answer is still on its way.
  await show.click()
  await expect.poll(reads).toBe(1)
  await page.keyboard.press("Escape")
  await expect(string).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeFocused()
  const answered = page.waitForResponse((response) => response.url().includes("/databases/1/url"))
  read.release()
  await answered

  await page.getByRole("button", { name: "Connect" }).click()
  // The control is held while a read is out, so once it can be pressed again
  // the late answer has been dealt with — and it is still the one that shows.
  await expect(show).toBeEnabled()
  await expect(string).toContainText("••••••")
  await expect(string).not.toContainText("s3cret")
  await expect(page.getByRole("button", { name: "Hide the password" })).toHaveCount(0)
  expect(reads()).toBe(1)

  // Asked for and waited for, it is shown — and quoted so a shell reads none of it.
  await show.click()
  await expect(string).toContainText("s3cret")
  await page.getByRole("radio", { name: "psql", exact: true }).click()
  await expect(string).toHaveText(
    "psql 'postgres://app:s3cret@127.0.0.1:5432/shop_main?sslmode=disable'",
  )
})

test.describe("a phone connection string", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 640 } })
  test("touch dismissal forgets the target and any revealed password", async ({ page }) => {
    const { asked } = await mockDatabases(page)
    await page.goto("/databases/1/performance")
    const button = page.getByRole("button", { name: "Connect", exact: true })
    await button.tap()
    const popover = page.locator("[data-slot=connect-popover]")
    await popover.getByRole("radio", { name: "Inside Docker" }).tap()
    await popover.getByRole("button", { name: "Show the password" }).tap()
    await expect(popover).toContainText("s3cret")
    expect(
      await popover.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
      ),
    ).toBe(true)
    const screen = page.getByRole("dialog", { name: "Connect", exact: true })
    await expectPhoneScreen(screen, "task", 320, 640)
    await (await expectPhoneBack(screen, "Close")).tap()
    await expect(popover).toHaveCount(0)
    await expect(button).toBeFocused()
    await button.tap()
    await expect(popover.getByRole("radio", { name: "This server" })).toBeChecked()
    await expect(popover).not.toContainText("s3cret")
    expect(asked.filter((x) => x === "GET /databases/1/url")).toHaveLength(1)
  })
})

test("a reader can copy a password-free path without reading a credential", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const { asked } = await mockDatabases(page, { viewer: true })
  await page.goto("/databases/7/access")
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  const popover = page.locator("[data-slot=connect-popover]")
  await expect(popover.getByRole("button", { name: "Show the password" })).toHaveCount(0)
  await popover.getByRole("button", { name: "Copy", exact: true }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("/srv/notes/notes.db")
  expect(asked).not.toContain("GET /databases/7/url")
})

test("a role that may not read the password is not offered it", async ({ page }) => {
  const { asked } = await mockDatabases(page, { viewer: true })
  await page.goto("/databases/1/performance")
  await page.getByRole("button", { name: "Connect" }).click()

  await expect(page.locator("[data-slot=connection-string]")).toContainText("••••••")
  await expect(page.getByRole("button", { name: "Show the password" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Copy" })).toHaveCount(0)
  expect(asked.filter((request) => /\/(url|access)$/.test(request))).toEqual([])
})

/** Every pair of the strip's marks and controls that is drawn over one another. */
function stripOverlaps(page: Page) {
  return page.evaluate(() => {
    const row = document.querySelector("[data-slot=database-strip]")?.firstElementChild
    if (!row) return ["no strip"]
    const parts = [
      ...row.querySelectorAll<HTMLElement>(
        "button, [data-slot=tag], [data-slot=database-status], [data-slot=product-logo]",
      ),
    ].filter((el) => el.getBoundingClientRect().width > 0)
    const bad: string[] = []
    const name = (el: HTMLElement) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim()
    for (const [index, a] of parts.entries()) {
      const one = a.getBoundingClientRect()
      if (one.right > window.innerWidth + 1) bad.push(`${name(a)} runs past the window`)
      for (const b of parts.slice(index + 1)) {
        if (a.contains(b) || b.contains(a)) continue
        const other = b.getBoundingClientRect()
        const across = Math.min(one.right, other.right) - Math.max(one.left, other.left)
        const down = Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top)
        if (across > 1 && down > 1) bad.push(`${name(a)} over ${name(b)}`)
      }
    }
    return bad
  })
}

for (const width of [390, 800, 1024, 1280]) {
  test(`nothing on the strip is drawn over anything else at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    // The longest of everything at once: a name that has to give way, both
    // labels, and the longest word a status has.
    const labels = {
      name: "customer-orders-production-eu-west-1",
      environment: "production",
      readOnly: true,
    }
    await mockDatabases(page, {
      rows: {
        1: { ...labels, broken: true, brokenReason: "the sealed DSN no longer opens" },
      },
    })
    await page.goto("/databases/1/performance")

    await expect(strip(page).locator("[data-slot=database-status]")).toHaveText("cannot be opened")
    await expect(strip(page).getByText("production", { exact: true })).toBeVisible()
    await expect(strip(page).getByText("protected", { exact: true })).toBeVisible()
    expect(await stripOverlaps(page)).toEqual([])

    // The page under it is not pushed sideways either. The shell's own
    // scroll container hides an overflow, so it is the one measured.
    const fits = await strip(page).evaluate((el) => {
      const region = el.parentElement!
      return region.scrollWidth <= region.clientWidth
    })
    expect(fits, "the strip is wider than the page").toBe(true)
  })
}

test("an environment is printed as the operator typed it", async ({ page }) => {
  await mockDatabases(page, { rows: { 1: { environment: "eu-west qa" } } })
  await page.goto("/databases/1/performance")

  const tag = strip(page).locator("[data-slot=tag]").first()
  await expect(tag).toHaveText("eu-west qa")
  await expect(tag).toHaveCSS("text-transform", "none")
})

/**
 * Where the shell's page ends: the window's foot on a phone, and from `md` up
 * the inner edge of the sheet the page is drawn on, which stands 8px in from
 * the window with its own 1px edge.
 */
function shellFoot(page: Page) {
  return page
    .locator("[data-workspace-shell-scroll]")
    .evaluate((el) => Math.round(el.getBoundingClientRect().bottom))
}

test("a workbench is exactly the window that the strip leaves", async ({ page }) => {
  await mockDatabases(page, { rows: { 1: { environment: "production", readOnly: true } } })

  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    for (const path of ["/databases/1/data", "/databases/1/query", "/databases/1/schema"]) {
      await page.goto(path)
      await expect(strip(page)).toBeVisible()
      const surface = page.locator("[data-slot=page]").first()
      await expect(surface).toBeVisible()
      const bottom = await surface.evaluate((el) => Math.round(el.getBoundingClientRect().bottom))
      expect(bottom, `${path} at ${width}`).toBe(await shellFoot(page))
      if (width < 768) expect(bottom, `${path} at ${width}`).toBe(height)
    }
  }
})

test("the home's switcher shows its focus ring whole", async ({ page }) => {
  await mockDatabases(page)
  await page.goto("/databases/1")
  const name = page.getByRole("button", { name: /^Database: shop/ })
  await expect(name).toBeVisible()
  await name.focus()

  // The title's box clips what leaves it, so the ring is drawn inside.
  await expect(name).toHaveCSS("outline-offset", "-2px")
})

test("the palette opens any database, and the pages of the one being looked at", async ({
  page,
}) => {
  await mockDatabases(page)
  await page.goto("/databases/4/data")
  await expect(strip(page)).toContainText("cache")
  await page.keyboard.press("ControlOrMeta+k")

  const palette = page.getByRole("dialog", { name: "Command palette" })
  const search = palette.getByRole("combobox", { name: "Search dashboard" })
  const results = palette.getByRole("listbox")
  await search.fill("page: cache")
  await expect(results.getByRole("option", { name: /Keys.*cache/ })).toBeVisible()
  await expect(results.getByRole("option", { name: /Console.*cache/ })).toBeVisible()
  await expect(results.getByRole("option", { name: /Schema/ })).toHaveCount(0)

  await search.fill("open shop")
  await results.getByRole("option", { name: /^shop\b/ }).click()
  await expect(page).toHaveURL(/\/databases\/1$/)
})

test("what the tab remembers of the databases is the tab's, and nothing is left in the browser", async ({
  page,
}) => {
  await mockDatabases(page)
  await page.goto("/databases/1/data")
  await expect(strip(page)).toContainText("shop")

  const stores = await page.evaluate(() => ({
    local: Object.keys(localStorage).filter((key) => key.includes("databases")),
    session: Object.keys(sessionStorage).filter((key) => key.includes("databases.known")),
  }))
  // Connection names are the server's data: they must go with the session.
  expect(stores.local).toEqual([])
  expect(stores.session).toHaveLength(1)
})

// ---- what a page under a database opens on (`shell/header-rule.ts`) ---------

/** The database's header, drawn by the shell over a page with no line of its own. */
const header = (page: Page) => page.locator("[data-slot=database-strip][data-head=page]")
const line = (page: Page) => header(page).locator("[data-slot=host-identity]")

/** Every page that opens on the header: the reading pages, the two held to the window, and no page at all. */
const UNDER_THE_HEADER = [
  "/databases/1",
  "/databases/1/assistant",
  "/databases/1/search",
  "/databases/1/generate",
  "/databases/1/performance",
  "/databases/1/logs",
  "/databases/1/access",
  "/databases/1/backups",
  "/databases/1/alerts",
  "/databases/1/settings",
  "/databases/1/settings/network",
  "/databases/1/settings/danger",
  "/databases/1/no-such-page",
]

/** The pages with a blue command of their own: the header's steps back to grey, so one is blue. */
const OWN_COMMAND = ["/databases/1/assistant", "/databases/1/search", "/databases/1/generate"]

const LABELLED = { rows: { 1: { environment: "production", readOnly: true } } }

for (const [width, height] of [
  [1280, 900],
  [390, 844],
] as const) {
  test(`every page of a database opens on the same header, in one place, at ${width}`, async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width, height })
    await mockDatabases(page, LABELLED)

    let first: { x: number; y: number; width: number; height: number } | undefined
    for (const path of UNDER_THE_HEADER) {
      await page.goto(path)
      await expect(header(page), path).toHaveCount(1)
      // What it is, whether it answers, what it is for, the command and the menu.
      await expect(line(page)).toContainText("PostgreSQL 16.4")
      await expect(line(page).locator("[data-slot=database-status]")).toHaveText("connected")
      await expect(line(page).getByText("production", { exact: true })).toBeVisible()
      await expect(line(page).getByText("protected", { exact: true })).toBeVisible()
      const open = line(page).getByRole("link", { name: "Open data" })
      await expect(open).toHaveAttribute("href", "/databases/1/data")
      await expect(open).toHaveAttribute(
        "data-variant",
        OWN_COMMAND.includes(path) ? "outline" : "default",
      )
      await expect(line(page).getByRole("button", { name: "Connect" })).toBeVisible()
      await expect(line(page).getByRole("button", { name: "Actions for shop" })).toBeVisible()
      // One line about the database, and it is this one: no strip beside it.
      await expect(strip(page)).toHaveCount(1)
      await expect(page.locator("[data-slot=host-identity]")).toHaveCount(1)
      await page.waitForLoadState("networkidle")
      await risen(page)
      const box = (await line(page).boundingBox())!
      first ??= box
      // A phone gives the assistant the whole screen (`shell/phone-tabs.ts`), so
      // the shell's way back stands over the line, as tall as it is.
      const back =
        width < 768 && path === "/databases/1/assistant"
          ? (await page.getByRole("banner").boundingBox())!.height
          : 0
      expect({ ...box, y: box.y - back }, `${path} at ${width}`).toEqual(first)
      // Nothing of it is wider than the window.
      expect(box.x + box.width).toBeLessThanOrEqual(width)
    }
  })
}

for (const path of [
  "/databases/1/data",
  "/databases/1/query",
  "/databases/1/schema",
  "/databases/1/diagram",
  "/databases/4/data",
  "/databases/5/query",
]) {
  test(`a workbench heads itself and uses the whole sheet without a second header at ${path}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 900 })
    await mockDatabases(page)
    await page.goto(path)
    await expect(strip(page), path).toHaveCount(1)
    await expect(strip(page)).toHaveAttribute("data-head", "workbench")
    await expect(header(page)).toHaveCount(0)
    const available = await page
      .locator("[data-slot=database-pages]")
      .evaluate((el) => el.clientWidth)
    expect(available, path).toBeGreaterThan(1440)
    await expect(page.locator("[data-slot=page]").first()).toHaveCSS("width", `${available}px`)
  })
}

test("an engine without the requested workbench explains it under its usual header", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 900 })
  await mockDatabases(page)
  await page.goto("/databases/4/schema")
  await expect(page.getByText("Redis has no schema")).toBeVisible()
  await expect(header(page)).toHaveCount(1)
  await expect(line(page)).toContainText("Redis 7.4.1")
  await expect(line(page).getByRole("link", { name: "Browse keys" })).toBeVisible()
})

test("a flow opens on its own question and the way back, with no header over it", async ({
  page,
}) => {
  await mockDatabases(page, LABELLED)
  await page.goto("/databases/1/import")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Where is the database coming from?",
  )
  await expect(header(page)).toHaveCount(0)
  await expect(strip(page)).toHaveCount(0)
  const flow = page.locator("[data-slot=flow-header]")
  await expect(flow.getByRole("link", { name: "shop" })).toHaveAttribute("href", "/databases/1")
  await expect(flow).toContainText("Step 1 of 4")
})

test("the page of one item keeps the one-line strip over its own line", async ({ page }) => {
  await mockDatabases(page, LABELLED)
  for (const path of [
    "/databases/1/performance/statements/s2",
    "/databases/1/performance/tables/public.orders",
    "/databases/1/performance/sessions/52",
    "/databases/1/access/app",
  ]) {
    await page.goto(path)
    await expect(strip(page), path).toHaveCount(1)
    await expect(header(page)).toHaveCount(0)
    await expect(strip(page)).not.toHaveAttribute("data-head", /.+/)
    // One row: the name, the labels, whether it answers, Connect and the menu.
    await expect(strip(page)).toContainText("shop")
    await expect(strip(page).getByText("production", { exact: true })).toBeVisible()
    await expect(strip(page).getByRole("button", { name: "Actions for shop" })).toBeVisible()
    expect((await strip(page).boundingBox())!.height, path).toBeLessThan(60)
    // The rail lights the page the item was opened from, and Home stays unlit.
    await expect(
      rail(page).locator('[data-sidebar="menu-button"][data-active="true"]'),
      path,
    ).toHaveText([path.includes("/access/") ? "Access" : "Performance"])
  }
  // The list an item belongs to is not an item: it opens on the header.
  await page.goto("/databases/1/access")
  await expect(header(page)).toHaveCount(1)
})

test("the header holds its place while the page under it is read, and when another page is opened", async ({
  page,
}) => {
  for (const [width, height] of [
    [1280, 900],
    [390, 844],
  ] as const) {
    await page.unrouteAll({ behavior: "ignoreErrors" })
    await page.setViewportSize({ width, height })
    await mockDatabases(page, LABELLED)
    // Every read of the page's own waits; the header has what it needs already.
    const reads = hold()
    await page.route(/\/api\/v1\/databases\/1\/.+/, async (route) => {
      await reads.until
      await route.fallback()
    })
    await page.goto("/databases/1/backups")
    await expect(line(page)).toContainText("PostgreSQL 16.4")
    await risen(page)
    const waiting = (await line(page).boundingBox())!

    reads.release()
    await page.waitForLoadState("networkidle")
    await risen(page)
    expect(await line(page).boundingBox(), `read at ${width}`).toEqual(waiting)

    // Going on to another page of the database moves nothing above the page.
    await page.goto("/databases/1/settings")
    await page.waitForLoadState("networkidle")
    await risen(page)
    expect(await line(page).boundingBox(), `the next page at ${width}`).toEqual(waiting)
  }
})

test("a page opened from one scrolled down starts at the header", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await mockDatabases(page)
  await page.goto("/databases/1")
  const region = page.locator("[data-slot=database-pages]")
  await expect(line(page)).toBeVisible()
  await page.waitForLoadState("networkidle")
  await region.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect.poll(() => region.evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
  await expect(line(page)).not.toBeInViewport()

  // A long page, so the region does not come back to its top by running out of page.
  await rail(page).getByRole("link", { name: "General", exact: true }).click()
  await expect(page).toHaveURL(/\/databases\/1\/settings$/)
  await expect(line(page)).toBeInViewport()
  await expect.poll(() => region.evaluate((el) => el.scrollTop)).toBe(0)
})

test("the pages held to the window under the header end at its foot", async ({ page }) => {
  await mockDatabases(page)
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    for (const path of ["/databases/1/logs", "/databases/1/assistant"]) {
      await page.goto(path)
      await expect(header(page)).toBeVisible()
      const surface = page.locator("[data-slot=page]").first()
      await expect(surface).toBeVisible()
      await risen(page)
      const box = (await surface.boundingBox())!
      const head = (await header(page).boundingBox())!
      // Directly under the header, down to the window's foot, with nothing left to scroll.
      expect(Math.round(box.y), `${path} at ${width}`).toBe(Math.round(head.y + head.height))
      expect(Math.round(box.y + box.height), `${path} at ${width}`).toBe(await shellFoot(page))
      if (width < 768) expect(Math.round(box.y + box.height), `${path} at ${width}`).toBe(height)
      expect(
        await page
          .locator("[data-slot=database-pages]")
          .evaluate((el) => el.scrollHeight - el.clientHeight),
      ).toBeLessThanOrEqual(1)
      // Its frame's edges are the header's: the page's own gutters, not a
      // workbench's. Below `lg` Logs is the screen's width, as a project's
      // Logs is, under a bar of its views.
      const gutter = await surface.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))
      const lead = await header(page).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))
      expect(gutter, `${path} at ${width}`).toBe(path.endsWith("/logs") && width < 1024 ? 0 : lead)
    }
  }
})

test("on a narrow line the commands stand under the facts, on a phone beside the name, and a long name is read whole", async ({
  page,
}) => {
  await mockDatabases(page, {
    rows: {
      1: { name: "orders-production-primary-eu", environment: "production", readOnly: true },
    },
  })
  await page.goto("/databases/1/backups")
  const name = line(page).getByRole("button", { name: /^Database: orders-production-primary-eu/ })
  // With the sidebar in its drawer and 20px gutters, 711 and 712 put
  // the header one pixel below and exactly at its 42rem command breakpoint.
  for (const width of [390, 711, 712, 768, 900, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(name).toBeVisible()
    await risen(page)
    const named = (await name.boundingBox())!
    expect(
      await name.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      `the name is cut at ${width}`,
    ).toBe(true)
    const open = (await line(page).getByRole("link", { name: "Open data" }).boundingBox())!
    const facts = (await line(page).getByText("PostgreSQL 16.4").boundingBox())!
    if (width === 711) {
      expect(open.y, `the command is under the facts at ${width}`).toBeGreaterThan(
        facts.y + facts.height - 1,
      )
    } else {
      expect(open.x, `the command is right of the name at ${width}`).toBeGreaterThanOrEqual(
        named.x + named.width - 1,
      )
      expect(open.y, `the command starts above the facts at ${width}`).toBeLessThan(facts.y)
    }
    if (width === 390) {
      // A phone's line is one row over one line of facts: the command is on
      // the name's row, level with it and at its right, above the facts.
      const state = line(page).locator("[data-slot=identity-state]")
      await expect(state).toContainText("production")
      await expect(state).toContainText("protected")
      // The three words of the state leave no room for the version, which is
      // left off whole rather than cut.
      await expect(line(page).getByText("PostgreSQL 16.4")).toBeHidden()
      const row = (await line(page).locator("[data-slot=identity-facts]").boundingBox())!
      const said = (await state.boundingBox())!
      expect(said.x).toBeGreaterThanOrEqual(row.x)
      expect(said.x + said.width).toBeLessThanOrEqual(row.x + row.width)
      const middle = (box: { y: number; height: number }) => box.y + box.height / 2
      expect(
        Math.abs(middle(open) - middle(named)),
        `the command is level with the name at ${width}`,
      ).toBeLessThanOrEqual(2)
      expect(
        open.y + open.height,
        `the command is above the facts at ${width}`,
      ).toBeLessThanOrEqual(row.y + 1)
    }
    expect(await stripOverlaps(page)).toEqual([])
  }
})
