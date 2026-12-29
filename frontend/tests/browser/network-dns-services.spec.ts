import { choosePageView } from "./page-views"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { heldResponse, recordProgress } from "./progress-recording"
import {
  dnsChange,
  dnsPolicyChange,
  dnsProvision,
  dnsRecords,
  mockDNSServicePage,
  type DNSServicePageControl,
} from "./network-dns-services-fixture"

// An engine's inventory and its retained reviews are a page of their own
// (`/network/dns/services/<id>`); the connection's form and an owned setup's
// review are still sheets. `shown` is whichever of the two a test is reading.
const shown = (page: Page) => page.locator("[data-slot=dns-engine], [data-slot=sheet-content]")
/** One of the engine page's views, by the word on its tab. */
const view = (page: Page, name: string) => choosePageView(page, new RegExp(`^${name}`))
const posts = (control: DNSServicePageControl) =>
  control.mutations.filter((mutation) => mutation.path.endsWith("/apply"))
const section = (page: Page, name: string) =>
  shown(page)
    .locator("section")
    .filter({ has: page.getByRole("heading", { name, exact: true, includeHidden: true }) })
const detail = (root: Locator, label: string) =>
  root
    .locator("dt")
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator("xpath=following-sibling::dd[1]")
const createReview = (page: Page) =>
  shown(page).getByRole("button", { name: "Create retained review", exact: true })
const applyReview = (page: Page) =>
  shown(page).getByRole("button", {
    name: "Apply reviewed native change",
    exact: true,
    includeHidden: true,
  })

async function select(page: Page, label: string, option: string) {
  await shown(page).getByLabel(label, { exact: true }).click()
  await page.getByRole("option", { name: option, exact: true }).click()
}

async function selectZone(page: Page) {
  await shown(page).getByLabel("Authoritative zone", { exact: true }).click()
  await page.getByRole("option", { name: /^authority\.example\.test · / }).click()
  await expect(
    shown(page).getByRole("button", { name: "Read zone records", exact: true }),
  ).toBeEnabled()
  await expect(
    shown(page).getByText("_policy._tcp.authority.example.test", { exact: false }).first(),
  ).toBeVisible()
}

async function recordDraft(
  page: Page,
  verb: string,
  name: string,
  value: string,
  type: "A" | "AAAA" = "A",
) {
  await openInventory(page)
  await shown(page).getByRole("button", { name: verb, exact: true }).click()
  await shown(page).getByLabel("DNS record name", { exact: true }).fill(name)
  await select(page, "Record type", type)
  await shown(page).getByLabel("Record value", { exact: true }).fill(value)
}

async function selectedClient(page: Page, address = "192.0.2.10") {
  await openInventory(page)
  await shown(page).getByRole("button", { name: "Review client groups", exact: true }).click()
  await shown(page).getByLabel("Existing Pi-hole client", { exact: true }).click()
  await page.getByRole("option").filter({ hasText: address }).click()
}

/** The engine's page, opened from the Services list, on the view a test works in. */
async function openInventory(page: Page, on = "Changes") {
  await page.getByRole("link", { name: "Inspect Fixture DNS", exact: true }).click()
  await expect(page).toHaveURL(/\/network\/dns\/services\/dns-fixture$/)
  await expect(shown(page).getByRole("heading", { name: "Listeners", exact: true })).toBeVisible()
  if (on !== "Overview") await view(page, on)
}

async function openChange(page: Page) {
  await openInventory(page)
  await shown(page)
    .getByRole("button", { name: /, read DNS change change-fixture$/ })
    .click()
  await expect(
    shown(page).getByRole("button", { name: "Apply reviewed native change", exact: true }),
  ).toBeVisible()
}

async function confirmation(page: Page) {
  await shown(page)
    .getByRole("button", { name: "Apply reviewed native change", exact: true })
    .click()
  return page.getByRole("dialog", { name: "Apply reviewed DNS change", exact: true })
}

test("private native services are absent for a reader and make no native GET", async ({ page }) => {
  const control = await mockDNSServicePage(page, { reader: true })
  await expect(page.getByRole("region", { name: "About the resolver" })).toContainText(
    "systemd-resolved",
  )
  await expect(page.getByRole("button", { name: "Connect engine", exact: true })).toHaveCount(0)
  expect(control.reads).toEqual([])
})

test("connection defaults read-only and sends only the selected native credential", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page, { empty: true })
  await page.getByRole("button", { name: "Connect engine", exact: true }).click()
  await expect(
    shown(page).getByRole("switch", { name: "Allow reviewed native changes", exact: true }),
  ).not.toBeChecked()
  await shown(page).getByRole("button", { name: "Select Technitium", exact: true }).click()
  await shown(page).getByLabel("Connection name", { exact: true }).fill("Private token DNS")
  await shown(page).getByLabel("Management origin", { exact: true }).fill("http://127.0.0.1:5380")
  await shown(page)
    .getByLabel("Native API token", { exact: true })
    .fill("fixture-request-only-token")
  await shown(page)
    .getByRole("button", { name: "Connect and read native service", exact: true })
    .click()
  // A connected engine is a page: the form's sheet is gone and its inventory is the page.
  await expect(page).toHaveURL(/\/network\/dns\/services\/dns-fixture$/)
  await expect(page.locator("[data-slot=sheet-content]")).toHaveCount(0)
  await expect(shown(page).getByRole("heading", { name: "Listeners", exact: true })).toBeVisible()
  expect(control.mutations[0].body).toMatchObject({
    engine: "technitium",
    management: false,
    credential: { token: "fixture-request-only-token" },
  })
  expect(control.mutations[0].body).not.toHaveProperty("credential.password")
  await expect(page.getByText("fixture-request-only-token", { exact: true })).toHaveCount(0)
})

test("a narrow credential sheet keeps its actions and focuses the invalid origin without navigating", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 })
  const control = await mockDNSServicePage(page, { empty: true })
  await page.getByRole("button", { name: "Connect engine", exact: true }).click()
  const sheet = page.getByRole("dialog", { name: "Connect native DNS engine" })
  const submit = sheet.getByRole("button", { name: "Connect and read native service" })
  await expect(submit).toBeInViewport({ ratio: 1 })
  await expect(sheet.getByRole("button", { name: "Cancel", exact: true })).toBeInViewport({
    ratio: 1,
  })
  await sheet.getByLabel("Connection name", { exact: true }).fill("Endpoint check")
  const origin = sheet.getByLabel("Management origin", { exact: true })
  await origin.fill("wrong-host")
  await submit.click()
  await sheet.getByRole("link", { name: /literal IP and explicit port/ }).click()
  await expect(origin).toBeFocused()
  await expect(origin).toBeInViewport({ ratio: 1 })
  await expect(origin).toHaveAttribute("aria-invalid", "true")
  await expect(sheet.getByText(/literal IP and explicit port/).first()).toBeInViewport()
  expect(new URL(page.url()).hash).toBe("")
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click()
  const question = page
    .getByRole("alertdialog")
    .or(page.getByRole("dialog", { name: "Discard changes?" }))
  await question.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(origin).toHaveValue("wrong-host")
  await expect(sheet.getByRole("button", { name: "Cancel", exact: true })).toBeFocused()
  expect(control.mutations).toEqual([])
})

