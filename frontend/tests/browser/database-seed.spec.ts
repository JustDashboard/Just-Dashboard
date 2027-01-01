import { expect as baseExpect, test, type Page } from "@playwright/test"
import { expectPhoneScreen } from "./phone-screen"
import { dropped, mockSeed } from "./database-seed-fixture"

/**
 * Seed data on the Generate page (`/databases/<id>/generate`): rows of mock
 * data planned for the tables, previewed table by table, and written behind
 * the statements they are written with. The API is mocked in the browser, and
 * the mock plans from what each request carries, so what the page asks for is
 * what is asserted.
 */

const expect = baseExpect.configure({ timeout: 15_000 })
test.describe.configure({ timeout: 90_000 })

const seedCard = (page: Page) => page.locator("[data-target=seed]")

test("Seed data plans every table when it is chosen, parents first, and shows each one's rows", async ({
  page,
}) => {
  const sent = await mockSeed(page)
  await page.goto("/databases/1/generate")

  // A card of its own, beside the code generators, and nothing asked until it is chosen.
  await expect(page.getByRole("region", { name: "Data" }).getByRole("button")).toHaveCount(1)
  // Fixed wait for a non-event: no plan is asked for before the card is chosen.
  await page.waitForTimeout(600)
  expect(sent.plans).toHaveLength(0)
  await seedCard(page).click()
  await expect.poll(() => sent.plans.length).toBe(1)
  const first = sent.plans[0]
  expect(first.seed).toBeGreaterThan(0)
  // Every table, and no view: a view takes no rows of its own.
  expect(first.tables).toEqual([
    { schema: "public", name: "customers", rows: 25 },
    { schema: "public", name: "orders", rows: 25 },
    { schema: "public", name: "Mixed Case Table", rows: 25 },
  ])

  // A tab for each table, in the order they are written; one left out says so.
  const tabs = page.getByRole("tablist", { name: "Tables seeded" }).getByRole("tab")
  await expect(tabs).toHaveText(["customers25", "orders25", "Mixed Case Table, left out"])
  await expect(page.getByText("2 tables · 50 rows · 1 table left out")).toBeVisible()
  // What it does is said before anything is pressed.
  await expect(page.getByText("Inserts made-up test rows into shop", { exact: true })).toBeVisible()
  const grid = page.getByRole("table", { name: "The first rows of customers" })
  await expect(grid.getByRole("row")).toHaveCount(9)
  // What fills a column sits on one line across the heads, whether it is a menu or fixed.
  const heads = grid.getByRole("columnheader")
  const centre = (box: { y: number; height: number } | null) => box!.y + box!.height / 2
  const fixed = centre(await heads.nth(0).getByText("Numbered by the server").boundingBox())
  const menu = centre(
    await heads
      .nth(1)
      .getByRole("button", { name: "email is filled with Email address" })
      .boundingBox(),
  )
  expect(Math.abs(fixed - menu)).toBeLessThan(1)
  await expect(grid).toContainText(`ann.${first.seed % 100}.4@example.com`)
  // What the server decides stands as what decides it; a NULL the seed writes is a NULL.
  await expect(grid.getByText("numbered by the server").first()).toBeVisible()
  await expect(grid.getByText("NULL").first()).toBeVisible()
  await expect(page.getByText("3 rows now, 28 after")).toBeVisible()
  await expect(page.getByText("References no other table being filled")).toBeVisible()

  await tabs.nth(1).click()
  await expect(page.getByText("Inserted after customers, which it references")).toBeVisible()
  await expect(
    page
      .getByRole("table", { name: "The first rows of orders" })
      .getByText("a new customers row")
      .first(),
  ).toBeVisible()
  await expect(page.getByText('INSERT INTO "public"."orders"')).toBeVisible()
  // The tabs are a tablist the keyboard walks.
  await tabs.nth(1).press("ArrowRight")
  await expect(tabs.nth(2)).toBeFocused()
  await expect(page.getByText("Left out of this seed")).toBeVisible()
  await expect(page.getByText("select is point, which no generator writes")).toBeVisible()
})

