import { expect, test, type Locator, type Page } from "@playwright/test"
import { mockSections, sectionTemplates } from "./deploy-section-fixture"
import { expectPhoneScreen } from "./phone-screen"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"

/**
 * What the four section pages beside Notifications promise since they were
 * drawn as it is (Log drains, Secret stores, Templates, Shared variables): the
 * list first with no picture over it, a count on the section's head, rows and
 * cards of one height in every state with their detail in a layer over the
 * list, the head in one place loading and loaded, and no control a read-only
 * account cannot use. What each page's verbs send is held by the page's own spec.
 */

const WIDTHS = [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]

const picture = (page: Page) => page.locator("[data-slot=wire-flow]")
const facts = (page: Page) => page.getByTestId("template-facts")
const head = (page: Page, title: string) =>
  page.locator("[data-slot=panel-header]").filter({ hasText: title })
const row = (page: Page, list: string, name: string) =>
  page.getByRole("list", { name: list }).locator("[data-slot=choice-row]", { hasText: name })

async function open(page: Page, path: string, size: { width: number; height: number }) {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.setViewportSize(size)
  await page.goto(path)
}

/** Every logo and favicon drawn: a capture taken before they load shows empty tiles. */
const pictured = (page: Page) =>
  page.waitForFunction(() => [...document.images].every((image) => image.complete))

async function box(page: Page, locator: Locator) {
  await risen(page)
  const found = await locator.boundingBox()
  if (!found) throw new Error("not drawn")
  return found
}

function overflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
}

/** The page opens on its section, with no picture over it and no row of tiles anywhere on it. */
async function opensOnSection(page: Page, title: string) {
  await expect(head(page, title)).toBeVisible()
  await expect(picture(page)).toHaveCount(0)
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
}

async function closeDetail(
  page: Page,
  trigger: Locator,
  name: string,
  size: (typeof WIDTHS)[number],
) {
  const detail = page.getByRole("dialog", { name, exact: true })
  if (size.width === 390) {
    await expectPhoneScreen(detail, "task", size.width, size.height)
    const close = detail.getByRole("button", { name: "Close", exact: true })
    await expectPressBox(close)
    await close.click()
  } else {
    await expect(detail).toHaveAttribute("data-slot", "popover-content")
    await page.keyboard.press("Escape")
  }
  // The press that closed the details must not open the row's editor.
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(trigger).toBeFocused()
}