test("replacement fixes native owner/origin, re-enters sealed trust and retains details after failure", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page)
  await openInventory(page, "Overview")
  await page.getByRole("button", { name: "Engine actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Update connection", exact: true }).click()
  await expect(shown(page).getByLabel("Management origin", { exact: true })).toBeDisabled()
  await expect(shown(page).getByLabel("Native username", { exact: true })).toHaveValue("")
  await expect(shown(page).getByLabel("Native password", { exact: true })).toHaveValue("")
  await expect(shown(page).getByLabel("Custom CA certificate", { exact: true })).toHaveValue("")
  await shown(page).getByLabel("Connection name", { exact: true }).fill("Retained connection draft")
  await shown(page).getByLabel("Native username", { exact: true }).fill("fixture-user")
  await shown(page)
    .getByLabel("Native password", { exact: true })
    .fill("fixture-replacement-password")
  await shown(page)
    .getByRole("button", { name: "Replace and read native service", exact: true })
    .click()
  await expect(
    shown(page)
      .getByText(/Re-enter the custom CA certificate, up to 32 KiB/)
      .first(),
  ).toBeVisible()
  expect(control.mutations).toEqual([])
  await shown(page).getByRole("switch", { name: "Use a custom CA", exact: true }).uncheck()
  control.connectFailure = true
  await shown(page)
    .getByRole("button", { name: "Replace and read native service", exact: true })
    .click()
  await expect(shown(page).getByText(/Fixture credential read failed/)).toBeVisible()
  await expect(shown(page).getByLabel("Connection name", { exact: true })).toHaveValue(
    "Retained connection draft",
  )
  await expect(shown(page).getByLabel("Native username", { exact: true })).toHaveValue(
    "fixture-user",
  )
  await expect(shown(page).getByLabel("Native password", { exact: true })).toHaveValue("")
  expect(control.mutations[0]).toMatchObject({
    method: "PUT",
    path: "/network/dns/services/dns-fixture",
    body: {
      engine: "adguard",
      endpoint: "https://192.0.2.10:8443",
      credential: { username: "fixture-user", password: "fixture-replacement-password" },
    },
  })
})

test("inventory preserves separate native evidence, views, clients, zones, overrides and bounded queries", async ({
  page,
}) => {
  await mockDNSServicePage(page)
  await openInventory(page, "Overview")
  // Each view holds its own sections, and the address names the view on screen.
  for (const [on, headings, texts] of [
    ["Overview", ["Owner and transport", "Listeners", "Upstreams"], []],
    [
      "Clients",
      ["Client access policy", "Native views", "Named networks", "Native filtering groups"],
      ["Office view", "inside.example.test", "outside.example.test", "Office client"],
    ],
    [
      "Records",
      ["Authoritative zones", "Local overrides"],
      ["authority.example.test", "printer.home.test"],
    ],
    ["Queries", ["Native query history"], ["query.example.test"]],
  ] as const) {
    await view(page, on)
    if (on !== "Overview") await expect(page).toHaveURL(new RegExp(`tab=${on.toLowerCase()}$`))
    for (const name of headings)
      await expect(shown(page).getByRole("heading", { name, exact: true })).toBeVisible()
    for (const text of texts)
      await expect(shown(page).getByText(text, { exact: false }).first()).toBeVisible()
  }
  await view(page, "Overview")
  await expect(page).toHaveURL(/\/network\/dns\/services\/dns-fixture$/)
  // The Overview says each fact as a line, and what a reading rests on is behind its tip.
  const runtime = shown(page).getByRole("definition").filter({ hasText: "unknown" }).first()
  await expect(runtime).toBeVisible()
  await expect(
    shown(page).getByRole("button", { name: "What the runtime reading rests on" }),
  ).toBeVisible()
  await expect(shown(page).getByText(/\[::1\]:53/)).toBeVisible()
  await view(page, "Clients")
  await expect(
    shown(page).getByText("App client evidence · unsupported", { exact: true }),
  ).toBeVisible()
  await expect(shown(page).getByText(/Native access · partial/)).toBeVisible()
})

test("read-only connections cannot stage native changes", async ({ page }) => {
  const control = await mockDNSServicePage(page, { management: false })
  await openInventory(page)
  await expect(
    shown(page).getByRole("button", { name: "Create retained review", exact: true }),
  ).toBeDisabled()
  await expect(shown(page).getByText(/This connection is read-only/)).toBeVisible()
  expect(control.mutations).toEqual([])
})

test("upstream draft becomes a retained review before any native apply", async ({ page }) => {
  const control = await mockDNSServicePage(page)
  await openInventory(page)
  await shown(page).getByRole("button", { name: "Review upstreams", exact: true }).click()
  await shown(page)
    .getByLabel("Classic DNS upstream endpoints", { exact: true })
    .fill("192.0.2.54:53\n[2001:db8::54]:53")
  await shown(page).getByRole("button", { name: "Create retained review", exact: true }).click()
  await expect(
    shown(page).getByRole("heading", { name: "Reviewed native change", exact: true }),
  ).toBeInViewport()
  await expect(
    shown(page).getByRole("button", { name: "Apply reviewed native change", exact: true }),
  ).toBeEnabled()
  expect(control.mutations).toHaveLength(1)
  expect(control.mutations[0].body).toEqual({
    action: "upstreams",
    upstreams: ["192.0.2.54:53", "[2001:db8::54]:53"],
  })
  expect(posts(control)).toEqual([])
  expect(control.reads).toContain("/network/dns/services/changes/change-fixture/current")
})

test("an expired retained review stays readable and cannot apply", async ({ page }) => {
  const control = await mockDNSServicePage(page)
  const change = dnsChange()
  change.expiresAt = new Date(Date.now() - 1000).toISOString()
  control.changes = [change]
  await openChange(page)
  await expect(
    shown(page).getByRole("button", { name: "Apply reviewed native change", exact: true }),
  ).toBeDisabled()
  await expect(shown(page).getByText(/This review expired/)).toBeVisible()
  expect(posts(control)).toEqual([])
})

test("a failed native read retains inventory and blocks staging", async ({ page }) => {
  const control = await mockDNSServicePage(page)
  await openInventory(page)
  control.inspectFailure = true
  await shown(page).getByRole("button", { name: "Refresh native reading", exact: true }).click()
  await expect(shown(page).getByText("Last native reading retained", { exact: true })).toBeVisible()
  await expect(
    shown(page).getByRole("button", { name: "Create retained review", exact: true }),
  ).toBeDisabled()
  await view(page, "Records")
  await expect(
    shown(page).getByRole("heading", { name: "Authoritative zones", exact: true }),
  ).toBeVisible()
  expect(posts(control)).toEqual([])
})

