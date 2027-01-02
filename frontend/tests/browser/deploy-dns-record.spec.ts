import { expect, test, type Page } from "@playwright/test"
import { json, mockProject } from "./deploy-fixture"
import { expectTextFits } from "./text-fit"

/**
 * Domains → a domain's DNS record: the page a row's menu opens, which a
 * preflight finding's Create the record opens by address too. It reads the dry
 * run, says what the zone holds and what the press writes, through which
 * saved credential and zone, and writes it — with replace only when the dry
 * run said the record is not this dashboard's.
 */

const ROUTE = "**/api/v1/deploy/7/domains/api.example.test/dns-record"

function plan(overrides: Record<string, unknown> = {}) {
  return {
    hostname: "api.example.test",
    environmentId: 12,
    environment: "production",
    tunnel: false,
    want: [
      { name: "api.example.test", type: "A", values: ["203.0.113.7"], ttl: 300 },
      { name: "api.example.test", type: "AAAA", values: ["2001:db8::7"], ttl: 300 },
    ],
    provider: "Cloudflare",
    providerKey: "cloudflare",
    zone: "example.test",
    candidates: [{ key: "cloudflare", provider: "Cloudflare", zone: "example.test" }],
    problems: [],
    changes: [
      {
        type: "A",
        name: "api.example.test",
        action: "create",
        current: [],
        want: ["203.0.113.7"],
        ttl: 300,
        detail: "Create A api.example.test → 203.0.113.7.",
        ours: false,
      },
      {
        type: "AAAA",
        name: "api.example.test",
        action: "create",
        current: [],
        want: ["2001:db8::7"],
        ttl: 300,
        detail: "Create AAAA api.example.test → 2001:db8::7.",
        ours: false,
      },
    ],
    writable: true,
    ready: false,
    foreign: false,
    summary:
      "Writes into example.test at Cloudflare with the Cloudflare credentials saved under Certificates: Create A api.example.test → 203.0.113.7; Create AAAA api.example.test → 2001:db8::7.",
    managed: [],
    ...overrides,
  }
}

function written() {
  const at = new Date().toISOString()
  const base = plan()
  return {
    ...base,
    writable: false,
    ready: true,
    changes: base.changes.map((change) => ({
      ...change,
      action: "keep",
      current: change.want,
      ours: true,
    })),
    managed: ["A", "AAAA"].map((type) => ({
      type,
      values: type === "A" ? ["203.0.113.7"] : ["2001:db8::7"],
      ttl: 300,
      provider: "cloudflare",
      zone: "example.test",
      createdBy: "tester",
      createdAt: at,
      updatedBy: "tester",
      updatedAt: at,
      current: true,
    })),
    written: base.changes,
    summary:
      "Written into example.test at Cloudflare: created A api.example.test → 203.0.113.7; created AAAA api.example.test → 2001:db8::7.",
  }
}

async function mockRecord(page: Page, dryRun: unknown, posts: unknown[] = []) {
  await page.route(ROUTE, async (route) => {
    if (route.request().method() === "POST") {
      posts.push(route.request().postData() ? route.request().postDataJSON() : null)
      return json(route, written())
    }
    return json(route, dryRun)
  })
}

