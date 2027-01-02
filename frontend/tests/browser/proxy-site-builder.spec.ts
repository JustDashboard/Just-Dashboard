import { choosePageView } from "./page-views"
import { expect, test, type Page, type Route, type WebSocketRoute } from "@playwright/test"
import { certbotJob } from "./fixtures/proxy/certs"
import {
  LINKED_ELSEWHERE,
  legacySpec,
  runningContainers,
  sitePreview,
  siteResult,
  siteSpec,
} from "./fixtures/proxy/siteform"
import { json, mockProxy, ports, user, vhosts } from "./proxy-fixtures"
import { expectTextFits } from "./text-fit"
import { expectPhoneScreen } from "./phone-screen"

/**
 * The site form, checked for what it sends and what it then says.
 *
 * Each of these was a way the form told an operator something that was not
 * true: a site typed as app.example.com saved as "a", a disabled site
 * switched back on by an edit, a site nginx ignores reported as live, and a
 * saved site whose reload failed reported as not applied.
 *
 * A new site is made in three steps on its own page. An existing one is
 * edited on its own page, as its Settings view: the same fields, split
 * across parts, with the saves on one floating bar.
 */

/** Every body the form posts to one endpoint, answered by `answer`. */
async function capture(
  page: Page,
  url: string,
  answer: (route: Route, body: Record<string, unknown>, index: number) => Promise<void> | void,
) {
  const bodies: Record<string, unknown>[] = []
  await page.route(url, async (route) => {
    const body = route.request().postDataJSON()
    bodies.push(body)
    await answer(route, body, bodies.length - 1)
  })
  return bodies
}

/** Closes a form with edits in it, answering the question it asks first. */
async function discard(page: Page) {
  await flow(page).getByRole("link", { name: "Sites", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Discard changes?" })
    .getByRole("button", { name: "Discard" })
    .click()
  await expect(page).toHaveURL(/\/proxy\/sites$/)
}

/**
 * A site's Settings, as everything a check reads or presses: the column of
 * fields and the floating bar that saves it, which is drawn in the same
 * content area rather than inside the column.
 */
const settings = (page: Page) => page.locator('[data-slot="sidebar-inset"]')

/** Opens one part of a site's Settings by its name in the strip. */
async function part(page: Page, name: string) {
  const nav = page.getByRole("navigation", { name: "Parts of the settings" })
  await expect(nav).toBeVisible()
  const picker = nav.getByRole("combobox", { name: "Settings section" })
  if (await picker.isVisible()) {
    await picker.click()
    await page.getByRole("option", { name: new RegExp(`^${name}`) }).click()
  } else {
    await nav.getByRole("link", { name: new RegExp(`^${name}`) }).click()
  }
}

/** The strip at the head of Settings that says what is unsaved. */
const unsaved = (page: Page) => page.getByRole("region", { name: "Unsaved changes" })

const flow = (page: Page) => page.locator('[data-slot="page"][data-register="flow"]')
const action = (page: Page, name: string) =>
  flow(page).locator('[data-slot="flow-actions"]').getByRole("button", { name, exact: true })
async function routing(page: Page) {
  await action(page, "Continue").click()
  await expect(flow(page).getByRole("heading", { level: 1 })).toHaveText("Where will it answer?")
}
async function review(page: Page) {
  await action(page, "Review").click()
  await expect(flow(page).getByRole("heading", { level: 1 })).toHaveText("What will go live?")
}
async function back(page: Page) {
  await action(page, "Back").click()
}
async function advanced(page: Page) {
  await flow(page)
    .getByRole("button", { name: /^Access and advanced settings/ })
    .click()
}

async function openNewSite(page: Page, step: "kind" | "routing" = "routing") {
  await page.goto("/proxy/sites")
  await page.getByRole("button", { name: "New site", exact: true }).click()
  await expect(flow(page).getByRole("heading", { level: 1 })).toHaveText("What will it serve?")
  if (step === "routing") await routing(page)
  return flow(page)
}

test("a new site is named after the domain typed, not after its first letter", async ({ page }) => {
  await mockProxy(page, { included: true })
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route, body) =>
    json(route, siteResult({ name: (body.spec as { name: string }).name })),
  )
  const sheet = await openNewSite(page)
  // One key at a time, as a person types: fill() sends one change and never
  // saw the name freeze on the first character.
  await sheet
    .getByRole("textbox", { name: "Domains" })
    .pressSequentially("shop.example.com www.shop.example.com")
  await sheet.getByRole("switch", { name: "Serve over HTTPS" }).click()
  await expect(sheet.getByLabel("File name")).toHaveValue("shop.example.com")
  await expect(
    sheet.getByText("Saved as /etc/nginx/sites-available/shop.example.com"),
  ).toBeVisible()
  await expect(sheet.getByLabel("Certificate", { exact: true })).toHaveValue(
    "/etc/letsencrypt/live/shop.example.com/fullchain.pem",
  )

  await review(page)
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("shop.example.com is live")).toBeVisible()
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({
    enable: "enable",
    overwrite: false,
    reload: true,
    spec: {
      name: "shop.example.com",
      domains: ["shop.example.com", "www.shop.example.com"],
      certPath: "/etc/letsencrypt/live/shop.example.com/fullchain.pem",
      keyPath: "/etc/letsencrypt/live/shop.example.com/privkey.pem",
    },
  })
})

test("a certificate path typed by hand stays while the domains change", async ({ page }) => {
  await mockProxy(page, { included: true })
  const sheet = await openNewSite(page)
  const domains = sheet.getByRole("textbox", { name: "Domains" })
  await domains.pressSequentially("*.example.com")
  await sheet.getByRole("switch", { name: "Serve over HTTPS" }).click()
  // A wildcard is certified for its parent zone.
  await expect(sheet.getByLabel("Private key", { exact: true })).toHaveValue(
    "/etc/letsencrypt/live/example.com/privkey.pem",
  )
  await sheet.getByLabel("Certificate", { exact: true }).fill("/etc/ssl/wildcard.pem")
  await domains.fill("")
  await domains.pressSequentially("shop.example.com")
  await expect(sheet.getByLabel("Certificate", { exact: true })).toHaveValue(
    "/etc/ssl/wildcard.pem",
  )
  await expect(sheet.getByLabel("Private key", { exact: true })).toHaveValue(
    "/etc/letsencrypt/live/shop.example.com/privkey.pem",
  )
  await expect(sheet.getByLabel("File name")).toHaveValue("shop.example.com")
  // And the way back to the domain's own certificate.
  await sheet.getByRole("button", { name: "Use the domain’s certificate" }).click()
  await expect(sheet.getByLabel("Certificate", { exact: true })).toHaveValue(
    "/etc/letsencrypt/live/shop.example.com/fullchain.pem",
  )
  await expect(sheet.getByRole("button", { name: "Use the domain’s certificate" })).toHaveCount(0)
})

test("HSTS reaches the server only with TLS", async ({ page }) => {
  await mockProxy(page, { included: true })
  const previews = await capture(page, "**/api/v1/proxy/sites/preview", (route, body) =>
    json(route, { content: `# ${(body.spec as { name: string }).name}\n`, warnings: [] }),
  )
  const sheet = await openNewSite(page)
  await sheet.getByRole("textbox", { name: "Domains" }).fill("plain.example.com")
  await expect.poll(() => previews.length).toBeGreaterThan(0)
  expect(previews.at(-1)).toMatchObject({ spec: { tls: false, hsts: false } })

  const before = previews.length
  await sheet.getByRole("switch", { name: "Serve over HTTPS" }).click()
  await expect.poll(() => previews.length).toBeGreaterThan(before)
  expect(previews.at(-1)).toMatchObject({ spec: { tls: true, hsts: true } })
  await expect(sheet.getByRole("switch", { name: "HSTS" })).toBeChecked()
})

/**
 * legacy.example.com, disabled, as the host reports it: in the listing, read
 * back into the form and in every preview.
 */
async function disableLegacy(
  page: Page,
  preview: Record<string, unknown> = {},
  read: Record<string, unknown> = {},
) {
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    json(
      route,
      vhosts.map((v) => (v.name === "legacy.example.com" ? { ...v, enabled: false } : v)),
    ),
  )
  await page.route("**/api/v1/proxy/sites/legacy.example.com", (route) =>
    json(route, {
      spec: legacySpec,
      managed: true,
      content: "",
      warnings: [],
      enabled: false,
      ...read,
    }),
  )
  await page.route("**/api/v1/proxy/sites/preview", (route) =>
    json(route, sitePreview(route.request().postDataJSON().spec, { enabled: false, ...preview })),
  )
}

async function openLegacy(page: Page) {
  await page.goto("/proxy/sites/legacy.example.com?tab=settings")
  const sheet = settings(page)
  await expect(sheet.getByRole("textbox", { name: "Domains" })).toHaveValue("legacy.example.com")
  return sheet
}

const LEGACY = {
  name: "legacy.example.com",
  path: "/etc/nginx/sites-available/legacy.example.com",
}

const passed = { valid: true, output: "", command: "nginx -t", diagnostics: [] }

test("a disabled site is saved as it is, or enabled on purpose", async ({ page }) => {
  await mockProxy(page, { included: true })
  await disableLegacy(page)
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route, body) =>
    json(
      route,
      body.enable === "enable"
        ? siteResult({ ...LEGACY, validation: passed })
        : siteResult({
            ...LEGACY,
            enabled: false,
            testedAsEnabled: true,
            validation: passed,
            reloaded: false,
          }),
    ),
  )
  const sheet = await openLegacy(page)
  // A path written with root says where its files really come from.
  await part(page, "Paths")
  await expect(sheet.getByText("/srv/legacy/static", { exact: true })).toBeVisible()
  await expect(
    sheet.getByText(
      "Disabled. nginx tests it as if enabled, and it stays off until you enable it.",
    ),
  ).toBeVisible()
  // "Save and reload" enabled nothing and reloaded for a file nginx does
  // not read.
  await expect(sheet.getByRole("button", { name: "Save and reload" })).toHaveCount(0)
  await expect(sheet.getByRole("button", { name: "Save only" })).toHaveCount(0)

  await sheet.getByRole("button", { name: "Save (stays disabled)" }).click()
  await expect(page.getByText("legacy.example.com saved", { exact: true })).toBeVisible()
  await expect(
    page.getByText("nginx tested it as if enabled. It stays disabled until it is enabled."),
  ).toBeVisible()
  // Settings stay where they are after a save, on the part that was open.
  await expect(page).toHaveURL(/tab=settings&view=paths$/)
  expect(saved[0]).toMatchObject({ enable: "keep", overwrite: true, reload: false })
  expect((saved[0].spec as { locations: unknown[] }).locations).toEqual([
    { path: "/static", root: "/srv/legacy", rootMode: "root", spa: false, webSockets: false },
  ])

  const again = await openLegacy(page)
  await again.getByRole("button", { name: "Save and enable" }).click()
  await expect(page.getByText("legacy.example.com is live")).toBeVisible()
  expect(saved[1]).toMatchObject({ enable: "enable", overwrite: true, reload: true })
  expect(saved[1]).not.toHaveProperty("allowConflict")
})