test("an open confirmation refuses a changed same-ID reviewed intent", async ({ page }) => {
  await page.clock.install()
  const control = await mockDNSServicePage(page)
  control.changes = [dnsChange()]
  await openChange(page)
  const dialog = await confirmation(page)
  control.changes[0] = {
    ...control.changes[0],
    request: { action: "protection", protection: true },
  }
  await page.clock.fastForward(5500)
  await expect(shown(page).getByText("Enable native protection", { exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(
    shown(page).getByText(/This review changed or already has an attempted apply/),
  ).toBeVisible()
  expect(posts(control)).toEqual([])
})

test("an open confirmation refuses a failed native owner refresh", async ({ page }) => {
  await page.clock.install()
  const control = await mockDNSServicePage(page)
  control.changes = [dnsChange()]
  await openChange(page)
  const dialog = await confirmation(page)
  control.currentFailure = true
  await page.clock.fastForward(5500)
  await expect(
    shown(page)
      .getByText(/Fixture owner reading failed/)
      .first(),
  ).toBeVisible()
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(
    shown(page)
      .getByText(/Refresh the retained review and its native owner/)
      .last(),
  ).toBeVisible()
  expect(posts(control)).toEqual([])
})

test("HTTP 200 needs-review is retained without verified success", async ({ page }) => {
  const control = await mockDNSServicePage(page)
  control.changes = [dnsChange()]
  control.apply = "needs_review"
  await openChange(page)
  const dialog = await confirmation(page)
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(
    shown(page)
      .getByText(/Fixture native outcome needs review/)
      .first(),
  ).toBeVisible()
  await expect(page.getByText("Native readback verified", { exact: true })).toHaveCount(0)
  await expect(
    shown(page).getByRole("button", { name: "Apply reviewed native change", exact: true }),
  ).toHaveCount(0)
  expect(posts(control)).toHaveLength(1)
})

test("a lost apply reply remains single-use after page reload", async ({ page }) => {
  const control = await mockDNSServicePage(page)
  control.changes = [dnsChange()]
  control.apply = "lost"
  await openChange(page)
  const dialog = await confirmation(page)
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(shown(page).getByText(/this review will not be applied again/)).toBeVisible()
  // The review has an address now: a reload opens on it again.
  await expect(page).toHaveURL(/\?tab=changes&change=change-fixture$/)
  await page.reload()
  await expect(
    shown(page)
      .getByText(/Fixture native outcome needs review/)
      .first(),
  ).toBeVisible()
  await expect(
    shown(page).getByRole("button", { name: "Apply reviewed native change", exact: true }),
  ).toHaveCount(0)
  expect(posts(control)).toHaveLength(1)
})

test("owned resource preview and removal name the exact bridge/container and both volumes", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page)
  const setup = dnsProvision()
  setup.state = "verified"
  setup.resources.phase = "verified"
  setup.resources.containerId = "fixture-container-id"
  setup.resources.networkId = "fixture-network-id"
  control.provisions = [setup]
  await page.getByRole("button", { name: "Refresh", exact: true }).last().click()
  await page
    .getByRole("button", { name: "Review owned DNS setup Owned fixture DNS", exact: true })
    .click()
  await expect(
    shown(page).getByText("jd-dns-fixture-config · jd-dns-fixture-data", { exact: true }),
  ).toBeVisible()
  await shown(page)
    .getByRole("button", { name: "Remove owned service and data", exact: true })
    .click()
  const dialog = page.getByRole("dialog", {
    name: "Remove owned DNS service and data",
    exact: true,
  })
  for (const name of [
    "jd-dns-fixture",
    "jd-dns-fixture-net",
    "jd-dns-fixture-config",
    "jd-dns-fixture-data",
  ])
    await expect(dialog.getByText(name, { exact: false }).first()).toBeVisible()
  await dialog.getByRole("button", { name: "Remove service and data", exact: true }).click()
  await expect(shown(page).getByText("removed", { exact: true }).first()).toBeVisible()
  expect(control.mutations.filter((mutation) => mutation.method === "DELETE")).toMatchObject([
    { path: "/network/dns/services/provisions/setup-fixture" },
  ])
})

test("a local A override has an exact retained intent and human native readback", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page)
  await recordDraft(page, "Review add local override", "local.example.test", "198.51.100.9")
  await expect(shown(page).getByLabel("Authoritative zone", { exact: true })).toHaveCount(0)
  await expect(shown(page).getByLabel("TTL (seconds)", { exact: true })).toHaveCount(0)
  await createReview(page).click()
  const reviewed = section(page, "Reviewed native change")
  await expect(detail(reviewed, "Record name")).toHaveText("local.example.test")
  await expect(detail(reviewed, "Record type")).toHaveText("A")
  await expect(detail(reviewed, "Record value")).toHaveText("198.51.100.9")
  expect(control.mutations).toMatchObject([
    {
      body: {
        action: "override_add",
        record: { name: "local.example.test", type: "A", value: "198.51.100.9" },
      },
    },
  ])
  expect(control.mutations[0].body).not.toHaveProperty("zone")
  expect(control.mutations[0].body).not.toHaveProperty("record.ttl")
  expect(posts(control)).toEqual([])
  await expect(applyReview(page)).toBeEnabled()
  const dialog = await confirmation(page)
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(section(page, "Native readback")).toContainText("local.example.test")
  await expect(section(page, "Native readback")).toContainText("198.51.100.9")
  await expect(section(page, "Before the change")).not.toContainText("local.example.test")
  expect(posts(control)).toHaveLength(1)
  expect(control.unexpectedReads).toEqual([])
})

test("a Pi-hole AAAA override removal retains its exact address without authoritative TTL", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page, { engine: "pihole" })
  control.view.snapshot!.localOverrides = [
    { name: "retired.example.test", type: "AAAA", value: "2001:db8::9" },
  ]
  await recordDraft(
    page,
    "Review remove local override",
    "retired.example.test",
    "2001:db8::9",
    "AAAA",
  )
  await createReview(page).click()
  await expect(applyReview(page)).toBeEnabled()
  expect(control.mutations[0].body).toEqual({
    action: "override_remove",
    record: { name: "retired.example.test", type: "AAAA", value: "2001:db8::9" },
  })
  await expect(section(page, "Before the change")).toContainText("retired.example.test")
  const dialog = await confirmation(page)
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(section(page, "Native readback")).toBeVisible()
  await expect(section(page, "Native readback")).not.toContainText("retired.example.test")
  expect(posts(control)).toHaveLength(1)
})

