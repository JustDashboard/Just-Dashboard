import { choosePageView } from "./page-views"
import { expectPhoneBack } from "./phone-screen"
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { certs, json, mockProxy, mockShowcase, now, user } from "./proxy-fixtures"
import {
  certbotJob,
  certbotLineage,
  certbotState,
  reloadHook,
  renewalHealth,
  servedCertificate,
  stagingCertificate,
} from "./fixtures/proxy/certs"
import { healthyOperations, mockProject } from "./deploy-fixture"
import { risen } from "./risen"
import { duringRefresh, leaveAndChange, nextRound, open, slowly } from "./instant-fixture"
import type { DeploymentDomainRoute } from "../../src/lib/types"

/**
 * The Certificates page's certbot controls, checked against what they send
 * and when they may be pressed. Each case is one of the ways the page used to
 * tell an operator something that was not true: a test issuance that left an
 * untrusted certificate live, verbs that re-enabled while certbot still held
 * its lock, a wait field the dialog talked about and never sent, a token
 * saved before the request that needed it was refused, a hand-off link that
 * reopened the form on every reload, and an import that overwrote a name in
 * use without a word.
 */

/** Records every request to a path, answering each with `answer`. */
async function capture(page: Page, pattern: string, answer: (body: unknown) => unknown) {
  const bodies: unknown[] = []
  await page.route(pattern, async (route) => {
    const body = route.request().postDataJSON()
    bodies.push(body)
    await json(route, answer(body))
  })
  return bodies
}

/** A certificate's row in the inventory. */
const certRow = (page: Page, text: string) =>
  page
    .getByRole("list", { name: "Installed certificates" })
    .locator("[data-slot='choice-row']")
    .filter({ hasText: text })

/** A verb of a certificate's row, which is in the row's menu. */
async function rowVerb(page: Page, name: string, verb: string | RegExp) {
  await certRow(page, name)
    .getByRole("button", { name: `Actions for ${name}` })
    .click()
  await page.getByRole("menuitem", { name: verb }).click()
}

/** The identity line's menu: Import and Paste a certificate. */
async function moreVerb(page: Page, verb: string) {
  await page.getByRole("button", { name: "More certificate actions" }).click()
  await page.getByRole("menuitem", { name: verb, exact: true }).click()
}

/** The identity line's renewal fact, its reading's detail as its title. */
const renewalFact = (page: Page) => page.locator("[data-slot='renewal-fact']")

/** Holds each job's stream open so the test decides when the job ends. */
async function holdJobStreams(page: Page) {
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(/\/api\/v1\/jobs\/[^/]+\/stream/, (socket) => {
    sockets.push(socket)
  })
  return {
    finish: (job: object) => {
      for (const socket of sockets) {
        socket.send(JSON.stringify({ type: "job", data: job, ts: Date.now() }))
      }
    },
  }
}

test("a certificate delete follows the affected sites and never adds force without review", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const cert = { ...certs[0], usedBy: [] as string[] }
  await page.route("**/api/v1/certificates/", (route) => json(route, [cert]))
  const deleted = await capture(page, "**/api/v1/certificates/delete", () =>
    certbotJob({ kind: "certbot.delete", status: "succeeded" }),
  )
  await page.goto("/proxy/certificates")
  await rowVerb(page, cert.name, /^Delete$/)
  const dialog = page.getByRole("dialog", { name: `Delete ${cert.name}` })
  await expect(dialog.getByRole("button", { name: "Delete", exact: true })).toBeEnabled()
  const force = dialog.getByRole("button", { name: "Delete anyway" })
  for (const site of ["first.example.com", "second.example.com"]) {
    cert.usedBy = [site]
    await nextRound(page)
    await slowly(dialog).toContainText(site)
    await expect(force).toBeDisabled()
    expect(deleted).toEqual([])
    await dialog.getByRole("button", { name: "I have read it" }).click()
    await expect(force).toBeEnabled()
  }
  await force.click()
  await expect
    .poll(() => deleted)
    .toEqual([
      {
        names: [cert.name],
        force: true,
        expect: [
          {
            path: cert.path,
            fingerprint: cert.fingerprint,
            usedBy: cert.usedBy,
            usedByStreams: [],
          },
        ],
      },
    ])
})

test("a failed check or a replaced imported certificate cannot be deleted", async ({ page }) => {
  await mockProxy(page, { included: true })
  const cert = { ...certs[1], fingerprint: "old" }
  let failed = false
  await page.route("**/api/v1/certificates/", (route) =>
    failed
      ? route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "Cannot check certificates." } },
        })
      : json(route, [cert]),
  )
  const deleted: string[] = []
  await page.route("**/api/v1/certificates/imported/**", (route) => {
    deleted.push(route.request().url())
    return route.fulfill({ status: 204 })
  })
  await page.goto("/proxy/certificates")
  await rowVerb(page, cert.name, /^Delete$/)
  const dialog = page.getByRole("dialog", { name: `Delete ${cert.name}` })
  const remove = dialog.getByRole("button", { name: "Delete", exact: true })
  failed = true
  await remove.click()
  await expect(page.getByText("Cannot check certificates.")).toBeVisible()
  expect(deleted).toEqual([])
  failed = false
  cert.fingerprint = "replacement"
  await remove.click()
  await expect(dialog).toContainText("changed or is no longer listed")
  await expect(remove).toBeDisabled()
  expect(deleted).toEqual([])
})

test("remembered certificates cannot be cleaned up or revoked while inventory is delayed", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const revoked = await capture(page, "**/api/v1/certificates/revoke", () => certbotJob())
  await page.goto("/proxy/certificates")
  await expect(page.getByRole("button", { name: "Delete unused" })).toBeEnabled()
  const release = await leaveAndChange(page, "/certificates/", (rows) => {
    rows[0].fingerprint = "renewed"
    rows[1].fingerprint = "replacement"
  })
  await open(page, "/proxy/certificates")
  await slowly(page.getByRole("button", { name: "Delete unused" })).toBeDisabled()
  await rowVerb(page, certs[0].name, "Revoke and delete")
  const question = page.getByRole("dialog", { name: `Revoke ${certs[0].name}` })
  const revoke = question.getByRole("button", { name: "Revoke and delete" })
  await expect(revoke).toBeDisabled()
  release()
  await slowly(question).toContainText("changed or is no longer listed")
  await expect(revoke).toBeDisabled()
  expect(revoked).toEqual([])
})

test("revocation follows reviewed sites and streams and checks the leaf again at the press", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const cert = { ...certs[0], usedByStreams: ["mail"] }
  await page.route("**/api/v1/certificates/", (route) => json(route, [cert]))
  const revoked = await capture(page, "**/api/v1/certificates/revoke", () =>
    certbotJob({ kind: "certbot.revoke", status: "succeeded" }),
  )
  await page.goto("/proxy/certificates")
  await rowVerb(page, cert.name, "Revoke and delete")
  const question = page.getByRole("dialog", { name: `Revoke ${cert.name}` })
  const revoke = question.getByRole("button", { name: "Revoke and delete" })
  await expect(question).toContainText(cert.fingerprint)
  await expect(question).toContainText("mail")
  cert.usedByStreams = ["chat"]
  await nextRound(page)
  await slowly(question).toContainText("chat")
  await expect(revoke).toBeDisabled()
  await question.getByRole("button", { name: "I have read it" }).click()
  cert.fingerprint = "replacement"
  await revoke.click()
  await slowly(question).toContainText("changed or is no longer listed")
  await expect(revoke).toBeDisabled()
  expect(revoked).toEqual([])
  await question.getByRole("button", { name: "Cancel" }).click()
  await rowVerb(page, cert.name, "Revoke and delete")
  await expect(question).toContainText("replacement")
  await revoke.click()
  await expect
    .poll(() => revoked)
    .toEqual([
      {
        name: cert.name,
        expect: {
          path: cert.path,
          fingerprint: "replacement",
          usedBy: cert.usedBy,
          usedByStreams: ["chat"],
        },
      },
    ])
})

test("cleanup stops the entire batch if an import is replaced before the next poll", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const imported = { ...certs[1] }
  const lineage = { ...certs[0], usedBy: [] }
  await page.route("**/api/v1/certificates/", (route) => json(route, [lineage, imported]))
  const deletes = await capture(page, "**/api/v1/certificates/delete", () => certbotJob())
  const imports = await capture(page, "**/api/v1/certificates/imported/**", () => ({}))
  await page.goto("/proxy/certificates")
  await page.getByRole("button", { name: "Delete unused" }).click()
  const dialog = page.getByRole("dialog", { name: "Delete unused certificates" })
  for (const cert of [lineage, imported]) {
    await dialog.getByRole("listitem").filter({ hasText: cert.name }).getByRole("checkbox").click()
  }
  await dialog.getByRole("button", { name: "Review 2 certificates" }).click()
  const question = page.getByRole("dialog", { name: "Delete 2 unused certificates" })
  await expect(question).toContainText(imported.fingerprint)
  imported.fingerprint = "replacement"
  await question.getByRole("button", { name: "Delete 2 certificates" }).click()
  await slowly(question).toContainText("The unused certificates changed")
  await expect(question.getByRole("button", { name: "Delete 2 certificates" })).toBeDisabled()
  expect(imports).toEqual([])
  expect(deletes).toEqual([])
})