test("a disabled site nginx would refuse enabled is saved, and says where", async ({ page }) => {
  await mockProxy(page, { included: true })
  await disableLegacy(page)
  await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(
      route,
      siteResult({
        ...LEGACY,
        enabled: false,
        testedAsEnabled: true,
        reloaded: false,
        validation: {
          valid: false,
          command: "nginx -t",
          output:
            'nginx: [emerg] unknown directive "frobnicate" in /etc/nginx/sites-enabled/legacy.example.com:14\nnginx: configuration file /etc/nginx/nginx.conf test failed',
          diagnostics: [
            {
              level: "emerg",
              message: 'unknown directive "frobnicate"',
              file: LEGACY.path,
              line: 14,
            },
          ],
        },
      }),
    ),
  )
  const sheet = await openLegacy(page)
  await sheet.getByRole("button", { name: "Save (stays disabled)" }).click()
  await expect(
    page.getByText("legacy.example.com saved; enabling it would fail nginx's test"),
  ).toBeVisible()
  await expect(
    page.getByText(
      'Line 14: unknown directive "frobnicate". It stays disabled until it is enabled.',
    ),
  ).toBeVisible()
  await expect(page.getByText("Not applied")).toHaveCount(0)
})

test("a disabled site's name conflict is what enabling it would meet", async ({ page }) => {
  await mockProxy(page, { included: true })
  await disableLegacy(page)
  await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(
      route,
      siteResult({
        ...LEGACY,
        enabled: false,
        testedAsEnabled: true,
        reloaded: false,
        validation: passed,
        conflicts: [
          {
            domain: "legacy.example.com",
            listen: "0.0.0.0:80",
            site: "app.example.com",
            effect: "ignored",
          },
        ],
      }),
    ),
  )
  const sheet = await openLegacy(page)
  await sheet.getByRole("button", { name: "Save (stays disabled)" }).click()
  await expect(
    page.getByText("legacy.example.com saved with a name conflict once enabled"),
  ).toBeVisible()
  await expect(
    page.getByText(
      "Enabled, its claim to legacy.example.com on 0.0.0.0:80 would be ignored: nginx answers it from app.example.com. It stays disabled until it is enabled.",
    ),
  ).toBeVisible()
})

test("enabling a disabled site over a name another site serves asks first", async ({ page }) => {
  await mockProxy(page, { included: true })
  await disableLegacy(page)
  const refusal =
    "Saving anyway takes legacy.example.com on 0.0.0.0:80 from app.example.com, since nginx reads this site first."
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route, body, index) =>
    index === 0
      ? route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "name_conflict", message: refusal } }),
        })
      : json(
          route,
          siteResult({
            ...LEGACY,
            reloaded: body.reload,
            conflicts: [
              {
                domain: "legacy.example.com",
                listen: "0.0.0.0:80",
                site: "app.example.com",
                effect: "takes",
              },
            ],
          }),
        ),
  )
  const sheet = await openLegacy(page)
  await sheet.getByRole("button", { name: "Save and enable" }).click()
  await expect(sheet.getByRole("alert")).toContainText(refusal)
  await sheet.getByRole("button", { name: "Save anyway" }).click()
  await expect(page.getByText("legacy.example.com is live with a name conflict")).toBeVisible()
  await expect(
    page.getByText(
      "nginx now answers legacy.example.com on 0.0.0.0:80 from legacy.example.com, not app.example.com.",
    ),
  ).toBeVisible()
  expect(saved).toHaveLength(2)
  // Saving anyway repeats the save that was refused: enabled, not kept.
  expect(saved[1]).toMatchObject({ enable: "enable", reload: true, allowConflict: true })
})

test("a disabled site whose name another site's link holds can only stay disabled", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const held =
    "sites-enabled/legacy.example.com already enables /etc/nginx/sites-available/legacy.conf"
  await disableLegacy(page, { enabledElsewhere: held })
  const note = `${held}, so nginx could not test this site as enabled.`
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(
      route,
      siteResult({
        ...LEGACY,
        enabled: false,
        reloaded: false,
        validation: { ...passed, note },
      }),
    ),
  )
  const sheet = await openLegacy(page)
  await expect(
    sheet.getByText(`${held}, so this site can be neither enabled nor tested under its name.`),
  ).toBeVisible()
  await expect(sheet.getByRole("button", { name: "Save and enable" })).toHaveCount(0)
  await sheet.getByRole("button", { name: "Save (stays disabled)" }).click()
  await expect(page.getByText("legacy.example.com saved", { exact: true })).toBeVisible()
  await expect(page.getByText(`${note} It stays disabled.`)).toBeVisible()
  expect(saved[0]).toMatchObject({ enable: "keep", reload: false })
})

test("a conf.d site that is off can only stay off, and says how it is turned on", async ({
  page,
}) => {
  // At a phone's width, where its longer sentence has to fit beside the button.
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  const path = "/etc/nginx/conf.d/legacy.example.com"
  await disableLegacy(page, { confd: true, path }, { confd: true })
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(
      route,
      siteResult({
        ...LEGACY,
        path,
        enabled: false,
        testedAsEnabled: true,
        validation: passed,
        reloaded: false,
      }),
    ),
  )
  const sheet = await openLegacy(page)
  await expect(
    sheet.getByText(
      "Disabled: nginx reads only the conf.d files ending in .conf. nginx tests it as if it did, and it stays off until it is renamed.",
    ),
  ).toBeVisible()
  // Enabling a conf.d site is renaming its file, which a save does not do:
  // "Save and enable" wrote a copy under a .conf name that nginx read.
  await expect(sheet.getByRole("button", { name: "Save and enable" })).toHaveCount(0)
  const keep = sheet.getByRole("button", { name: "Save (stays disabled)" })
  await expect(keep).toBeEnabled()
  await expect(keep).toBeInViewport({ ratio: 1 })
  expect(await sheet.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
  await keep.click()
  await expect(page.getByText("legacy.example.com saved", { exact: true })).toBeVisible()
  await expect(
    page.getByText("nginx tested it as if enabled. It stays disabled until it is enabled."),
  ).toBeVisible()
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({ enable: "keep", overwrite: true, reload: false })
})

test("a disabled site's save bar fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await disableLegacy(page)
  const sheet = await openLegacy(page)
  const keep = sheet.getByRole("button", { name: "Save (stays disabled)" })
  const enable = sheet.getByRole("button", { name: "Save and enable" })
  await expect(keep).toBeEnabled()
  await expect(keep).toBeInViewport({ ratio: 1 })
  await expect(enable).toBeInViewport({ ratio: 1 })
  expect(await sheet.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
})

test("a site nginx serves from a file of its own in sites-enabled is not called disabled", async ({
  page,
}) => {
  // At a phone's width, where the sentence has to fit beside the button.
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  // The listing calls it serving, as nginx answers it; only the form knows
  // the file it edits is not the one nginx reads.
  const copy = { enabled: false, servedCopy: true }
  await page.route("**/api/v1/proxy/sites/legacy.example.com", (route) =>
    json(route, { spec: legacySpec, managed: true, content: "", warnings: [], ...copy }),
  )
  await page.route("**/api/v1/proxy/sites/preview", (route) =>
    json(
      route,
      sitePreview(route.request().postDataJSON().spec, {
        ...copy,
        enabledElsewhere: "sites-enabled/legacy.example.com is a file of its own, not a link",
      }),
    ),
  )
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(
      route,
      siteResult({
        ...LEGACY,
        enabled: false,
        servedCopy: true,
        reloaded: false,
        validation: {
          ...passed,
          note: "nginx serves sites-enabled/legacy.example.com, a file of its own, and not this one, so it did not test this file and the save changes nothing it serves.",
        },
      }),
    ),
  )
  const sheet = await openLegacy(page)
  await expect(
    sheet.getByText(
      "nginx serves sites-enabled/legacy.example.com, a file of its own, not this one. Saving here changes nothing it serves until that file is replaced by a link to this one.",
    ),
  ).toBeVisible()
  // Neither "disabled" nor a reload or an enable that would not reach it.
  for (const name of ["Save (stays disabled)", "Save and enable", "Save and reload"]) {
    await expect(sheet.getByRole("button", { name })).toHaveCount(0)
  }
  await expect(sheet.getByText(/disabled/i)).toHaveCount(0)
  const keep = sheet.getByRole("button", { name: "Save", exact: true })
  await expect(keep).toBeEnabled()
  await expect(keep).toBeInViewport({ ratio: 1 })
  expect(await sheet.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
  await keep.click()
  await expect(page.getByText("legacy.example.com saved", { exact: true })).toBeVisible()
  await expect(
    page.getByText(
      "nginx serves sites-enabled/legacy.example.com, a file of its own, not this one, so this save changes nothing it serves.",
    ),
  ).toBeVisible()
  await expect(page.getByText(/stays disabled/)).toHaveCount(0)
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({ enable: "keep", overwrite: true, reload: false })
})

test("a hand-written site's save says where the previous version was kept", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/sites/legacy.example.com", (route) =>
    json(route, { spec: legacySpec, managed: false, content: "", warnings: [], enabled: true }),
  )
  const backup = `${LEGACY.path}.bak`
  await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(route, siteResult({ ...LEGACY, validation: passed, backup })),
  )
  const sheet = await openLegacy(page)
  await expect(sheet.getByText("This file was written by hand")).toBeVisible()
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("legacy.example.com is live")).toBeVisible()
  await expect(page.getByText(`The hand-written version is kept as ${backup}.`)).toBeVisible()
})