test("a domain's menu opens its DNS record, which is created in its zone and then managed here", async ({
  page,
}) => {
  await mockProject(page)
  const posts: unknown[] = []
  await mockRecord(page, plan(), posts)
  await page.goto("/deploy/7/settings/domains")
  await page.getByRole("button", { name: "Actions for api.example.test" }).click()
  await page.getByRole("menuitem", { name: "Open the DNS record" }).click()

  // The record opens as a page of its own.
  await expect(page).toHaveURL(/\/deploy\/7\/settings\/domains\/record\/api\.example\.test$/)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  const sheet = page.getByRole("region", { name: "DNS record for api.example.test" })
  await expect(sheet.getByText("Missing", { exact: true })).toBeVisible()
  const records = sheet.getByRole("list", { name: "Records" })
  await expect(records.getByText("A  api.example.test  →  203.0.113.7")).toBeVisible()
  await expect(records.getByText("AAAA  api.example.test  →  2001:db8::7")).toBeVisible()
  await expect(records.getByText("To create")).toHaveCount(2)
  await expect(records.getByText("Nothing at the name yet")).toHaveCount(2)
  await expect(sheet.getByText(/credentials saved under Certificates/)).toHaveCount(1)
  await expect(sheet).not.toContainText("Create A api.example.test")
  await expect(
    sheet.getByText(
      "Zone example.test at Cloudflare, with the credentials saved under Certificates",
    ),
  ).toBeVisible()

  await page.screenshot({ path: test.info().outputPath("dns-record-dry-run.png") })
  await sheet.getByRole("button", { name: "Create the record" }).click()
  await expect(sheet.getByText("Points here", { exact: true })).toBeVisible()
  await expect(sheet.getByText("Record managed here · created just now by tester")).toBeVisible()
  await expect(records.getByText("Managed here")).toHaveCount(2)
  await expect(sheet.getByRole("button", { name: "Create the record" })).toHaveCount(0)
  // Nothing was this dashboard's to replace, so nothing said it may.
  expect(posts).toEqual([null])
  await page.screenshot({ path: test.info().outputPath("dns-record-written.png") })
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByRole("navigation", { name: "Domains" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Previous|Next) domain$/ })).toHaveCount(0)
  await page.getByRole("button", { name: "DNS record shortcuts" }).click()
  const help = page.getByRole("dialog", { name: "DNS record shortcuts" })
  await expect(help).toBeVisible()
  await expect(help).not.toContainText("Move between items")
  await page.keyboard.press("Escape")
  await expect(help).toBeHidden()
  await expect(page.getByRole("link", { name: "Domains", exact: true }).last()).toHaveAttribute(
    "href",
    "/deploy/7/settings/domains",
  )
})

test("a record not written here is replaced only by saying so, and a finding's old link lands on the page", async ({
  page,
}) => {
  await mockProject(page)
  const posts: unknown[] = []
  await mockRecord(
    page,
    plan({
      foreign: true,
      summary:
        "Writes into example.test at Cloudflare with the Cloudflare credentials saved under Certificates: Change A api.example.test from 198.51.100.9 to 203.0.113.7. It replaces a record this dashboard did not write.",
      changes: [
        {
          type: "A",
          name: "api.example.test",
          action: "update",
          current: ["198.51.100.9"],
          want: ["203.0.113.7"],
          ttl: 300,
          detail: "Change A api.example.test from 198.51.100.9 to 203.0.113.7.",
          ours: false,
        },
      ],
    }),
    posts,
  )
  // Where a preflight finding's Create the record led before the record was
  // a page: the address lands on the page.
  await page.goto("/deploy/7/settings/domains?record=api.example.test")
  await expect(page).toHaveURL(/\/deploy\/7\/settings\/domains\/record\/api\.example\.test$/)
  const sheet = page.getByRole("region", { name: "DNS record for api.example.test" })
  await expect(sheet.getByText("Names another server", { exact: true })).toBeVisible()
  await expect(sheet.getByText("Now 198.51.100.9")).toBeVisible()
  await expect(sheet.getByText("To replace")).toBeVisible()
  await expect(sheet.getByText("This replaces a record the dashboard did not write.")).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("dns-record-replace.png") })
  await sheet.getByRole("button", { name: "Replace the record" }).click()
  await expect(sheet.getByText("Points here", { exact: true })).toBeVisible()
  expect(posts).toEqual([{ replace: true }])
})

test("a phone shows both IPv6 addresses and the ownership warning before replacing a record", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await mockProject(page)
  const posts: unknown[] = []
  const current = "2001:db8:1234:5678:9abc:def0:1234:5678"
  const target = "2001:db8:1234:5678:9abc:def0:1234:5679"
  const detail = `Change AAAA api.example.test from ${current} to ${target}.`
  await mockRecord(
    page,
    plan({
      foreign: true,
      summary: detail,
      want: [{ ...plan().want[1], values: [target] }],
      changes: [
        { ...plan().changes[1], action: "update", current: [current], want: [target], detail },
      ],
    }),
    posts,
  )
  await page.goto("/deploy/7/settings/domains/record/api.example.test")
  const sheet = page.getByRole("region", { name: "DNS record for api.example.test" })
  await expectTextFits(sheet.getByText(`AAAA  api.example.test  →  ${target}`))
  await expectTextFits(sheet.getByText(`Now ${current}`))
  await expectTextFits(sheet.getByText("This replaces a record the dashboard did not write."))
  await expect(sheet.getByRole("button", { name: "Replace the record" })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  expect(posts).toEqual([])
})