test("a test run is certbot's dry run, and the real issuance follows it with the same names", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const issued = await capture(page, "**/api/v1/certificates/issue", (body) => {
    const test = (body as { staging: boolean }).staging
    return certbotJob({
      kind: "certbot.issue",
      title: `${test ? "Test issuance" : "Issuing a certificate"} for app.example.com`,
      target: "app.example.com",
      status: "succeeded",
    })
  })
  await page.goto("/proxy/certificates")
  await page.getByRole("button", { name: "Issue certificate", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Domains").fill("app.example.com")
  await dialog.getByLabel("Contact email").fill("ops@example.com")
  await dialog.getByRole("radio", { name: "A folder", exact: true }).click()
  await expect(dialog.getByText(/saves nothing/)).toBeVisible()
  await dialog.getByRole("button", { name: "Run the test" }).click()

  await expect(page.getByText("The test run for app.example.com passed")).toBeVisible()
  expect(issued[0]).toMatchObject({
    staging: true,
    method: "webroot",
    domains: ["app.example.com"],
  })

  await page.getByRole("button", { name: "Issue the real certificate" }).click()
  const real = page.getByRole("dialog")
  await expect(real.getByLabel("Domains")).toHaveValue("app.example.com")
  await real.getByLabel("Contact email").fill("ops@example.com")
  await real.getByRole("radio", { name: "A folder", exact: true }).click()
  await real.getByRole("button", { name: "Issue", exact: true }).click()
  await expect(real).toBeHidden()
  expect(issued[1]).toMatchObject({ staging: false, domains: ["app.example.com"] })
})

test("ACME contact, credential replacement and DNS test can each be cancelled before a write", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  const account = {
    id: "example-account",
    authority: "Example CA",
    server: "https://ca.example.com/directory",
    email: "ops@example.com",
  }
  await page.route("**/api/v1/certificates/accounts", (route) =>
    json(route, { accounts: [account] }),
  )
  await page.route("**/api/v1/certificates/dns-providers", (route) =>
    json(route, [
      {
        key: "cloudflare",
        name: "Cloudflare",
        plugin: "dns-cloudflare",
        installed: true,
        hasCredentials: true,
        defaultWait: 30,
      },
    ]),
  )
  const changes: string[] = []
  page.on("request", (request) => {
    if (
      request.method() !== "GET" &&
      /\/certificates\/(accounts|dns-credentials)/.test(request.url())
    )
      changes.push(request.url())
  })
  await page.goto("/proxy/certificates?tab=accounts")
  await page.getByRole("button", { name: "Update email" }).click()
  const dialog = page.getByRole("dialog")
  const email = dialog.getByLabel("Contact email")
  await expect(email).toBeFocused()
  await expect(email).toHaveValue(account.email)
  await expect(dialog).toContainText(account.id)
  const update = dialog.getByRole("button", { name: "Update", exact: true })
  await expect(update).toBeDisabled()
  await email.fill("new@example.com")
  await expect(update).toBeEnabled()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toBeHidden()

  await page.goto("/proxy/certificates?tab=dns")
  const replace = async () => {
    await page.getByRole("button", { name: "Actions for Cloudflare" }).click()
    await page.getByRole("menuitem", { name: "Replace credentials" }).click()
    await expect(dialog).toHaveAccessibleName("Replace Cloudflare credentials")
    await expect(dialog.getByLabel("Credentials")).toHaveValue("")
  }
  await replace()
  await dialog.getByLabel("Credentials").fill("invalid-fixture")
  await expect(dialog.getByRole("button", { name: "Replace", exact: true })).toBeEnabled()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await replace()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await page.getByRole("button", { name: "Test credentials" }).click()
  await expect(dialog.getByRole("button", { name: "Run the test" })).toBeDisabled()
  await expect(dialog).toContainText("the record is removed")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toBeHidden()
  expect(changes).toEqual([])
})

test("the certificate picker stays named when the new name field disappears", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/certificates")
  await page.getByRole("button", { name: "Issue certificate", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Issue a certificate" })
  const group = dialog.getByRole("group", { name: "Certificate", exact: true })
  const picker = group.getByRole("combobox", { name: "Certificate target" })
  const name = group.getByRole("textbox", { name: "New certificate name" })
  await name.fill("new-site")
  await picker.click()
  await page.getByRole("option", { name: "Add these names to app.example.com" }).click()
  await expect(picker).toHaveText("Add these names to app.example.com")
  await expect(name).toHaveCount(0)
  await expect(group).toHaveAccessibleDescription(/certbot issues app.example.com again/)
  await expect(dialog.getByLabel("Domains")).toHaveValue("app.example.com")
  await picker.click()
  await page.getByRole("option", { name: "A new certificate" }).click()
  await expect(name).toHaveValue("new-site")
})

test("a certbot run in another tab keeps its lock while jobs refresh", async ({ page }) => {
  await mockProxy(page, { included: true })
  const run = certbotJob({
    kind: "certbot.renew",
    title: "Renewing app.example.com",
    target: "app.example.com",
  })
  await page.route("**/api/v1/jobs/", (route) => json(route, [run]))
  await page.goto("/proxy/certificates?tab=renewal")
  await expect(page.getByText("certbot is busy")).toBeVisible()
  await duringRefresh(page, "/jobs/", async () => {
    await expect(page.getByRole("button", { name: "Renew all due" })).toBeDisabled()
    await expect(page.getByText("certbot is busy")).toBeVisible()
  })
})

test("certbot's verbs wait while a certbot run is on screen, and come back when it ends", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const stream = await holdJobStreams(page)
  const running = certbotJob({
    kind: "certbot.renew",
    title: "Renewing app.example.com",
    target: "app.example.com",
  })
  const renewals = await capture(page, "**/api/v1/certificates/renew", () => running)
  await page.goto("/proxy/certificates?tab=renewal")

  const lineages = page.getByRole("list", { name: "certbot lineages" })
  await lineages.getByRole("button", { name: "Renew", exact: true }).click()
  // The job is still running after the 202: the lineage says so and nothing
  // certbot does can be pressed until it ends.
  await expect(lineages.getByText("Renewing…")).toBeVisible()
  await expect(page.getByText("certbot is busy")).toBeVisible()
  await expect(lineages.getByRole("button", { name: "Renew", exact: true })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Renew all due" })).toBeDisabled()
  await page.getByRole("button", { name: "Issue certificate", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Domains").fill("shop.example.com")
  await dialog.getByLabel("Contact email").fill("ops@example.com")
  await expect(dialog.getByText("certbot is running. Wait for it to finish.")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Run the test" })).toBeDisabled()
  await page.keyboard.press("Escape")
  expect(renewals).toHaveLength(1)

  stream.finish({ ...running, status: "succeeded", endedAt: now })
  await expect(lineages.getByText("29d left")).toBeVisible()
  await expect(lineages.getByRole("button", { name: "Renew", exact: true })).toBeEnabled()
  await expect(page.getByRole("button", { name: "Renew all due" })).toBeEnabled()
  await expect(page.getByText("certbot is busy")).toHaveCount(0)
})

test("another tab's certbot run is refused by the server, and the page says what is running", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/certificates/renew", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "certbot_busy",
          message:
            "certbot is already running (Issuing a certificate for shop.example.com, started by operator). Wait for it to finish.",
        },
      }),
    }),
  )
  await page.goto("/proxy/certificates?tab=renewal")
  await page.getByRole("button", { name: "Renew", exact: true }).click()
  await expect(page.getByText(/Certbot is already running \(Issuing a certificate/)).toBeVisible()
})

test("a DNS issuance sends its propagation wait and its token with the request, and nothing before", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/certificates/dns-providers", (route) =>
    json(route, [
      {
        key: "cloudflare",
        name: "Cloudflare",
        plugin: "dns-cloudflare",
        installed: true,
        hasCredentials: false,
        defaultWait: 30,
        credentials: "dns_cloudflare_api_token = your-scoped-token",
      },
    ]),
  )
  const early: string[] = []
  await page.route("**/api/v1/certificates/dns-credentials", (route) => {
    early.push(route.request().url())
    return json(route, { saved: true })
  })
  const issued = await capture(page, "**/api/v1/certificates/issue", () =>
    certbotJob({
      kind: "certbot.issue",
      title: "Test issuance for *.example.com",
      status: "succeeded",
    }),
  )
  await page.goto("/proxy/certificates")
  await page.getByRole("button", { name: "Issue certificate", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Domains").fill("*.example.com")
  await dialog.getByLabel("Contact email").fill("ops@example.com")
  await dialog.getByRole("combobox", { name: "DNS provider" }).click()
  await page.getByRole("option", { name: "Cloudflare" }).click()
  await dialog.getByLabel("Credentials").fill("dns_cloudflare_api_token = t0ken")

  const wait = dialog.getByLabel("Propagation wait")
  await expect(wait).toHaveAttribute("placeholder", "30")
  await wait.fill("0")
  await expect(dialog.getByText("A whole number of seconds from 1 to 3600.")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Run the test" })).toBeDisabled()
  await wait.fill("120")
  await dialog.getByRole("button", { name: "Run the test" }).click()
  await expect(dialog).toBeHidden()

  expect(issued[0]).toMatchObject({
    method: "dns",
    dnsProvider: "cloudflare",
    dnsWait: 120,
    credentials: "dns_cloudflare_api_token = t0ken",
    staging: true,
  })
  expect(early).toEqual([])
})

test("the site form's hand-off link opens the form once, not on every reload", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/certificates?issue=app.example.com")
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByLabel("Domains")).toHaveValue("app.example.com")
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/proxy\/certificates$/)
  await page.reload()
  await expect(page.getByRole("button", { name: "Issue certificate", exact: true })).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

