import { expect, test, type Page, type Route } from "@playwright/test"
import { availability, certs, json, mockProxy, user, yesterday } from "./proxy-fixtures"
import { certbotState, stagingCertificate } from "./fixtures/proxy/certs"
import { risen } from "./risen"
import { expectPressBox } from "./press-box"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * The Certificates page after its 0.8.7 overhaul, and a certificate's own
 * page, which took the place of the sheet: what each opens on, that neither
 * moves while it loads, that its rows are one height whatever they carry,
 * that the old addresses land, and that a reader is offered nothing to press.
 */

const caddy = {
  name: "shop.example.com",
  path: "/data/caddy/certificates/acme-v02/shop.example.com/shop.example.com.crt",
  domains: ["shop.example.com"],
  issuer: "E6",
  notBefore: yesterday,
  notAfter: new Date(Date.now() + 70 * 86_400_000).toISOString(),
  daysLeft: 70,
  expired: false,
  expiring: false,
  selfSigned: false,
  source: "caddy",
  usedBy: [],
}

const busy = {
  name: "wide.example.com",
  path: "/etc/letsencrypt/live/wide.example.com/fullchain.pem",
  domains: ["wide.example.com", "a.wide.example.com", "b.wide.example.com", "c.wide.example.com"],
  issuer: "R11",
  notBefore: yesterday,
  notAfter: new Date(Date.now() + 60 * 86_400_000).toISOString(),
  daysLeft: 60,
  expired: false,
  expiring: false,
  selfSigned: false,
  source: "certbot",
  usedBy: ["wide.example.com", "a.wide.example.com", "b.wide.example.com"],
  usedByStreams: ["mail"],
}

const unreadable = {
  name: "broken.example.com",
  path: "/etc/ssl/broken.pem",
  domains: [],
  issuer: "",
  daysLeft: 0,
  expired: false,
  expiring: false,
  selfSigned: false,
  source: "site",
  usedBy: ["broken.example.com"],
  error: "no PEM certificate in the file",
}

const inventory = [...certs, stagingCertificate(), caddy, busy, unreadable]

const facts = (name: string) => ({
  subject: `CN=${name}`,
  issuer: "CN=R11,O=Let's Encrypt,C=US",
  dnsNames: [name],
  ipAddresses: [],
  emails: [],
  uris: [],
  serial: "04:1A:2B",
  sha256: Array(8).fill("3A:9F:12:C4").join(":"),
  sha1: Array(10).fill("AA:BB").join(":"),
  notBefore: yesterday,
  notAfter: certs[0].notAfter,
  keyType: "ECDSA",
  keyBits: 256,
  signature: "SHA256-RSA",
  ca: false,
  selfSigned: false,
  ocsp: [],
  issuerUrls: ["http://r11.i.lencr.org/"],
  crl: [],
  scts: 2,
})

/** The inventory above, with what a certificate's page reads about its file. */
async function mockCertificates(page: Page, list: object[] = inventory) {
  await page.route("**/api/v1/certificates/", (route) => json(route, list))
  await page.route("**/api/v1/certificates/detail**", (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") ?? ""
    const name = path.split("/").at(-2) ?? "app.example.com"
    return json(route, {
      path,
      chain: {
        verdict: "complete",
        note: "The leaf and its intermediate, in order.",
        certificates: [facts(name), { ...facts("R11"), subject: "CN=R11", signsPrevious: true }],
      },
      key: {
        path: path.replace("fullchain", "privkey"),
        from: "beside the certificate",
        mode: "0600",
        owner: "root",
        group: "root",
        matches: true,
      },
    })
  })
  await page.route("**/api/v1/certificates/history**", (route) =>
    json(route, { events: [], note: "" }),
  )
  await page.route("**/api/v1/certificates/csr", (route) => json(route, []))
  await page.route("**/api/v1/certificates/local-ca", (route) => json(route, { exists: false }))
}

async function asReader(page: Page) {
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
}

const rows = (page: Page) =>
  page.getByRole("list", { name: "Installed certificates" }).locator("[data-slot='choice-row']")