test("an authoritative AAAA add reads its explicit zone and retains exact TTL and native metadata", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page, { engine: "technitium" })
  await recordDraft(
    page,
    "Review add zone record",
    "new.authority.example.test",
    "2001:db8::9",
    "AAAA",
  )
  await selectZone(page)
  await shown(page).getByLabel("TTL (seconds)", { exact: true }).fill("86400")
  await expect(
    shown(page)
      .getByText(/Unreported/i)
      .first(),
  ).toBeVisible()
  await expect(
    shown(page).getByRole("button", {
      name: /^Use record _policy\._tcp\.authority\.example\.test TXT(?:\s|$)/,
    }),
  ).toHaveCount(0)
  await createReview(page).click()
  await expect(applyReview(page)).toBeEnabled()
  expect(control.mutations[0].body).toEqual({
    action: "record_add",
    zone: "authority.example.test",
    record: { name: "new.authority.example.test", type: "AAAA", value: "2001:db8::9", ttl: 86400 },
  })
  const reviewed = section(page, "Reviewed native change")
  await expect(detail(reviewed, "Authoritative zone")).toHaveText("authority.example.test")
  await expect(detail(reviewed, "Record TTL")).toContainText("86400")
  await expect(section(page, "Before the change")).toContainText(
    "_policy._tcp.authority.example.test",
  )
  const dialog = await confirmation(page)
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(section(page, "Native readback")).toContainText("new.authority.example.test")
  await expect(section(page, "Native readback")).toContainText("2001:db8::9")
  await expect(section(page, "Native readback")).toContainText("86400")
  await expect(section(page, "Native readback")).toContainText(
    "_policy._tcp.authority.example.test",
  )
  expect(control.reads).toContain(
    "/network/dns/services/dns-fixture/zones/authority.example.test/records",
  )
  expect(control.reads).toContain("/network/dns/services/changes/change-fixture/current")
  expect(posts(control)).toHaveLength(1)
  expect(control.unexpectedReads).toEqual([])
})

test("using an editable native row preserves exact owner, family, value and TTL for removal", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page, { engine: "technitium" })
  await openInventory(page)
  await shown(page).getByRole("button", { name: "Review remove zone record", exact: true }).click()
  await selectZone(page)
  await shown(page)
    .getByRole("button", {
      name: "Use record existing.authority.example.test A 192.0.2.91",
      exact: true,
    })
    .click()
  await expect(shown(page).getByLabel("DNS record name", { exact: true })).toHaveValue(
    "existing.authority.example.test",
  )
  await expect(shown(page).getByLabel("Record value", { exact: true })).toHaveValue("192.0.2.91")
  await expect(shown(page).getByLabel("TTL (seconds)", { exact: true })).toHaveValue("300")
  await createReview(page).click()
  expect(control.mutations[0].body).toEqual({
    action: "record_remove",
    zone: "authority.example.test",
    record: { name: "existing.authority.example.test", type: "A", value: "192.0.2.91", ttl: 300 },
  })
  await expect(applyReview(page)).toBeEnabled()
  const dialog = await confirmation(page)
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(section(page, "Before the change")).toContainText("existing.authority.example.test")
  await expect(section(page, "Native readback")).not.toContainText(
    "existing.authority.example.test",
  )
  await expect(section(page, "Native readback")).toContainText("v6.authority.example.test")
  expect(posts(control)).toHaveLength(1)
})

for (const empty of [false, true]) {
  test(`Pi-hole existing-client groups retain ${empty ? "an explicit empty list" : "exact native IDs"} and unchanged comment`, async ({
    page,
  }) => {
    const control = await mockDNSServicePage(page, { engine: "pihole" })
    await selectedClient(page)
    const defaultGroup = shown(page).getByRole("checkbox", {
      name: /^Default filtering group · ID 0(?:\s|$)/,
    })
    const officeGroup = shown(page).getByRole("checkbox", {
      name: /^No filtering group · ID 7(?:\s|$)/,
    })
    await expect(officeGroup).toBeChecked()
    await officeGroup.uncheck()
    if (!empty) {
      await defaultGroup.check()
      await officeGroup.check()
    }
    await createReview(page).click()
    expect(control.mutations[0].body).toEqual({
      action: "client_groups",
      client: { address: "192.0.2.10", groups: empty ? [] : [0, 7] },
    })
    const reviewed = section(page, "Reviewed native change")
    await expect(detail(reviewed, "Client address")).toHaveText("192.0.2.10")
    await expect(detail(reviewed, "New group IDs")).toHaveText(
      empty ? /None|empty|No groups/i : /0.*7/,
    )
    const before = section(page, "Before the change")
    await expect(detail(before, "Selected client address")).toHaveText("192.0.2.10")
    await expect(detail(before, "Selected client group IDs")).toHaveText("7")
    await expect(detail(before, "Client comment")).toHaveText(
      "Keep this existing native client comment",
    )
    await expect(applyReview(page)).toBeEnabled()
    const dialog = await confirmation(page)
    await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
    const after = section(page, "Native readback")
    await expect(detail(after, "Selected client group IDs")).toHaveText(
      empty ? /None|empty|No groups/i : /0.*7/,
    )
    await expect(detail(after, "Client comment")).toHaveText(
      "Keep this existing native client comment",
    )
    expect(posts(control)).toHaveLength(1)
  })
}

test("refreshing native clients preserves edited group choices and an empty-group client remains selectable", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page, { engine: "pihole" })
  await selectedClient(page)
  const group = shown(page).getByRole("checkbox", {
    name: /^No filtering group · ID 7(?:\s|$)/,
  })
  await group.uncheck()
  await shown(page).getByRole("button", { name: "Refresh native reading", exact: true }).click()
  await expect(group).not.toBeChecked()
  await shown(page).getByLabel("Existing Pi-hole client", { exact: true }).click()
  await page.getByRole("option").filter({ hasText: "198.51.100.0/24" }).click()
  await expect(group).not.toBeChecked()
  await createReview(page).click()
  expect(control.mutations[0].body).toEqual({
    action: "client_groups",
    client: { address: "198.51.100.0/24", groups: [] },
  })
  expect(posts(control)).toEqual([])
})