/** One certbot lineage holding a certificate a staging authority signed. */
async function mockStagingLineage(page: Page, overrides: Record<string, unknown> = {}) {
  await page.route("**/api/v1/certificates/certbot", (route) =>
    json(
      route,
      certbotState({
        certs: [
          certbotLineage({
            name: "test.example.com",
            domains: ["test.example.com", "www.test.example.com"],
            certPath: "/etc/letsencrypt/live/test.example.com/fullchain.pem",
            fingerprint: "CC:03",
            daysLeft: 80,
            staging: true,
          }),
        ],
        ...overrides,
      }),
    ),
  )
}

/**
 * What the sites naming the test certificate answer, in turn: the page asks
 * before it offers the reload and again, settled, after one. Each request's
 * query is kept.
 */
async function mockServed(page: Page, ...answers: object[][]) {
  const asked: URLSearchParams[] = []
  await page.route("**/api/v1/certificates/served**", (route) => {
    asked.push(new URL(route.request().url()).searchParams)
    return json(route, answers[Math.min(asked.length - 1, answers.length - 1)])
  })
  return asked
}

test("a staging lineage reads as a test certificate, and its verb is the real issuance, not a renewal", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockStagingLineage(page)
  const renewals = await capture(page, "**/api/v1/certificates/renew", () => ({}))
  const issued = await capture(page, "**/api/v1/certificates/issue", () =>
    certbotJob({
      kind: "certbot.issue",
      title: "Replacing the test certificate for test.example.com, www.test.example.com",
      target: "test.example.com, www.test.example.com",
    }),
  )
  await page.goto("/proxy/certificates?tab=renewal")
  const row = page
    .getByRole("list", { name: "certbot lineages" })
    .getByRole("listitem")
    .filter({ hasText: "test.example.com" })
  await expect(row.getByText("test certificate")).toBeVisible()
  await expect(row.getByText("80d left")).toHaveCount(0)
  await expect(row.locator("img[src='/logos/lets-encrypt.svg']")).toHaveCount(0)
  await expect(row.getByText(/A staging authority signed it, so browsers refuse it/)).toBeVisible()

  // certbot renews from the staging authority the lineage names: none of the
  // renewal verbs would give it anything but another test certificate.
  await expect(row.getByRole("button", { name: "Renew", exact: true })).toHaveCount(0)
  await row.getByRole("button", { name: "More actions for test.example.com" }).click()
  await expect(page.getByRole("menuitem", { name: "Revoke and delete" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Dry run" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Force renewal" })).toHaveCount(0)
  await page.keyboard.press("Escape")

  await row.getByRole("button", { name: "Replace with a real certificate" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByLabel("Domains")).toHaveValue("test.example.com www.test.example.com")
  await expect(dialog.getByRole("switch", { name: /Test run first/ })).not.toBeChecked()
  await expect(dialog.getByText("This counts against the rate limit")).toBeVisible()
  await dialog.getByLabel("Contact email").fill("ops@example.com")
  await dialog.getByRole("radio", { name: "A folder", exact: true }).click()
  await dialog.getByRole("button", { name: "Issue", exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(issued).toHaveLength(1)
  expect(issued[0]).toMatchObject({
    staging: false,
    domains: ["test.example.com", "www.test.example.com"],
  })
  expect(renewals).toHaveLength(0)
  // The job names the certificate by its names, and the lineage holding
  // them says what is happening to it.
  await expect(row.getByText("Replacing…")).toBeVisible()
  await expect(row.getByRole("button", { name: "Replace with a real certificate" })).toBeDisabled()
})

test("a test certificate's lineage fits a phone with its verb", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await mockStagingLineage(page)
  await page.goto("/proxy/certificates?tab=renewal")
  const verb = page.getByRole("button", { name: "Replace with a real certificate" })
  await verb.scrollIntoViewIfNeeded()
  await expect(verb).toBeInViewport({ ratio: 1 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  ).toBe(true)
})

/** The inventory with one test certificate among the mocked ones. */
async function mockStagingInventory(page: Page, overrides: Record<string, unknown> = {}) {
  await page.route("**/api/v1/certificates/", (route) =>
    json(route, [stagingCertificate(overrides), ...certs]),
  )
}

test("a test certificate in the inventory reads as one, without the Let's Encrypt mark, and its verb is the real issuance", async ({
  page,
}) => {
  // The list, the certificate's page, the form and the list again.
  test.slow()
  await mockProxy(page, { included: true })
  await mockStagingInventory(page)
  const issued = await capture(page, "**/api/v1/certificates/issue", () =>
    certbotJob({
      kind: "certbot.issue",
      title: "Replacing the test certificate for test.example.com, www.test.example.com",
      target: "test.example.com, www.test.example.com",
      status: "succeeded",
    }),
  )
  await page.goto("/proxy/certificates")

  // Refused like an expired one, and not counted as expiring.
  const identity = page.locator("[data-slot='host-identity']")
  // The fixture's expired import is served by nothing, so it is unused, and
  // still refused: only an unused certificate Caddy holds is left out.
  await expect(identity.getByText("2 refused", { exact: true })).toHaveAttribute(
    "title",
    "1 expired · 1 test certificate",
  )
  await expect(identity).toContainText("1 unused")
  await expect(identity.getByText(/expiring in/)).toHaveText("1 expiring in 29 days")

  const inventory = page
    .getByRole("list", { name: "Installed certificates" })
    .locator("[data-slot='choice-row']")
  const card = inventory.filter({ hasText: "www.test.example.com" })
  // Refused, so ahead of the one merely expiring: after the expired one,
  // whose days are fewer, and before app.example.com's twenty-nine.
  await expect(inventory.nth(0)).toContainText("old.example.com")
  await expect(inventory.nth(1)).toContainText("test.example.com")
  await expect(inventory.nth(2)).toContainText("app.example.com")
  await expect(card.getByText("Test certificate", { exact: true })).toBeVisible()
  await expect(card.getByText("80d left")).toHaveCount(0)
  await expect(card.locator("img[src='/logos/lets-encrypt.svg']")).toHaveCount(0)

  // Its page says why, with the same verb as its one command.
  await card.getByRole("link", { name: "Open test.example.com" }).click()
  await expect(page).toHaveURL(/\/proxy\/certificates\/test\.example\.com$/)
  await expect(page.getByText("A test certificate", { exact: true })).toBeVisible()
  await expect(
    page.getByText(
      "A staging authority signed it, so browsers refuse it. A real issuance for the same names replaces it.",
    ),
  ).toBeVisible()
  await expect(page.getByRole("meter").first().locator(".bg-destructive")).toHaveCount(1)
  await expect(
    page.locator("[data-slot='host-identity'] img[src='/logos/lets-encrypt.svg']"),
  ).toHaveCount(0)
  await page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: "Replace with a real certificate" })
    .click()

  const dialog = page.getByRole("dialog", { name: "Issue a certificate" })
  await expect(dialog.getByLabel("Domains")).toHaveValue("test.example.com www.test.example.com")
  await expect(dialog.getByRole("switch", { name: /Test run first/ })).not.toBeChecked()
  await dialog.getByLabel("Contact email").fill("ops@example.com")
  await dialog.getByRole("radio", { name: "A folder", exact: true }).click()
  await dialog.getByRole("button", { name: "Issue", exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(issued[0]).toMatchObject({
    staging: false,
    domains: ["test.example.com", "www.test.example.com"],
  })

  // The row's own verb opens the same issuance.
  await page.goto("/proxy/certificates")
  await rowVerb(page, "test.example.com", "Replace with a real certificate")
  await expect(
    page.getByRole("dialog", { name: "Issue a certificate" }).getByLabel("Domains"),
  ).toHaveValue("test.example.com www.test.example.com")
})

test("a test certificate a site names outside certbot is issued for, not replaced", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockStagingInventory(page, {
    path: "/etc/nginx/ssl/test.example.com.crt",
    name: "test.example.com",
    source: "nginx:test.example.com",
  })
  await page.goto("/proxy/certificates")
  const card = page
    .getByRole("list", { name: "Installed certificates" })
    .getByRole("listitem")
    .filter({ hasText: "www.test.example.com" })
  await card.getByRole("button", { name: "Actions for test.example.com" }).click()
  await expect(page.getByRole("menuitem", { name: "Replace with a real certificate" })).toHaveCount(
    0,
  )
  await page.getByRole("menuitem", { name: "Issue a real certificate" }).click()
  await expect(page.getByRole("dialog").getByLabel("Domains")).toHaveValue(
    "test.example.com www.test.example.com",
  )
  await page.keyboard.press("Escape")
  await card.getByRole("link", { name: "Open test.example.com" }).click()
  await expect(page.getByText(/point the site at it/)).toBeVisible()
})

test("replacing a test certificate says so while it runs, then offers the reload its sites need", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockStagingInventory(page)
  await mockStagingLineage(page)
  const stream = await holdJobStreams(page)
  const running = certbotJob({
    kind: "certbot.issue",
    title: "Replacing the test certificate for test.example.com, www.test.example.com",
    target: "test.example.com, www.test.example.com",
  })
  await capture(page, "**/api/v1/certificates/issue", () => running)
  const reloads = await capture(page, "**/api/v1/proxy/reload", () => ({ reloaded: true }))
  const asked = await mockServed(
    page,
    [servedCertificate()],
    [servedCertificate({ current: true, staging: false, issuer: "R11" })],
  )
  await page.goto("/proxy/certificates")

  const card = page
    .getByRole("list", { name: "Installed certificates" })
    .getByRole("listitem")
    .filter({ hasText: "www.test.example.com" })
  await rowVerb(page, "test.example.com", "Replace with a real certificate")
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Contact email").fill("ops@example.com")
  await dialog.getByRole("radio", { name: "A folder", exact: true }).click()
  await dialog.getByRole("button", { name: "Issue", exact: true }).click()
  await expect(dialog).toBeHidden()

  // The row and the lineage both say what is happening, and neither can
  // start a second certbot run.
  await expect(card.getByText("Replacing…")).toBeVisible()
  const actions = card.getByRole("button", { name: "Actions for test.example.com" })
  await actions.click()
  await expect(
    page.getByRole("menuitem", { name: "Replace with a real certificate" }),
  ).toHaveAttribute("aria-disabled", "true")
  await page.keyboard.press("Escape")
  await expect(actions).toBeFocused()
  await choosePageView(page, "Renewal")
  const lineage = page
    .getByRole("list", { name: "certbot lineages" })
    .getByRole("listitem")
    .filter({ hasText: "test.example.com" })
  await expect(lineage.getByText("Replacing…")).toBeVisible()
  await expect(page.getByText("nginx is still serving the test certificate")).toHaveCount(0)

  // Nothing reloaded nginx: the site answers with the test certificate, and
  // the page says so and offers the reload.
  expect(asked).toHaveLength(0)
  stream.finish({ ...running, status: "succeeded", endedAt: now })
  const notice = page.getByText("nginx is still serving the test certificate")
  await expect(notice).toBeVisible()
  await expect(
    page.getByText(/test\.example\.com keeps serving the test one until nginx reloads/),
  ).toBeVisible()
  expect(asked[0].get("path")).toBe("/etc/letsencrypt/live/test.example.com/fullchain.pem")
  expect(asked[0].get("settle")).toBeNull()
  await page.getByRole("button", { name: "Reload nginx" }).click()
  // The toast says what the site answered after the reload, not what a
  // reload is supposed to do.
  await expect(page.getByText("test.example.com serves the real certificate now.")).toBeVisible()
  await expect(notice).toHaveCount(0)
  expect(reloads).toEqual([{ kind: "nginx" }])
  expect(asked[1].get("settle")).toBe("1")
})