for (const width of [1280, 390]) {
  test(`at ${width} the page opens on its identity line, and holds still while it loads`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    await mockCertificates(page)
    // The list is held back until the page has been measured without it.
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/certificates/", async (route: Route) => {
      await held
      await json(route, inventory)
    })
    await page.goto("/proxy/certificates")

    const identity = page.locator("[data-slot='host-identity']")
    const strip = page.locator("[data-slot=page-view-controls]")
    const list = page.getByRole("tabpanel")
    await expect(page.locator("[data-slot='cert-list-loading']")).toBeVisible()
    await risen(page)
    const before = {
      identity: await identity.boundingBox(),
      strip: await strip.boundingBox(),
      list: await list.boundingBox(),
    }

    release()
    await expect(rows(page).first()).toBeVisible()
    await risen(page)
    const after = {
      identity: await identity.boundingBox(),
      strip: await strip.boundingBox(),
      list: await list.boundingBox(),
    }
    expect(after.identity?.y).toBe(before.identity?.y)
    expect(after.identity?.height).toBe(before.identity?.height)
    expect(after.strip?.y).toBe(before.strip?.y)
    expect(after.list?.y).toBe(before.list?.y)

    // No row of tiles at the top, and the line says what the tiles said.
    await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
    await expect(identity).toContainText("6 certificates")
    await expect(identity).toContainText("1 expiring")
    // The expired import and Caddy's certificate are served by nothing, so
    // both are unused. Only Caddy's is left out of refused: an import may be
    // what a Caddy route's copy is refreshed from.
    await expect(identity).toContainText("3 refused")
    if (width > 640) await expect(identity).toContainText("2 unused")
    await expect(identity.getByRole("button", { name: "Issue certificate" })).toBeVisible()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      ),
    ).toBe(true)
  })

  test(`at ${width} every certificate is one line, whatever it carries`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    await mockCertificates(page)
    await page.goto("/proxy/certificates")
    await expect(rows(page)).toHaveCount(inventory.length)
    await risen(page)
    const heights = await rows(page).evaluateAll((items) =>
      items.map((item) => Math.round(item.getBoundingClientRect().height)),
    )
    // A Caddy certificate (no file to copy), a test one, an unreadable one
    // and one used by four things are the same height as a plain one.
    expect(new Set(heights).size).toBe(1)
    // The next row starts where it did: a row's menu opening moves nothing.
    // An open menu hides the page from the accessibility tree, so the row is
    // found by its slot.
    const next = page.locator("[data-slot='cert-list'] [data-slot='choice-row']").nth(1)
    const second = await next.boundingBox()
    await rows(page)
      .first()
      .getByRole("button", { name: /Actions for/ })
      .click()
    await expect(page.getByRole("menu")).toBeVisible()
    expect((await next.boundingBox())?.y).toBe(second?.y)
  })
}

for (const width of [1280, 390]) {
  test(`at ${width} a certificate's line is as tall loading as loaded, with its verbs on it`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    await mockCertificates(page)
    await page.route("**/api/v1/certificates/certbot", (route) =>
      json(route, certbotState({ autoRenew: true })),
    )
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/certificates/", async (route: Route) => {
      await held
      await json(route, inventory)
    })
    await page.goto("/proxy/certificates/app.example.com")

    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity).toContainText("Reading the certificate")
    await risen(page)
    const before = await identity.boundingBox()

    release()
    await expect(identity.getByRole("button", { name: /^Renew/ })).toBeVisible()
    await risen(page)
    const after = await identity.boundingBox()
    expect(after?.y).toBe(before?.y)
    expect(after?.height).toBe(before?.height)
    // The verbs are the line's, not the back-link row's.
    await expect(
      identity.getByRole("button", { name: "More actions for app.example.com" }),
    ).toBeVisible()
  })
}

test.describe("copying a certificate on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 780 } })

  test("each site using the certificate has a separate tap target", async ({ page }) => {
    await mockProxy(page, { included: true })
    await mockCertificates(page)
    await page.goto("/proxy/certificates/wide.example.com")
    for (const name of ["wide.example.com", "a.wide.example.com", "b.wide.example.com"]) {
      const link = page.getByRole("link", { name, exact: true })
      await link.evaluate((el) => el.scrollIntoView({ block: "center" }))
      await expectPressBox(link)
    }
  })

  test("each copy press stays on its own value", async ({ page }) => {
    await mockProxy(page, { included: true })
    await mockCertificates(page)
    await page.goto("/proxy/certificates/wide.example.com")
    for (const label of [
      "subject",
      "issuer",
      "serial",
      "SHA-256 fingerprint",
      "SHA-1 fingerprint",
    ]) {
      const copy = page.getByRole("button", { name: `Copy ${label}`, exact: true })
      await copy.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      await expectPressBox(copy)
    }
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
    await page.getByRole("button", { name: "Copy SHA-256 fingerprint" }).click()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(facts(busy.name).sha256)
  })
})