test("rows, tables and a column's generator are asked for again by themselves", async ({
  page,
}) => {
  const sent = await mockSeed(page)
  await page.goto("/databases/1/generate")
  await seedCard(page).click()
  await expect.poll(() => sent.plans.length).toBe(1)

  await page.getByLabel("Rows per table").fill("40")
  await expect.poll(() => sent.plans.at(-1)?.tables.map((t) => t.rows)).toEqual([40, 40, 40])
  // A number the server would refuse is said, and not sent.
  const before = sent.plans.length
  await page.getByLabel("Rows per table").fill("0")
  await expect(page.getByText("Rows: a whole number from 1 to 10,000.")).toBeVisible()
  // Fixed wait for a non-event: a refused number is not sent.
  await page.waitForTimeout(900)
  expect(sent.plans).toHaveLength(before)
  await page.getByLabel("Rows per table").fill("40")

  // One table's own count.
  await page.getByLabel("Rows for customers").fill("7")
  await expect
    .poll(() => sent.plans.at(-1)?.tables.map((t) => [t.name, t.rows]))
    .toEqual([
      ["customers", 7],
      ["orders", 40],
      ["Mixed Case Table", 40],
    ])

  // A column's generator, chosen from its head; the one it opened with again is no choice.
  await page.getByRole("button", { name: "email is filled with Email address" }).click()
  await page.getByRole("menuitemradio", { name: "Full name" }).click()
  await expect.poll(() => sent.plans.at(-1)?.tables[0].columns).toEqual({ email: "fullName" })
  await page.getByRole("button", { name: "email is filled with Full name" }).click()
  await page.getByRole("menuitemradio", { name: "Email address" }).click()
  await expect.poll(() => sent.plans.at(-1)?.tables[0].columns).toBeUndefined()

  // The tables filled can be chosen.
  await page.getByRole("button", { name: /Every table/ }).click()
  await page
    .getByRole("list", { name: "The tables filled" })
    .getByText("orders", { exact: true })
    .click()
  await page
    .getByRole("list", { name: "The tables filled" })
    .getByText("Mixed Case Table", { exact: true })
    .click()
  await page.keyboard.press("Escape")
  await expect.poll(() => sent.plans.at(-1)?.tables.map((t) => t.name)).toEqual(["customers"])

  // A table's own count the server would refuse holds the plan, and the write.
  await page.getByLabel("Rows for customers").fill("0")
  await expect(page.getByText("Rows for customers: a whole number from 1 to 10,000.")).toBeVisible()
  await expect(page.getByRole("button", { name: /^Insert \d+ rows?$/ })).toBeDisabled()
  await page.getByLabel("Rows for customers").fill("7")
  await expect(page.getByRole("button", { name: /^Insert \d+ rows?$/ })).toBeEnabled()

  // New values: the same tables with another seed.
  const seed = sent.plans.at(-1)!.seed
  await page.getByRole("button", { name: "New values" }).click()
  await expect.poll(() => sent.plans.at(-1)?.seed).not.toBe(seed)
})

test("a choice for a column the table has since lost is said once and not sent again", async ({
  page,
}) => {
  const sent = await mockSeed(page)
  await page.goto("/databases/1/generate")
  await seedCard(page).click()
  await page.getByRole("button", { name: "email is filled with Email address" }).click()
  await page.getByRole("menuitemradio", { name: "Full name" }).click()
  await expect.poll(() => sent.plans.at(-1)?.tables[0].columns).toEqual({ email: "fullName" })

  // The column goes; the next plan carries the choice once, is answered with
  // a warning and not a refusal, and the one after carries it no more.
  dropped.add("customers.email")
  await page.getByLabel("Rows per table").fill("12")
  const note = page.getByText("customers has no column email now")
  await expect(note).toBeVisible()
  // The plan asked without the choice follows half a second later, and the
  // note stays said under it instead of going with the plan that said it.
  await expect
    .poll(() => {
      const customers = sent.plans.at(-1)?.tables[0]
      return { rows: customers?.rows, columns: customers?.columns }
    })
    .toEqual({ rows: 12, columns: undefined })
  // Insert is held while a plan is read: enabled again, that plan is on screen.
  await expect(page.getByRole("button", { name: /^Insert \d+ rows?$/ })).toBeEnabled()
  await expect(note).toBeVisible()
  await page.getByLabel("Rows per table").fill("13")
  await expect.poll(() => sent.plans.at(-1)?.tables.map((t) => t.rows)).toEqual([13, 13, 13])
  expect(sent.plans.at(-1)?.tables[0].columns).toBeUndefined()
  await expect(note).toBeHidden()
  // Back to 12: the request is the one the note was kept for, and the note stays gone.
  await page.getByLabel("Rows per table").fill("12")
  await expect.poll(() => sent.plans.at(-1)?.tables.map((t) => t.rows)).toEqual([12, 12, 12])
  await expect(page.getByRole("button", { name: /^Insert \d+ rows?$/ })).toBeEnabled()
  await expect(note).toBeHidden()
})

