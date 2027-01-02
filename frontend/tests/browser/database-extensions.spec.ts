import { expect as baseExpect, test, type Page } from "@playwright/test"
import { expectPhoneScreen } from "./phone-screen"
import { risen } from "./risen"
import { tallShot } from "./database-settings-shots"
import { EXTENSIONS, mockExtensions } from "./database-extensions-fixture"
import { hold, SHOP, summaryOf } from "./database-fixture"

/**
 * A PostgreSQL database's Extensions page: the catalogue it reads, and the four
 * things done to an extension from it.
 *
 * The claims are the page's to its reader. What the database has is listed
 * first, and what could be enabled, what has a newer version and what the
 * server's image does not ship are each a chip away, grouped by what they are
 * for, searched and filtered. Enabling one offers the version, the schema and
 * CASCADE where the server leaves a choice, and shows the statement the server
 * planned for exactly what the form says; updating goes along a path the
 * server ships; disabling lists what depends on the extension and waits for
 * CASCADE by name. An extension whose library has to be loaded when the
 * server starts is enabled in three steps in one dialog — load it at start,
 * restart, create — each shown before it runs, and opens on the step the
 * server is at. A role that may only read is shown all of it and offered none
 * of it.
 */

const expect = baseExpect.configure({ timeout: 15_000 })
test.describe.configure({ timeout: 60_000 })

/** Opens the page and waits for the list of connections to have answered. */
async function visit(page: Page, path = "/databases/1/settings/extensions") {
  const listed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/databases/",
    { timeout: 45_000 },
  )
  await page.goto(path)
  await listed
}

const section = (page: Page) => page.locator("section#extensions")
const dialog = (page: Page) => page.getByRole("dialog")
const row = (page: Page, name: string) => section(page).locator(`[data-extension="${name}"]`)
const chip = (page: Page, name: RegExp) => section(page).getByRole("button", { name })
/** The strip at the head of the page: what the server loads at its next start and not at this one. */
const strip = (page: Page) => page.getByRole("region", { name: "Waiting for a restart" })
/** Disable is behind a row's menu: the one command that removes it is not the one beside its name. */
async function askToDisable(page: Page, name: string) {
  await row(page, name)
    .getByRole("button", { name: `More for ${name}` })
    .click()
  await page.getByRole("menuitem", { name: "Disable" }).click()
}

async function noSidewaysScroll(page: Page) {
  const sideways = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll("[data-slot=page]")]
      .map((el) => el.parentElement ?? el)
      .some((el) => el.scrollWidth > el.clientWidth + 1),
  )
  expect(sideways, "the page scrolls sideways").toBe(false)
}