for (const comment of [null, ""] as const) {
  const width = comment === null ? 390 : 1280
  test(`native ${comment === null ? "null" : "empty"} client comment stays explicit before and after group assignment`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 960 })
    const control = await mockDNSServicePage(page, { engine: "pihole" })
    control.clientComment = comment
    await selectedClient(page)
    await shown(page)
      .getByRole("checkbox", { name: /^No filtering group · ID 7(?:\s|$)/ })
      .uncheck()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    expect(await shown(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({
      path: info.outputPath(`dns-client-groups-${width}.png`),
      fullPage: true,
    })
    await createReview(page).click()
    const label = comment === null ? "None (native null)" : "Empty native comment"
    await expect(detail(section(page, "Before the change"), "Client comment")).toHaveText(label)
    expect(await shown(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({
      path: info.outputPath(`dns-client-review-${width}.png`),
      fullPage: true,
    })
    expect(control.changes[0].before!.selectedClient!.comment).toBe(comment)
    const originalFingerprint = control.changes[0].before!.selectedClient!.commentFingerprint
    await expect(applyReview(page)).toBeEnabled()
    const dialog = await confirmation(page)
    await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
    await expect(detail(section(page, "Native readback"), "Client comment")).toHaveText(label)
    expect(await shown(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({
      path: info.outputPath(`dns-client-readback-${width}.png`),
      fullPage: true,
    })
    expect(control.changes[0].after!.selectedClient!.comment).toBe(comment)
    expect(control.changes[0].after!.selectedClient!.commentFingerprint).toBe(originalFingerprint)
    expect(control.mutations[0].body).toEqual({
      action: "client_groups",
      client: { address: "192.0.2.10", groups: [] },
    })
    expect(posts(control)).toHaveLength(1)
  })
}

test("record draft validation keeps invalid TTL, family and owner fields without staging", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page, { engine: "technitium" })
  await recordDraft(
    page,
    "Review add zone record",
    "new.authority.example.test",
    "2001:db8::9",
    "AAAA",
  )
  await selectZone(page)
  const ttl = shown(page).getByLabel("TTL (seconds)", { exact: true })
  await ttl.fill("0")
  await createReview(page).click()
  await expect(
    shown(page).getByRole("link", {
      name: /^TTL \(seconds\): Enter the exact TTL from 1 to 86400/i,
    }),
  ).toBeVisible()
  await expect(ttl).toHaveValue("0")
  expect(control.mutations).toEqual([])
  await ttl.fill("600")
  await shown(page).getByLabel("DNS record name", { exact: true }).fill("outside.example.test")
  await createReview(page).click()
  await expect(
    shown(page).getByRole("link", {
      name: /^Authoritative zone: Select an explicit containing Technitium primary zone/i,
    }),
  ).toBeVisible()
  await expect(shown(page).getByLabel("DNS record name", { exact: true })).toHaveValue(
    "outside.example.test",
  )
  expect(control.mutations).toEqual([])
  await shown(page)
    .getByLabel("DNS record name", { exact: true })
    .fill("new.authority.example.test")
  await shown(page).getByLabel("Record value", { exact: true }).fill("198.51.100.9")
  await createReview(page).click()
  await expect(
    shown(page).getByRole("link", {
      name: /^Record value: Use a canonical unicast IP of the selected record family/i,
    }),
  ).toBeVisible()
  await expect(shown(page).getByLabel("Record value", { exact: true })).toHaveValue("198.51.100.9")
  await expect(ttl).toHaveValue("600")
  expect(control.mutations).toEqual([])
})

test("a refused native record preview keeps its complete draft and sends no apply", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page)
  control.stageFailure = true
  await recordDraft(
    page,
    "Review add local override",
    "retained.example.test",
    "2001:db8::9",
    "AAAA",
  )
  await createReview(page).click()
  await expect(shown(page).getByText(/Fixture selected native policy review refused/)).toBeVisible()
  await expect(shown(page).getByLabel("DNS record name", { exact: true })).toHaveValue(
    "retained.example.test",
  )
  await expect(shown(page).getByLabel("Record type", { exact: true })).toContainText("AAAA")
  await expect(shown(page).getByLabel("Record value", { exact: true })).toHaveValue("2001:db8::9")
  expect(control.mutations).toHaveLength(1)
  expect(posts(control)).toEqual([])
})

test("record errors focus the summary and its link names and focuses the described field", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page)
  await recordDraft(page, "Review add local override", "retained.example.test", "not-an-ip")
  await createReview(page).click()
  const link = shown(page).getByRole("link", { name: /^Record value: Use a canonical unicast IP/ })
  const summary = shown(page)
    .locator('[role="alert"][tabindex="-1"]')
    .filter({ has: page.getByRole("link", { name: /^Record value: Use a canonical unicast IP/ }) })
  await expect(summary).toBeFocused()
  const value = shown(page).getByLabel("Record value", { exact: true })
  await expect(value).toHaveAttribute("aria-invalid", "true")
  await expect(value).toHaveAccessibleDescription(
    /canonical unicast IP of the selected record family/,
  )
  await link.click()
  await expect(value).toBeFocused()
  await expect(value).toHaveValue("not-an-ip")
  await expect(shown(page).getByLabel("DNS record name", { exact: true })).toHaveValue(
    "retained.example.test",
  )
  expect(control.mutations).toEqual([])
})

for (const removed of ["client", "group"] as const) {
  test(`a selected ${removed} removed by a fresh native reading cannot stage its retained group draft`, async ({
    page,
  }) => {
    const control = await mockDNSServicePage(page, { engine: "pihole" })
    await selectedClient(page)
    if (removed === "client")
      control.view.snapshot!.clients = control.view.snapshot!.clients.filter(
        (client) => !client.addresses.includes("192.0.2.10"),
      )
    else
      control.view.snapshot!.filterGroups = control.view.snapshot!.filterGroups.filter(
        (group) => group.id !== 7,
      )
    await shown(page).getByRole("button", { name: "Refresh native reading", exact: true }).click()
    if (removed === "client") {
      // The clients are a view of their own; the draft waits in Changes meanwhile.
      await view(page, "Clients")
      await expect(
        shown(page).getByLabel("Native client settings", { exact: true }),
      ).not.toContainText("Office client")
      await view(page, "Changes")
    } else
      await expect(
        shown(page).getByRole("checkbox", { name: /^No filtering group · ID 7(?:\s|$)/ }),
      ).toHaveCount(0)
    await createReview(page).click()
    const field =
      removed === "client"
        ? shown(page).getByLabel("Existing Pi-hole client", { exact: true })
        : shown(page).getByRole("group", { name: "Native groups", exact: true })
    const message =
      removed === "client"
        ? /Select a client still present in the current native reading/
        : /Choose groups still present in the current native reading/
    const link = shown(page).getByRole("link", { name: message })
    const summary = shown(page)
      .locator('[role="alert"][tabindex="-1"]')
      .filter({ has: page.getByRole("link", { name: message }) })
    await expect(summary).toBeFocused()
    await expect(field).toHaveAccessibleDescription(message)
    await link.click()
    await expect(field).toBeFocused()
    await expect(shown(page).getByText(/Selected group IDs: 7\./)).toBeVisible()
    expect(control.mutations).toEqual([])
  })
}

for (const [name, patch] of [
  ["internal", { internal: true }],
  ["signed", { dnssec: "SignedWithNSEC3" }],
  ["secondary", { type: "Secondary" }],
  ["unreported on an unverified version", { nativeVersion: "15.7", internal: null }],
] as const) {
  test(`a ${name} zone remains visible without editable record rows or review`, async ({
    page,
  }) => {
    const control = await mockDNSServicePage(page, { engine: "technitium" })
    control.records = dnsRecords(patch)
    control.view.snapshot!.version = control.records.nativeVersion
    control.view.snapshot!.zones[0] = {
      name: control.records.zone,
      type: control.records.type,
      disabled: control.records.disabled,
      dnssec: control.records.dnssec,
    }
    await recordDraft(page, "Review add zone record", "new.authority.example.test", "192.0.2.9")
    await selectZone(page)
    await expect(shown(page).getByRole("button", { name: /^Use record / })).toHaveCount(0)
    await expect(createReview(page)).toBeDisabled()
    expect(control.mutations).toEqual([])
    expect(control.reads).toContain(
      "/network/dns/services/dns-fixture/zones/authority.example.test/records",
    )
  })
}