test("a row opens the certificate's page, with the sheet's contents as views", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockProxy(page, { included: true })
  await mockCertificates(page)
  await page.goto("/proxy/certificates")
  await rows(page)
    .filter({ hasText: "wide.example.com" })
    .getByRole("link", { name: "Open wide.example.com" })
    .click()
  await expect(page).toHaveURL(/\/proxy\/certificates\/wide\.example\.com$/)

  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("wide.example.com")
  await expect(identity).toContainText("60d left")
  // Who signed it and who serves it were a picture until 0.9.22 (#721): the issuer is on the
  // line, and Used by names each site and stream as a link.
  await expect(page.locator("[data-slot='wire-flow']")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "a.wide.example.com", exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "stream mail", exact: true })).toBeVisible()
  await expect(page.getByText("CN=wide.example.com")).toBeVisible()

  const views = page.getByRole("tablist", { name: "Views of wide.example.com" })
  for (const name of ["Overview", "Key", "Chain", "Files", "Timeline"]) {
    await expect(views.getByRole("tab", { name })).toBeVisible()
  }
  await views.getByRole("tab", { name: "Chain" }).click()
  await expect(page).toHaveURL(/tab=chain/)
  await expect(page.getByText("Complete", { exact: true })).toBeVisible()
  await views.getByRole("tab", { name: "Key" }).click()
  await expect(page.getByText("The key belongs to this certificate")).toBeVisible()
  await views.getByRole("tab", { name: "Files" }).click()
  await expect(page.getByRole("link", { name: "Full chain" })).toBeVisible()
  await expect(
    page.getByRole("group", { name: "Public certificate downloads" }).getByRole("link"),
  ).toHaveCount(3)
  await identity.getByRole("button", { name: "More actions for wide.example.com" }).click()
  await page.getByRole("menuitem", { name: "Export key…" }).click()
  const exportKey = page.getByRole("dialog", { name: "Export the key of wide.example.com" })
  await expect(exportKey).toContainText(busy.path)
  await expect(exportKey.getByRole("button", { name: "Export", exact: true })).toBeDisabled()
  await exportKey.getByRole("button", { name: "Cancel" }).click()
  await expect(exportKey).toBeHidden()

  await expect(page.getByRole("navigation", { name: "Certificates", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Previous|Next) certificate$/ })).toHaveCount(0)
  const before = page.url()
  for (const key of ["Alt+ArrowDown", "Alt+ArrowUp"]) {
    await page.locator("body").press(key)
    await risen(page)
    expect(page.url()).toBe(before)
  }
  await expect(page).toHaveURL(/tab=files/)
})

test("a certificate's verbs are its page's: the brand command and the menu", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockCertificates(page)
  await page.route("**/api/v1/certificates/certbot", (route) =>
    json(route, certbotState({ autoRenew: true })),
  )
  const renewed: unknown[] = []
  await page.route("**/api/v1/certificates/renew", async (route) => {
    renewed.push(route.request().postDataJSON())
    await json(route, { id: "job-9", kind: "certbot.renew", status: "running", title: "Renewing" })
  })
  await page.goto("/proxy/certificates/app.example.com")
  await page
    .getByRole("button", { name: /^Renew/ })
    .first()
    .click()
  await expect.poll(() => renewed.length).toBe(1)
  expect(renewed[0]).toMatchObject({ name: "app.example.com", dryRun: false })

  await page.getByRole("button", { name: "More actions for app.example.com" }).click()
  const menu = page.getByRole("menu")
  for (const name of [
    "Dry run",
    "Renew now",
    "Change names",
    "TLS report for app.example.com",
    "Watch app.example.com",
    "Copy path",
    "Delete",
    "Revoke and delete",
  ]) {
    await expect(menu.getByRole("menuitem", { name, exact: true })).toBeVisible()
  }
})

test("the sheet's old address lands on the certificate's page", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockCertificates(page)
  await page.goto(`/proxy/certificates?cert=${encodeURIComponent(busy.path)}`)
  await expect(page).toHaveURL(/\/proxy\/certificates\/wide\.example\.com$/)
  await expect(page.locator("[data-slot='host-identity']")).toContainText("wide.example.com")

  // A file no longer listed lands on the list.
  await page.goto("/proxy/certificates?cert=%2Fgone.pem")
  await expect(page).toHaveURL(/\/proxy\/certificates$/)
})