test("the catalogue is read by what each is for, searched, filtered and told apart from what the image lacks", async ({
  page,
}) => {
  await mockExtensions(page)
  await visit(page)
  const toolbar = section(page).locator("[data-slot=list-toolbar]")
  await expect(toolbar.getByLabel("Filter the extensions")).toBeVisible()
  await expect(toolbar.getByLabel("Filter by category")).toBeVisible()
  await expect(toolbar.getByRole("group", { name: "Which extensions are listed" })).toBeVisible()
  expect(
    await toolbar.evaluate((el) =>
      Array.from(
        el.querySelectorAll("input[aria-label], [role=combobox], [data-chip-strip]"),
        (control) => control.getAttribute("aria-label"),
      ),
    ),
  ).toEqual(["Filter the extensions", "Filter by category", "Which extensions are listed"])
  await expect(chip(page, /^Enabled/)).toContainText("3")
  await expect(chip(page, /^Available/)).toContainText("9")
  await expect(chip(page, /^Update available/)).toContainText("1")
  await expect(chip(page, /^Not in this image/)).toContainText("2")
  await expect(section(page)).not.toContainText("more available")
  // What the database has: a newer default is a fact on the row, and the library a
  // row needs is said beside it.
  await expect(row(page, "hstore")).toContainText("1.4")
  await expect(row(page, "hstore")).toContainText("1.8 available")
  await expect(row(page, "pg_stat_statements").locator("[data-slot=extension-facts]")).toHaveText(
    "loaded at start",
  )
  // Where it lives and what it does are the same line.
  await expect(row(page, "hstore")).toContainText(
    "in public · Sets of key–value pairs in one column.",
  )
  // A row you read, not one you take; a contrib module has no mark of its own, so it is its
  // category's glyph and not a logo.
  await expect(section(page).locator("[data-slot=choice-row]")).toHaveCount(0)
  await expect(row(page, "pg_stat_statements").locator("img")).toHaveCount(0)

  await chip(page, /^Available/).click()
  // Grouped by what each is for, under the catalogue's headings.
  for (const heading of ["Data types", "Geospatial", "Monitoring", "Scheduling", "Search"]) {
    await expect(section(page).getByText(heading, { exact: true })).toBeVisible()
  }
  await expect(row(page, "pg_cron")).toContainText("needs pg_cron loaded at start, and a restart")
  await section(page).getByLabel("Filter the extensions").fill("trigram")
  await expect(section(page).locator("[data-extension]")).toHaveCount(1)
  await expect(row(page, "pg_trgm")).toBeVisible()
  await section(page).getByLabel("Filter the extensions").fill("")
  await section(page).getByRole("combobox", { name: "Filter by category" }).click()
  await page.getByRole("option", { name: "Data types" }).click()
  await expect(section(page).locator("[data-extension]")).toHaveCount(3)
  await expect(row(page, "citext")).toBeVisible()

  await chip(page, /^Not in this image/).click()
  await expect(row(page, "vector")).toContainText("not in this server's image")
  await expect(row(page, "vector").getByRole("button")).toHaveCount(0)

  await chip(page, /^Update available/).click()
  await expect(section(page).locator("[data-extension]")).toHaveCount(1)
  const update = row(page, "hstore").getByRole("button", { name: "Update hstore" })
  await expect(update).toBeVisible()
  await expect(update).toHaveAttribute("data-variant", "outline")
})

test("a row is one height whatever is true of it, and its commands are a button and a menu", async ({
  page,
}) => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await mockExtensions(page, { preload: { configured: ["pg_stat_statements", "pg_cron"] } })
    await visit(page)
    // One with an update and a menu, one with a library loaded, one with neither.
    await expect(row(page, "hstore")).toBeVisible()
    await risen(page)
    const heights = async () =>
      section(page)
        .locator("li[data-extension]")
        .evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().height)))
    expect(new Set(await heights()).size, `enabled rows at ${width}`).toBe(1)
    // Update is the row's one button; Disable is behind its menu.
    await expect(row(page, "hstore").getByRole("button")).toHaveCount(2)
    await expect(row(page, "hstore").getByRole("button", { name: "Disable hstore" })).toHaveCount(0)
    await row(page, "hstore").getByRole("button", { name: "More for hstore" }).click()
    await expect(page.getByRole("menuitem", { name: "Disable" })).toBeVisible()
    await page.keyboard.press("Escape")

    // The catalogue: one that needs a library, one waiting on a restart, one that needs nothing.
    await chip(page, /^Available/).click()
    await expect(row(page, "pg_cron")).toBeVisible()
    await risen(page)
    const all = await heights()
    expect(all.length).toBeGreaterThan(6)
    expect(new Set(all).size, `catalogue rows at ${width}: ${all.join(", ")}`).toBe(1)
    await expect(row(page, "pg_cron").locator("[data-slot=extension-facts]")).toHaveText(
      "loaded once the server restarts",
    )
  }
})