test("a replacement a deploy hook already reloaded nginx for offers no reload", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockStagingInventory(page)
  const asked = await mockServed(page, [
    servedCertificate({ current: true, staging: false, issuer: "R11" }),
  ])
  await capture(page, "**/api/v1/certificates/issue", () =>
    certbotJob({
      kind: "certbot.issue",
      title: "Replacing the test certificate for test.example.com, www.test.example.com",
      target: "test.example.com, www.test.example.com",
      status: "succeeded",
    }),
  )
  await page.goto("/proxy/certificates")
  await rowVerb(page, "test.example.com", "Replace with a real certificate")
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Contact email").fill("ops@example.com")
  await dialog.getByRole("radio", { name: "A folder", exact: true }).click()
  await dialog.getByRole("button", { name: "Issue", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => asked.length).toBe(1)
  await expect(page.getByText("nginx is still serving the test certificate")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Reload nginx" })).toHaveCount(0)
})

test("a reload that leaves a site on the test certificate says so and keeps the offer", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockStagingInventory(page)
  await capture(page, "**/api/v1/proxy/reload", () => ({ reloaded: true }))
  await mockServed(page, [servedCertificate()])
  await capture(page, "**/api/v1/certificates/issue", () =>
    certbotJob({
      kind: "certbot.issue",
      title: "Replacing the test certificate for test.example.com, www.test.example.com",
      target: "test.example.com, www.test.example.com",
      status: "succeeded",
    }),
  )
  await page.goto("/proxy/certificates")
  await rowVerb(page, "test.example.com", "Replace with a real certificate")
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Contact email").fill("ops@example.com")
  await dialog.getByRole("radio", { name: "A folder", exact: true }).click()
  await dialog.getByRole("button", { name: "Issue", exact: true }).click()
  await page.getByRole("button", { name: "Reload nginx" }).click()
  await expect(page.getByText("test.example.com still serves the test certificate.")).toBeVisible()
  await expect(page.getByText("serves the real certificate now")).toHaveCount(0)
  await expect(page.getByText("nginx is still serving the test certificate")).toBeVisible()
})

test("an old replacement opened from the recent runs raises nothing once nginx serves the real certificate", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  // A day later the inventory lists a real certificate, and the site serves it.
  await mockStagingInventory(page, { issuer: "R11", staging: false })
  const asked = await mockServed(page, [
    servedCertificate({ current: true, staging: false, issuer: "R11" }),
  ])
  const dayOld = new Date(Date.now() - 86_400_000).toISOString()
  const old = certbotJob({
    id: "job-old",
    kind: "certbot.issue",
    title: "Replacing the test certificate for test.example.com, www.test.example.com",
    target: "test.example.com, www.test.example.com",
    status: "succeeded",
    startedAt: dayOld,
    endedAt: dayOld,
  })
  await page.route("**/api/v1/jobs/", (route) => json(route, [old]))
  await page.route("**/api/v1/jobs/job-old", (route) => json(route, { job: old, lines: [] }))
  await page.goto("/proxy/certificates?tab=renewal")
  await page
    .getByRole("button", { name: /test\.example\.com, www\.test\.example\.com/ })
    .first()
    .click()
  await expect(page.getByText(/succeeded/).first()).toBeVisible()
  await expect.poll(() => asked.length).toBe(1)
  await expect(page.getByText("nginx is still serving the test certificate")).toHaveCount(0)
})