test("a save nginx warns about says how many warnings and where", async ({ page }) => {
  await mockProxy(page, { included: true })
  await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(
      route,
      siteResult({
        testWarnings: [
          {
            level: "warn",
            message: "protocol options redefined for 0.0.0.0:443",
            file: "/etc/nginx/sites-available/app.example.com",
            line: 12,
          },
          {
            level: "warn",
            message: 'duplicate MIME type "text/html"',
            file: "/etc/nginx/sites-available/app.example.com",
            line: 40,
          },
        ],
      }),
    ),
  )
  const sheet = await openApp(page)
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("app.example.com is live with 2 warnings")).toBeVisible()
  await expect(
    page.getByText(
      'Line 12: protocol options redefined for 0.0.0.0:443; Line 40: duplicate MIME type "text/html"',
    ),
  ).toBeVisible()
})

test("a reload that fails after a clean test is reported as saved", async ({ page }) => {
  await mockProxy(page, { included: true })
  // What nginx says when it is not running: the most common reload failure,
  // and one where nothing at all is being served.
  const reloadError = 'nginx: [error] open() "/run/nginx.pid" failed (2: No such file or directory)'
  await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(route, siteResult({ reloaded: false, reloadError })),
  )
  const sheet = await openApp(page)
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("app.example.com saved and tested; reload failed")).toBeVisible()
  await expect(
    page.getByText(`nginx did not pick it up; start or reload nginx to apply it. ${reloadError}`),
  ).toBeVisible()
  await expect(page.getByText(/still serving/)).toHaveCount(0)
  await expect(page.getByText("Not applied")).toHaveCount(0)
})

test("a name another site serves is refused until the operator saves anyway", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  // legacy.example.com sorts first in sites-enabled, so nginx keeps
  // answering the name from it and ignores the new site's claim.
  const refusal =
    "nginx answers legacy.example.com on 0.0.0.0:80 from legacy.example.com, which it reads first, and ignores this site's claim."
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route, body, index) =>
    index === 0
      ? route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "name_conflict", message: refusal } }),
        })
      : json(
          route,
          siteResult({
            name: "www.legacy.example.com",
            conflicts: [
              {
                domain: "legacy.example.com",
                listen: "0.0.0.0:80",
                site: "legacy.example.com",
                effect: "ignored",
              },
            ],
            reloaded: body.reload,
          }),
        ),
  )
  const sheet = await openNewSite(page)
  await sheet
    .getByRole("textbox", { name: "Domains" })
    .fill("www.legacy.example.com legacy.example.com")
  await review(page)
  await sheet.getByRole("button", { name: "Save and reload" }).click()

  // Announced, and focus moves onto it from the footer button that was
  // pressed, so the next Tab is the question it asks.
  const alert = sheet.getByRole("alert")
  await expect(alert).toContainText(refusal)
  await expect(alert).toBeFocused()
  await expect(sheet).toBeVisible()
  expect(await sheet.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
  await page.keyboard.press("Tab")
  await expect(sheet.getByRole("button", { name: "Save anyway" })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page.getByText("www.legacy.example.com is live with a name conflict")).toBeVisible()
  await expect(
    page.getByText(
      "nginx answers legacy.example.com on 0.0.0.0:80 from legacy.example.com, not www.legacy.example.com.",
    ),
  ).toBeVisible()
  expect(saved).toHaveLength(2)
  expect(saved[0]).not.toHaveProperty("allowConflict")
  expect(saved[1]).toMatchObject({ allowConflict: true, reload: true, enable: "enable" })
})

test("changing the domains puts a refused save's question away", async ({ page }) => {
  await mockProxy(page, { included: true })
  await capture(page, "**/api/v1/proxy/sites/", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "name_conflict",
          message:
            "Saving anyway takes store.example.com on 0.0.0.0:80 from legacy, since nginx reads this site first.",
        },
      }),
    }),
  )
  const sheet = await openNewSite(page)
  await sheet.getByRole("textbox", { name: "Domains" }).fill("store.example.com")
  await review(page)
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(sheet.getByRole("button", { name: "Save anyway" })).toBeVisible()
  await back(page)
  await sheet.getByRole("textbox", { name: "Domains" }).fill("new.example.com")
  await review(page)
  await expect(sheet.getByRole("button", { name: "Save anyway" })).toHaveCount(0)
})

test("a file name typed by hand stays until it is matched to the domain again", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route, body) =>
    json(route, siteResult({ name: (body.spec as { name: string }).name })),
  )
  const sheet = await openNewSite(page)
  const domains = sheet.getByRole("textbox", { name: "Domains" })
  const name = sheet.getByLabel("File name")
  await domains.fill("blog.example.com")
  await expect(name).toHaveValue("blog.example.com")
  await expect(sheet.getByRole("button", { name: "Match the domain" })).toHaveCount(0)

  // What the server would refuse is said at the field, and nothing saves.
  await name.fill("My Blog")
  await expect(sheet.getByText(/Lowercase letters, digits, dots/)).toBeVisible()
  await expect(action(page, "Review")).toBeDisabled()

  await name.fill("blog")
  await domains.fill("news.example.com")
  await expect(name).toHaveValue("blog")
  await expect(sheet.getByText("Saved as /etc/nginx/sites-available/blog")).toBeVisible()
  await sheet.getByRole("button", { name: "Match the domain" }).click()
  await expect(name).toHaveValue("news.example.com")
  await expect(
    sheet.getByText("Saved as /etc/nginx/sites-available/news.example.com"),
  ).toBeVisible()
  // Following again: the next domain renames it.
  await domains.fill("daily.example.com")
  await expect(name).toHaveValue("daily.example.com")

  await review(page)
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("daily.example.com is live")).toBeVisible()
  expect(saved[0]).toMatchObject({ spec: { name: "daily.example.com" } })
})

test("a new site whose file name is already a site's is stopped before saving", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const sheet = await openNewSite(page)
  await sheet.getByRole("textbox", { name: "Domains" }).fill("app.example.com")
  await expect(
    sheet.getByText(
      "A site called app.example.com already exists. Pick another name, or open that site to edit it.",
    ),
  ).toBeVisible()
  await expect(action(page, "Review")).toBeDisabled()
  await sheet.getByLabel("File name").fill("app-v2.example.com")
  await expect(
    sheet.getByText("Saved as /etc/nginx/sites-available/app-v2.example.com"),
  ).toBeVisible()
  await expect(action(page, "Review")).toBeEnabled()
})

test("a new site whose name another site's link holds is stopped before saving", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route, body) =>
    json(route, siteResult({ name: (body.spec as { name: string }).name })),
  )
  const sheet = await openNewSite(page)
  // The name follows the domain, so the operator never typed it: saving it
  // would have unlinked the hand-written site that link enables.
  await sheet.getByRole("textbox", { name: "Domains" }).fill("wiki.example.com")
  await expect(
    sheet.getByText(
      `${LINKED_ELSEWHERE["wiki.example.com"]}, so the name is taken. Pick another name.`,
    ),
  ).toBeVisible()
  await expect(sheet.getByLabel("File name")).toHaveAttribute("aria-invalid", "true")
  await expect(action(page, "Review")).toBeDisabled()
  await expect(action(page, "Save only")).toHaveCount(0)
  await sheet.getByLabel("File name").fill("wiki-v2.example.com")
  await expect(sheet.getByText(/so the name is taken/)).toHaveCount(0)
  await review(page)
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("wiki-v2.example.com is live")).toBeVisible()
  expect(saved[0]).toMatchObject({
    overwrite: false,
    spec: { name: "wiki-v2.example.com", domains: ["wiki.example.com"] },
  })
})

test("Routing opens with the keyboard in Domains and preserves answers on a trip to the presets", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const sheet = await openNewSite(page)
  const domains = sheet.getByRole("textbox", { name: "Domains" })
  await expect(domains).toBeFocused()
  await page.keyboard.type("typed.example.com")
  await expect(domains).toHaveValue("typed.example.com")
  await expect(sheet.getByLabel("File name")).toHaveValue("typed.example.com")
  await page.goBack()
  await expect(sheet.getByRole("button", { name: /^Node\.js app/ })).toBeVisible()
  await page.goForward()
  await expect(domains).toHaveValue("typed.example.com")
  await discard(page)

  // A direct visit at phone width starts over with the first input in view.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/proxy/new?step=routing")
  const phone = flow(page)
  await expect(phone.getByRole("textbox", { name: "Domains" })).toHaveValue("")
  await expect(phone.getByRole("textbox", { name: "Domains" })).toBeFocused()
  await expect(phone.getByRole("textbox", { name: "Domains" })).toBeInViewport({ ratio: 1 })
  await expect(phone.getByLabel("File name")).toBeInViewport({ ratio: 1 })

  // A preset's note is brought into view under the card that was picked.
  await phone.getByRole("textbox", { name: "Domains" }).fill("dash.example.com")
  await back(page)
  const jellyfin = phone.getByRole("button", { name: /^Jellyfin/ })
  await jellyfin.scrollIntoViewIfNeeded()
  await jellyfin.click()
  await expect(phone.getByText(/Known proxies under Networking/)).toBeInViewport({ ratio: 1 })
})

async function mockQuietUpstream(page: Page) {
  await mockProxy(page, { included: true })
  // Nothing listens on 3000 here, the port the blank form suggests.
  await page.route("**/api/v1/ports", (route) =>
    json(
      route,
      ports.filter((p) => p.port !== 3000),
    ),
  )
}

test("a new site's default upstream is not warned about until a preset selects it", async ({
  page,
}) => {
  await mockQuietUpstream(page)
  const listed = page.waitForResponse((r) => r.url().endsWith("/api/v1/ports"))
  const sheet = await openNewSite(page)
  await listed
  await sheet.getByRole("textbox", { name: "Domains" }).fill("fresh.example.com")
  const upstream = sheet.getByLabel("Send it to")
  await expect(upstream).toHaveValue("http://127.0.0.1:3000")
  await expect(
    sheet.getByText("Where the application is listening. Usually loopback on this machine."),
  ).toBeVisible()
  await expect(sheet.getByText(/Nothing is listening/)).toHaveCount(0)

  // A preset that picks that same port is somebody choosing it.
  await back(page)
  await sheet.getByRole("button", { name: /^Node\.js app/ }).click()
  await routing(page)
  await expect(upstream).toHaveValue("http://127.0.0.1:3000")
  await expect(
    sheet.getByText(
      "Nothing is listening on 127.0.0.1:3000 right now, so nginx answers 502 until something does.",
    ),
  ).toBeVisible()
  await expect(action(page, "Review")).toBeEnabled()
  await discard(page)
})