test("an extension is enabled with a version, a schema and CASCADE, and runs the statement it showed", async ({
  page,
}) => {
  const { sent } = await mockExtensions(page)
  await visit(page)
  await chip(page, /^Available/).click()
  await row(page, "earthdistance").getByRole("button", { name: "Enable earthdistance" }).click()
  const form = dialog(page)
  await expect(form).toContainText("Great-circle distances")
  // What it needs and the database lacks is created with it unless the reader says otherwise.
  const cascade = form.getByRole("switch", { name: "Also enable what it needs: cube" })
  await expect(cascade).toBeChecked()
  await expect(form).toContainText('CREATE EXTENSION IF NOT EXISTS "earthdistance" CASCADE')

  await form.getByRole("combobox", { name: "Schema" }).click()
  await page.getByRole("option", { name: "extensions", exact: true }).click()
  await form.getByRole("combobox", { name: "Version" }).click()
  await page.getByRole("option", { name: "1.1", exact: true }).click()
  const statement = `CREATE EXTENSION IF NOT EXISTS "earthdistance" WITH SCHEMA "extensions" VERSION '1.1' CASCADE`
  await expect(form).toContainText(statement)

  await cascade.click()
  await expect(form).toContainText(
    "Without it the server refuses: cube is not enabled in shop_main.",
  )
  await cascade.click()
  await form.getByRole("button", { name: "Enable", exact: true }).click()
  await expect(form).toHaveCount(0)
  const run = sent.filter(
    (one) => one.path === "/server/extensions" && !one.query.includes("preview"),
  )
  expect(run).toHaveLength(1)
  expect(run[0].body).toEqual({
    name: "earthdistance",
    version: "1.1",
    schema: "extensions",
    cascade: true,
  })
})

test("an update goes along a path the server ships, to the version chosen", async ({ page }) => {
  const { sent } = await mockExtensions(page)
  await visit(page)
  await row(page, "hstore").getByRole("button", { name: "Update hstore" }).click()
  const form = dialog(page)
  await expect(form.getByRole("radio", { name: "1.8" })).toHaveAttribute("data-state", "on")
  await expect(form).toContainText(`ALTER EXTENSION "hstore" UPDATE TO '1.8'`)
  await form.getByRole("radio", { name: "1.6" }).click()
  await expect(form).toContainText(`ALTER EXTENSION "hstore" UPDATE TO '1.6'`)
  await form.getByRole("button", { name: "Update", exact: true }).click()
  await expect(form).toHaveCount(0)
  expect(
    sent.find((one) => one.method === "PATCH" && !one.query.includes("preview"))?.body,
  ).toEqual({
    version: "1.6",
  })
})

test("an extension choice survives a lost summary and stays off a replacement server", async ({
  page,
}) => {
  const container = { id: "first", name: "shop-db", image: "postgres:17", state: "running" }
  const { sent } = await mockExtensions(page, { summaries: { 1: { container } } })
  await visit(page)
  await row(page, "hstore").getByRole("button", { name: "Update hstore" }).click()
  const form = dialog(page)
  const picked = form.getByRole("radio", { name: "1.6" })
  const update = form.getByRole("button", { name: "Update", exact: true })
  await picked.click()
  await expect(form).toContainText(`ALTER EXTENSION "hstore" UPDATE TO '1.6'`)
  await page.route(
    "**/api/v1/databases/1",
    (route) =>
      route.fulfill({
        status: 502,
        json: { error: { code: "unavailable", message: "No summary." } },
      }),
    { times: 1 },
  )
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await refresh()
  await expect(form).toContainText("Waiting for the original server.")
  await expect(update).toBeDisabled()
  await form.getByRole("button", { name: "Try again" }).click()
  await expect(picked).toHaveAttribute("data-state", "on")
  await expect(form).toContainText(`ALTER EXTENSION "hstore" UPDATE TO '1.6'`)
  await expect(update).toBeEnabled()

  container.id = "second"
  await refresh()
  await expect(form).toContainText("Waiting for the original server.")
  await expect(update).toBeDisabled()
  await form.getByRole("button", { name: "Cancel" }).click()
  await expect(form).toHaveCount(0)
  expect(sent.filter((one) => !one.query.includes("preview"))).toEqual([])
})