test("a replaced test certificate nothing serves asks for no reload", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockStagingInventory(page, { usedBy: [] })
  const asked = await mockServed(page, [servedCertificate()])
  await capture(page, "**/api/v1/certificates/issue", () =>
    certbotJob({
      kind: "certbot.issue",
      title: "Replacing the test certificate for test.example.com, www.test.example.com",
      target: "test.example.com, www.test.example.com",
      status: "succeeded",
    }),
  )
  await page.goto("/proxy/certificates")
  await rowVerb(page, "test.example.com", "Replace with a real certificate")
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Contact email").fill("ops@example.com")
  await dialog.getByRole("radio", { name: "A folder", exact: true }).click()
  await dialog.getByRole("button", { name: "Issue", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(
    page.getByText("Replacing the test certificate for test.example.com").first(),
  ).toBeVisible()
  await expect(page.getByText("nginx is still serving the test certificate")).toHaveCount(0)
  // No site names it, so nothing is asked.
  expect(asked).toHaveLength(0)
})

test("a read-only account reads a test certificate for what it is, with nothing to press", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockStagingInventory(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/certificates")
  const card = page
    .getByRole("list", { name: "Installed certificates" })
    .getByRole("listitem")
    .filter({ hasText: "www.test.example.com" })
  await expect(card.getByText("Test certificate", { exact: true })).toBeVisible()
  await card.getByRole("button", { name: "Actions for test.example.com" }).click()
  await expect(page.getByRole("menuitem", { name: "Copy path" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /real certificate/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await card.getByRole("link", { name: "Open test.example.com" }).click()
  await expect(
    page.getByText("A staging authority signed it, so browsers refuse it.", { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: /real certificate/ })).toHaveCount(0)
})

test("a test certificate's row fits a phone with its verb", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await mockStagingInventory(page)
  await page.goto("/proxy/certificates")
  await certRow(page, "test.example.com")
    .getByRole("button", { name: "Actions for test.example.com" })
    .click()
  const verb = page.getByRole("menuitem", { name: "Replace with a real certificate" })
  await expect(verb).toBeInViewport({ ratio: 1 })
  await page.keyboard.press("Escape")
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  ).toBe(true)
  await certRow(page, "test.example.com")
    .getByRole("link", { name: /^Open / })
    .click()
  // The command is the identity line's, not the back-link row's.
  const command = page
    .locator("[data-slot='host-identity']")
    .getByRole("button", { name: "Replace with a real certificate" })
  await expect(command).toBeInViewport({ ratio: 1 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  ).toBe(true)
})

test("with its own ACME authority the issue form names it, and quotes no Let's Encrypt limits", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/certificates/certbot", (route) =>
    json(route, certbotState({ directory: "https://ca.internal:9000/acme/acme/directory" })),
  )
  await page.goto("/proxy/certificates")
  await page.getByRole("button", { name: "Issue certificate", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(
    dialog.getByText(/goes through the whole exchange with ca\.internal:9000 and saves nothing/),
  ).toBeVisible()
  await expect(dialog.getByText(/staging authority/)).toHaveCount(0)
  await dialog.getByRole("switch", { name: /Test run first/ }).click()
  await expect(dialog.getByRole("button", { name: "Issue", exact: true })).toBeVisible()
  await expect(dialog.getByText("This counts against the rate limit")).toHaveCount(0)
})

test("with a staging authority configured nothing offers a real certificate, and the form says what it signs", async ({
  page,
}) => {
  // Three pages: the lineage, the certificate and the form.
  test.slow()
  await mockProxy(page, { included: true })
  await mockStagingInventory(page)
  await mockStagingLineage(page, { testAuthority: true })
  await page.goto("/proxy/certificates?tab=renewal")
  const lineage = page
    .getByRole("list", { name: "certbot lineages" })
    .getByRole("listitem")
    .filter({ hasText: "test.example.com" })
  await expect(lineage.getByText("test certificate")).toBeVisible()
  await expect(page.getByRole("button", { name: /real certificate/ })).toHaveCount(0)
  await page.goto("/proxy/certificates/test.example.com")
  await expect(
    page.getByText("A staging authority signed it, so browsers refuse it.", { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: /real certificate/ })).toHaveCount(0)

  await page.goto("/proxy/certificates")
  await page.getByRole("button", { name: "Issue certificate", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(
    dialog.getByText(
      /Let's Encrypt's staging authority checks you control the domain, then signs a test certificate that browsers refuse/,
    ),
  ).toBeVisible()
  await expect(dialog.getByText(/The real limit is five failures an hour/)).toHaveCount(0)
  await dialog.getByRole("switch", { name: /Test run first/ }).click()
  await expect(dialog.getByText("This issues a test certificate")).toBeVisible()
  await expect(dialog.getByText("This counts against the rate limit")).toHaveCount(0)
})

test("lineages that cannot be read say so, and the renewal reading still stands", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/certificates/certbot", (route) =>
    json(
      route,
      certbotState({
        certs: [],
        autoRenew: true,
        renewSource: "certbot.timer",
        renewUnit: undefined,
        error:
          "certbot's renewal directory could not be read: open /etc/letsencrypt/renewal: permission denied",
      }),
    ),
  )
  await page.goto("/proxy/certificates?tab=renewal")
  await expect(page.getByText("certbot's lineages could not be read")).toBeVisible()
  await expect(page.getByText(/permission denied/)).toBeVisible()
  await expect(page.getByText("certbot manages no certificates yet")).toHaveCount(0)
  await expect(renewalFact(page)).toHaveText("renewal scheduled")
})

test("a certificate in its last day reads in hours in the inventory and in its lineage alike", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const end = new Date(Date.now() + 10.5 * 3_600_000).toISOString()
  await page.route("**/api/v1/certificates/", (route) =>
    json(route, [{ ...certs[0], notAfter: end, daysLeft: 0 }]),
  )
  await page.route("**/api/v1/certificates/certbot", (route) =>
    json(route, certbotState({ certs: [certbotLineage({ expiry: end, daysLeft: 0 })] })),
  )
  await page.goto("/proxy/certificates")
  await expect(certRow(page, "app.example.com").getByText("10h left")).toBeVisible()

  await page.goto("/proxy/certificates?tab=renewal")
  const lineages = page.getByRole("list", { name: "certbot lineages" })
  await expect(lineages.getByText("10h left")).toBeVisible()
  await expect(lineages.getByText("0d left")).toHaveCount(0)
})

test("importing under a name in use asks to replace it, keeps the old pair, and offers the reload", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const shop = {
    name: "shop",
    certPath: "/etc/ssl/just-dashboard/shop/fullchain.pem",
    keyPath: "/etc/ssl/just-dashboard/shop/privkey.pem",
    certificate: { ...certs[1], name: "shop", domains: ["shop.example.com"], daysLeft: 300 },
    chainComplete: true,
    chain: ["shop.example.com", "R11"],
    replaced: true,
    warnings: [],
  }
  await page.route("**/api/v1/certificates/import/inspect", (route) =>
    json(route, {
      ...shop,
      suggestedName: "shop.example.com",
      existing: { ...certs[1], domains: ["shop.example.com"], notAfter: "2027-01-01T12:00:00Z" },
      usedBy: ["shop.conf"],
    }),
  )
  const bodies: Array<Record<string, unknown>> = []
  await page.route("**/api/v1/certificates/import", async (route) => {
    bodies.push(route.request().postDataJSON())
    return json(route, { ...shop, usedBy: ["shop.conf"] })
  })
  const reloads = await capture(page, "**/api/v1/proxy/reload", () => ({ reloaded: true }))

  await page.goto("/proxy/certificates")
  await moreVerb(page, "Import")
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Name").fill("shop")
  await dialog
    .getByLabel("Certificate")
    .fill("-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----")
  await dialog
    .getByLabel("Private key")
    .fill("-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----")
  await dialog.getByRole("button", { name: "Inspect" }).click()

  await expect(dialog.getByText("shop is already imported")).toBeVisible()
  await expect(dialog.getByText(/Served by shop.conf/)).toBeVisible()
  const replace = dialog.getByRole("button", { name: "Replace it" })
  await expect(replace).toBeDisabled()
  await dialog.getByRole("checkbox").check()
  await replace.click()
  await expect(dialog.getByText("shop was replaced")).toBeVisible()
  expect(bodies.map((b) => b.replace)).toEqual([true])

  await expect(dialog.getByText("Sites pick it up on a reload")).toBeVisible()
  await dialog.getByRole("button", { name: "Reload nginx now" }).click()
  await expect(dialog.getByText(/shop.conf serve the new one now/)).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Reload nginx" })).toHaveCount(0)
  expect(reloads).toEqual([{ kind: "nginx" }])
})

test("editing the name after an inspection asks to inspect again", async ({ page }) => {
  await mockProxy(page, { included: true })
  const imports: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/certificates/import")
      imports.push(request.method())
  })
  await page.route("**/api/v1/certificates/import/inspect", (route) =>
    json(route, {
      name: "shop",
      certPath: "/etc/ssl/just-dashboard/shop/fullchain.pem",
      keyPath: "/etc/ssl/just-dashboard/shop/privkey.pem",
      certificate: { ...certs[1], name: "shop", domains: ["shop.example.com"] },
      chainComplete: true,
      chain: ["shop.example.com"],
      replaced: true,
      warnings: [],
      suggestedName: "shop.example.com",
      usedBy: [],
    }),
  )
  await page.goto("/proxy/certificates")
  await moreVerb(page, "Import")
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Name").fill("shop")
  await dialog.getByLabel("Certificate").fill("cert")
  await dialog.getByLabel("Private key").fill("key")
  await dialog.getByRole("button", { name: "Inspect" }).click()
  await expect(dialog.getByRole("button", { name: "Replace it" })).toBeVisible()
  await dialog.getByRole("button", { name: "Back" }).click()

  await page.setViewportSize({ width: 390, height: 844 })
  await dialog.getByRole("button", { name: "Inspect" }).click()
  await expect(dialog.getByRole("button", { name: "Replace it" })).toBeDisabled()
  const back = await expectPhoneBack(dialog)
  await back.click()
  await expect(dialog.getByLabel("Name")).toHaveValue("shop")
  await expect(dialog.getByLabel("Certificate")).toHaveValue("cert")
  await expect(dialog.getByLabel("Private key")).toHaveValue("key")
  expect(imports).toEqual([])
  await dialog.getByLabel("Name").fill("shop-2")
  await expect(dialog.getByRole("button", { name: "Inspect" })).toBeVisible()
  await expect(dialog.getByText("shop is already imported")).toHaveCount(0)
})