test("typing the default upstream makes the warning appear", async ({ page }) => {
  await mockQuietUpstream(page)
  const listed = page.waitForResponse((r) => r.url().endsWith("/api/v1/ports"))
  const typed = await openNewSite(page)
  await listed
  await typed.getByRole("textbox", { name: "Domains" }).fill("typed.example.com")
  await expect(typed.getByText(/Nothing is listening/)).toHaveCount(0)
  await typed.getByLabel("Send it to").fill("")
  await typed.getByLabel("Send it to").pressSequentially("http://127.0.0.1:3000")
  await expect(typed.getByText(/Nothing is listening on 127\.0\.0\.1:3000/)).toBeVisible()
  await discard(page)
})

test("a link that names the default upstream shows the warning", async ({ page }) => {
  await mockQuietUpstream(page)
  await page.goto(
    "/proxy/sites?new=1&upstream=http%3A%2F%2F127.0.0.1%3A3000&domain=linked.example.com",
  )
  const linked = flow(page)
  await expect(linked.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:3000")
  await expect(linked.getByText(/Nothing is listening on 127\.0\.0\.1:3000/)).toBeVisible()
})

test("with 200% text a starter names its new kind and review keeps the draft over both save actions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockProxy(page, { included: true })
  const previews = await capture(page, "**/api/v1/proxy/sites/preview", (route, body) =>
    json(route, sitePreview(body.spec as ReturnType<typeof siteSpec>)),
  )
  const sheet = await openNewSite(page, "kind")
  await page.addStyleTag({ content: "html{font-size:32px !important}" })
  const types = sheet.getByRole("radiogroup", { name: "Site type" })
  for (const name of ["An app", "Files", "PHP", "A redirect"]) {
    await expectTextFits(types.getByText(name, { exact: true }))
  }
  const php = types.getByRole("radio", { name: "PHP" })
  await php.click()
  await expect(php).toBeChecked()
  await expect(sheet.getByText(/A starter for another type changes/)).toBeVisible()
  await expect(action(page, "Continue")).toBeEnabled()
  const plan = sheet.getByRole("region", { name: "Site plan" })
  await expect(plan).toBeVisible()
  expect((await plan.boundingBox())!.y).toBeGreaterThan(
    (await action(page, "Continue").boundingBox())!.y,
  )
  await sheet.getByRole("button", { name: /^Redirect/ }).click()
  await expect(types.getByRole("radio", { name: "A redirect" })).toBeChecked()
  await routing(page)
  const name = "redirect.example.com",
    target = "https://destination.example.com"
  await sheet.getByRole("textbox", { name: "Domains" }).fill(name)
  await sheet.getByLabel("Redirect to").fill(target)
  await review(page)
  const note = sheet.locator("[data-slot=flow-actions] > p")
  await expect(note).toContainText(name)
  await expect(note).toContainText(target)
  await expect(note).toContainText("Save only writes the file")
  await expect(note).toContainText("all pending changes")
  await note.evaluate((el) => el.scrollIntoView({ block: "center" }))
  await expectTextFits(note)
  for (const label of ["Save only", "Save and reload"]) {
    const save = action(page, label)
    await expect(save).toBeEnabled()
    expect((await note.boundingBox())!.y).toBeLessThan((await save.boundingBox())!.y)
  }
  await expect
    .poll(() => previews.at(-1)?.spec)
    .toMatchObject({ kind: "redirect", redirectTo: target, domains: [name] })
  expect(previews.at(-1)?.spec).not.toHaveProperty("phpSocket")
  await back(page)
  await expect(sheet.getByLabel("Redirect to")).toHaveValue(target)
  await expect(sheet.getByRole("textbox", { name: "Domains" })).toHaveValue(name)
})

test("a kind picked by hand after a preset lets the preset go", async ({ page }) => {
  await mockProxy(page, { included: true })
  const previews = await capture(page, "**/api/v1/proxy/sites/preview", (route, body) =>
    json(route, {
      content: `# ${(body.spec as { name: string }).name}\n`,
      warnings: [],
      path: `/etc/nginx/sites-available/${(body.spec as { name: string }).name}`,
      exists: false,
    }),
  )
  const sheet = await openNewSite(page)
  await sheet.getByRole("textbox", { name: "Domains" }).fill("kinds.example.com")

  await back(page)
  const spa = sheet.getByRole("button", { name: /^Single-page app/ })
  await spa.click()
  await expect(spa).toHaveAttribute("aria-pressed", "true")
  await sheet.getByRole("radio", { name: "An app", exact: true }).click()
  await expect(spa).toHaveAttribute("aria-pressed", "false")
  await expect.poll(() => previews.at(-1)?.spec).toMatchObject({ kind: "proxy" })
  expect(previews.at(-1)?.spec).not.toHaveProperty("spa")

  const registry = sheet.getByRole("button", { name: /^Docker registry/ })
  await registry.click()
  await expect(sheet.getByText(/Docker refuses a registry over plain HTTP/)).toBeVisible()
  await routing(page)
  await advanced(page)
  await expect(sheet.getByLabel("Extra configuration")).toHaveValue(/proxy_request_buffering off;/)
  await back(page)
  await sheet.getByRole("radio", { name: "A redirect", exact: true }).click()
  await expect(registry).toHaveAttribute("aria-pressed", "false")
  await expect(sheet.getByText(/Docker refuses a registry over plain HTTP/)).toHaveCount(0)
  await routing(page)
  await advanced(page)
  await expect(sheet.getByLabel("Extra configuration")).toHaveValue("")
  await expect.poll(() => previews.at(-1)?.spec).toMatchObject({ kind: "redirect" })
  const sent = previews.at(-1)?.spec as Record<string, unknown>
  expect(sent.custom).toBeUndefined()
  expect(sent.clientMaxBody).toBe("50m")
  expect(sent.upstream).toBe("http://127.0.0.1:3000")
})

test("an existing site shows its file read-only and offers no presets", async ({ page }) => {
  await mockProxy(page, { included: true })
  const sheet = await openApp(page)
  const name = sheet.getByLabel("File name")
  await expect(name).toHaveValue("app.example.com")
  await expect(name).toHaveAttribute("readonly", "")
  await expect(sheet.getByText("Saved as /etc/nginx/sites-available/app.example.com")).toBeVisible()
  await expect(sheet.getByText(/already exists/)).toHaveCount(0)
  await expect(sheet.getByText("Start from")).toHaveCount(0)
  await expect(sheet.getByRole("button", { name: "Save and reload" })).toBeEnabled()
})

test("a preset fills in what its application needs and says what to set on its side", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const previews = await capture(page, "**/api/v1/proxy/sites/preview", (route, body) =>
    json(route, {
      content: `# ${(body.spec as { name: string }).name}\n`,
      warnings: [],
      path: `/etc/nginx/sites-available/${(body.spec as { name: string }).name}`,
      exists: false,
    }),
  )
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route, body) =>
    json(route, siteResult({ name: (body.spec as { name: string }).name })),
  )
  const sheet = await openNewSite(page)
  await sheet.getByRole("textbox", { name: "Domains" }).fill("home.example.com")

  await back(page)
  const homeAssistant = sheet.getByRole("button", { name: /^Home Assistant/ })
  await homeAssistant.click()
  await expect(homeAssistant).toHaveAttribute("aria-pressed", "true")
  await expect(sheet.getByText(/trusted_proxies: 127\.0\.0\.1/)).toBeVisible()
  await routing(page)
  await advanced(page)
  await expect(sheet.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:8123")
  await expect(sheet.getByLabel("Timeout")).toHaveValue("300")
  await expect
    .poll(() => previews.at(-1)?.spec)
    .toMatchObject({ upstream: "http://127.0.0.1:8123", webSockets: true, proxyTimeout: 300 })

  // A registry: no upload limit, request buffering off in the extra lines.
  await back(page)
  await sheet.getByRole("button", { name: /^Docker registry/ }).click()
  await expect(homeAssistant).toHaveAttribute("aria-pressed", "false")
  await routing(page)
  await advanced(page)
  await expect(sheet.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:5000")
  await expect(sheet.getByLabel("Upload limit")).toHaveValue("0")
  await expect(sheet.getByLabel("Extra configuration")).toHaveValue(/proxy_request_buffering off;/)
  await expect(sheet.getByText(/trusted_proxies/)).toHaveCount(0)

  // A single-page app is files with the fallback on; the registry's lines go.
  await back(page)
  await sheet.getByRole("button", { name: /^Single-page app/ }).click()
  await expect(sheet.getByRole("radio", { name: "Files", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  )
  await routing(page)
  await advanced(page)
  await expect(sheet.getByRole("switch", { name: "Single-page app" })).toBeChecked()
  await expect(sheet.getByLabel("Extra configuration")).toHaveValue("")
  await sheet.getByLabel("Directory").fill("/var/www/home")
  await review(page)
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("home.example.com is live")).toBeVisible()
  expect(saved[0]).toMatchObject({
    spec: { name: "home.example.com", kind: "static", spa: true, root: "/var/www/home" },
  })
  expect((saved[0].spec as { custom?: string }).custom).toBeUndefined()
})

test("picking a running service fills the upstream, and an unpublished port says why not", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/ports", (route) =>
    json(route, [
      ...ports,
      {
        protocol: "tcp",
        address: "::",
        port: 8080,
        pid: 1500,
        process: "caddy",
        user: "caddy",
        exposed: true,
      },
      {
        protocol: "tcp",
        address: "0.0.0.0",
        port: 8081,
        pid: 1600,
        process: "docker-proxy",
        user: "root",
        exposed: true,
      },
    ]),
  )
  await page.route("**/api/v1/docker/containers/**", (route) => {
    expect(new URL(route.request().url()).searchParams.get("all")).toBe("false")
    return json(route, runningContainers)
  })
  const sheet = await openNewSite(page)
  await sheet.getByRole("textbox", { name: "Domains" }).fill("shop.example.com")
  await sheet.getByRole("button", { name: "Pick from running services" }).click()

  const list = page.getByRole("listbox", { name: "Running services" })
  await expect(list.getByRole("option")).toHaveCount(5)
  // nginx itself and Postgres are not upstreams; docker-proxy's 8081 is the
  // shop container, listed once by its name.
  await expect(list.getByRole("option", { name: /postgres|docker-proxy|:443|:5432/ })).toHaveCount(
    0,
  )
  const worker = list.getByRole("option", { name: /worker/ })
  await expect(worker).toHaveAttribute("aria-disabled", "true")
  await expect(worker).toContainText("Publish it on 127.0.0.1 to reach it from nginx.")
  await list.getByRole("option").filter({ hasText: "127.0.0.1:8081" }).click()
  await expect(list).toBeHidden()
  await expect(sheet.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:8081")

  // The list filters as it is typed into, and a path's upstream has its own.
  await advanced(page)
  await sheet.getByRole("button", { name: "Add a path" }).click()
  await sheet.getByLabel("Path", { exact: true }).fill("/admin")
  await sheet.getByRole("button", { name: "Pick from running services for /admin" }).click()
  const filter = page.getByPlaceholder("Port, process or container")
  await filter.fill("8080")
  await expect(list.getByRole("option")).toHaveCount(1)
  await expect(list.getByRole("option")).toContainText("caddy")
  await filter.press("Enter")
  await expect(sheet.getByLabel("Upstream", { exact: true })).toHaveValue("http://[::1]:8080")
})