test("a drop lists what depends on the extension first, and waits for CASCADE by name", async ({
  page,
}) => {
  const { sent } = await mockExtensions(page)
  await visit(page)
  await askToDisable(page, "hstore")
  const form = dialog(page)
  await expect(form).toContainText("57 functions, 22 operators, 4 operator classes and 2 types")
  const dependents = form.getByRole("list", { name: "What depends on hstore" })
  await expect(dependents.getByRole("listitem")).toHaveCount(2)
  await expect(dependents).toContainText("column attributes of table catalog.products")
  await expect(dependents).toContainText("uses type hstore")
  await expect(form).toContainText('DROP EXTENSION "hstore"')
  const disable = form.getByRole("button", { name: "Disable", exact: true })
  await expect(disable).toBeDisabled()

  await form.getByRole("switch", { name: "Drop these 2 with the extension" }).click()
  await expect(form).toContainText('DROP EXTENSION "hstore" CASCADE')
  await disable.click()
  await expect(form).toHaveCount(0)
  const drop = sent.find((one) => one.method === "DELETE")
  expect(drop?.path).toBe("/server/extensions/hstore")
  expect(drop?.query).toBe("?cascade=1")
})

test("a library loaded at start is added, the server restarted, then the extension created, each shown first", async ({
  page,
}) => {
  const { sent, state } = await mockExtensions(page)
  const parameters = hold()
  await page.route("**/api/v1/databases/1/settings*", async (route) => {
    if (state.preload.configured.includes("pg_cron")) await parameters.until
    await route.fallback()
  })
  await visit(page)
  await chip(page, /^Available/).click()
  await row(page, "pg_cron").getByRole("button", { name: "Enable pg_cron" }).click()
  const flow = dialog(page)
  const steps = flow.getByRole("list", { name: "The 3 steps to enable pg_cron" })
  await expect(steps.getByRole("listitem")).toHaveCount(3)
  await expect(steps.locator("[aria-current=step]")).toContainText("Load it at start")
  // The list keeps what is loaded already, and says what it does with the parameter pg_cron reads.
  await expect(flow).toContainText(
    "ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements', 'pg_cron'",
  )
  await expect(flow).toContainText("Already loaded")
  await expect(flow).toContainText("cron.database_name is set to shop_main")
  const restart = flow.getByRole("button", { name: "Restart shop" })
  try {
    await flow.getByRole("button", { name: "Load at start" }).click()
    // The catalogue has answered, but the parameter read is still outstanding.
    await expect(restart).toBeVisible()
    await expect(restart).toBeDisabled()
  } finally {
    parameters.release()
  }
  await expect(steps.getByRole("listitem").nth(0)).toContainText("Done")
  await expect(steps.locator("[aria-current=step]")).toContainText("Restart shop")
  await expect(flow).toContainText("Every session on it is disconnected")
  await restart.click()

  const create = flow.getByRole("button", { name: "Enable pg_cron" })
  await expect(create).toBeEnabled()
  await expect(flow).toContainText('CREATE EXTENSION IF NOT EXISTS "pg_cron"')
  await create.click()
  await expect(flow).toHaveCount(0)
  expect(
    sent.filter((one) => !one.query.includes("preview")).map((one) => `${one.method} ${one.path}`),
  ).toEqual(["POST /server/preload", "POST /power", "POST /server/extensions"])
  expect(sent.find((one) => one.path === "/power")?.body).toEqual({
    action: "restart",
    expectedTarget: { containerId: "c1" },
  })
})