test("AdGuard override enabled, disabled and unreported state remain distinct", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page)
  control.view.snapshot!.localOverrides = [
    { name: "enabled.example.test", type: "A", value: "192.0.2.91", enabled: true },
    { name: "disabled.example.test", type: "A", value: "192.0.2.92", enabled: false },
    { name: "unreported.example.test", type: "A", value: "192.0.2.93" },
  ]
  await openInventory(page, "Records")
  const overrides = shown(page).getByLabel("Local overrides", { exact: true })
  for (const [name, state] of [
    ["enabled.example.test", /Enabled/],
    ["disabled.example.test", /Disabled/],
    ["unreported.example.test", /unreported|unspecified/i],
  ] as const) {
    const row = overrides.locator("li").filter({ hasText: name })
    await expect(row).toContainText(state)
  }
  expect(control.mutations).toEqual([])
})

test("native refusal of a disabled AdGuard override preserves the removal draft", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page)
  control.view.snapshot!.localOverrides = [
    { name: "disabled.example.test", type: "A", value: "192.0.2.92", enabled: false },
  ]
  await recordDraft(page, "Review remove local override", "disabled.example.test", "192.0.2.92")
  await createReview(page).click()
  await expect(
    shown(page).getByText(/Fixture disabled native override cannot be removed/),
  ).toBeVisible()
  await expect(shown(page).getByLabel("DNS record name", { exact: true })).toHaveValue(
    "disabled.example.test",
  )
  await expect(shown(page).getByLabel("Record value", { exact: true })).toHaveValue("192.0.2.92")
  expect(control.mutations[0].body).toEqual({
    action: "override_remove",
    record: { name: "disabled.example.test", type: "A", value: "192.0.2.92" },
  })
  expect(control.changes).toEqual([])
  expect(posts(control)).toEqual([])
})

test("a failed zone-record refresh keeps the exact record draft and blocks staging", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page, { engine: "technitium" })
  await recordDraft(page, "Review add zone record", "new.authority.example.test", "192.0.2.9")
  await selectZone(page)
  await shown(page).getByLabel("TTL (seconds)", { exact: true }).fill("600")
  control.recordsFailure = true
  await shown(page).getByRole("button", { name: "Read zone records", exact: true }).click()
  await expect(shown(page).getByText(/Fixture authoritative record read failed/)).toBeVisible()
  await expect(shown(page).getByLabel("DNS record name", { exact: true })).toHaveValue(
    "new.authority.example.test",
  )
  await expect(shown(page).getByLabel("Record value", { exact: true })).toHaveValue("192.0.2.9")
  await expect(shown(page).getByLabel("TTL (seconds)", { exact: true })).toHaveValue("600")
  await expect(createReview(page)).toBeDisabled()
  expect(control.mutations).toEqual([])
})

for (const failure of [
  "drift",
  "unavailable",
  "missing-selection",
  "read-failure",
  "generation",
] as const) {
  test(`an open zone-record confirmation is held after selection-aware ${failure}`, async ({
    page,
  }) => {
    await page.clock.install()
    const control = await mockDNSServicePage(page, { engine: "technitium" })
    const change = dnsPolicyChange(
      {
        action: "record_remove",
        zone: "authority.example.test",
        record: {
          name: "existing.authority.example.test",
          type: "A",
          value: "192.0.2.91",
          ttl: 300,
        },
      },
      control.view.connection,
      control.view.snapshot,
      control.records,
    )
    control.changes = [change]
    await openChange(page)
    await expect(applyReview(page)).toBeEnabled()
    const dialog = await confirmation(page)
    if (failure === "drift") {
      control.records.records[0].comments = "Native comment changed after review"
      control.records.fingerprint = "f".repeat(64)
    } else if (failure === "unavailable") {
      control.currentView = {
        connection: control.view.connection,
        state: "unavailable",
        error: "Fixture selected native owner unavailable.",
      }
    } else if (failure === "missing-selection") control.currentMissingSelection = true
    else if (failure === "generation") control.view.connection.generation++
    else control.currentFailure = true
    await page.clock.fastForward(5500)
    await expect(applyReview(page)).toBeDisabled()
    await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
    await expect(
      shown(page)
        .getByText(/Refresh the retained review and its native owner/)
        .last(),
    ).toBeVisible()
    await expect(section(page, "Before the change")).toContainText(
      "existing.authority.example.test",
    )
    expect(posts(control)).toEqual([])
    expect(control.reads).toContain("/network/dns/services/changes/change-fixture/current")
  })
}

test("an open client-group confirmation refuses raw comment drift although group IDs match", async ({
  page,
}) => {
  await page.clock.install()
  const control = await mockDNSServicePage(page, { engine: "pihole" })
  const change = dnsPolicyChange(
    { action: "client_groups", client: { address: "192.0.2.10", groups: [] } },
    control.view.connection,
    control.view.snapshot,
  )
  control.changes = [change]
  await openChange(page)
  await expect(applyReview(page)).toBeEnabled()
  const dialog = await confirmation(page)
  const fresh = structuredClone(change.before!)
  fresh.selectedClient!.comment = "Native comment changed without group reassignment"
  fresh.selectedClient!.commentFingerprint = "b".repeat(64)
  fresh.selectionFingerprint = "c".repeat(64)
  fresh.policyFingerprint = "d".repeat(64)
  control.currentView = { connection: control.view.connection, state: "available", snapshot: fresh }
  await page.clock.fastForward(5500)
  await expect(applyReview(page)).toBeDisabled()
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(
    shown(page)
      .getByText(/Refresh the retained review and its native owner/)
      .last(),
  ).toBeVisible()
  expect(posts(control)).toEqual([])
})

test("an open confirmation refuses changed retained record metadata even with reused fingerprints", async ({
  page,
}) => {
  await page.clock.install()
  const control = await mockDNSServicePage(page, { engine: "technitium" })
  control.changes = [
    dnsPolicyChange(
      {
        action: "record_remove",
        zone: "authority.example.test",
        record: {
          name: "existing.authority.example.test",
          type: "A",
          value: "192.0.2.91",
          ttl: 300,
        },
      },
      control.view.connection,
      control.view.snapshot,
      control.records,
    ),
  ]
  await openChange(page)
  await expect(applyReview(page)).toBeEnabled()
  const dialog = await confirmation(page)
  control.changes[0].before!.records!.records[0].comments = "Retained record metadata changed"
  await page.clock.fastForward(5500)
  await expect(section(page, "Before the change")).toContainText("Retained record metadata changed")
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(
    shown(page).getByText(/This review changed or already has an attempted apply/),
  ).toBeVisible()
  expect(posts(control)).toEqual([])
})