test("a name two certificates share is told apart by its file", async ({ page }) => {
  const copy = { ...certs[0], path: "/etc/nginx/ssl/app.example.com.pem", source: "site" }
  await mockProxy(page, { included: true })
  await mockCertificates(page, [...certs, copy])
  await page.goto("/proxy/certificates")
  await rows(page)
    .filter({ hasText: "site file" })
    .getByRole("link", { name: /^Open / })
    .click()
  await expect(page).toHaveURL(/path=%2Fetc%2Fnginx%2Fssl%2Fapp\.example\.com\.pem/)
  await expect(page.getByText("/etc/nginx/ssl/app.example.com.pem")).toBeVisible()
})

test("an unknown certificate says so, with the way back", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockCertificates(page)
  await page.goto("/proxy/certificates/nobody.example.com")
  await expect(page.getByText("No certificate called nobody.example.com")).toBeVisible()
  await expect(page.getByRole("link", { name: "All certificates" })).toHaveAttribute(
    "href",
    "/proxy/certificates",
  )
})

test("the views are in the address, and a link to one opens it", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockCertificates(page)
  await page.goto("/proxy/certificates?tab=renewal")
  await expect(page.getByRole("tab", { name: "Renewal" })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("list", { name: "certbot lineages" })).toBeVisible()
  await page.getByRole("tab", { name: "Watched domains" }).click()
  await expect(page).toHaveURL(/tab=watched/)
  await page.getByRole("tab", { name: "Certificates" }).click()
  await expect(page).toHaveURL(/\/proxy\/certificates$/)
  for (const tab of ["DNS challenge", "ACME accounts", "Local CA", "Signing requests"]) {
    await page.getByRole("tab", { name: tab }).click()
    await expect(page.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true")
  }
})

test("a read-only account is offered nothing it cannot use, here or on a certificate", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockCertificates(page)
  await asReader(page)
  await page.goto("/proxy/certificates")
  await expect(rows(page)).toHaveCount(inventory.length)
  await expect(page.getByRole("button", { name: "Issue certificate" })).toHaveCount(0)
  await expect(page.getByRole("tab", { name: "DNS challenge" })).toHaveCount(0)
  await expect(page.getByRole("tab", { name: "ACME accounts" })).toHaveCount(0)
  await page.getByRole("button", { name: "More certificate actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Import" })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Paste a certificate" })).toBeVisible()
  await page.keyboard.press("Escape")

  await page.goto("/proxy/certificates/app.example.com")
  await expect(page.locator("[data-slot='host-identity']")).toContainText("app.example.com")
  await expect(page.getByRole("button", { name: /^Renew/ })).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for app.example.com" }).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: "Copy path" })).toBeVisible()
  for (const name of ["Delete", "Revoke and delete", "Change names", "Dry run", "Export key…"]) {
    await expect(menu.getByRole("menuitem", { name })).toHaveCount(0)
  }
  await page.keyboard.press("Escape")
  await expect(page.getByRole("tab", { name: "Timeline" })).toHaveCount(0)
  await page.getByRole("tab", { name: "Files" }).click()
  await expect(page.getByRole("button", { name: "Export key…" })).toHaveCount(0)
})

test("a certificate's page is one pane on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await mockCertificates(page)
  await page.goto("/proxy/certificates/test.example.com")
  await expect(page.getByRole("navigation", { name: "Certificates" })).toBeHidden()
  const command = page.getByRole("button", { name: "Replace with a real certificate" }).first()
  await expect(command).toBeInViewport({ ratio: 1 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  ).toBe(true)
})

test("a server with no engine keeps its certificates, and is offered the section's install screen", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockCertificates(page)
  await page.route("**/api/v1/proxy/status", (route) =>
    json(route, { ...availability, nginx: false, caddy: false }),
  )
  await page.goto("/proxy/certificates")
  await expect(rows(page)).toHaveCount(inventory.length)
  const setup = page.locator("[data-slot='engine-setup']")
  await expect(setup).toBeVisible()
  await expect(
    setup.getByRole("heading", { name: "Put nginx in front of this server" }),
  ).toBeVisible()
  await expect(page.getByRole("heading", { name: "Coverage" })).toHaveCount(0)
})