test("the preload wizard keeps a restart timeout through downtime and waits for fresh readings", async ({
  page,
}) => {
  await page.clock.install()
  const container = { id: "first", name: "shop-db", image: "postgres:17", state: "running" }
  const { sent } = await mockExtensions(page, {
    summaries: { 1: { container } },
    preload: { configured: ["pg_stat_statements", "pg_cron"] },
  })
  await visit(page)
  await chip(page, /^Available/).click()
  await row(page, "pg_cron").getByRole("button", { name: "Enable pg_cron" }).click()
  const flow = dialog(page)
  const restart = flow.getByRole("button", { name: "Restart shop" })
  let recovered = false
  const powerSent = () => sent.some((one) => one.path === "/power")
  await page.route("**/api/v1/databases/1", (route) => {
    if (!powerSent() || recovered) return route.fallback()
    return route.fulfill({ json: summaryOf(SHOP, { container, ok: false, state: "unreachable" }) })
  })
  const settling = page.waitForResponse(
    (response) => powerSent() && response.url().endsWith("/api/v1/databases/1"),
  )
  await restart.click()
  await settling
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await refresh()
  await expect(section(page)).toContainText("once shop answers again")
  await expect(flow).toBeVisible()
  await page.clock.fastForward(61_000)
  const failure = flow.getByRole("alert")
  await expect(failure).toContainText("shop was restarted but did not answer within a minute")
  await expect(restart).toBeDisabled()

  const parameters = hold()
  await page.route("**/api/v1/databases/1/settings*", async (route) => {
    await parameters.until
    await route.fallback()
  })
  const create = flow.getByRole("button", { name: "Enable pg_cron" })
  try {
    recovered = true
    await flow.getByRole("button", { name: "Read again" }).click()
    await expect(create).toBeVisible()
    await expect(flow).toContainText('CREATE EXTENSION IF NOT EXISTS "pg_cron"')
    await expect(create).toBeDisabled()
    await expect(failure).toContainText("shop was restarted but did not answer within a minute")
    await expect(flow.locator("[aria-current=step]")).toContainText("Next")
  } finally {
    parameters.release()
  }
  await expect(create).toBeEnabled()
  // A different container, even under the same name, ends the old wizard.
  container.id = "second"
  await refresh()
  await expect(flow).toHaveCount(0)
  expect(sent.filter((one) => !one.query.includes("preview")).map((one) => one.path)).toEqual([
    "/power",
  ])
})