test("the DNS issue form fits a phone with its wait field", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockShowcase(page)
  await page.goto("/proxy/certificates")
  await page.getByRole("button", { name: "Issue certificate", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Domains").fill("*.example.com")
  await dialog.getByRole("combobox", { name: "DNS provider" }).click()
  await page.getByRole("option", { name: "Cloudflare" }).click()
  await expect(dialog.getByLabel("Propagation wait")).toBeVisible()
  await expect(dialog).toBeInViewport({ ratio: 1 })
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
})

/**
 * A Docker Caddy release keeps a copy of the certificate Caddy issued, and
 * Caddy renews the one it serves, never the copy. A deployment covered by a
 * copy says who renews it instead of counting down the copy's days, and it
 * offers no link to the Certificates page, which does not list the copy.
 */
const caddyRoute: DeploymentDomainRoute = {
  hostname: "api.example.test",
  https: true,
  ownership: "managed",
  route: "served",
  servedBy: "just-dashboard-env-12.conf",
  certificate: "valid",
  certificateName: "caddy-0da2f3126af1d760c968313b",
  certificateIssuer: "E6",
  certificateRenewedBy: "caddy",
  deepLink: "/proxy/sites/just-dashboard-env-12.conf",
}
const caddyOperations = {
  ...healthyOperations,
  domains: { ...healthyOperations.domains, domains: [caddyRoute] },
}

test("a deployment domain Caddy renews says so, with no days left and no certificate link", async ({
  page,
}) => {
  await mockProject(page, { operations: caddyOperations })
  await page.goto("/deploy/7/settings/domains")

  const form = page.getByRole("form", { name: "Domains" })
  await expect(form.getByText("Certificate valid", { exact: true })).toBeVisible()
  // Who renews it is behind the reading, so the line stays one line.
  await expect(form.getByText("Renewed by Caddy", { exact: true })).toHaveCount(0)
  await form.getByText("Certificate valid", { exact: true }).hover()
  await expect(page.getByRole("tooltip")).toContainText("Renewed by Caddy.")
  await expect(page.getByText(/\bdays? left$/)).toHaveCount(0)

  await page.getByRole("button", { name: "Actions for api.example.test" }).click()
  await expect(page.getByRole("menuitem", { name: "Open the Proxy site" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Open the certificate" })).toHaveCount(0)
})

for (const width of [390, 1280, 1600]) {
  test(`the runtime page's domain row says Caddy renews it, and fits at ${width}px`, async ({
    page,
  }) => {
    await mockProject(page, { operations: caddyOperations })
    await page.routeWebSocket(/\/api\/v1\/docker\/containers\/.*\/stats\/stream/, () => {})
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/deploy/7/runtime")
    const domains = page.getByRole("list", { name: "Deployment domains" })
    const renewed = domains.getByText("Renewed by Caddy", { exact: true })
    await expect(renewed).toBeVisible()
    await expect(domains.getByText(/\bdays? left$/)).toHaveCount(0)
    // The reading sits in a fixed column on a wide row; it must not run out of it.
    expect(
      await renewed.evaluate((element) => {
        const reading = element.parentElement!.getBoundingClientRect()
        const column = element.parentElement!.parentElement!.getBoundingClientRect()
        return (
          element.getBoundingClientRect().right <= column.right + 1 &&
          reading.right <= column.right + 1
        )
      }),
    ).toBe(true)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
}

/** A host whose certbot.timer is active and whose last run failed on app.example.com. */
async function mockFailingRenewal(page: Page, overrides: Record<string, unknown> = {}) {
  await page.route("**/api/v1/certificates/certbot", (route) =>
    json(
      route,
      certbotState({
        autoRenew: true,
        renewSource: "certbot.timer",
        renewUnit: undefined,
        health: renewalHealth(),
        certs: [
          certbotLineage({
            lastFailure: { lineage: "app.example.com", reason: "Some challenges have failed." },
          }),
        ],
        ...overrides,
      }),
    ),
  )
}

test("an active timer whose last run failed reads failing, with certbot's reason on the certificate", async ({
  page,
}, testInfo) => {
  await mockProxy(page, { included: true })
  await mockFailingRenewal(page)
  await page.goto("/proxy/certificates?tab=renewal")

  await expect(renewalFact(page)).toHaveText("renewal failing")
  await expect(renewalFact(page)).toHaveAttribute(
    "title",
    /^last run (yesterday )?\d\d:\d\d · 1 failed$/,
  )

  const notice = page.locator("[data-slot=notice]").filter({ hasText: "The last renewal failed" })
  await expect(notice).toContainText(/certbot\.service exited 1 (yesterday )?at \d\d:\d\d\./)
  await expect(notice).toContainText("app.example.com: Some challenges have failed.")

  const lineages = page.getByRole("list", { name: "certbot lineages" })
  await expect(
    lineages.getByText("Last renewal failed: Some challenges have failed."),
  ).toBeVisible()
  // How to check a fix comes out of the menu.
  await expect(lineages.getByRole("button", { name: "Dry run", exact: true })).toBeVisible()
  await expect(lineages.getByText("Renews with")).toBeVisible()

  await page.screenshot({ path: testInfo.outputPath("renewal-failing.png") })
  await lineages.getByRole("button", { name: "Show log", exact: true }).click()
  // Each run as certbot printed it, in the Renewal view rather than a sheet.
  const runs = page.getByRole("region", { name: "Renewal runs" })
  await expect(runs).toBeInViewport()
  await expect(runs.getByRole("region")).toHaveCount(2)
  const newest = runs.getByRole("region").first()
  await expect(
    newest.getByText(
      "Failed to renew certificate app.example.com with error: Some challenges have failed.",
    ),
  ).toHaveClass(/text-destructive/)
  await expect(newest.getByText("Starting certbot.service - Certbot...")).toHaveClass(
    /text-muted-foreground/,
  )
  await expect(newest.getByText("failed", { exact: true })).toBeVisible()
})

test("with animations paused, Show log brings the runs in at once rather than gliding", async ({
  page,
}) => {
  // A glide asked for by hand overrides the page's own rule for reduced
  // motion, so this one glided on a paused page (A11Y-17).
  await page.addInitScript(() => {
    localStorage.setItem("just-dashboard.motion", "paused")
    const asked: (ScrollBehavior | undefined)[] = []
    const scroll = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (
      this: Element,
      options?: boolean | ScrollIntoViewOptions,
    ) {
      if (this.id === "renewal-runs")
        asked.push(typeof options === "object" ? options.behavior : undefined)
      return scroll.call(this, options)
    }
    ;(window as unknown as { asked: typeof asked }).asked = asked
  })
  await mockProxy(page, { included: true })
  await mockFailingRenewal(page)
  await page.goto("/proxy/certificates?tab=renewal")
  await expect(page.locator("html")).toHaveAttribute("data-motion", "paused")

  const lineages = page.getByRole("list", { name: "certbot lineages" })
  await lineages.getByRole("button", { name: "Show log", exact: true }).click()
  await expect(page.getByRole("region", { name: "Renewal runs" })).toBeInViewport()
  expect(await page.evaluate(() => (window as unknown as { asked: unknown[] }).asked)).toEqual([
    "instant",
  ])
})

test("a failure renewed since reads recovered, and a passing run healthy until the next", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockFailingRenewal(page, {
    health: renewalHealth({
      state: "recovered",
      failures: [
        { lineage: "app.example.com", reason: "Some challenges have failed.", renewedSince: true },
      ],
    }),
    certs: [certbotLineage()],
  })
  await page.goto("/proxy/certificates?tab=renewal")
  await expect(renewalFact(page)).toHaveText("renewal recovered")
  await expect(page.getByText("The last renewal failed")).toHaveCount(0)
  await expect(page.getByText("renewed since", { exact: true })).toBeVisible()
  await expect(page.getByText("Last renewal failed:")).toHaveCount(0)

  await mockFailingRenewal(page, {
    health: renewalHealth({ state: "ok", exitStatus: 0, failures: [] }),
    certs: [certbotLineage()],
  })
  await page.reload()
  await expect(renewalFact(page)).toHaveText("renewal healthy")
  await expect(renewalFact(page)).toHaveAttribute("title", /^next run (tomorrow )?\d\d:\d\d$/)
  await expect(page.getByText(/^Last run (yesterday )?\d\d:\d\d passed$/)).toBeVisible()
})

test("Run now starts the timer's service, holds every certbot verb while it runs, and reads the record again after", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockFailingRenewal(page)
  const stream = await holdJobStreams(page)
  const running = certbotJob({
    kind: "certbot.renewal",
    title: "Running certbot.service",
    target: "certbot.service",
  })
  const runs = await capture(page, "**/api/v1/certificates/renewal/run", () => running)
  let reads = 0
  page.on("request", (request) => {
    if (request.url().endsWith("/api/v1/certificates/certbot")) reads++
  })
  await page.goto("/proxy/certificates?tab=renewal")
  await expect(page.getByText("The last renewal failed")).toBeVisible()
  const before = reads

  await page.getByRole("button", { name: "Run now", exact: true }).click()
  await expect.poll(() => runs.length).toBe(1)
  await expect(page.getByText("Running…", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Run now", exact: true })).toBeDisabled()
  const lineages = page.getByRole("list", { name: "certbot lineages" })
  await expect(lineages.getByRole("button", { name: "Renew", exact: true })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Renew all due" })).toBeDisabled()

  // It failed again: the record is read again all the same.
  stream.finish({
    ...running,
    status: "failed",
    error: "certbot.service failed to renew app.example.com: Some challenges have failed.",
    endedAt: now,
  })
  await expect(page.getByRole("button", { name: "Run now", exact: true })).toBeEnabled()
  await expect.poll(() => reads).toBeGreaterThan(before)
})

test("the reload switch installs the hook, and removing it asks first", async ({ page }) => {
  await mockProxy(page, { included: true })
  let hook = reloadHook("missing")
  await page.route("**/api/v1/certificates/certbot", (route) =>
    json(
      route,
      certbotState({
        autoRenew: true,
        renewSource: "certbot.timer",
        renewUnit: undefined,
        health: renewalHealth({ state: "ok", exitStatus: 0, failures: [] }),
        certs: [
          certbotLineage({
            authenticator: "webroot",
            installer: undefined,
            webroots: ["/var/www/app"],
          }),
        ],
        reloadHook: hook,
      }),
    ),
  )
  const calls: string[] = []
  await page.route("**/api/v1/certificates/renewal-hook", async (route) => {
    calls.push(route.request().method())
    hook = reloadHook(route.request().method() === "DELETE" ? "missing" : "installed")
    await json(route, hook)
  })
  await page.goto("/proxy/certificates?tab=renewal")

  const lineages = page.getByRole("list", { name: "certbot lineages" })
  await expect(lineages.getByText("/var/www/app")).toBeVisible()
  const option = page.getByRole("switch", { name: "Reload nginx after every renewal" })
  await expect(option).not.toBeChecked()
  await expect(
    page.getByText(
      "certbot reloads nginx itself only for certificates issued through nginx. 1 of 1 here is not.",
    ),
  ).toBeVisible()
  await option.click()
  await expect(page.getByText("nginx reloads after every renewal")).toBeVisible()
  await expect(option).toBeChecked()
  await expect(
    page.getByText(/certbot runs 50-just-dashboard-reload-nginx after each renewal/),
  ).toBeVisible()

  await option.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("Stop reloading nginx after renewals")).toBeVisible()
  await dialog.getByRole("button", { name: "Remove the hook" }).click()
  await expect(option).not.toBeChecked()
  expect(calls).toEqual(["PUT", "DELETE"])
})

test("a hook changed by hand offers its restore, and somebody else's file is left alone", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let state = reloadHook("modified", ["reload-haproxy"])
  await page.route("**/api/v1/certificates/certbot", (route) =>
    json(route, certbotState({ reloadHook: state })),
  )
  const calls = await capture(page, "**/api/v1/certificates/renewal-hook", () => {
    state = reloadHook("installed", ["reload-haproxy"])
    return state
  })
  await page.goto("/proxy/certificates?tab=renewal")
  await expect(page.getByText(/was changed by hand, or is no longer executable/)).toBeVisible()
  await expect(page.getByText(/certbot also runs reload-haproxy after each renewal/)).toBeVisible()
  await page.getByRole("button", { name: "Restore the hook" }).click()
  await expect(page.getByText("The hook is restored")).toBeVisible()
  expect(calls).toHaveLength(1)
  await expect(page.getByRole("button", { name: "Restore the hook" })).toHaveCount(0)

  state = reloadHook("foreign")
  await page.reload()
  await expect(
    page.getByRole("switch", { name: "Reload nginx after every renewal" }),
  ).toBeDisabled()
  await expect(page.getByText(/is not this dashboard's file, so it is left as it is/)).toBeVisible()
})

test("a lineage reports whether the configured renewal can run", async ({ page }) => {
  await mockProxy(page, { included: true })
  const reason =
    "certbot renews it with the dns-cloudflare plugin, which the host's, certbot 2.11.0 does not have."
  await page.route("**/api/v1/certificates/certbot", (route) =>
    json(
      route,
      certbotState({
        autoRenew: true,
        renewSource: "certbot.timer",
        renewUnit: undefined,
        health: renewalHealth({ state: "ok", exitStatus: 0, failures: [] }),
        certs: [
          certbotLineage({
            authenticator: "dns-cloudflare",
            installer: undefined,
            dnsProvider: "Cloudflare",
            willFail: [reason],
          }),
        ],
      }),
    ),
  )
  await page.goto("/proxy/certificates?tab=renewal")
  const lineages = page.getByRole("list", { name: "certbot lineages" })
  await expect(lineages.getByText("The next renewal will fail")).toBeVisible()
  await expect(lineages.getByText(reason)).toBeVisible()
  await expect(lineages.getByText("Cloudflare", { exact: true })).toBeVisible()
  await expect(lineages.getByRole("button", { name: "Dry run", exact: true })).toBeVisible()
})

// The DNS challenge providers are a list of choices, each one row of one
// height. A plugin that is not installed is the expected answer for a
// provider nobody chose, so it is not said there; only a provider with a
// token saved, or one a lineage renews through, says where it stands, and
// those stand first.
for (const viewport of [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`the DNS providers are one compact list at ${viewport.width}, with state only where one is used`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    await mockProxy(page, { included: true })
    const provider = (key: string, name: string, over: object = {}) => ({
      key,
      name,
      plugin: `dns-${key}`,
      installed: false,
      hasCredentials: false,
      defaultWait: 30,
      credentials: "",
      ...over,
    })
    await page.route("**/api/v1/certificates/dns-providers", (route) =>
      json(route, [
        provider("route53", "Route 53"),
        provider("cloudflare", "Cloudflare", { installed: true, hasCredentials: true }),
        provider("digitalocean", "DigitalOcean"),
        provider("gandi", "Gandi"),
        provider("ovh", "OVH"),
      ]),
    )
    await page.route("**/api/v1/certificates/certbot", (route) =>
      json(
        route,
        certbotState({
          certs: [
            certbotLineage({
              authenticator: "dns-ovh",
              installer: undefined,
              dnsProvider: "OVH",
            }),
          ],
        }),
      ),
    )
    await page.goto("/proxy/certificates?tab=dns")
    const panel = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "DNS challenge providers" }) })
    const rows = panel.locator("[data-slot=dns-provider]")
    await expect(rows).toHaveCount(5)
    // The two somebody uses first, in the server's order; the rest under them.
    await expect(rows.nth(0)).toContainText("Cloudflare")
    await expect(rows.nth(0)).toContainText("credentials saved")
    await expect(rows.nth(1)).toContainText("OVH")
    // Used by a lineage and its plugin is missing: the one amber line.
    await expect(rows.nth(1)).toContainText("plugin missing")
    await expect(panel.getByText("plugin missing")).toHaveCount(1)
    await expect(panel.getByText("no credentials")).toHaveCount(0)
    for (const index of [2, 3, 4]) {
      await expect(rows.nth(index)).not.toContainText("plugin")
      await expect(rows.nth(index)).not.toContainText("credentials")
    }
    await panel.scrollIntoViewIfNeeded()
    await risen(page)
    // A name is what a row is found by: none is cut short by what stands
    // beside it, in the narrow column a laptop gives this panel or on a phone.
    for (const row of await rows.all()) {
      const name = row.locator("[data-slot=dns-provider-name]")
      expect(
        await name.evaluate((node) => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth),
        `${await name.textContent()} is cut short`,
      ).toBe(true)
    }
    const boxes = await Promise.all((await rows.all()).map((row) => row.boundingBox()))
    expect(boxes.map((box) => Math.round(box!.height))).toEqual([48, 48, 48, 48, 48])
    // Rows of one height directly under one another: the hairline between two
    // is inside the lower row's box, so the pitch is the height.
    expect(boxes.slice(1).map((box, index) => Math.round(box!.y - boxes[index]!.y))).toEqual([
      48, 48, 48, 48,
    ])
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
}

test("a read-only account reads the failure, with nothing to press", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockFailingRenewal(page)
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/certificates?tab=renewal")
  await expect(page.getByText("The last renewal failed")).toBeVisible()
  await expect(page.getByText("Last renewal failed: Some challenges have failed.")).toBeVisible()
  for (const name of ["Run now", "Show log", "Dry run", "Renew"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0)
  }
  await expect(page.getByRole("switch", { name: "Reload nginx after every renewal" })).toHaveCount(
    0,
  )
})

test("the failing renewal, its lineage and the switch fit a phone", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await mockFailingRenewal(page, {
    certs: [
      certbotLineage({
        authenticator: "webroot",
        installer: undefined,
        webroots: ["/var/www/static", "/srv/very/long/path/to/the/public/folder/of/an/application"],
        lastFailure: {
          lineage: "app.example.com",
          reason:
            "The manual plugin is not working; there may be problems with your existing configuration. The error was: PluginError('An authentication script must be provided with --manual-auth-hook when using the manual plugin non-interactively.')",
        },
        willFail: [
          "It was issued by hand with the manual plugin, which renews unattended only with an auth hook, and it has none.",
        ],
      }),
    ],
  })
  await page.goto("/proxy/certificates?tab=renewal")
  await page.getByText("The last renewal failed").scrollIntoViewIfNeeded()
  await expect(page.getByText("The last renewal failed")).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath("renewal-record-phone.png") })
  await expect(page.getByRole("switch", { name: "Reload nginx after every renewal" })).toBeVisible()
  const overflow = await page
    .locator("[data-slot='page']")
    .evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  const lineages = page.getByRole("list", { name: "certbot lineages" })
  // Each webroot folder wraps inside the lineage's row: the page not
  // scrolling sideways says nothing when an ancestor clips what overflows.
  const folders = lineages.locator("code")
  await expect(folders).toHaveCount(2)
  await expect(folders.last()).toHaveText(
    "/srv/very/long/path/to/the/public/folder/of/an/application",
  )
  for (const folder of await folders.all()) {
    expect(
      await folder.evaluate((el) => {
        const row = el.closest("li")!.getBoundingClientRect()
        const box = el.getBoundingClientRect()
        return {
          overflow: el.scrollWidth - el.clientWidth,
          inside: box.left >= row.left - 1 && box.right <= row.right + 1,
        }
      }),
    ).toEqual({ overflow: 0, inside: true })
  }
  const showLog = lineages.getByRole("button", { name: "Show log", exact: true })
  await showLog.scrollIntoViewIfNeeded()
  await expect(showLog).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath("renewal-phone.png"), fullPage: true })
  await showLog.click()
  const runs = page.getByRole("region", { name: "Renewal runs" })
  await expect(runs).toBeInViewport()
  const runsOverflow = await runs.evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(runsOverflow).toBeLessThanOrEqual(1)
  await page.screenshot({ path: testInfo.outputPath("renewal-log-phone.png") })
})