test("a record no saved credential reaches says so and leads to Certificates", async ({ page }) => {
  await mockProject(page)
  await mockRecord(
    page,
    plan({
      writable: false,
      provider: undefined,
      providerKey: undefined,
      zone: undefined,
      changes: [],
      refusalCode: "no_credentials",
      refusal:
        "No DNS provider has credentials saved on this server, so the record for api.example.test cannot be written from here.",
      summary:
        "No DNS provider has credentials saved on this server, so the record for api.example.test cannot be written from here.",
    }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/deploy/7/settings/domains/record/api.example.test")
  const sheet = page.getByRole("region", { name: "DNS record for api.example.test" })
  // One pane on a phone: no rail of the other names.
  await expect(page.getByRole("navigation", { name: "Domains" })).toBeHidden()
  await expect(sheet.getByText("Cannot be written from here", { exact: true })).toBeVisible()
  await expect(sheet.getByText("No DNS credentials are saved", { exact: true })).toBeVisible()
  // What the press cannot write is drawn to copy where the zone is kept.
  const byHand = sheet.getByRole("list", { name: "Records to create by hand" })
  await expect(byHand.getByText("A  api.example.test  →  203.0.113.7")).toBeVisible()
  await expect(byHand.getByText("To create by hand")).toHaveCount(2)
  await expect(sheet.getByText(/No DNS provider has credentials saved/)).toHaveCount(1)
  await expect(sheet.getByRole("link", { name: "Open Certificates" })).toHaveAttribute(
    "href",
    "/proxy/certificates",
  )
  await expect(sheet.getByRole("button", { name: /the record$/ })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath("dns-record-refused-mobile.png") })
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1)
})

test("each record keeps its address and a missing name gives the way back to Domains", async ({
  page,
}) => {
  // The showcase's project serves three names.
  await mockProject(page, { showcase: true })
  await mockRecord(page, plan())
  await page.route("**/api/v1/deploy/7/domains/gone.example.test/dns-record", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "domain_not_found", message: "gone.example.test is not a domain here" },
      }),
    }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/deploy/7/settings/domains/record/api.example.test")
  await expect(page.getByRole("navigation", { name: "Domains" })).toBeHidden()
  const sheet = page.getByRole("region", { name: "DNS record for api.example.test" })
  const records = sheet.getByRole("list", { name: "Records" })
  const create = sheet.getByRole("button", { name: "Create the record" })
  await expect(records.getByText("TTL 5 min").filter({ visible: true })).toHaveCount(2)
  await expect(records.getByText("A  api.example.test  →  203.0.113.7")).toBeVisible()
  await expect(records.getByText("AAAA  api.example.test  →  2001:db8::7")).toBeVisible()
  await expect(create).toBeVisible()
  expect(await records.evaluate((list) => list.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await create.evaluate((button) => button.getBoundingClientRect().top),
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await expect(page.getByRole("button", { name: /^(Previous|Next) domain$/ })).toHaveCount(0)
  await page.keyboard.press("Alt+ArrowDown")
  await expect(page).toHaveURL(/\/record\/api\.example\.test$/)

  await page.goto("/deploy/7/settings/domains/record/gone.example.test")
  await expect(page.getByText("No domain named gone.example.test")).toBeVisible()
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0)
  // The name is said once, in the empty state, not as a heading above it too.
  await expect(page.getByRole("heading", { name: "gone.example.test", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Previous|Next) domain$/ })).toHaveCount(0)
  await page.getByRole("link", { name: "Back to Domains" }).click()
  await expect(page).toHaveURL(/\/deploy\/7\/settings\/domains$/)
})