test("a restart that is still owed is said at the head of the page, and taken from there", async ({
  page,
}) => {
  const { sent } = await mockExtensions(page, {
    preload: { configured: ["pg_stat_statements", "pg_cron"] },
  })
  await visit(page)
  // The library is named, as added: not the parameter that lists it.
  await expect(strip(page)).toContainText("1 waiting for a restart")
  await expect(strip(page)).toContainText("pg_cron")
  await expect(strip(page)).toContainText("added")
  await expect(section(page).locator("[data-slot=notice]")).toHaveCount(0)
  await chip(page, /^Available/).click()
  await expect(row(page, "pg_cron")).toContainText("loaded once the server restarts")
  // The dialog opens on the step the server is at.
  await row(page, "pg_cron").getByRole("button", { name: "Enable pg_cron" }).click()
  await expect(dialog(page).getByRole("button", { name: "Restart shop" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog(page)).toHaveCount(0)

  await page.getByRole("button", { name: "Restart", exact: true }).click()
  await expect(dialog(page)).toContainText("Restart shop")
  expect(sent.map((one) => `${one.method} ${one.path}`)).not.toContain("POST /power")
  await dialog(page).getByRole("button", { name: "Restart", exact: true }).click()
  // Restarted, the library is loaded and nothing waits.
  await expect(strip(page)).toHaveCount(0)
  expect(sent.find((one) => one.path === "/power")?.body).toEqual({
    action: "restart",
    expectedTarget: { containerId: "c1" },
  })
})

test("after a preload, new parameters alone cannot authorize restart with the old catalogue", async ({
  page,
}) => {
  const { sent, state } = await mockExtensions(page, {
    preload: { configured: ["pg_stat_statements", "pg_cron"] },
  })
  const catalogue = hold()
  let failed = false
  const changed = () => state.preload.configured.includes("auto_explain")
  await page.route("**/api/v1/databases/1/server/extensions", async (route) => {
    if (!changed() || failed || route.request().method() !== "GET") return route.fallback()
    await catalogue.until
    failed = true
    return route.fulfill({
      status: 502,
      json: { error: { code: "query_failed", message: "Catalogue unavailable." } },
    })
  })
  await page.route("**/api/v1/databases/1/settings*", async (route) => {
    if (!changed()) return route.fallback()
    return route.fulfill({
      json: {
        supported: true,
        settings: [
          { name: "max_connections", value: "100", configured: "300", pendingRestart: true },
        ],
      },
    })
  })
  await visit(page)
  const restart = page
    .locator("[data-slot=settings-pending]")
    .getByRole("button", { name: "Restart" })
  await expect(strip(page)).toContainText("pg_cron")
  await expect(restart).toBeEnabled()
  await chip(page, /^Available/).click()
  await row(page, "auto_explain").getByRole("button", { name: "Enable auto_explain" }).click()
  try {
    const reading = page.waitForRequest("**/api/v1/databases/1/server/extensions")
    const parameters = page.waitForResponse("**/api/v1/databases/1/settings*")
    await dialog(page).getByRole("button", { name: "Load at start" }).click()
    await reading
    await (await parameters).finished()
    await dialog(page).getByRole("button", { name: "Cancel" }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(restart).toBeDisabled()
    catalogue.release()
    const retry = section(page).getByRole("button", { name: "Try again" })
    await expect(retry).toBeVisible()
    await expect(restart).toBeDisabled()
    await retry.click()
    await expect(row(page, "auto_explain")).toContainText("loaded once the server restarts")
  } finally {
    catalogue.release()
  }
  await restart.click()
  const review = dialog(page).getByRole("list", { name: "Waiting for this restart" })
  await expect(review).toContainText("pg_cron · added")
  await expect(review).toContainText("auto_explain · added")
  await expect(review).toContainText("max_connections · Configured · 300")
  expect(sent.some((one) => one.path === "/power")).toBe(false)
})

test("a list the dashboard cannot change says why, and offers nothing that would be refused", async ({
  page,
}) => {
  await mockExtensions(page, {
    preload: {
      settable: false,
      reason:
        "shared_preload_libraries is given on the server's command line, which outranks ALTER SYSTEM: a library is added there, where the server is started.",
    },
  })
  await visit(page)
  await chip(page, /^Available/).click()
  await row(page, "pg_cron").getByRole("button", { name: "Enable pg_cron" }).click()
  const flow = dialog(page)
  await expect(flow).toContainText("pg_cron cannot be added from here")
  await expect(flow).toContainText("given on the server's command line")
  await expect(flow.getByRole("button", { name: "Load at start" })).toHaveCount(0)
  // The footer's Close, not the corner's.
  await flow
    .getByRole("button", { name: "Close", exact: true })
    .and(page.locator(":not([data-slot=dialog-close])"))
    .click()
  await expect(flow).toHaveCount(0)
})

test("an empty database and a list that cannot be read each say so", async ({ page }) => {
  let failing = true
  await mockExtensions(page, {
    extensions: EXTENSIONS.filter((one) => !one.installed),
    list: () =>
      failing
        ? {
            status: 502,
            body: {
              error: { code: "query_failed", message: "permission denied for view pg_settings" },
            },
          }
        : undefined,
  })
  await visit(page)
  await expect(section(page)).toContainText("Could not read the extensions")
  await expect(section(page)).toContainText("Permission denied for view pg_settings")
  failing = false
  await section(page).getByRole("button", { name: "Try again" }).click()
  await expect(section(page)).toContainText("No extension is enabled in this database.")
  const enabled = chip(page, /^Enabled/)
  await expect(enabled).toHaveAttribute("aria-pressed", "true")
  await expect(enabled).toHaveText(/^Enabled\s*0$/)
  await expect(chip(page, /^Available/)).toHaveText(/^Available\s*9$/)
})

test("a role that may only read is shown the catalogue and offered none of its commands", async ({
  page,
}) => {
  await mockExtensions(page, {
    viewer: true,
    preload: { configured: ["pg_stat_statements", "pg_cron"] },
  })
  await visit(page)
  await expect(row(page, "hstore")).toContainText("1.8 available")
  await expect(strip(page)).toContainText("pg_cron")
  await expect(strip(page)).toContainText("Restarting it is for a role that may interrupt it.")
  // No row carries a command, and the strip carries no restart; the chips still filter.
  const commands = section(page).locator("li[data-extension] button")
  const restart = page.getByRole("button", { name: /^Restart/ })
  await expect(commands).toHaveCount(0)
  await expect(restart).toHaveCount(0)
  await chip(page, /^Available/).click()
  await expect(row(page, "pg_cron")).toBeVisible()
  await expect(commands).toHaveCount(0)
  await chip(page, /^Update available/).click()
  await expect(row(page, "hstore")).toBeVisible()
  await expect(commands).toHaveCount(0)
})

test("at a phone's width the list and the dialogs keep to the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockExtensions(page)
  await visit(page)
  await expect(row(page, "hstore")).toBeVisible()
  await noSidewaysScroll(page)
  await chip(page, /^Not in this image/).click()
  await expect(row(page, "vector")).toBeVisible()
  await noSidewaysScroll(page)
  await chip(page, /^Available/).click()
  await expect(row(page, "pg_cron")).toBeVisible()
  await noSidewaysScroll(page)
  await row(page, "pg_cron").getByRole("button", { name: "Enable pg_cron" }).click()
  await expect(dialog(page).getByRole("button", { name: "Load at start" })).toBeVisible()
  await expectPhoneScreen(dialog(page), "task", 390, 844)
})

test("extension states @shots", async ({ page }) => {
  test.skip(!process.env.JD_SHOTS, "JD_SHOTS names the directory the screenshots go in")
  test.setTimeout(240_000)
  const shot = async (name: string, width: number) => {
    await risen(page)
    await tallShot(page, `${process.env.JD_SHOTS}/after-extensions-${name}-${width}.png`)
  }
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockExtensions(page)
    await visit(page)
    await expect(row(page, "hstore")).toBeVisible()
    await shot("full", width)

    await chip(page, /^Available/).click()
    await expect(row(page, "pg_cron")).toBeVisible()
    await shot("catalogue", width)

    await chip(page, /^Not in this image/).click()
    await expect(row(page, "postgis")).toBeVisible()
    await shot("not-in-image", width)

    await chip(page, /^Enabled/).click()
    await row(page, "hstore").getByRole("button", { name: "More for hstore" }).click()
    await expect(page.getByRole("menuitem", { name: "Disable" })).toBeVisible()
    await page.screenshot({ path: `${process.env.JD_SHOTS}/after-extensions-menu-${width}.png` })
    await page.keyboard.press("Escape")

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockExtensions(page, { preload: { configured: ["pg_stat_statements", "pg_cron"] } })
    await visit(page)
    await expect(strip(page)).toBeVisible()
    await shot("waiting", width)

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockExtensions(page, { extensions: EXTENSIONS.filter((one) => !one.installed) })
    await visit(page)
    await expect(section(page)).toContainText("No extension is enabled")
    await shot("empty", width)

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockExtensions(page, {
      list: () => ({
        status: 502,
        body: { error: { code: "query_failed", message: "permission denied for pg_extension" } },
      }),
    })
    await visit(page)
    await expect(section(page)).toContainText("Could not read the extensions")
    await shot("failed", width)

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockExtensions(page, { viewer: true })
    await visit(page)
    await expect(row(page, "hstore")).toBeVisible()
    await shot("readonly", width)
  }
})