test.describe("running services on a phone", () => {
  test.use({ viewport: { width: 320, height: 900 }, hasTouch: true })

  test("large text keeps the service name and both ports readable", async ({ page }) => {
    await mockProxy(page, { included: true })
    const name = "warehouse-orders-blue"
    const ip = "2001:db8:17::1"
    await page.route("**/api/v1/docker/containers/**", (route) =>
      json(route, [
        {
          ...runningContainers[0],
          name,
          names: [`/${name}`],
          ports: [
            { ip, privatePort: 3000, publicPort: 8081, type: "tcp" },
            { ip, privatePort: 3001, publicPort: 8082, type: "tcp" },
          ],
        },
      ]),
    )
    const sheet = await openNewSite(page)
    await page.addStyleTag({ content: "html { font-size: 200% !important }" })
    await sheet.getByRole("button", { name: "Pick from running services" }).tap()
    await expectPhoneScreen(
      page.getByRole("dialog", { name: "Running services", exact: true }),
      "task",
      320,
      900,
    )
    const list = page.getByRole("listbox", { name: "Running services" })
    const endpoint = `[${ip}]:8082 → 3001`
    const service = list.getByRole("option").filter({ hasText: endpoint })
    await service.scrollIntoViewIfNeeded()
    await expect(service).toBeInViewport({ ratio: 1 })
    await expectTextFits(service.getByText(name, { exact: true }))
    await expectTextFits(service.getByText(endpoint, { exact: true }))
    await service.tap()
    await expect(list).toBeHidden()
    await expect(sheet.getByLabel("Send it to")).toHaveValue(`http://[${ip}]:8082`)
  })
})

test("a loopback upstream with nothing listening is warned about, not refused", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const sheet = await openNewSite(page)
  await sheet.getByRole("textbox", { name: "Domains" }).fill("idle.example.com")
  const upstream = sheet.getByLabel("Send it to")
  // node listens on 127.0.0.1:3000 in the mocked /ports.
  await expect(upstream).toHaveValue("http://127.0.0.1:3000")
  await expect(sheet.getByText(/Nothing is listening/)).toHaveCount(0)
  await upstream.fill("http://127.0.0.1:3999")
  await expect(
    sheet.getByText(
      "Nothing is listening on 127.0.0.1:3999 right now, so nginx answers 502 until something does.",
    ),
  ).toBeVisible()
  await expect(action(page, "Review")).toBeEnabled()
  await upstream.fill("http://app.internal:3999")
  await expect(sheet.getByText(/Nothing is listening/)).toHaveCount(0)
})

test("a link from elsewhere opens the new-site form with its upstream and domain", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto(
    "/proxy/sites?new=1&upstream=http%3A%2F%2F127.0.0.1%3A8081&domain=shop.example.com",
  )
  const sheet = flow(page)
  await expect(sheet.getByRole("textbox", { name: "Domains" })).toHaveValue("shop.example.com")
  await expect(sheet.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:8081")
  await expect(sheet.getByLabel("File name")).toHaveValue("shop.example.com")
  // Read once. Neither the domain nor the upstream stays in the address.
  await expect(page).toHaveURL(/\/proxy\/new\?step=routing$/)
  await sheet.getByRole("link", { name: "Sites", exact: true }).click()
  await expect(sheet).toBeHidden()
  await page.reload()
  await expect(page.getByRole("button", { name: "New site", exact: true })).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)

  // The next New site starts blank, not from the link.
  await page.getByRole("button", { name: "New site", exact: true }).click()
  await routing(page)
  await expect(flow(page).getByRole("textbox", { name: "Domains" })).toHaveValue("")
})

test("a read-only account following the link gets no form", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/sites?new=1&upstream=http%3A%2F%2F127.0.0.1%3A8081")
  // Taken off the address once the account is known, and nothing opened.
  await expect(page).toHaveURL(/\/proxy\/sites$/)
  await expect(page.locator("[data-slot='host-identity']")).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("the new-site form and its picker fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/docker/containers/**", (route) => json(route, runningContainers))
  const sheet = await openNewSite(page, "kind")
  await expect(sheet.getByRole("button", { name: /^Jellyfin/ })).toBeVisible()
  await routing(page)
  expect(await sheet.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
  const trigger = sheet.getByRole("button", { name: "Pick from running services" })
  await trigger.click()
  const picker = page.getByRole("dialog", { name: "Running services", exact: true })
  await expectPhoneScreen(picker, "task", 390, 844)
  await expect(picker.getByPlaceholder("Port, process or container")).toBeFocused()
  const choices = picker.locator("[data-slot='popover-content']")
  await expect(choices).toBeInViewport({ ratio: 1 })
  expect(await choices.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
  await page.keyboard.press("Escape")
  await expect(picker).toBeHidden()
  // Escape closed the list, not the form.
  await expect(sheet).toBeVisible()
  await expect(trigger).toBeFocused()
})

/**
 * app.example.com as the host reports it for these checks: its file on disk,
 * which version that is, and what a save of it drops. Every preview answers
 * for the same file, with the dropped lines left that the draft does not
 * write back itself.
 */
async function appOnDisk(
  page: Page,
  read: Record<string, unknown>,
  preview: (spec: Record<string, unknown>) => Record<string, unknown> = () => ({}),
) {
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) =>
    json(route, {
      spec: siteSpec(),
      managed: true,
      content: "",
      warnings: [],
      enabled: true,
      ...read,
    }),
  )
  await page.route("**/api/v1/proxy/sites/preview", (route) => {
    const spec = route.request().postDataJSON().spec
    return json(route, sitePreview(spec, preview(spec)))
  })
}

async function openApp(page: Page) {
  await page.goto("/proxy/sites/app.example.com?tab=settings")
  const sheet = settings(page)
  await expect(sheet.getByRole("textbox", { name: "Domains" })).toHaveValue("app.example.com")
  return sheet
}

const handEdits = [
  { line: 28, lines: 1, text: "client_body_buffer_size 1m;", context: "server", movable: true },
  {
    line: 66,
    lines: 1,
    text: "proxy_set_header X-Tenant acme;",
    context: "location /",
    movable: false,
  },
]

test("lines a save would drop are listed first, and the movable ones move into the form", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await appOnDisk(page, { digest: "d1", lossless: false, dropped: handEdits }, (spec) => ({
    digest: "d1",
    dropped: handEdits.filter((d) => !String(spec.custom ?? "").includes(d.text)),
  }))
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) => json(route, siteResult()))
  const sheet = await openApp(page)

  await expect(sheet.getByText("Saving drops 2 lines of this file")).toBeVisible()
  await expect(sheet.getByText("-client_body_buffer_size 1m;")).toBeVisible()
  await expect(sheet.getByText("-proxy_set_header X-Tenant acme;")).toBeVisible()
  await expect(
    sheet.getByText("Saving drops 2 lines of the file, listed under General."),
  ).toBeVisible()
  // Only the one directly in the server block can move as it is.
  await expect(sheet.getByText(/Only lines directly in the server block can move/)).toBeVisible()
  // Where it went is another part of Settings, which the move opens.
  await sheet.getByRole("button", { name: "Move 1 line into Extra configuration" }).click()
  await expect(page).toHaveURL(/tab=settings&view=paths$/)
  await expect(sheet.getByLabel("Extra configuration")).toHaveValue("client_body_buffer_size 1m;")
  await expect(sheet.getByLabel("Extra configuration")).toBeInViewport()
  await expect(
    sheet.getByText("Saving drops 1 line of the file, listed under General."),
  ).toBeVisible()
  await part(page, "General")
  await expect(sheet.getByText("Saving drops 1 line of this file")).toBeVisible()
  await expect(sheet.getByRole("button", { name: /^Move / })).toHaveCount(0)

  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("app.example.com is live")).toBeVisible()
  expect(saved[0]).toMatchObject({
    baseDigest: "d1",
    spec: { custom: "client_body_buffer_size 1m;" },
  })
})

test("the raw file opens over the form at the first line a save would drop", async ({ page }) => {
  await mockProxy(page, { included: true })
  await appOnDisk(page, { digest: "d1", lossless: false, dropped: handEdits }, () => ({
    digest: "d1",
    dropped: handEdits,
  }))
  const read = page.waitForRequest((r) => r.url().includes("/api/v1/proxy/config?"))
  await page.route(
    (url) => url.pathname === "/api/v1/proxy/config",
    (route) => json(route, { content: "server {\n    server_name app.example.com;\n}\n" }),
  )
  const sheet = await openApp(page)
  await sheet.getByRole("button", { name: "Edit the raw file" }).click()
  const raw = page.getByRole("dialog", { name: "app.example.com", exact: true })
  await expect(raw).toBeVisible()
  expect(new URL((await read).url()).searchParams.get("path")).toBe(
    "/etc/nginx/sites-available/app.example.com",
  )
  // Escape closes the raw file and leaves the form as it was.
  await page.keyboard.press("Escape")
  await expect(raw).toBeHidden()
  await expect(sheet).toBeVisible()
})