test("a completed renewal retains its hook failure and native output", async ({
  page,
}, testInfo) => {
  await mockProxy(page, { included: true })
  const output =
    "nginx -t failed, so nginx was not reloaded for /etc/letsencrypt/live/app.example.com"
  await mockFailingRenewal(page, {
    health: renewalHealth({
      state: "ok",
      exitStatus: 0,
      failures: [],
      hookFailures: [
        {
          kind: "deploy-hook",
          command: "/etc/letsencrypt/renewal-hooks/deploy/50-just-dashboard-reload-nginx",
          code: 1,
          output,
        },
      ],
    }),
    certs: [certbotLineage({ servedBy: ["app.example.com"] })],
    reloadHook: reloadHook("installed"),
  })
  await page.goto("/proxy/certificates?tab=renewal")
  await expect(renewalFact(page)).toHaveText("renewal hook failed")
  const notice = page.locator("[data-slot=notice]").filter({ hasText: "A renewal hook failed" })
  await expect(notice).toContainText(
    /certbot\.service passed (yesterday )?at \d\d:\d\d, but certbot only warns when a hook it runs fails\./,
  )
  await expect(page.getByRole("list", { name: "Failed hooks" })).toHaveText(
    `deploy-hook 50-just-dashboard-reload-nginx exited 1: ${output}`,
  )
  await expect(page.getByText(/^Last run .* passed$/)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Run now", exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("renewal-hook-failed.png") })

  // The hook's words are a long line of paths: on a phone they wrap.
  await page.setViewportSize({ width: 390, height: 844 })
  const failed = page.getByRole("list", { name: "Failed hooks" })
  await failed.scrollIntoViewIfNeeded()
  await expect(failed).toBeInViewport({ ratio: 1 })
  expect(await failed.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const overflow = await page
    .locator("[data-slot='page']")
    .evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  await page.screenshot({ path: testInfo.outputPath("renewal-hook-failed-phone.png") })
  await page.setViewportSize({ width: 1280, height: 900 })
})

test("recent renewal runs wrap in the renewal schedule, each told apart by its time, and Renew all due stays inside it", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockProxy(page, { included: true })
  await mockFailingRenewal(page)
  const run = (hoursAgo: number) =>
    certbotJob({
      id: `run-${hoursAgo}`,
      kind: "certbot.renewal",
      title: "Running certbot.service",
      target: "certbot.service",
      status: "failed",
      startedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
    })
  await page.route("**/api/v1/jobs/", (route) => json(route, [run(1), run(2), run(3), run(4)]))
  await page.goto("/proxy/certificates?tab=renewal")

  const chips = page.getByRole("button", { name: /^certbot\.service \d\d:\d\d$/ })
  await expect(chips).toHaveCount(4)
  const labels = await chips.allTextContents()
  expect(new Set(labels).size).toBe(4)
  const renewAll = page.getByRole("button", { name: "Renew all due" })
  await expect(renewAll).toBeVisible()
  const panel = renewAll.locator("xpath=ancestor::*[@data-slot='panel'][1]")
  const right = (await panel.boundingBox())!.x + (await panel.boundingBox())!.width
  for (const element of [renewAll, ...(await chips.all())]) {
    const box = (await element.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(right + 1)
  }
  const overflow = await page
    .locator("[data-slot='page']")
    .evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  await page.screenshot({ path: testInfo.outputPath("renewal-recent-1280.png") })
})

test("a failed renewal says where validation failed and whose it is to fix", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockFailingRenewal(page, {
    health: renewalHealth({
      problems: [
        {
          stage: "connect",
          stageTitle: "Reaching port 80",
          owner: "A firewall in front of port 80: this host's or the provider's",
          domain: "app.example.com",
          address: "203.0.113.5",
          here: true,
          detail:
            "203.0.113.5: Fetching http://app.example.com/.well-known/acme-challenge/x1: Timeout during connect (likely firewall problem)",
          action:
            "The authority's connection went unanswered: open port 80 to the internet in the host firewall and any provider firewall or security group.",
          links: [
            { label: "The host firewall", href: "/network/firewall" },
            { label: "Check from outside", href: "/network/external" },
          ],
        },
        {
          stage: "dns",
          stageTitle: "Name resolution",
          owner: "The DNS provider or registrar",
          domain: "www.example.com",
          detail: "DNS problem: NXDOMAIN looking up A for www.example.com",
          action:
            "Create an A or AAAA record for the name pointing at this server, then try again.",
          links: [
            { label: "Look the name up", href: "/network/tools?tool=dns&target=www.example.com" },
          ],
        },
      ],
    }),
  })
  await page.goto("/proxy/certificates?tab=renewal")
  const where = page.getByRole("region", { name: "Where it failed" })
  await expect(where).toBeVisible()
  const connect = where.getByRole("listitem").filter({ hasText: "app.example.com" })
  await expect(connect).toContainText("Reaching port 80 — A firewall in front of port 80")
  await expect(connect).toContainText("203.0.113.5 (this host): Fetching http://app.example.com/")
  await expect(connect).toContainText("Timeout during connect (likely firewall problem)")
  await expect(connect.getByRole("link", { name: "The host firewall" })).toHaveAttribute(
    "href",
    "/network/firewall",
  )
  const dns = where.getByRole("listitem").filter({ hasText: "www.example.com" })
  await expect(dns).toContainText("Name resolution — The DNS provider or registrar")
  await expect(dns.getByRole("link", { name: "Look the name up" })).toHaveAttribute(
    "href",
    "/network/tools?tool=dns&target=www.example.com",
  )
})

test("a failed issuance says where validation failed, read from the job's own output", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const failed = certbotJob({
    id: "job-issue",
    kind: "certbot.issue",
    title: "Test issuance for app.example.com",
    target: "app.example.com",
    status: "failed",
    exitCode: 1,
    endedAt: now,
  })
  await capture(page, "**/api/v1/certificates/issue", () => failed)
  const asked: string[] = []
  await page.route("**/api/v1/certificates/jobs/*/diagnosis", (route) => {
    asked.push(new URL(route.request().url()).pathname)
    return json(route, {
      job: "job-issue",
      status: "failed",
      problems: [
        {
          stage: "challenge",
          stageTitle: "Serving the challenge file",
          owner: "The web server answering the name on port 80",
          domain: "app.example.com",
          address: "198.51.100.7",
          here: false,
          detail:
            "198.51.100.7: Invalid response from http://app.example.com/.well-known/acme-challenge/x1: 404",
          action:
            "The authority reached a web server that did not serve the challenge file: the name may land on another site, a redirect may leave the path, or the webroot may be another folder.",
          links: [
            { label: "Which site answers the name", href: "/proxy/sites" },
            {
              label: "Ask the challenge path yourself",
              href: "/network/tools?tool=http&target=http%3A%2F%2Fapp.example.com%2F.well-known%2Facme-challenge%2Ftest",
            },
          ],
        },
      ],
    })
  })
  await page.goto("/proxy/certificates?tab=renewal")
  await page.getByRole("button", { name: "Issue certificate", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Domains").fill("app.example.com")
  await dialog.getByLabel("Contact email").fill("ops@example.com")
  await dialog.getByRole("radio", { name: "A folder", exact: true }).click()
  await dialog.getByRole("button", { name: "Run the test" }).click()

  const where = page.getByRole("region", { name: "Where it failed" })
  await expect(where).toBeVisible()
  await expect(where).toContainText(
    "Serving the challenge file — The web server answering the name on port 80",
  )
  await expect(where).toContainText("198.51.100.7 (not this host): Invalid response from")
  await expect(where.getByRole("link", { name: "Which site answers the name" })).toHaveAttribute(
    "href",
    "/proxy/sites",
  )
  await expect(where.getByRole("link", { name: "Ask the challenge path yourself" })).toBeVisible()
  expect(asked).toEqual(["/api/v1/certificates/jobs/job-issue/diagnosis"])
})