for (const size of WIDTHS) {
  test(`drains in every state are one height, and their detail opens over the list at ${size.width}px`, async ({
    page,
  }) => {
    await mockSections(page)
    await open(page, "/deploy/drains", size)
    const names = ["Grafana Cloud", "Local Loki", "Vector", "Tempo"]
    await expect(row(page, "Log drains", "Tempo")).toBeVisible()
    await opensOnSection(page, "Log drains")
    // The state stands beside the name, the counts under it.
    await expect(head(page, "Log drains")).toContainText("1 failing")
    await expect(head(page, "Log drains")).toContainText("4 drains · 1 paused")

    const before = await Promise.all(names.map((name) => box(page, row(page, "Log drains", name))))
    for (const drawn of before) expect(drawn.height).toBe(before[0].height)

    // A state column, not a second line: a dot and a word on each.
    const failing = row(page, "Log drains", "Local Loki")
    await expect(failing.getByText(/^Failing 3m$/)).toBeVisible()
    await expect(row(page, "Log drains", "Grafana Cloud").getByText("Shipping")).toBeVisible()
    await expect(row(page, "Log drains", "Vector").getByText("Paused")).toBeVisible()
    await expect(row(page, "Log drains", "Tempo").getByText("Nothing sent")).toBeVisible()
    await expect(failing.getByText("86 waiting")).toBeVisible()

    // The destination's own words are a press on the state away, and move nothing.
    const delivery = failing.getByRole("button", { name: /^Failing 3m/ })
    await delivery.click()
    await expect(
      page.getByText(/Failing since .*: the destination did not answer: connection refused/),
    ).toBeVisible()
    await expect(page.getByRole("dialog", { name: /drain/i })).toHaveCount(0)
    await closeDetail(page, delivery, "Delivery to Local Loki", size)
    const after = await Promise.all(names.map((name) => box(page, row(page, "Log drains", name))))
    expect(after).toEqual(before)
    expect(await overflow(page)).toBeLessThanOrEqual(1)
  })

  test(`stores in every state are one height, and their readers open over the list at ${size.width}px`, async ({
    page,
  }) => {
    await mockSections(page)
    await open(page, "/deploy/secret-stores", size)
    const names = ["vault-prod", "bao-staging", "infisical", "aws"]
    await expect(row(page, "Secret stores", "aws")).toBeVisible()
    await opensOnSection(page, "Secret stores")
    await expect(head(page, "Secret stores")).toContainText("1 refused")
    await expect(head(page, "Secret stores")).toContainText("4 stores")

    const before = await Promise.all(
      names.map((name) => box(page, row(page, "Secret stores", name))),
    )
    for (const drawn of before) expect(drawn.height).toBe(before[0].height)

    const refused = row(page, "Secret stores", "bao-staging")
    await expect(refused.getByText(/^Refused 2m ago$/)).toBeVisible()
    const warning = head(page, "Secret stores").getByTestId("stores-held-back")
    await expect(warning).toHaveText("Next run cannot read a key: automations")
    await expect(warning.getByRole("link", { name: "automations" })).toHaveAttribute(
      "href",
      "/deploy/8/settings/variables",
    )
    await expect(warning).toBeInViewport()
    const message = await box(page, warning)
    expect(message.y + message.height).toBeLessThanOrEqual(before[0].y)
    await expect(row(page, "Secret stores", "vault-prod").getByText("Answering")).toBeVisible()
    await expect(row(page, "Secret stores", "aws").getByText("Not tested")).toBeVisible()
    await expect(row(page, "Secret stores", "aws").getByText("Not read")).toBeVisible()

    const status = refused.getByRole("button", { name: /^Refused 2m ago/ })
    await status.click()
    await expect(
      page.getByText(/A run's read failed .*: AppRole sign-in refused: invalid role or secret ID/),
    ).toBeVisible()
    await closeDetail(page, status, "Connection status for bao-staging", size)

    const count = row(page, "Secret stores", "vault-prod").getByRole("button", {
      name: "Read by 3",
    })
    await count.click()
    const readers = page.getByRole("list", { name: "Variables reading vault-prod" })
    await expect(readers.getByRole("link", { name: "billing-worker" })).toHaveAttribute(
      "href",
      "/deploy/14/settings/variables",
    )
    await expect(readers.getByText("vault-prod/apps/api-production#DATABASE_URL")).toBeVisible()
    // A press in the layer stays there: the row's editor does not open.
    await readers.getByText("production as", { exact: false }).first().click()
    await expect(page.getByRole("dialog", { name: /Edit/ })).toHaveCount(0)
    await closeDetail(page, count, "Readers of vault-prod", size)
    const after = await Promise.all(
      names.map((name) => box(page, row(page, "Secret stores", name))),
    )
    expect(after).toEqual(before)
    expect(await overflow(page)).toBeLessThanOrEqual(1)
  })

  test(`template cards are one height and keep their place when reading details at ${size.width}px`, async ({
    page,
  }) => {
    await mockSections(page)
    await open(page, "/deploy/templates", size)
    const grid = page.getByRole("group", { name: "Your templates" })
    const card = (name: string) => grid.locator("[data-slot=choice-card]", { hasText: name })
    const names = ["Shop front", "Plausible", "Valkey"]
    await expect(card("Valkey")).toBeVisible()
    await opensOnSection(page, "Templates")
    const identity = page.getByRole("region", { name: "About templates" })
    await expect(head(page, "Templates")).toContainText("3 templates · 1 in use")
    const add = identity.getByRole("button", { name: "Add from Compose file" })
    const more = identity.getByRole("button", { name: "More ways to add a template" })
    await expect(add).toBeVisible()
    await expect(more).toBeVisible()
    await more.click()
    await expect(page.getByRole("menuitem", { name: "Import a template file" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(more).toBeFocused()

    const phone = size.width === 390
    const back = page.getByRole("button", { name: "Back to templates" })
    if (phone) {
      await expect(facts(page)).toHaveCount(0)
      await card("Shop front").getByRole("button", { name: "Show Shop front" }).click()
      await expect(identity).toBeHidden()
      await expect(back).toBeFocused()
    } else {
      // The catalogue commands span both columns. Selecting another card
      // should never move either column to make room for them.
      const details = await box(page, facts(page))
      const catalogue = await box(page, grid)
      expect(details.y).toBeCloseTo(catalogue.y, 0)
      expect((await box(page, add)).x).toBeGreaterThan(catalogue.x + catalogue.width)
      // Space parts the two columns, not a rule.
      await expect(facts(page)).toHaveCSS("border-left-width", "0px")
    }
    await expect(facts(page).getByText("user-shop-front · v1.0.0")).toBeVisible()
    await expect(facts(page).getByText("2 deployments use it")).toBeVisible()
    await expect(facts(page).getByRole("link", { name: "api-production" })).toHaveAttribute(
      "href",
      "/deploy/7",
    )

    if (phone) await back.click()
    await expect(grid).toBeVisible()
    const before = await Promise.all(names.map((name) => box(page, card(name))))
    for (const drawn of before) expect(drawn.height).toBe(before[0].height)
    await expect(card("Shop front").getByText("Used by 2")).toBeVisible()
    await expect(card("Valkey").getByText("Preview only")).toBeVisible()

    await card("Plausible").getByRole("button", { name: "Show Plausible" }).click()
    if (phone) {
      await expect(grid).toBeHidden()
      await expect(facts(page).getByRole("button", { name: "Deploy Plausible" })).toBeVisible()
    } else {
      await expect(card("Plausible")).toHaveAttribute("data-selected", "true")
      expect((await box(page, facts(page))).x).toBeGreaterThan(before[0].x + before[0].width)
    }
    await expect(facts(page).getByText("user-plausible · v1.0.0")).toBeVisible()
    await expect(facts(page).getByText("No deployment uses it")).toBeVisible()
    await expect(facts(page).getByText("From a Compose file", { exact: true })).toBeVisible()
    await expect(facts(page).getByText(/^operator · /)).toBeVisible()
    for (const service of ["plausible", "db", "events"]) {
      await expect(facts(page).getByText(service, { exact: true })).toBeVisible()
    }
    await expect(facts(page).getByText("postgres:16-alpine")).toBeVisible()
    if (phone) await back.click()
    await expect(grid).toBeVisible()
    const after = await Promise.all(names.map((name) => box(page, card(name))))
    expect(after).toEqual(before)

    // One this dashboard cannot deploy says why, and offers no way to try.
    await card("Valkey").getByRole("button", { name: "Show Valkey" }).click()
    await expect(
      facts(page).getByText("This template needs dashboard 0.9.0 or newer."),
    ).toBeVisible()
    await expect(page.getByRole("button", { name: "Deploy Valkey" })).toHaveCount(0)
    if (phone) await back.click()
    await expect(card("Plausible").getByRole("button", { name: "Deploy Plausible" })).toBeVisible()
    expect(await overflow(page)).toBeLessThanOrEqual(1)
  })

  test(`shared variables open on their list, counted on the head at ${size.width}px`, async ({
    page,
  }) => {
    await mockSections(page)
    await open(page, "/deploy/variables", size)
    await expect(row(page, "Server variables", "PUBLIC_API_URL")).toBeVisible()
    await opensOnSection(page, "Shared variables")
    const identity = page.getByRole("region", { name: "About server variables" })
    await expect(identity.getByText("Server", { exact: true })).toBeVisible()
    await expect(head(page, "Shared variables")).toContainText("Server · 5 variables")
    // What waits is the head's state, beside the name.
    await expect(identity.getByText("2 not live yet", { exact: true })).toBeVisible()
    await expect(identity.getByRole("button", { name: "Add variable" })).toBeVisible()
    expect(await overflow(page)).toBeLessThanOrEqual(1)
  })

  for (const [path, title] of [
    ["/deploy/drains", "Log drains"],
    ["/deploy/secret-stores", "Secret stores"],
    ["/deploy/templates", "Templates"],
    ["/deploy/variables", "Shared variables"],
  ]) {
    test(`${path} keeps its head in one place loading and loaded at ${size.width}px`, async ({
      page,
    }) => {
      const { release } = await mockSections(page, { hold: true })
      await open(page, path, size)
      const waitingHead = await box(page, head(page, title))
      release()
      await expect(
        page.locator("[data-slot=choice-row], [data-slot=choice-card]").first(),
      ).toBeVisible()
      // Nothing stands over the list to grow when the data lands.
      await expect(picture(page)).toHaveCount(0)
      const loaded = await box(page, head(page, title))
      expect(loaded.y).toBe(waitingHead.y)
      if (path === "/deploy/templates" || path === "/deploy/variables") {
        expect(loaded.height).toBe(waitingHead.height)
        expect(loaded.width).toBe(waitingHead.width)
      }
    })
  }
}

test("a phone returns from template details to the same point in a long catalogue", async ({
  page,
}) => {
  const templates = Array.from({ length: 20 }, (_, index) => ({
    ...sectionTemplates[0],
    id: `user-shop-${index}`,
    name: `Shop ${index}`,
  }))
  await mockSections(page, { templates })
  await open(page, "/deploy/templates", { width: 390, height: 844 })
  const show = page.getByRole("button", { name: "Show Shop 15", exact: true })
  await show.evaluate((button) => button.scrollIntoView({ block: "center" }))
  const before = await box(page, show)
  const version = facts(page).getByText("user-shop-15 · v1.0.0")
  for (const browserBack of [true, false]) {
    await show.click()
    await expect(page).toHaveURL(/\?template=user-shop-15$/)
    await expect(version).toBeInViewport()
    await expect(show).toBeHidden()
    if (browserBack) await page.goBack()
    else await page.getByRole("button", { name: "Back to templates" }).click()
    await expect(show).toBeFocused()
    expect((await box(page, show)).y).toBeCloseTo(before.y, 0)
  }
  await page.goto("/deploy/templates?template=user-shop-15")
  await expect(version).toBeInViewport()
  await page.getByRole("button", { name: "Back to templates" }).click()
  await expect(page).toHaveURL(/\/deploy\/templates$/)
  await expect(show).toBeVisible()
})

test("a read-only account sees the four pages and no control it cannot use", async ({ page }) => {
  await mockSections(page, { readOnly: true })
  await open(page, "/deploy/drains", WIDTHS[0])
  await expect(row(page, "Log drains", "Tempo")).toBeVisible()
  // It may still open what a drain last answered.
  await expect(page.getByRole("button", { name: /^Failing 3m/ })).toBeVisible()
  for (const name of [/^Add /, /^Edit /, "Send test", /^Actions for/]) {
    await expect(page.getByRole("button", { name })).toHaveCount(0)
  }

  await page.goto("/deploy/secret-stores")
  await expect(row(page, "Secret stores", "aws")).toBeVisible()
  await expect(page.getByRole("button", { name: "Read by 3" })).toBeVisible()
  for (const name of [/^Add /, /^Edit /, "Test", /^Actions for/]) {
    await expect(page.getByRole("button", { name, exact: name === "Test" })).toHaveCount(0)
  }

  await page.goto("/deploy/templates")
  const grid = page.getByRole("group", { name: "Your templates" })
  await expect(grid.locator("[data-slot=choice-card]")).toHaveCount(3)
  // Exporting a definition is a read; deploying and removing are not offered.
  await expect(grid.getByRole("button", { name: "Export as JSON" })).toHaveCount(3)
  for (const name of [
    /^Deploy /,
    /^Actions for/,
    "Import…",
    "More ways to add a template",
    "Add from Compose file",
  ]) {
    await expect(page.getByRole("button", { name })).toHaveCount(0)
  }

  await page.goto("/deploy/variables")
  await expect(row(page, "Server variables", "PUBLIC_API_URL")).toBeVisible()
  for (const name of ["Add variable", /^Edit /, /^Actions for/, "Reveal value"]) {
    await expect(page.getByRole("button", { name })).toHaveCount(0)
  }
  // The sole allowed action still fits directly beside the name.
  await page.setViewportSize({ width: 320, height: 640 })
  const variable = row(page, "Server variables", "PUBLIC_API_URL")
  await expect(
    variable.getByRole("button", { name: "Copy reference to PUBLIC_API_URL" }),
  ).toBeVisible()
  await expect(variable.getByRole("button", { name: /^Actions for/ })).toHaveCount(0)
})

test("an empty page asks its first question, with no picture over it", async ({ page }) => {
  await mockSections(page, { drains: [], stores: [], templates: [], variables: [] })
  await open(page, "/deploy/drains", WIDTHS[0])
  await expect(page.getByRole("button", { name: "Add OpenTelemetry" })).toBeVisible()
  await expect(picture(page)).toHaveCount(0)
  for (const format of ["OpenTelemetry", "Grafana Loki", "JSON lines over HTTP"]) {
    await expect(page.getByRole("button", { name: `Add ${format}` })).toHaveCount(1)
  }
  // Each format is drawn as a product, not as a grey glyph.
  await expect(page.locator("[data-slot=choice-card] img")).toHaveCount(3)

  await page.goto("/deploy/secret-stores")
  await expect(page.getByRole("button", { name: "Add HashiCorp Vault" })).toBeVisible()
  await expect(page.locator("[data-slot=choice-card]")).toHaveCount(6)
  await expect(picture(page)).toHaveCount(0)
  // The card says how it signs in; the sentence about references is in the sheet.
  await expect(page.getByText("KV version 2, token or AppRole").first()).toBeVisible()
  await expect(page.getByText(/A reference names a secret/)).toHaveCount(0)

  await page.goto("/deploy/templates")
  await expect(
    page.getByRole("button", { name: "Add a template from a Compose file" }),
  ).toBeVisible()
  await expect(picture(page)).toHaveCount(0)
  // A Compose file as Compose, a deployment as a project of this server.
  await expect(page.locator("[data-slot=choice-card] img").first()).toBeVisible()

  await page.goto("/deploy/variables")
  await expect(page.getByText("No server variables yet")).toBeVisible()
  await expect(picture(page)).toHaveCount(0)
})

test("the four section pages at 1280 and 390 @shots", async ({ page }) => {
  test.skip(!process.env.JD_SHOTS, "JD_SHOTS names the directory the pictures go in")
  test.setTimeout(240_000)
  const prefix = process.env.JD_SHOTS_PREFIX ?? "after"
  const shot = async (name: string, width: number) => {
    await pictured(page)
    await page.screenshot({
      path: `${process.env.JD_SHOTS}/${prefix}-${name}-${width}.png`,
      fullPage: true,
    })
  }
  const pages = [
    ["drains", "/deploy/drains", "Log drains"],
    ["secret-stores", "/deploy/secret-stores", "Secret stores"],
    ["templates", "/deploy/templates", ""],
    ["variables", "/deploy/variables", "Server variables"],
  ] as const
  const settled = async (list: string) => {
    const item = list
      ? page.getByRole("list", { name: list }).locator("[data-slot=choice-row]").first()
      : page.locator("[data-slot=choice-card]").first()
    await expect(item).toBeVisible()
    await risen(page)
  }
  for (const size of WIDTHS) {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.setViewportSize(size)

    await mockSections(page)
    for (const [name, path] of pages) {
      await page.goto(path)
      // Either shape: the base build these are compared with drew rows only.
      await expect(
        page.locator("[data-slot=choice-row], [data-slot=choice-card]").first(),
      ).toBeVisible()
      await risen(page)
      await shot(`${name}-full`, size.width)
    }
    if (prefix !== "after") continue

    // The layers that hold what the rows no longer do.
    await page.goto("/deploy/drains")
    await settled("Log drains")
    await page.getByRole("button", { name: /^Failing/ }).click()
    await shot("drains-state", size.width)
    await page.goto("/deploy/secret-stores")
    await settled("Secret stores")
    await page.getByRole("button", { name: "Read by 3" }).click()
    await shot("secret-stores-readers", size.width)
    await page.goto("/deploy/templates")
    await settled("")
    await page.getByRole("button", { name: "Show Plausible" }).click()
    await expect(facts(page).getByText("user-plausible · v1.0.0")).toBeVisible()
    await risen(page)
    await shot("templates-stack", size.width)

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockSections(page, { readOnly: true })
    for (const [name, path, list] of pages) {
      await page.goto(path)
      await settled(list)
      await shot(`${name}-readonly`, size.width)
    }

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockSections(page, { drains: [], stores: [], templates: [], variables: [] })
    for (const [name, path] of pages) {
      await page.goto(path)
      await expect(
        page.locator("[data-slot=choice-card], [data-slot=empty-state]").first(),
      ).toBeVisible()
      await risen(page)
      await shot(`${name}-empty`, size.width)
    }

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockSections(page, { hold: true })
    for (const [name, path] of pages) {
      await page.goto(path)
      await expect(page.locator("[data-slot=panel-header]").first()).toBeVisible()
      await shot(`${name}-loading`, size.width)
    }

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await mockSections(page)
    for (const pattern of [
      "**/api/v1/deploy/log-drains**",
      "**/api/v1/deploy/secret-stores**",
      "**/api/v1/deploy/templates**",
      "**/api/v1/deploy/shared-variables**",
    ]) {
      await page.route(pattern, (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "internal", message: "the store did not answer" },
          }),
        }),
      )
    }
    for (const [name, path] of pages) {
      await page.goto(path)
      await expect(page.getByText(/did not answer/i).first()).toBeVisible()
      await risen(page)
      await shot(`${name}-failed`, size.width)
    }
    await page.unrouteAll({ behavior: "ignoreErrors" })
  }
})