test("a hand-written file the form reads whole says what a save does to it", async ({ page }) => {
  await mockProxy(page, { included: true })
  await appOnDisk(page, { managed: false, digest: "d1", lossless: true, dropped: [] }, () => ({
    digest: "d1",
    dropped: [],
  }))
  const sheet = await openApp(page)
  await expect(sheet.getByText("This file was written by hand")).toBeVisible()
  await expect(sheet.getByText(/The form reads every directive in it/)).toBeVisible()
  await expect(sheet.getByText("app.example.com.bak")).toBeVisible()
  await expect(sheet.getByText(/Saving drops/)).toHaveCount(0)
})

test("the Changes tab shows what a save writes over the file on disk", async ({ page }) => {
  await mockProxy(page, { included: true })
  const disk = "server {\n    listen 443 ssl;\n    http2 on;\n    server_name app.example.com;\n}\n"
  await appOnDisk(page, { content: disk, digest: "d1", lossless: true, dropped: [] }, (spec) => ({
    content: spec.http2 ? disk : disk.replace("    http2 on;\n", ""),
    digest: "d1",
    dropped: [],
  }))
  const sheet = await openApp(page)
  await part(page, "File")
  await sheet.getByRole("tab", { name: "Changes" }).click()
  await expect(sheet.getByText("Saving writes the file exactly as it is on disk.")).toBeVisible()
  // A file as the form writes it has nothing to save, and no bar.
  await expect(page.getByRole("region", { name: "Save changes" })).toHaveCount(0)

  await part(page, "HTTPS")
  await sheet.getByRole("switch", { name: "HTTP/2" }).click()
  // The strip names the part the edit is in and how much of the file it changes.
  await expect(unsaved(page)).toContainText("1 unsaved change")
  await expect(unsaved(page)).toContainText("1 line of the file would change")
  await unsaved(page).getByRole("link", { name: "1 line of the file" }).click()
  await sheet.getByRole("tab", { name: /^Changes\s*1$/ }).click()
  await expect(sheet.getByText("-    http2 on;")).toBeVisible()
})

test("leaving a site's Settings with unsaved changes asks first, and only then", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await appOnDisk(page, { digest: "d1" })
  const sheet = await openApp(page)
  const ask = page.getByRole("dialog", { name: "Discard changes?" })
  // Nothing changed: another view of the site just opens.
  await choosePageView(page, "Overview")
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com$/)
  await expect(ask).toHaveCount(0)

  await choosePageView(page, "Settings")
  await sheet.getByLabel("Send it to").fill("http://127.0.0.1:4000")
  await expect(unsaved(page)).toContainText("1 unsaved change")
  // Another part of Settings is still the form, and does not ask.
  await part(page, "HTTPS")
  await expect(ask).toHaveCount(0)
  await part(page, "General")

  await choosePageView(page, "Overview")
  await expect(ask).toContainText("What you changed in app.example.com is not saved.")
  await ask.getByRole("button", { name: "Keep editing" }).click()
  await expect(ask).toBeHidden()
  await expect(sheet.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:4000")

  // A link off the page asks the same, and Discard goes where it led.
  await page.getByRole("link", { name: "Certificates", exact: true }).click()
  await ask.getByRole("button", { name: "Discard" }).click()
  await expect(page).toHaveURL(/\/proxy\/certificates$/)
  const again = await openApp(page)
  await expect(again.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:3000")
  await expect(unsaved(page)).toHaveCount(0)
})

test("Discard on the bar puts the fields back as the file has them", async ({ page }) => {
  await mockProxy(page, { included: true })
  await appOnDisk(page, { digest: "d1" })
  const sheet = await openApp(page)
  await sheet.getByLabel("Send it to").fill("http://127.0.0.1:4000")
  await part(page, "HTTPS")
  await sheet.getByRole("switch", { name: "HTTP/2" }).click()
  await expect(unsaved(page)).toContainText("2 unsaved changes")
  await expect(unsaved(page).getByRole("link", { name: "General" })).toBeVisible()
  await page
    .getByRole("region", { name: "Save changes" })
    .getByRole("button", { name: "Discard" })
    .click()
  await expect(unsaved(page)).toHaveCount(0)
  await expect(sheet.getByRole("switch", { name: "HTTP/2" })).toBeChecked()
  await part(page, "General")
  await expect(sheet.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:3000")
})

test("a new site asks before it is closed once something is filled in, and not before", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const ask = page.getByRole("dialog", { name: "Discard changes?" })
  const fresh = await openNewSite(page, "kind")
  await action(page, "Cancel").click()
  await expect(fresh).toBeHidden()
  const typed = await openNewSite(page)
  await typed.getByRole("textbox", { name: "Domains" }).fill("new.example.com")
  await expect(typed.getByText("unsaved", { exact: true })).toBeVisible()
  await typed.getByRole("link", { name: "Sites", exact: true }).click()
  await expect(ask).toContainText("This new site is not saved.")
  await ask.getByRole("button", { name: "Keep editing" }).click()
  await expect(typed.getByRole("textbox", { name: "Domains" })).toHaveValue("new.example.com")
  // Cancel on the first step asks the same.
  await back(page)
  await action(page, "Cancel").click()
  await ask.getByRole("button", { name: "Discard" }).click()
  await expect(typed).toBeHidden()
})

test("a draft survives a trip to Certificates, and a change on disk under it is asked about", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let version = "d1"
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) =>
    json(route, {
      spec: version === "d1" ? siteSpec() : siteSpec({ upstream: "http://127.0.0.1:5000" }),
      managed: true,
      content: "",
      warnings: [],
      enabled: true,
      digest: version,
    }),
  )
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) => json(route, siteResult()))
  let sheet = await openApp(page)
  await sheet.getByLabel("Send it to").fill("http://127.0.0.1:4000")

  await page.goto("/proxy/certificates")
  await expect(page.getByRole("list", { name: "Installed certificates" })).toBeVisible()
  sheet = await openApp(page)
  await expect(sheet.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:4000")
  await expect(unsaved(page)).toContainText("1 unsaved change")
  await expect(sheet.getByRole("alert")).toHaveCount(0)

  // Somebody saves the file meanwhile: the draft is kept, and the operator
  // asked which of the two wins before anything can be saved.
  version = "d2"
  await page.goto("/proxy/certificates")
  await expect(page.getByRole("list", { name: "Installed certificates" })).toBeVisible()
  sheet = await openApp(page)
  // Announced as an alert. The keyboard is put back in the field the reader
  // left, as on any page they come back to, rather than on the banner.
  const banner = sheet.getByRole("alert")
  await expect(banner).toContainText("app.example.com changed on disk")
  await expect(banner).toBeInViewport()
  await expect(sheet.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:4000")
  await expect(sheet.getByRole("button", { name: "Save and reload" })).toBeDisabled()

  await banner.getByRole("button", { name: "Keep my draft" }).click()
  await expect(sheet.getByRole("alert")).toHaveCount(0)
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("app.example.com is live")).toBeVisible()
  expect(saved[0]).toMatchObject({
    baseDigest: "d2",
    spec: { upstream: "http://127.0.0.1:4000" },
  })
})

test("reloading from disk takes the other change and drops the draft", async ({ page }) => {
  await mockProxy(page, { included: true })
  let version = "d1"
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) =>
    json(route, {
      spec: version === "d1" ? siteSpec() : siteSpec({ upstream: "http://127.0.0.1:5000" }),
      managed: true,
      content: "",
      warnings: [],
      enabled: true,
      digest: version,
    }),
  )
  // The save is refused: the file changed after the form read it.
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "site_changed",
          message:
            "the site's file changed after the form read it: /etc/nginx/sites-available/app.example.com is not the version the form read",
        },
      }),
    }),
  )
  const sheet = await openApp(page)
  await sheet.getByLabel("Send it to").fill("http://127.0.0.1:4000")
  version = "d2"
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  const banner = sheet.getByRole("alert")
  await expect(banner).toContainText("app.example.com changed on disk")
  await expect(page.getByText("Not applied")).toHaveCount(0)
  expect(saved[0]).toMatchObject({ baseDigest: "d1" })

  await banner.getByRole("button", { name: "Reload from disk" }).click()
  await expect(sheet.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:5000")
  await expect(unsaved(page)).toHaveCount(0)
  // Nothing left to lose, so leaving does not ask.
  await choosePageView(page, "Overview")
  await expect(page).toHaveURL(/\/proxy\/sites\/app\.example\.com$/)
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("a site without an upload limit or a timeout is saved without them", async ({ page }) => {
  await mockProxy(page, { included: true })
  const { clientMaxBody, proxyTimeout, ...bare } = siteSpec()
  expect([clientMaxBody, proxyTimeout]).toEqual(["50m", 60])
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) =>
    json(route, {
      spec: bare,
      managed: true,
      content: "",
      warnings: [],
      enabled: true,
      digest: "d1",
    }),
  )
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) => json(route, siteResult()))
  const sheet = await openApp(page)
  await expect(sheet.getByLabel("Upload limit")).toHaveValue("")
  // Nothing was changed; the save sends the site as read.
  await expect(unsaved(page)).toHaveCount(0)
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("app.example.com is live")).toBeVisible()
  expect(saved[0].spec).not.toHaveProperty("clientMaxBody")
  expect(saved[0].spec).not.toHaveProperty("proxyTimeout")
})

test("Ctrl+S saves the way the bar's own command does", async ({ page }) => {
  await mockProxy(page, { included: true })
  await appOnDisk(page, { digest: "d1" })
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route, body) =>
    json(route, siteResult({ reloaded: body.reload })),
  )
  const sheet = await openApp(page)
  // Once the preview has said where the file is, the form can save.
  await expect(sheet.getByText("Saved as /etc/nginx/sites-available/app.example.com")).toBeVisible()
  await sheet.getByLabel("Send it to").fill("http://127.0.0.1:4000")
  await page.keyboard.press("Control+s")
  await expect(page.getByText("app.example.com is live")).toBeVisible()
  expect(saved[0]).toMatchObject({
    reload: true,
    enable: "keep",
    baseDigest: "d1",
    spec: { upstream: "http://127.0.0.1:4000" },
  })

  // A disabled site's own command saves it as it is, without a reload.
  await disableLegacy(page)
  const legacy = await openLegacy(page)
  await expect(
    legacy.getByText("Saved as /etc/nginx/sites-available/legacy.example.com"),
  ).toBeVisible()
  await page.keyboard.press("Meta+s")
  await expect.poll(() => saved.length).toBe(2)
  expect(saved[1]).toMatchObject({ reload: false, enable: "keep" })
})

