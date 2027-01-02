import { expect, test, type Page } from "@playwright/test"
import { risen } from "./risen"
import { choosePageView } from "./page-views"
import {
  alarmingHistory,
  alarmingSessions,
  attackSummary,
  failure,
  loginHistory,
  loginSessions,
  longHistory,
  mockLogins,
  narrowed,
  viewer,
  type Mutation,
} from "./security-logins-fixture"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * The Logins page against a mocked API: the line, then three views in the
 * address (Sessions, History, Failed attempts) with no picture; each table
 * read down its columns with its heading held, every row one height in every
 * state; End and Block run from the rows and from the findings; nothing is
 * offered to an account that may not use it. The Security overview's own
 * tests follow at the end.
 */

const LOGINS = "/security/logins"

const unreadable = failure(503, "unavailable", "the host could not be read")
const sourcesTried = failure(
  503,
  "login_history_unavailable",
  "The login record cannot be read on this server: tried last, wtmpdb, the journal, /var/log/auth.log and /var/log/secure; installing wtmpdb brings it back.",
)

async function loaded(page: Page) {
  await page.waitForSelector("[data-slot=page]")
  await page.waitForFunction(
    () =>
      !document.querySelector(
        "[data-slot=page] [data-slot=skeleton], [data-slot=page] [data-slot=ghost-rows]",
      ),
  )
  await risen(page)
}

/** Where each named block stands, to the pixel. */
async function places(page: Page, selectors: string[]) {
  await risen(page)
  return page.evaluate(
    (selectors) =>
      selectors.map((selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect()
        return box ? { top: Math.round(box.top), height: Math.round(box.height) } : null
      }),
    selectors,
  )
}

/** The heights of a run of rows and the steps between them. */
async function rhythm(page: Page, selector: string) {
  return page.evaluate((selector) => {
    const boxes = Array.from(document.querySelectorAll(selector))
      .map((el) => el.getBoundingClientRect())
      .filter((box) => box.height > 0)
    return {
      heights: [...new Set(boxes.map((box) => Math.round(box.height)))],
      count: boxes.length,
    }
  }, selector)
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** The page's reads, answered with the backend's newer shapes unless a test says otherwise. */
function mock(
  page: Page,
  mutations: Mutation[] = [],
  options: { session?: typeof viewer; overrides?: Record<string, unknown> } = {},
) {
  return mockLogins(page, mutations, {
    session: options.session,
    overrides: {
      "/ssh-sessions": loginSessions,
      "/logins/attackers": attackSummary,
      ...options.overrides,
    },
  })
}

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: false })
const table = (page: Page, name: string) => page.getByRole("table", { name, exact: true })
const rowOf = (page: Page, tableName: string, text: string) =>
  table(page, tableName).getByRole("row").filter({ hasText: text })