test("writing shows the statements, sends the plan on screen, and says what went in", async ({
  page,
}) => {
  const sent = await mockSeed(page)
  await page.goto("/databases/1/generate")
  await seedCard(page).click()
  await page.getByLabel("Rows per table").fill("10")
  await expect(page.getByRole("button", { name: "Insert 20 rows" })).toBeEnabled()
  await page.getByRole("button", { name: "Insert 20 rows" }).click()

  const review = page.getByRole("dialog", { name: "Insert 20 rows into 2 tables" })
  await expect(review.getByRole("list", { name: "What is inserted" })).toContainText("customers")
  await expect(review.getByText('INSERT INTO "public"."customers"')).toBeVisible()
  await expect(
    review.getByText("One transaction: if any of it fails, nothing is inserted."),
  ).toBeVisible()
  const planned = sent.plans.at(-1)!
  await review.getByRole("button", { name: "Insert 20 rows" }).click()
  await expect.poll(() => sent.writes.length).toBe(1)
  expect(sent.writes[0]).toEqual(planned)

  await expect(review).toBeHidden()
  const written = page.getByRole("list", { name: "What was written" })
  await expect(page.getByText("Inserted 19 rows into 2 tables")).toBeVisible()
  await expect(written).toContainText("9 inserted · 1 refused")
  await expect(written).toContainText("Row 4: violates check constraint")
  await expect(written.getByRole("link", { name: "customers" })).toHaveAttribute(
    "href",
    /\/databases\/1\/data\?.*table=customers/,
  )
  // The next rows are new ones: the seed number moved on and the plan was read again.
  await expect.poll(() => sent.plans.at(-1)?.seed).not.toBe(planned.seed)
  await page.getByRole("button", { name: "Dismiss" }).click()
  await expect(written).toBeHidden()
})

test("a protected connection and a read-only role are shown the rows and cannot write them", async ({
  page,
}) => {
  await mockSeed(page, { rows: { 1: { readOnly: true } } })
  await page.goto("/databases/1/generate")
  await seedCard(page).click()
  const command = page.getByRole("button", { name: "Insert 50 rows" })
  await expect(command).toBeDisabled()
  await expect(command).toHaveAttribute("title", /shop is protected/)

  const page2 = await page.context().newPage()
  await mockSeed(page2, { capabilities: ["read"] })
  await page2.goto("/databases/1/generate")
  await seedCard(page2).click()
  const viewer = page2.getByRole("button", { name: "Insert 50 rows" })
  await expect(viewer).toBeDisabled()
  await expect(viewer).toHaveAttribute("title", "Inserting rows needs a role that may change data.")
})

test("a connection labelled production is named so where the rows are explained", async ({
  page,
}) => {
  await mockSeed(page, { rows: { 1: { environment: "production" } } })
  await page.goto("/databases/1/generate")
  await seedCard(page).click()
  await expect(
    page.getByText("Inserts made-up test rows into shop (production)", { exact: true }),
  ).toBeVisible()
})

test("an engine without seed data has no card for it", async ({ page }) => {
  await mockSeed(page, { summaries: { 1: { capabilities: { seed: false } } } })
  await page.goto("/databases/1/generate")
  await expect(page.locator("[data-target=prisma]")).toBeVisible()
  await expect(seedCard(page)).toHaveCount(0)
})

for (const [label, viewport] of [
  ["", { width: 1280, height: 800 }],
  [" at a phone's width", { width: 390, height: 844 }],
] as const) {
  test(`Seed data stays a reading page and nothing scrolls sideways${label}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await mockSeed(page)
    await page.goto("/databases/1/generate")
    if (viewport.width < 1280)
      await page.getByRole("button", { name: /^All \d+ generators$/ }).click()
    await seedCard(page).click()
    await expect(page.getByRole("table", { name: "The first rows of customers" })).toBeVisible()
    if (viewport.width === 390) {
      const field = page.getByRole("button", { name: "email is filled with Email address" })
      await field.click()
      const choices = page.getByRole("menu")
      await expectPhoneScreen(choices, "destinations", viewport.width, viewport.height)
      await expect(choices.getByRole("menuitemradio", { name: "Email address" })).toBeChecked()
      await choices.getByRole("menuitem", { name: "Back", exact: true }).click()
      await expect(field).toBeFocused()
    }
    const seen = await page.evaluate(() => ({
      registers: [...document.querySelectorAll<HTMLElement>("[data-slot='page']")].map(
        (el) => el.dataset.register ?? "(unset)",
      ),
      sideways: [document.documentElement, ...document.querySelectorAll("[data-slot=page]")]
        .map((el) => el.parentElement ?? el)
        .some((el) => el.scrollWidth > el.clientWidth + 1),
    }))
    expect(seen.registers).toEqual(["reading"])
    expect(seen.sideways).toBe(false)
  })
}