test("an uncertain client-group apply stays single-use after reload with selected review readable", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page, { engine: "pihole" })
  control.changes = [
    dnsPolicyChange(
      { action: "client_groups", client: { address: "192.0.2.10", groups: [] } },
      control.view.connection,
      control.view.snapshot,
    ),
  ]
  control.apply = "lost"
  await openChange(page)
  await expect(applyReview(page)).toBeEnabled()
  const dialog = await confirmation(page)
  await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
  await expect(shown(page).getByText(/this review will not be applied again/)).toBeVisible()
  // The review has an address now: a reload opens on it again.
  await expect(page).toHaveURL(/\?tab=changes&change=change-fixture$/)
  await page.reload()
  await expect(section(page, "Before the change")).toContainText(
    "Keep this existing native client comment",
  )
  await expect(
    shown(page)
      .getByText(/Fixture native outcome needs review/)
      .first(),
  ).toBeVisible()
  await expect(applyReview(page)).toHaveCount(0)
  expect(posts(control)).toHaveLength(1)
})

for (const width of [390, 1280, 1720]) {
  test(`native records and reviewed readback stay flat and within ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 960 })
    const control = await mockDNSServicePage(page, { engine: "technitium" })
    await recordDraft(
      page,
      "Review add zone record",
      "new.authority.example.test",
      "2001:db8::9",
      "AAAA",
    )
    await selectZone(page)
    await shown(page).getByLabel("TTL (seconds)", { exact: true }).fill("600")
    await expect(page.locator("[data-slot=page]").last()).toHaveAttribute(
      "data-register",
      "reading",
    )
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    expect(await shown(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({
      path: info.outputPath(`dns-record-inventory-${width}.png`),
      fullPage: true,
    })
    await createReview(page).click()
    await expect(applyReview(page)).toBeEnabled()
    await expect(section(page, "Before the change")).toContainText(
      "_policy._tcp.authority.example.test",
    )
    expect(await shown(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({
      path: info.outputPath(`dns-record-review-${width}.png`),
      fullPage: true,
    })
    const dialog = await confirmation(page)
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await dialog.getByRole("button", { name: "Apply native change", exact: true }).click()
    await expect(section(page, "Native readback")).toContainText("new.authority.example.test")
    expect(await shown(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({
      path: info.outputPath(`dns-record-readback-${width}.png`),
      fullPage: true,
    })
    expect(posts(control)).toHaveLength(1)
  })
}

test("a detected server without a connection opens the connection form with its origin", async ({
  page,
}) => {
  await mockDNSServicePage(page, { handoff: "unconnected" })
  await page.getByRole("button", { name: "Connect AdGuard Home at http://127.0.0.1:3000" }).click()
  const panel = page.getByRole("dialog")
  await expect(panel.getByRole("heading", { name: "Connect native DNS engine" })).toBeVisible()
  await expect(panel.getByLabel("Management origin")).toHaveValue("http://127.0.0.1:3000")
  await expect(panel.getByLabel("Connection name")).toHaveValue("AdGuard Home (adguardhome)")
  await expect(panel.getByRole("button", { name: "Select AdGuard Home" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

test("a detected server's connection opens its inventory and reads its native DHCP", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page, { handoff: "connected" })
  await page
    .getByRole("button", { name: `Inspect AdGuard Home through ${control.view.connection.name}` })
    .click()
  // The connection is a page, not a sheet over this one.
  await expect(page).toHaveURL(/\/network\/dns\/services\/dns-fixture$/)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await view(page, "DHCP")
  await expect(page).toHaveURL(/tab=dhcp$/)
  const panel = shown(page)
  await panel.getByRole("button", { name: "Read native DHCP" }).click()
  const dhcp = panel.getByRole("region", { name: "Native DHCP server" })
  await expect(dhcp.getByText("DHCP server disabled")).toBeVisible()
  await expect(dhcp.getByRole("list", { name: "DHCP ranges" })).toContainText("192.168.1.100")
  await expect(dhcp.getByRole("list", { name: "DHCP leases" })).toContainText("aa:bb:cc:dd:ee:02")
  expect(control.reads).toContain(`/network/dns/services/${control.view.connection.id}/dhcp`)
  expect(control.unexpectedReads).toEqual([])
})

test("progress: reviewed DNS apply keeps its working feedback in the confirmation", async ({
  page,
}) => {
  const control = await mockDNSServicePage(page)
  control.changes = [dnsChange()]
  await page.setViewportSize({ width: 1280, height: 900 })
  await openChange(page)
  const held = await heldResponse(page, "/network/dns/services/changes/change-fixture/apply", {
    ...dnsChange(),
    state: "verified",
  })
  await shown(page)
    .getByRole("button", { name: "Apply reviewed native change", exact: true })
    .click()
  const dialog = page.getByRole("dialog", { name: "Apply reviewed DNS change", exact: true })
  await recordProgress(
    page,
    "network-dns-apply",
    () => dialog.getByRole("button", { name: "Apply native change", exact: true }).click(),
    dialog.locator("[data-slot=operation-progress]"),
    async () => {
      held.release()
      await expect(dialog).toHaveCount(0)
    },
  )
})

for (const action of ["create", "remove"]) {
  test(`progress: owned DNS ${action} keeps feedback beside its command`, async ({ page }) => {
    const control = await mockDNSServicePage(page)
    const setup = dnsProvision()
    if (action === "remove") {
      setup.state = "verified"
      setup.resources.phase = "verified"
      setup.resources.containerId = "fixture-container-id"
      setup.resources.networkId = "fixture-network-id"
    }
    control.provisions = [setup]
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.getByRole("button", { name: "Refresh", exact: true }).last().click()
    await page
      .getByRole("button", { name: "Review owned DNS setup Owned fixture DNS", exact: true })
      .click()
    const result = { ...setup, state: action === "remove" ? "removed" : "verified" }
    const held = await heldResponse(
      page,
      action === "remove"
        ? "/network/dns/services/provisions/setup-fixture"
        : "/network/dns/services/provisions/setup-fixture/apply",
      result,
    )
    await shown(page)
      .getByRole("button", {
        name: action === "remove" ? "Remove owned service and data" : "Create reviewed DNS service",
        exact: true,
      })
      .click()
    const dialog = page.getByRole("dialog", {
      name: action === "remove" ? "Remove owned DNS service and data" : "Create owned DNS service",
      exact: true,
    })
    await recordProgress(
      page,
      `network-dns-${action}`,
      () =>
        dialog
          .getByRole("button", {
            name: action === "remove" ? "Remove service and data" : "Create owned service",
            exact: true,
          })
          .click(),
      dialog.locator("[data-slot=operation-progress]"),
      async () => {
        held.release()
        await expect(dialog).toHaveCount(0)
      },
    )
  })
}

for (const width of [320, 1280]) {
  test.describe(`Owned DNS setup at ${width}px`, () => {
    test.use({ hasTouch: width === 320, viewport: { width, height: 800 } })

    test("a retained setup keeps the reviewed ports and drops the bootstrap password", async ({
      page,
    }) => {
      const control = await mockDNSServicePage(page)
      await page.goto("/network/dns")
      const opener = page.getByRole("button", { name: "DNS actions" })
      const item = page.getByRole("menuitem", { name: "Review an owned setup" })
      if (width === 1280) {
        await opener.press("Enter")
        await item.press("Enter")
      } else {
        await opener.tap()
        await item.tap()
      }
      await expect(page).toHaveURL(/tab=services$/)
      const form = page.getByRole("dialog", { name: "Review owned DNS setup" })
      const cancel = form.getByRole("button", { name: "Cancel", exact: true })
      const review = form.getByRole("button", { name: "Review owned DNS setup" })
      const adminPort = form.getByLabel("Loopback management port", { exact: true })
      const dnsPort = form.getByLabel("Loopback DNS port", { exact: true })
      const password = form.getByLabel("Bootstrap password", { exact: true })
      const mockPassword = "fixture-only-bootstrap"
      await form.getByRole("button", { name: "Choose Pi-hole" }).click()
      await form.getByLabel("Service name", { exact: true }).fill("Owned lab DNS")
      await adminPort.fill("18081")
      await dnsPort.fill("18081")
      await form.getByLabel("Initial DNS upstreams").fill("192.0.2.53:53\n[2001:db8::53]:53")
      await expect(password).toHaveAttribute("type", "password")
      await password.fill(mockPassword)
      await expect(form.getByText("DNS and management need different ports.")).toBeVisible()
      await expect(review).toBeDisabled()
      await dnsPort.fill("1054")
      await expect(review).toBeEnabled()
      await expect(cancel).toBeInViewport({ ratio: 1 })
      await expect(review).toBeInViewport({ ratio: 1 })
      await cancel.click()
      const discard = page.getByRole("dialog", { name: "Discard changes?" })
      await expect(discard).toContainText("Owned lab DNS")
      const stay = discard.getByRole("button", { name: "Cancel" })
      await expect(stay).toBeFocused()
      await stay.click()
      await expect(cancel).toBeFocused()
      await expect(adminPort).toHaveValue("18081")
      await expect(dnsPort).toHaveValue("1054")
      await expect(password).toHaveValue(mockPassword)
      expect(control.mutations).toEqual([])

      await review.click()
      const retained = page.getByRole("dialog", { name: "Retained owned DNS setup" })
      await expect(retained).toContainText("Owned lab DNS")
      await expect(detail(retained, "Management")).toHaveText("127.0.0.1:18081")
      await expect(detail(retained, "DNS UDP/TCP")).toHaveText("127.0.0.1:1054")
      await expect(
        retained.getByRole("button", { name: "Create reviewed DNS service" }),
      ).toBeEnabled()
      await expect(retained).not.toContainText(mockPassword)
      await expect(retained.locator("input[type=password]")).toHaveCount(0)
      await page.keyboard.press("Escape")
      await expect(retained).toBeHidden()
      await expect(opener).toBeFocused()
      const restore = page.getByRole("button", { name: "Review owned DNS setup Owned lab DNS" })
      await restore.click()
      await expect(detail(retained, "Native upstreams")).toHaveText(
        "192.0.2.53:53 · [2001:db8::53]:53",
      )
      await expect(retained).not.toContainText(mockPassword)
      await page.keyboard.press("Escape")
      await expect(restore).toBeFocused()
      expect(control.mutations).toEqual([
        {
          method: "POST",
          path: "/network/dns/services/provisions",
          body: {
            ...dnsProvision().request,
            name: "Owned lab DNS",
            managementPort: 18081,
            dnsPort: 1054,
            upstreams: ["192.0.2.53:53", "[2001:db8::53]:53"],
            password: mockPassword,
          },
        },
      ])
    })
  })
}

test("a refused owned DNS review clears only the password and never creates a service", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 })
  const control = await mockDNSServicePage(page)
  let attempted = 0
  await page.route("**/api/v1/network/dns/services/provisions", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    attempted++
    return route.fulfill({
      status: 409,
      json: { error: { code: "port_busy", message: "Fixture management port is in use." } },
    })
  })
  await page.getByRole("button", { name: "DNS actions" }).click()
  await page.getByRole("menuitem", { name: "Review an owned setup" }).click()
  const form = page.getByRole("dialog", { name: "Review owned DNS setup" })
  const review = form.getByRole("button", { name: "Review owned DNS setup" })
  const name = form.getByLabel("Service name", { exact: true })
  const username = form.getByLabel("Native administrator username")
  const password = form.getByLabel("Bootstrap password")
  const upstream = form.getByLabel("Initial DNS upstreams")
  await name.fill("Refused setup")
  await username.fill("fixture-admin")
  await upstream.fill("192.0.2.53:53")
  await password.fill("fixture-only-bootstrap")
  await review.click()
  const error = form.getByRole("alert")
  await expect(error).toContainText("Fixture management port is in use.")
  await expect(error).toContainText("Re-enter the bootstrap password")
  await expect(name).toHaveValue("Refused setup")
  await expect(username).toHaveValue("fixture-admin")
  await expect(upstream).toHaveValue("192.0.2.53:53")
  await expect(password).toHaveValue("")
  await expect(review).toBeDisabled()
  await expect(form).not.toContainText("fixture-only-bootstrap")
  expect(attempted).toBe(1)
  expect(control.mutations).toEqual([])
  expect(control.provisions).toEqual([])
  await form.getByRole("button", { name: "Cancel", exact: true }).click()
  const discard = page.getByRole("dialog", { name: "Discard changes?" })
  await discard.getByRole("button", { name: "Discard", exact: true }).click()
  await expect(form).toBeHidden()
  await expect(page.getByRole("button", { name: "DNS actions" })).toBeFocused()
})

test.describe("DNS actions with a keyboard and a touch screen", () => {
  test.use({ hasTouch: true })
  test("DNS actions recovers focus after entering Services and leaving an untouched setup", async ({
    page,
  }) => {
    const control = await mockDNSServicePage(page)
    await page.goto("/network/dns")
    const opener = page.getByRole("button", { name: "DNS actions" })
    const item = page.getByRole("menuitem", { name: "Review an owned setup" })
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 })
      if (width === 1280) {
        await opener.press("Enter")
        await item.press("Enter")
      } else {
        await opener.tap()
        await item.tap()
      }
      await expect(page).toHaveURL(/tab=services$/)
      const sheet = page.getByRole("dialog", { name: "Review owned DNS setup" })
      await expect(sheet).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(sheet).toBeHidden()
      await expect(opener).toBeFocused()
    }
    expect(control.mutations).toEqual([])
  })
})