test("an early save shortcut never carries over to a later draft or past a failed check", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await appOnDisk(page, { digest: "d1" })
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) => json(route, siteResult()))
  const first = Promise.withResolvers<void>()
  await page.route("**/api/v1/proxy/sites/preflight", async (route) => {
    const { upstream } = route.request().postDataJSON().spec
    if (upstream.endsWith(":4000")) await first.promise
    return json(route, {
      checks: upstream.endsWith(":4002")
        ? [{ id: "upstream:" + upstream, level: "fail", blocking: true, title: "Unreachable" }]
        : [],
    })
  })
  const sheet = await openApp(page)
  const target = sheet.getByLabel("Send it to")
  const bar = page.getByRole("region", { name: "Save changes" })
  const save = bar.getByRole("button", { name: "Save and reload" })
  // Hold the first check until the draft changes. On a busy worker it can
  // otherwise complete before Ctrl+S, which legitimately saves that draft.
  try {
    const checking = page.waitForRequest(
      (request) =>
        request.url().endsWith("/proxy/sites/preflight") &&
        request.postDataJSON().spec.upstream.endsWith(":4000"),
    )
    await target.fill("http://127.0.0.1:4000")
    await checking
    await expect(save).toBeDisabled()
    await page.keyboard.press("Control+s")
    await target.fill("http://127.0.0.1:4001")
  } finally {
    first.resolve()
  }
  await expect(save).toBeEnabled()
  expect(saved).toHaveLength(0)

  await target.fill("http://127.0.0.1:4002")
  await page.keyboard.press("Meta+s")
  await expect(bar).toContainText("1 check failed")
  await expect(save).toBeDisabled()
  expect(saved).toHaveLength(0)

  await target.fill("http://127.0.0.1:4003")
  await expect(save).toBeEnabled()
  expect(saved).toHaveLength(0)
  await page.keyboard.press("Control+s")
  await expect.poll(() => saved.length).toBe(1)
  expect(saved[0]).toMatchObject({ spec: { upstream: "http://127.0.0.1:4003" } })
})

test("Settings retries a failed preflight without losing the draft or replaying Ctrl+S", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await appOnDisk(page, { digest: "d1" })
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) => json(route, siteResult()))
  const sheet = await openApp(page)
  const target = sheet.getByLabel("Send it to")
  const save = sheet.getByRole("button", { name: "Save and reload" })
  await expect(save).toBeEnabled()
  await page.route(
    "**/api/v1/proxy/sites/preflight",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "Cannot reach the resolver" } },
      }),
    { times: 1 },
  )
  const upstream = "http://127.0.0.1:4001"
  await target.fill(upstream)
  await page.keyboard.press("Control+s")
  const notice = sheet.getByRole("alert")
  await expect(notice).toContainText("Cannot reach the resolver")
  await expect(save).toBeDisabled()
  await notice.getByRole("button", { name: "Try again" }).click()
  await expect(save).toBeEnabled()
  await expect(target).toHaveValue(upstream)
  expect(saved).toHaveLength(0)
  await page.keyboard.press("Control+s")
  await expect.poll(() => saved.length).toBe(1)
  expect(saved[0]).toMatchObject({ baseDigest: "d1", spec: { upstream } })
})

test("a disabled site's preview can be retried before there is a save bar", async ({ page }) => {
  await mockProxy(page, { included: true })
  await disableLegacy(page, {}, { content: sitePreview(legacySpec).content })
  await page.route(
    "**/api/v1/proxy/sites/preview",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "Could not read the nginx file" } },
      }),
    { times: 1 },
  )
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(route, siteResult(LEGACY)),
  )
  const sheet = await openLegacy(page)
  const notice = sheet.getByRole("alert")
  await expect(notice).toContainText("Could not read the nginx file")
  await expect(sheet.getByRole("region", { name: "Save changes" })).toHaveCount(0)
  await notice.getByRole("button", { name: "Try again" }).click()
  const enable = sheet.getByRole("button", { name: "Save and enable" })
  await expect(enable).toBeEnabled()
  await expect(sheet.getByRole("button", { name: "Save (stays disabled)" })).toHaveCount(0)
  expect(saved).toHaveLength(0)
  await enable.click()
  await expect.poll(() => saved.length).toBe(1)
  expect(saved[0]).toMatchObject({ overwrite: true, enable: "enable", reload: true })
})

test("a save is live only when nginx's master was seen loading it", async ({ page }) => {
  await mockProxy(page, { included: true })
  await appOnDisk(page, { digest: "d1" })
  const proofs = [
    { state: "loaded", workers: 2, listens: ["port 80/tcp"], listening: true },
    {
      state: "unconfirmed",
      note: "nginx had not taken the reload up 3s after it was sent, and logged nothing about it.",
    },
  ]
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route, _body, index) =>
    index < proofs.length
      ? json(route, siteResult({ loadProof: proofs[index] }))
      : route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "load_refused",
              message:
                "nginx did not take app.example.com up when it reloaded: bind() to 0.0.0.0:8443 failed (98: Address already in use) — the port is held by java (pid 900); the site was put back as it was, and nginx goes on serving what it served before",
            },
          }),
        }),
  )

  let sheet = await openApp(page)
  await sheet.getByLabel("Send it to").fill("http://127.0.0.1:4000")
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("app.example.com is live")).toBeVisible()
  await expect(
    page.getByText("nginx loaded it on 2 new workers, holding port 80/tcp."),
  ).toBeVisible()

  sheet = await openApp(page)
  await sheet.getByLabel("Send it to").fill("http://127.0.0.1:4001")
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("app.example.com saved and reloaded", { exact: true })).toBeVisible()
  await expect(page.getByText(proofs[1].note!)).toBeVisible()

  // The master refused the port: the site was put back and the draft stays.
  sheet = await openApp(page)
  await sheet.getByLabel("Send it to").fill("http://127.0.0.1:4002")
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("Not applied: nginx could not take it up")).toBeVisible()
  await expect(page.getByText(/held by java \(pid 900\); the site was put back/)).toBeVisible()
  await expect(sheet).toBeVisible()
  await expect(sheet.getByLabel("Send it to")).toHaveValue("http://127.0.0.1:4002")
  expect(saved).toHaveLength(3)
})

test("New site keeps one scrolling column through tablet widths and a preview on request", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/proxy/new")
  const builder = flow(page)
  const spine = builder.locator('[aria-current="step"]')
  const body = builder.locator('[data-slot="flow-panel-body"]')
  const fits = async () => {
    for (const width of [390, 820, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      await expect
        .poll(() => builder.evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(1)
      if (width < 1280) {
        await expect
          .poll(() => body.evaluate((el) => getComputedStyle(el).overflowY))
          .toBe("visible")
        await expect
          .poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight))
          .toBeLessThanOrEqual(1)
      } else {
        await expect
          .poll(() => builder.evaluate((el) => el.scrollHeight - el.clientHeight))
          .toBeLessThanOrEqual(1)
        await expect(builder.locator('[data-slot="flow-actions"]')).toBeInViewport({ ratio: 1 })
      }
    }
  }
  await expect(spine).toHaveText("Kind")
  await fits()
  await routing(page)
  await expect(spine).toHaveText("Routing")
  await builder.getByRole("textbox", { name: "Domains" }).fill("demo.example.com")
  await advanced(page)
  await builder.getByLabel("Extra configuration").fill("client_body_timeout 5s;")
  await fits()
  await review(page)
  await expect(spine).toHaveText("Review")
  await expect(builder.getByRole("tab", { name: "Checks" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  const preview = builder.getByText(/server_name demo\.example\.com;/)
  await expect(preview).toBeHidden()
  await builder.getByRole("tab", { name: "nginx config" }).click()
  await expect(preview).toBeVisible()
  await fits()
  await page.reload()
  await expect(action(page, "Save only")).toBeEnabled()
  await back(page)
  await advanced(page)
  await expect(builder.getByLabel("Extra configuration")).toHaveValue("client_body_timeout 5s;")
})

test("Review takes a failed check back to its field and Save only never reloads", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/new?step=routing")
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(route, siteResult({ name: "safe.example.com", reloaded: false })),
  )
  await page.route("**/api/v1/proxy/sites/preflight", (route) => {
    const { basicAuthFile } = route.request().postDataJSON().spec
    return json(route, {
      checks:
        basicAuthFile === "/etc/nginx/missing"
          ? [
              {
                id: "auth:" + basicAuthFile,
                level: "fail",
                blocking: true,
                title: "Password file missing",
              },
            ]
          : [],
    })
  })
  const builder = flow(page)
  await builder.getByRole("textbox", { name: "Domains" }).fill("safe.example.com")
  await advanced(page)
  const file = builder.getByLabel("Password file", { exact: true })
  await file.fill("/etc/nginx/missing")
  await expect(action(page, "Review")).toBeEnabled()
  await page.keyboard.press("Control+s")
  await review(page)
  const fix = builder.getByRole("button", { name: "Edit field for Password file missing" })
  await expect(fix).toBeVisible()
  await expect(builder.getByRole("button", { name: /^Get a certificate/ })).toHaveCount(0)
  await expect(action(page, "Save only")).toBeDisabled()
  await expect(action(page, "Save and reload")).toBeDisabled()
  await page.keyboard.press("Control+s")
  expect(saved).toHaveLength(0)
  await fix.click()
  await expect(file).toBeFocused()
  await expect(file).toBeInViewport()
  await file.fill("/etc/nginx/auth")
  await review(page)
  await expect(builder.getByText("No issues found.")).toBeVisible()
  await action(page, "Save only").click()
  await expect(page).toHaveURL(/\/proxy\/sites$/)
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({
    enable: "enable",
    overwrite: false,
    reload: false,
    spec: { basicAuthFile: "/etc/nginx/auth" },
  })
  expect(saved[0]).not.toHaveProperty("baseDigest")
})

test("Review waits for the new draft’s checks and a failed check request can be retried", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let refuse = false
  await page.route("**/api/v1/proxy/sites/preflight", (route) =>
    refuse
      ? route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "Server unavailable" } },
        })
      : json(route, { checks: [] }),
  )
  await page.goto("/proxy/new?step=routing")
  const builder = flow(page)
  await builder.getByRole("textbox", { name: "Domains" }).fill("retry.example.com")
  await review(page)
  await expect(action(page, "Save and reload")).toBeEnabled()
  await back(page)
  refuse = true
  await builder.getByLabel("Send it to").fill("http://127.0.0.1:9000")
  await review(page)
  await expect(builder.getByText("Could not check the site")).toBeVisible()
  await expect(action(page, "Save and reload")).toBeDisabled()
  refuse = false
  await builder.getByRole("button", { name: "Try again" }).click()
  await expect(action(page, "Save and reload")).toBeEnabled()
  await expect(builder.getByRole("region", { name: "Site plan" })).toContainText(
    "http://127.0.0.1:9000",
  )
})