test.describe("logins", () => {
  test("opens on the server, then three views and no picture", async ({ page }) => {
    await mock(page)
    await page.goto(LOGINS)
    await loaded(page)

    await expect(page.locator("[data-slot=logins-picture], [data-slot=wire-flow]")).toHaveCount(0)
    await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
    const line = page.getByRole("region", { name: "Logins on this server" })
    await expect(line).toContainText("atlas")
    await expect(line).toContainText("4 signed in")
    // Everyone in is somebody the record knows: no second state.
    await expect(line).not.toContainText("new address")
    await expect(line).toContainText("last login")
    await expect(line).toContainText("deploy")
    await expect(line).toContainText("2,330 failed attempts in 7 days")

    const strip = page.getByRole("tablist", { name: "Views of the login record" })
    await expect(strip.getByRole("tab")).toHaveText([
      /Sessions\s*4/,
      "History",
      /Failed attempts\s*3/,
    ])
    await expect(tab(page, "Sessions")).toHaveAttribute("aria-selected", "true")
  })

  test("the views are in the address, and the old ?failed=1 lands on Failed attempts", async ({
    page,
  }) => {
    await mock(page)
    await page.goto(LOGINS)
    await loaded(page)
    await tab(page, "History").click()
    await expect(page).toHaveURL(/\?tab=history$/)
    await expect(table(page, "Login history")).toBeVisible()
    await tab(page, "Sessions").click()
    await expect(page).toHaveURL(new RegExp(`${LOGINS}$`))

    await page.goto(`${LOGINS}?failed=1`)
    await loaded(page)
    await expect(tab(page, "Failed attempts")).toHaveAttribute("aria-selected", "true")
    await expect(page).toHaveURL(/\?tab=failed$/)
    await expect(table(page, "Failed attempts by address")).toBeVisible()

    await page.goto(`${LOGINS}?tab=history`)
    await loaded(page)
    await expect(tab(page, "History")).toHaveAttribute("aria-selected", "true")
  })

  test("the account, full IPv4 address and terminal remain visible with End", async ({ page }) => {
    const from = "192.168.100.100"
    await mock(page, [], {
      overrides: { "/ssh-sessions": [loginSessions[0], { ...loginSessions[1], from }] },
    })
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(LOGINS)
      if (width === 320) await page.addStyleTag({ content: "html { font-size: 200% !important }" })
      await loaded(page)
      const row = page.locator('[data-workspace-item][data-workspace-name="deploy"]:visible')
      await expect(row.getByRole("button", { name: "End deploy's session on pts/1" })).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      if (width === 320) {
        const mine = page.locator("[data-workspace-item][data-you]:visible")
        await expect(mine.getByText("ubuntu", { exact: true })).toBeVisible()
        await expect(mine.getByText("your address", { exact: true })).toBeVisible()
      }
      for (const word of ["deploy", from, "pts/1"]) {
        const value = row.getByText(word, { exact: true })
        await expect(value).toBeVisible()
        expect(
          await value.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          `${width} ${word}`,
        ).toBe(true)
      }
    }
  })

  test("Signed in now is a table: who, from where, how, since, idle and what is running", async ({
    page,
  }) => {
    await mock(page)
    await page.goto(LOGINS)
    await loaded(page)

    const sessions = table(page, "Signed in now")
    await expect(sessions.getByRole("columnheader")).toHaveText([
      "Account",
      "From",
      "Terminal",
      "How",
      "Since",
      "Idle",
      "Running",
      "Actions",
    ])
    const own = rowOf(page, "Signed in now", "pts/0")
    await expect(own).toContainText("ubuntu")
    // Only the address is known, and two people behind one NAT share it.
    await expect(own).toContainText("your address")
    await expect(own).toContainText("100.110.34.9")
    await expect(own).toContainText("active")
    await expect(own).toContainText("vim deploy.yml")
    const deploy = rowOf(page, "Signed in now", "pts/1")
    await expect(deploy).toContainText("198.51.100.77")
    await expect(deploy).toContainText("4m")
    await expect(deploy).not.toContainText("your address")
    await expect(rowOf(page, "Signed in now", "tty1")).toContainText("console")
    // The dashboard's own terminal is named as one, not taken for an intruder.
    await expect(rowOf(page, "Signed in now", "pts/3")).toContainText("dashboard terminal")
    await expect(rowOf(page, "Signed in now", "pts/3")).toContainText("this dashboard")
    const { heights, count } = await rhythm(
      page,
      '[aria-label="Signed in now"] [role=row][data-workspace-item]',
    )
    expect(count).toBe(4)
    expect(heights).toEqual([48])
  })

  test("a long address stays inside its column on every table", async ({ page }) => {
    const long = "2001:db8:85a3:1234:5678:8a2e:370:7334"
    await page.setViewportSize({ width: 1440, height: 900 })
    await mock(page, [], {
      overrides: {
        "/ssh-sessions": [{ ...loginSessions[1], from: long, pid: 9911, tty: "pts/12" }],
        "/logins/history": {
          source: "wtmp",
          more: false,
          records: [{ ...loginHistory.records[0], from: long, tty: "pts/12" }],
        },
        "/logins/attackers": {
          ...attackSummary,
          attackers: [{ ...attackSummary.attackers[0], address: long }],
        },
      },
    })
    // Each cell's contents end at its own right edge, not in the next column.
    const spill = (name: string) =>
      table(page, name).evaluate((grid) =>
        Array.from(grid.querySelectorAll("[role=cell]")).flatMap((cell) => {
          const edge = cell.getBoundingClientRect().right
          return Array.from(cell.querySelectorAll("span"))
            .map((span) => span.getBoundingClientRect().right - edge)
            .filter((over) => over > 1)
        }),
      )
    await page.goto(LOGINS)
    await loaded(page)
    await expect(rowOf(page, "Signed in now", "pts/12")).toContainText("2001:db8")
    expect(await spill("Signed in now")).toEqual([])
    await tab(page, "History").click()
    await expect(rowOf(page, "Login history", "pts/12")).toContainText("2001:db8")
    expect(await spill("Login history")).toEqual([])
    await tab(page, "Failed attempts").click()
    await expect(table(page, "Failed attempts by address")).toContainText("2001:db8")
    expect(await spill("Failed attempts by address")).toEqual([])
  })

  test("a session is ended after a confirmation that names it; the reader's own says so", async ({
    page,
  }) => {
    const mutations: Mutation[] = []
    await mock(page, mutations)
    await page.goto(LOGINS)
    await loaded(page)

    await page.getByRole("button", { name: "End deploy's session on pts/1", exact: true }).click()
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"))
    await expect(dialog).toContainText("End deploy's session")
    await expect(dialog).toContainText("198.51.100.77")
    await expect(dialog).toContainText("pts/1")
    expect(mutations).toEqual([])
    await dialog.getByRole("button", { name: "End", exact: true }).click()
    await expect
      .poll(() => mutations.map((m) => `${m.method} ${m.path}`))
      .toEqual(["POST /ssh-sessions/5151/disconnect"])
    await expect(dialog).toHaveCount(0)

    await page.getByRole("button", { name: "End ubuntu's session on pts/0", exact: true }).click()
    await expect(dialog).toContainText("End ubuntu's session")
    await expect(dialog).toContainText("This session comes from your address. If it is yours")
    await page.keyboard.press("Escape")
    expect(mutations).toHaveLength(1)
  })

  test("a session already gone is said so and read again, not left standing", async ({ page }) => {
    await mock(page)
    let reads = 0
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === "/api/v1/ssh-sessions")
        reads++
    })
    await page.route("**/api/v1/ssh-sessions/5151/disconnect", (route) =>
      route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "session_not_found",
            message: "That login is no longer running; it may have ended already.",
          },
        }),
      }),
    )
    await page.goto(LOGINS)
    await loaded(page)
    const before = reads
    await page.getByRole("button", { name: "End deploy's session on pts/1", exact: true }).click()
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"))
    await dialog.getByRole("button", { name: "End", exact: true }).click()
    await expect(page.getByText(/it may have ended already/).first()).toBeVisible()
    await expect.poll(() => reads).toBeGreaterThan(before)
  })

  test("a session whose leader has gone is ended by logind's id; one with neither has no End", async ({
    page,
  }) => {
    const mutations: Mutation[] = []
    const leaderless = { ...loginSessions[1], pid: undefined, id: "c7", tty: "pts/7" }
    const neither = { ...loginSessions[1], pid: undefined, id: undefined, tty: "pts/8" }
    await mock(page, mutations, {
      overrides: { "/ssh-sessions": [...loginSessions, leaderless, neither] },
    })
    await page.goto(LOGINS)
    await loaded(page)
    await expect(rowOf(page, "Signed in now", "pts/8")).toBeVisible()
    await expect(
      rowOf(page, "Signed in now", "pts/8").getByRole("button", { name: /^End/ }),
    ).toHaveCount(0)
    await page.getByRole("button", { name: "End deploy's session on pts/7", exact: true }).click()
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"))
    await expect(dialog).toContainText("End deploy's session")
    await dialog.getByRole("button", { name: "End", exact: true }).click()
    await expect
      .poll(() => mutations.map((m) => `${m.method} ${m.path}`))
      .toEqual(["POST /ssh-sessions/logind/c7/disconnect"])
    await expect(dialog).toHaveCount(0)
  })

  test("each finding has its one button: End, Block or the SSH setting", async ({ page }) => {
    const mutations: Mutation[] = []
    await mock(page, mutations, {
      overrides: { "/logins/history": alarmingHistory, "/ssh-sessions": alarmingSessions },
    })
    await page.goto(LOGINS)
    await loaded(page)

    const line = page.getByRole("region", { name: "Logins on this server" })
    await expect(line).toContainText("new address")
    const findings = page.locator("[data-slot=login-findings] [data-finding]")
    await expect(findings).toHaveCount(4)
    await expect(findings.nth(0)).toContainText("deploy signed in after 112 failed attempts")
    await expect(findings.nth(1)).toContainText("root signed in with a password")
    await expect(findings.nth(2)).toContainText("deploy is in from the internet")
    await expect(findings.nth(3)).toContainText("backup signed in for the first time")
    await expect(findings.nth(3).getByRole("button", { name: /^(End|Block)$/ })).toHaveCount(0)
    await expect(findings.nth(3).getByRole("link")).toHaveCount(0)
    // The title stands whole on a phone's line; the sentence with the address
    // is what pressing it opens.
    await findings
      .nth(0)
      .getByRole("button", { name: /signed in after 112/ })
      .click()
    await expect(
      page.getByText("deploy signed in from 198.51.100.4 after 112 failed attempts from it."),
    ).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(findings.nth(1).getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/security/ssh?tab=settings&setting=permitrootlogin",
    )

    await findings.nth(0).getByRole("button", { name: "End", exact: true }).click()
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"))
    await expect(dialog).toContainText("198.51.100.4")
    await dialog.getByRole("button", { name: "End", exact: true }).click()
    await expect
      .poll(() => mutations.map((m) => `${m.method} ${m.path}`))
      .toEqual(["POST /ssh-sessions/7301/disconnect"])
  })

  test("a guessed login no longer open is answered with Block", async ({ page }) => {
    const mutations: Mutation[] = []
    const closed = {
      ...alarmingHistory,
      records: alarmingHistory.records.map((record, i) =>
        i === 0 ? { ...record, active: false, duration: "2m" } : record,
      ),
    }
    await mock(page, mutations, { overrides: { "/logins/history": closed } })
    await page.goto(LOGINS)
    await loaded(page)

    const breach = page
      .locator("[data-slot=login-findings] [data-finding]")
      .filter({ hasText: "after 112 failed attempts" })
    await breach.getByRole("button", { name: "Block", exact: true }).click()
    await expect
      .poll(() => mutations.find((m) => m.path === "/firewall/rules")?.body)
      .toEqual({ action: "deny", direction: "in", from: "198.51.100.4", comment: "failed logins" })
    await expect(breach.getByRole("button", { name: "Block" })).toHaveCount(0)
  })

  test("History: columns, days, restarts, the method, search, filters and Older", async ({
    page,
  }) => {
    const asked: string[] = []
    page.on("request", (request) => {
      if (request.url().includes("/api/v1/logins/history"))
        asked.push(new URL(request.url()).search)
    })
    await mock(page)
    await page.goto(`${LOGINS}?tab=history`)
    await loaded(page)

    const history = table(page, "Login history")
    await expect(history.getByRole("columnheader")).toHaveText([
      "Account",
      "From",
      "Terminal",
      "When",
      "Lasted",
      "Signed in with",
    ])
    await expect(page.locator("[data-slot=history-day]").first()).toHaveText("Today")
    await expect(page.locator("[data-slot=history-machine]")).toContainText(
      "Restarted · kernel 6.14.0-37-generic",
    )
    const keyed = rowOf(page, "Login history", "2h 13m")
    await expect(keyed).toContainText("key")
    await expect(keyed).toContainText("SHA256:")
    await expect(rowOf(page, "Login history", "tty1")).toContainText("still open")
    await expect(rowOf(page, "Login history", "ended by a restart")).toHaveCount(1)
    // The usual record names no source.
    await expect(page.locator("[data-slot=history-source]")).toHaveCount(0)
    const { heights } = await rhythm(
      page,
      '[aria-label="Login history"] [role=row][data-workspace-item]',
    )
    expect(heights).toEqual([44])

    await page.getByRole("textbox", { name: "Search the login record" }).fill("198.51")
    await expect
      .poll(() => history.locator("[role=row][data-workspace-item]").count())
      .toBe(loginRecords("198.51.100.77"))
    // A restart is nobody's, and goes under a filter.
    await expect(page.locator("[data-slot=history-machine]")).toHaveCount(0)
    await expect(page).toHaveURL(/q=198\.51/)
    await page.getByRole("textbox", { name: "Search the login record" }).fill("")

    await page.getByRole("combobox", { name: "Account" }).click()
    await page.getByRole("option", { name: "deploy", exact: true }).click()
    await expect(page).toHaveURL(/account=deploy/)
    await expect
      .poll(() => history.locator("[role=row][data-workspace-item]").count())
      .toBe(loginRecordsOf("deploy"))
    await page.getByRole("combobox", { name: "Account" }).click()
    await page.getByRole("option", { name: "Every account" }).click()

    await page.getByRole("button", { name: "From the internet" }).click()
    await expect(page).toHaveURL(/internet=1/)
    await expect
      .poll(() => history.locator("[role=row][data-workspace-item]").count())
      .toBe(loginRecords("198.51.100.77"))
    expect(asked.every((search) => search.includes("limit=200"))).toBe(true)
  })

  test("Older asks for a longer page and keeps the rows while it reads", async ({ page }) => {
    const asked: string[] = []
    await mock(page, [], { overrides: { "/logins/history": longHistory(200) } })
    page.on("request", (request) => {
      if (request.url().includes("/api/v1/logins/history"))
        asked.push(new URL(request.url()).search)
    })
    await page.goto(`${LOGINS}?tab=history`)
    await loaded(page)
    const rows = table(page, "Login history").locator("[role=row][data-workspace-item]")
    await expect(rows).toHaveCount(200)
    await page.getByRole("button", { name: "Load older logins" }).click()
    await expect.poll(() => asked.some((search) => search.includes("limit=400"))).toBe(true)
    await expect(rows).toHaveCount(200)
  })

  test("Failed attempts: by address with who blocks it, by account, and the window", async ({
    page,
  }) => {
    const mutations: Mutation[] = []
    const asked: string[] = []
    page.on("request", (request) => {
      if (request.url().includes("/api/v1/logins/attackers"))
        asked.push(new URL(request.url()).search)
    })
    await mock(page, mutations)
    await page.goto(`${LOGINS}?tab=failed`)
    await loaded(page)

    const byAddress = table(page, "Failed attempts by address")
    await expect(byAddress.getByRole("columnheader")).toHaveText([
      "Address",
      "Network",
      "Attempts",
      "Accounts tried",
      "First seen",
      "Last seen",
      "Blocked",
      "Actions",
    ])
    const first = rowOf(page, "Failed attempts by address", "203.0.113.9")
    await expect(first).toContainText("2,200")
    await expect(first).toContainText("root, admin, ubuntu")
    await expect(first).toContainText("+38")
    await expect(first.locator("[data-slot=blocked]")).toContainText("blocked")
    await expect(first.locator("[data-slot=blocked]")).toContainText("firewall")
    await expect(first.getByRole("button", { name: "Block 203.0.113.9" })).toHaveCount(0)
    const second = rowOf(page, "Failed attempts by address", "198.51.100.4")
    await expect(second.locator("[data-slot=blocked]")).toContainText("fail2ban")

    const third = rowOf(page, "Failed attempts by address", "2001:db8:52:7::19")
    await expect(third).toContainText("none recorded")
    await expect(third.locator("[data-slot=blocked]")).toHaveCount(0)
    await third.getByRole("button", { name: "Block 2001:db8:52:7::19", exact: true }).click()
    await expect
      .poll(() => mutations.find((m) => m.path === "/firewall/rules")?.body)
      .toEqual({
        action: "deny",
        direction: "in",
        from: "2001:db8:52:7::19",
        comment: "failed logins",
      })
    await expect(third.locator("[data-slot=blocked]")).toContainText("blocked")
    await expect(third.getByRole("button", { name: /^Block / })).toHaveCount(0)

    // The lookups go behind the row's menu, in words.
    await page.getByRole("button", { name: "Actions for 198.51.100.4", exact: true }).click()
    await expect(page.getByRole("menuitem", { name: "Block at the firewall" })).toHaveCount(0)
    await page.getByRole("menuitem", { name: "Who owns this address", exact: true }).click()
    await expect(page).toHaveURL(/\/network\/tools\?tool=asn&target=198\.51\.100\.4$/)
    await page.goBack()
    await loaded(page)

    const byAccount = table(page, "Failed attempts by account")
    await expect(byAccount.getByRole("row").filter({ hasText: "deploy" })).toContainText(
      "real account",
    )
    // An account whose shell refuses a login is no "real account" a guess opens.
    const service = byAccount.getByRole("row").filter({ hasText: "www-data" })
    await expect(service).toContainText("no shell")
    await expect(service).not.toContainText("real account")
    await expect(byAccount.getByRole("row").filter({ hasText: "admin" })).toContainText(
      "no such account",
    )

    await page.getByRole("radio", { name: "30 days" }).click()
    await expect.poll(() => asked.some((search) => search.includes("hours=720"))).toBe(true)
  })

  test("the source is said when it is not the usual one, and a capped count is a floor", async ({
    page,
  }) => {
    await mock(page, [], {
      overrides: {
        "/logins/history": { ...loginHistory, source: "journal" },
        "/logins/attackers": {
          ...attackSummary,
          source: "btmp",
          capped: true,
          begins: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        },
      },
    })
    await page.goto(LOGINS)
    await loaded(page)
    const findings = page.locator("[data-slot=login-findings]")
    await expect(findings).toContainText("Login record read from the journal")
    await expect(page.getByRole("region", { name: "Logins on this server" })).toContainText(
      "at least 2,330 failed attempts",
    )
    await tab(page, "History").click()
    await expect(page.locator("[data-slot=history-source]")).toContainText("Read from the journal")
    await tab(page, "Failed attempts").click()
    const source = page.locator("[data-slot=failed-source]")
    await expect(source).toContainText("Counted from btmp")
    await expect(source).toContainText("the record begins")
    await expect(source).toContainText("every count is a floor")
  })

  test("a read-only account reads sessions and history and is not offered the failed attempts", async ({
    page,
  }) => {
    const asked: string[] = []
    page.on("request", (request) => asked.push(new URL(request.url()).pathname))
    await mock(page, [], { session: viewer })
    await page.goto(`${LOGINS}?tab=failed`)
    await loaded(page)

    await expect(tab(page, "Failed attempts")).toHaveCount(0)
    await expect(tab(page, "Sessions")).toHaveAttribute("aria-selected", "true")
    await expect(page.getByRole("region", { name: "Logins on this server" })).not.toContainText(
      "failed",
    )
    await expect(page.getByRole("button", { name: /^End / })).toHaveCount(0)
    // SSH's settings are an administrator's: the finding stands without a
    // button that leads to a page that refuses them.
    const findings = page.locator("[data-slot=login-findings]")
    await expect(findings).toContainText("deploy is in from the internet")
    await expect(findings.getByRole("link")).toHaveCount(0)
    expect(asked.filter((path) => path.includes("/logins/attackers"))).toEqual([])
    expect(asked.filter((path) => path.includes("/security/blocks"))).toEqual([])
    await tab(page, "History").click()
    await expect(table(page, "Login history")).toBeVisible()
  })

  test("an administrator who may not end a session is not offered End", async ({ page }) => {
    await mock(page, [], { session: narrowed })
    await page.goto(LOGINS)
    await loaded(page)
    await expect(table(page, "Signed in now").getByRole("row")).toHaveCount(5)
    await expect(page.getByRole("button", { name: /^End / })).toHaveCount(0)
    // With no End, the session in from the internet leads to the SSH page:
    // ListenAddress is not a setting it edits, so no directive is named.
    const exposed = page
      .locator("[data-slot=login-findings] [data-finding]")
      .filter({ hasText: "deploy is in from the internet" })
    await expect(exposed.getByRole("link", { name: "SSH" })).toHaveAttribute(
      "href",
      "/security/ssh",
    )
  })

  test("nobody in and nobody trying is said in the rows' own place", async ({ page }) => {
    await mock(page, [], {
      overrides: {
        "/ssh-sessions": [],
        "/logins/history": { source: "wtmp", more: false, records: [] },
        "/logins/attackers": {
          ...attackSummary,
          attempts: 0,
          addresses: 0,
          attackers: [],
          accounts: [],
        },
      },
    })
    await page.goto(LOGINS)
    await loaded(page)
    const line = page.getByRole("region", { name: "Logins on this server" })
    await expect(line).toContainText("Nobody signed in")
    await expect(line).toContainText("no login on record")
    await expect(page.locator("[data-slot=login-findings]")).toHaveCount(0)
    await expect(table(page, "Signed in now").locator("[data-slot=nothing-row]")).toHaveText(
      "Nobody is signed in.",
    )
    const { heights } = await rhythm(page, '[aria-label="Signed in now"] [data-slot=nothing-row]')
    expect(heights).toEqual([48])
    await tab(page, "History").click()
    await expect(table(page, "Login history")).toContainText("No login on record.")
    await tab(page, "Failed attempts").click()
    await expect(page.locator("[data-slot=no-failed]")).toHaveText(
      "No failed attempt in the last 7 days.",
    )
    await expect(table(page, "Failed attempts by account")).toHaveCount(0)
  })

  test("a server with no readable record says which sources were tried", async ({ page }) => {
    await mock(page, [], {
      overrides: { "/logins/history": sourcesTried, "/logins/attackers": sourcesTried },
    })
    await page.goto(LOGINS)
    await loaded(page)
    const findings = page.locator("[data-slot=login-findings]")
    await expect(findings).toContainText("No login record can be read")
    await findings.getByRole("button", { name: "No login record can be read" }).click()
    await expect(page.getByText(/tried last, wtmpdb, the journal/).first()).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(findings.getByRole("link", { name: "Packages" }).first()).toHaveAttribute(
      "href",
      "/packages",
    )
    // The line keeps its facts' row, so it holds its height when the record
    // turns out to be unreadable (D11), and says so in a few words.
    await expect(page.getByRole("region", { name: "Logins on this server" })).toContainText(
      "no login record this server can read",
    )
    await tab(page, "History").click()
    await expect(page.locator("[data-slot=no-record]")).toContainText(
      "installing wtmpdb brings it back",
    )
    await tab(page, "Failed attempts").click()
    await expect(page.locator("[data-slot=no-record]")).toContainText(
      "No failed-login record can be read on this server",
    )
  })

  test("a read that failed says so where its rows stand, and the others still read", async ({
    page,
  }) => {
    await mock(page, [], { overrides: { "/ssh-sessions": unreadable } })
    await page.goto(LOGINS)
    await loaded(page)
    await expect(page.getByRole("region", { name: "Logins on this server" })).toContainText(
      "Sessions unread",
    )
    await expect(page.getByRole("region", { name: "Logins on this server" })).toContainText(
      "last login",
    )
    await expect(page.locator("[data-slot=error-state]").first()).toBeVisible()
    await tab(page, "History").click()
    await expect(table(page, "Login history")).toBeVisible()
  })

  test("while the reads are out every table holds its rows' height and nothing moves", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    // A panel reachable from anywhere, so no finding stands over the table
    // once the reads land: what is measured is the rows holding their place.
    await mock(page, [], {
      overrides: {
        "/exposure": { grade: "public", summary: "", allowlist: [], interfaces: ["eth0"] },
      },
    })
    let open = () => {}
    const gate = new Promise<void>((resolve) => (open = resolve))
    for (const path of ["**/api/v1/ssh-sessions", "**/api/v1/logins/history?*"]) {
      await page.route(path, async (route) => {
        await gate
        await route.fallback()
      })
    }
    await page.goto(LOGINS)
    await page.waitForSelector("[data-slot=ghost-rows]")
    await risen(page)
    const waiting = await rhythm(page, '[aria-label="Signed in now"] [data-slot=ghost-rows] > *')
    expect(waiting.heights).toEqual([48])
    const before = await places(page, [
      "[data-slot=page-view-controls]",
      '[aria-label="Signed in now"]',
    ])

    open()
    await loaded(page)
    const landed = await rhythm(
      page,
      '[aria-label="Signed in now"] [role=row][data-workspace-item]',
    )
    expect(landed.heights).toEqual([48])
    const after = await places(page, [
      "[data-slot=page-view-controls]",
      '[aria-label="Signed in now"]',
    ])
    expect(after[0]).toEqual(before[0])
    expect(after[1]?.top).toBe(before[1]?.top)
  })

  for (const width of [1280, 1720, 2000]) {
    test(`one left edge and one width for every block at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 })
      await mock(page, [], {
        overrides: { "/logins/history": alarmingHistory, "/ssh-sessions": alarmingSessions },
      })
      for (const view of ["", "?tab=history", "?tab=failed"]) {
        await page.goto(`${LOGINS}${view}`)
        await loaded(page)
        const edges = await page.evaluate(() => {
          const panel = document.querySelector("[role=tabpanel]:not([hidden])")
          const blocks = [
            document.querySelector("[data-slot=host-identity]"),
            document.querySelector("[data-slot=page-view-controls]"),
            ...Array.from(panel?.querySelectorAll("section, [data-slot=list-toolbar]") ?? []),
          ].filter((el): el is Element => Boolean(el))
          return blocks.map((el) => {
            const box = el.getBoundingClientRect()
            const style = getComputedStyle(el)
            return {
              left: Math.round(box.left + parseFloat(style.paddingLeft)),
              right: Math.round(box.right - parseFloat(style.paddingRight)),
            }
          })
        })
        expect(edges.length).toBeGreaterThan(2)
        const [head, controls, ...body] = edges
        expect(body.length).toBeGreaterThan(0)
        expect(controls.left).toBe(head.left)
        const offset = (await page.locator("[data-slot=page-view-picker]").isVisible()) ? 0 : 200
        expect(new Set(body.map((e) => e.left))).toEqual(new Set([head.left + offset]))
        expect(new Set(body.map((e) => e.right))).toEqual(new Set([head.right]))
        expect(await overflow(page)).toBe(0)
      }
    })
  }

  test("on a phone every view is one pane with no sideways scroll", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mock(page, [], {
      overrides: { "/logins/history": alarmingHistory, "/ssh-sessions": alarmingSessions },
    })
    for (const view of ["", "?tab=history", "?tab=failed"]) {
      await page.goto(`${LOGINS}${view}`)
      await loaded(page)
      expect(await overflow(page), view).toBe(0)
      const rows = await rhythm(page, "[data-slot=login-list] > li[data-workspace-item]")
      expect(rows.count, view).toBeGreaterThan(0)
      expect(rows.heights.length, `${view} row heights ${rows.heights}`).toBe(1)
    }
    // End is reachable on a phone without a pointer.
    await page.goto(LOGINS)
    await loaded(page)
    const end = page.getByRole("button", { name: "End deploy's session on pts/1", exact: true })
    await end.focus()
    await expect(end).toBeFocused()
  })
})

/** How many of the quiet record's logins come from an address. */
function loginRecords(from: string) {
  return loginHistory.records.filter((r) => r.kind === "login" && r.from === from).length
}

/** How many of the quiet record's logins are an account's. */
function loginRecordsOf(user: string) {
  return loginHistory.records.filter((r) => r.kind === "login" && r.user === user).length
}

// The Security overview's own tests are in security-overview.spec.ts, which
// reads the same fixtures.

test("compact Sessions separates failed attempts from addresses and keeps the command with End", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  const running = "journalctl --follow --unit=a-very-long-unbroken-service-name.service"
  await mock(page, mutations, {
    overrides: { "/ssh-sessions": [{ ...loginSessions[1], running }] },
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(LOGINS)
  const failures = page.getByRole("button", { name: "2,330 failed attempts in 7 days" })
  await expect(failures).toBeInViewport({ ratio: 1 })
  const item = page.locator("li[data-workspace-name=deploy]")
  await expect(item).toContainText(running)
  await failures.click()
  await expect(page).toHaveURL(/\?tab=failed$/)
  await choosePageView(page, "Sessions")
  await expect(item).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 960 })
  await expect(table(page, "Signed in now")).toBeVisible()
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  await expect(item).toContainText(running)
  await expect(item).toContainText("198.51.100.77")
  await expect(item).toContainText("pts/1")
  expect(await item.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  await item.getByRole("button", { name: "End deploy's session on pts/1" }).click()
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"))
  for (const value of ["deploy", "198.51.100.77", "pts/1"])
    await expect(dialog).toContainText(value)
  await page.keyboard.press("Escape")
  expect(mutations).toEqual([])
})