/** Hold certbot on its socket until the reader has changed the address. */
async function siteCertificate(page: Page, name: string) {
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(/\/api\/v1\/jobs\/[^/]+\/stream/, (socket) => {
    sockets.push(socket)
  })
  const job = certbotJob({ kind: "certbot.issue", title: `Issuing for ${name}`, target: name })
  const orders = await capture(page, "**/api/v1/certificates/issue", (route, _, index) =>
    json(route, index === 0 ? job : { ...job, id: "retry", status: "succeeded" }),
  )
  const pair = {
    name,
    domains: [name],
    path: `/etc/letsencrypt/live/${name}/fullchain.pem`,
    keyPath: `/etc/letsencrypt/live/${name}/privkey.pem`,
    daysLeft: 90,
    issuer: "R11",
  }
  let issued = false
  await page.route("**/api/v1/certificates/covering**", (route) =>
    json(route, {
      email: "ops@example.com",
      webRoot: "/srv/acme",
      certificates: issued || orders.length > 1 ? [pair] : [],
    }),
  )
  const button = page
    .getByRole("button", { name: "Get a certificate", exact: true })
    .and(page.locator("button"))
  return {
    pair,
    button,
    orders,
    waitForJob: () => expect.poll(() => sockets.length).toBe(1),
    start: async () => {
      await page.getByRole("switch", { name: "Dry run first" }).click()
      await button.click()
      await expect.poll(() => sockets.length).toBe(1)
    },
    finish: (status: "failed" | "succeeded") => {
      issued = status === "succeeded"
      sockets[0].send(JSON.stringify({ type: "job", data: { ...job, status }, ts: Date.now() }))
    },
  }
}

test("Review keeps the certificate job and its retry after saving over HTTP", async ({ page }) => {
  await mockProxy(page, { included: true })
  const name = "secure.example.com"
  const order = await siteCertificate(page, name)
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(route, siteResult({ name, path: `/etc/nginx/conf.d/${name}.conf` })),
  )
  await page.route(`**/api/v1/proxy/sites/${name}.conf`, (route) =>
    json(route, {
      spec: saved[0].spec,
      content: "",
      digest: "http",
      enabled: true,
      managed: true,
      confd: true,
    }),
  )
  await page.route("**/api/v1/proxy/sites/preflight", (route) =>
    json(route, { checks: [{ id: "dns:" + name, level: "warning", title: "Check DNS" }] }),
  )
  await page.goto("/proxy/new?step=routing")
  const builder = flow(page)
  await builder.getByRole("textbox", { name: "Domains" }).fill(name)
  await review(page)
  const edit = builder.getByRole("button", { name: "Edit field for Check DNS" })
  await expect(edit).toBeVisible()
  await builder.getByRole("button", { name: /^Get a certificate/ }).click()
  await order.start()
  expect(saved[0]).toMatchObject({
    overwrite: false,
    spec: { name, tls: false, managedAcme: true },
  })
  await expect(edit).toHaveCount(0)
  await expect(action(page, "Back")).toBeDisabled()
  await page.goBack()
  await expect(page).toHaveURL(/step=review$/)
  await expect(order.button).toBeDisabled()
  order.finish("failed")
  await expect(builder.getByRole("link", { name: "open its HTTPS settings" })).toHaveAttribute(
    "href",
    `/proxy/sites/${name}.conf?tab=settings&view=https`,
  )
  await expect(edit).toHaveCount(0)
  await page.evaluate(() => window.history.pushState(null, "", "?step=kind"))
  await expect(page).toHaveURL(/step=review$/)
  await order.button.click()
  await expect(page).toHaveURL(/\/proxy\/sites$/)
  expect(saved).toHaveLength(2)
  expect(saved[1]).toMatchObject({
    overwrite: true,
    baseDigest: "http",
    spec: { name, tls: true, certPath: order.pair.path, keyPath: order.pair.keyPath },
  })
})

test("Review can replace missing certificate files and retry just the HTTP read", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const name = "order.example.com"
  const order = await siteCertificate(page, name)
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) =>
    json(route, siteResult({ name, path: `/etc/nginx/sites-available/${name}`, content: "ours" })),
  )
  let reads = 0
  await page.route(`**/api/v1/proxy/sites/${name}`, (route) => {
    reads++
    if (reads === 1)
      return route.fulfill({ status: 503, json: { error: { message: "Read unavailable" } } })
    const content = reads === 2 ? "someone else's edit" : "ours"
    return json(route, {
      spec: saved[0].spec,
      content,
      digest: "version-" + reads,
      enabled: true,
      managed: true,
    })
  })
  await page.route("**/api/v1/proxy/sites/preflight", (route) =>
    json(route, {
      checks: [
        { id: "cert", level: "fail", blocking: true, title: "Certificate file missing" },
        { id: "key", level: "fail", blocking: true, title: "Key file missing" },
      ],
    }),
  )
  await page.goto("/proxy/new?step=routing")
  const builder = flow(page)
  await builder.getByRole("textbox", { name: "Domains" }).fill(name)
  await builder.getByRole("switch", { name: "Serve over HTTPS" }).click()
  await review(page)
  await expect(builder.getByText("Certificate file missing", { exact: true })).toBeVisible()
  await expect(action(page, "Save only")).toBeDisabled()
  await expect(action(page, "Save and reload")).toBeDisabled()
  await page.keyboard.press("Control+s")
  await builder.getByRole("button", { name: /^Get a certificate/ }).click()
  await builder.getByRole("switch", { name: "Dry run first" }).click()
  await order.button.click()
  await expect(builder.getByRole("alert")).toContainText("Read unavailable")
  await expect(builder.getByRole("link", { name: "open its HTTPS settings" })).toHaveAttribute(
    "href",
    `/proxy/sites/${name}?tab=settings&view=https`,
  )
  await expect(action(page, "Back")).toBeDisabled()
  await expect(builder.getByRole("button", { name: /Edit field/ })).toHaveCount(0)
  await expect(action(page, "Save and reload")).toBeDisabled()
  const retry = builder.getByRole("button", { name: "Retry reading the file" })
  await retry.click()
  await expect(builder.getByRole("alert")).toContainText("The saved file changed")
  await retry.click()
  await expect(order.button).toBeEnabled()
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({ overwrite: false, spec: { tls: false, managedAcme: true } })
  expect(order.orders).toHaveLength(0)
  await order.button.click()
  await order.waitForJob()
  order.finish("succeeded")
  await expect(page).toHaveURL(/\/proxy\/sites$/)
  expect(saved).toHaveLength(2)
  expect(saved[1]).toMatchObject({
    overwrite: true,
    baseDigest: "version-3",
    spec: { tls: true, certPath: order.pair.path },
  })
})

test("Settings protect the draft through the HTTP and HTTPS saves while certbot runs", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const order = await siteCertificate(page, "app.example.com")
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) => json(route, siteResult()))
  const initial = siteSpec({
    managedAcme: false,
    tls: false,
    certPath: undefined,
    keyPath: undefined,
  })
  await page.route("**/api/v1/proxy/sites/app.example.com", (route) =>
    json(route, {
      spec: saved.at(-1)?.spec ?? initial,
      managed: true,
      enabled: true,
      content: "",
      digest: "version-" + saved.length,
    }),
  )
  const sheet = await openApp(page)
  await part(page, "HTTPS")
  await sheet.getByRole("switch", { name: "Serve over HTTPS" }).click()
  await order.start()
  expect(saved[0]).toMatchObject({
    baseDigest: "version-0",
    spec: { managedAcme: true, tls: false },
  })
  await expect(sheet.getByLabel("Certificate", { exact: true })).toBeDisabled()
  await expect(sheet.getByLabel("Contact email")).toBeDisabled()
  await expect(sheet.getByRole("button", { name: "Stop", exact: true })).toBeEnabled()
  await part(page, "General")
  const target = sheet.getByLabel("Send it to")
  await expect(target).toBeDisabled()
  await expect(sheet.getByRole("textbox", { name: "Domains" })).toBeDisabled()
  await page.keyboard.press("Control+s")
  order.finish("succeeded")
  await expect.poll(() => saved.length).toBe(2)
  await expect(target).toBeEnabled()
  await expect(unsaved(page)).toHaveCount(0)
  expect(saved[1]).toMatchObject({
    baseDigest: "version-1",
    spec: { tls: true, upstream: initial.upstream },
  })
})

test("certbot can finish while another part of Settings is open", async ({ page }) => {
  await mockProxy(page, { included: true })
  await appOnDisk(page, {
    spec: siteSpec({ managedAcme: true, tls: false, certPath: undefined, keyPath: undefined }),
    digest: "http",
  })
  const order = await siteCertificate(page, "app.example.com")
  const saved = await capture(page, "**/api/v1/proxy/sites/", (route) => json(route, siteResult()))
  const sheet = await openApp(page)
  await part(page, "HTTPS")
  await order.start()
  await part(page, "General")
  await expect(sheet.getByRole("textbox", { name: "Domains" })).toBeVisible()
  await expect(sheet.getByRole("button", { name: "Save and reload" })).toBeDisabled()
  order.finish("succeeded")
  await expect(unsaved(page)).toBeVisible()
  await part(page, "HTTPS")
  await expect(sheet.getByLabel("Certificate", { exact: true })).toHaveValue(order.pair.path)
  await expect(sheet.getByLabel("Private key", { exact: true })).toHaveValue(order.pair.keyPath)
  await expect(sheet.getByRole("button", { name: "Save and reload" })).toBeEnabled()
  expect(saved).toHaveLength(0)
})

test("direct creation and copy links require an administrator and an editable source", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/new?copy=no-such-file")
  await expect(flow(page).getByText("This site cannot be copied")).toBeVisible()
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/new?step=review")
  await expect(flow(page).locator('[data-slot="needs-admin"]')).toBeVisible()
  await expect(action(page, "Save only")).toHaveCount(0)
})
