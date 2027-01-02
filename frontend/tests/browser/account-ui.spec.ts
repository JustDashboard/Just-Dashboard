import { expectSettingsColumn } from "./detail-frame"
import { expect, test, type Page, type Route } from "@playwright/test"
import { readTip } from "./read-tip"
import { expectPressBox } from "./press-box"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"

/**
 * The account pages after their 0.7.5 pass, against a mocked API: no page
 * opens on tiles or a wired picture; the profile lists everything signed in
 * as the account, sessions are rows drawn as the browser and network each
 * came from, keys as what holds them, users by their faces on cards that
 * chips narrow, and Security opens on its identity line and its sections.
 *
 * The 0.8.7 pass brought Profile, Security and API keys to the deployment
 * pages' shape: the profile and the factors are sections of one centred
 * column with the settings pages' floating bar, no sentence stands under a
 * title or a field, the role ladder is names and glyphs, and the keys are
 * cards counted under In use.
 */

const now = Date.now()
const iso = (ms: number) => new Date(ms).toISOString()
const HOUR = 3_600_000
const DAY = 24 * HOUR

const me = {
  id: 1,
  username: "ion",
  displayName: "Ion Popescu",
  avatarVersion: 0,
  role: "admin",
  totpEnabled: true,
  disabled: false,
  mustChangePassword: false,
  lastLoginAt: iso(now - 2 * HOUR),
  createdAt: "2026-03-02T09:00:00Z",
}

function session(twoFactor: boolean, totp = true) {
  return {
    authenticated: true,
    needsTotp: false,
    needsEnrollment: false,
    require2fa: twoFactor,
    capabilities: [
      "read",
      "service.control",
      "file.write",
      "terminal",
      "destructive",
      "system.admin",
    ],
    user: { ...me, totpEnabled: totp },
  }
}

const sessions = [
  {
    id: "s1",
    userId: 1,
    twoFactorPassed: true,
    authMethod: "totp",
    ip: "100.101.7.12",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
    createdAt: iso(now - 3 * DAY),
    lastSeenAt: iso(now - 10_000),
    expiresAt: iso(now + 27 * DAY),
    current: true,
  },
  {
    id: "s2",
    userId: 1,
    twoFactorPassed: true,
    authMethod: "recovery",
    ip: "192.168.1.20",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1",
    createdAt: iso(now - 6 * DAY),
    lastSeenAt: iso(now - 30_000),
    expiresAt: iso(now + 24 * DAY),
    current: false,
  },
  {
    id: "s3",
    userId: 1,
    twoFactorPassed: false,
    authMethod: "password",
    ip: "203.0.113.7",
    userAgent: "curl/8.5.0",
    createdAt: iso(now - 9 * DAY),
    lastSeenAt: iso(now - 3 * DAY),
    expiresAt: iso(now + 21 * DAY),
    current: false,
  },
]

const tokens = [
  {
    id: 1,
    userId: 1,
    name: "github-actions",
    prefix: "vpsd_ab12",
    role: "limited",
    createdAt: iso(now - 40 * DAY),
    expiresAt: iso(now + 5 * DAY),
    lastUsedAt: iso(now - 2 * HOUR),
    revoked: false,
  },
  {
    id: 2,
    userId: 1,
    name: "backup-cron",
    prefix: "vpsd_cd34",
    role: "readonly",
    createdAt: iso(now - 20 * DAY),
    revoked: false,
  },
  {
    id: 3,
    userId: 2,
    name: "grafana",
    prefix: "vpsd_ef56",
    role: "readonly",
    createdAt: iso(now - 12 * DAY),
    expiresAt: iso(now + 200 * DAY),
    lastUsedAt: iso(now - DAY),
    revoked: false,
  },
  {
    id: 4,
    userId: 1,
    name: "old-laptop",
    prefix: "vpsd_0000",
    role: "admin",
    createdAt: iso(now - 300 * DAY),
    revoked: true,
  },
]

const users = [
  me,
  {
    id: 2,
    username: "maria",
    displayName: "Maria Rusu",
    avatarVersion: 0,
    role: "admin",
    totpEnabled: false,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: iso(now - DAY),
    createdAt: "2026-04-11T09:00:00Z",
  },
  {
    id: 3,
    username: "deploy",
    displayName: "Deploy bot",
    avatarVersion: 0,
    role: "limited",
    totpEnabled: false,
    disabled: false,
    mustChangePassword: true,
    // Never signed in: the server leaves the time out.
    createdAt: "2026-08-01T09:00:00Z",
  },
  {
    id: 4,
    username: "guest",
    displayName: "Guest",
    avatarVersion: 0,
    role: "readonly",
    totpEnabled: false,
    disabled: true,
    mustChangePassword: false,
    lastLoginAt: iso(now - 40 * DAY),
    createdAt: "2026-05-20T09:00:00Z",
  },
]

async function json(route: Route, body: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
}

async function mockAccount(page: Page, auth = session(false)) {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (path === "/auth/session") return json(route, auth)
    if (path === "/account/sessions") return json(route, sessions)
    if (path === "/tokens/") return json(route, tokens)
    if (path === "/dashboard-users/") return json(route, users)
    return json(route, [])
  })
}

test("leaving the profile protects a local edit until the operator discards it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockAccount(page)
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() === "PATCH") writes.push(request.url())
  })
  await page.goto("/account")
  const name = page.getByLabel("Name", { exact: true })
  const sessions = page.getByRole("link", { name: "All sessions" })
  await name.fill("New profile name")
  await expect(page.getByRole("region", { name: "Save changes" })).toBeVisible()
  await sessions.click()
  const question = page.getByRole("dialog", { name: "Unsaved changes" })
  await expect(question).toContainText("Profile")
  const keep = question.getByRole("button", { name: "Keep editing" })
  await expect(keep).toBeFocused()
  await keep.click()
  await expect(name).toHaveValue("New profile name")
  await sessions.click()
  await question.getByRole("button", { name: "Discard and go on" }).click()
  await expect(page).toHaveURL(/\/account\/sessions$/)
  await page.goBack()
  await expect(name).toHaveValue(me.displayName)
  expect(writes).toEqual([])
})

test("the profile keeps the account name and role legible at enlarged text sizes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 760 })
  const auth = session(false)
  await mockAccount(page, { ...auth, user: { ...auth.user, username: "operator" } })
  await page.goto("/account")
  const header = page.locator("[data-slot=host-identity]")
  const username = header.getByText("@operator", { exact: true })
  const role = header.getByText("Administrator", { exact: true })
  await expect(username).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  for (const scale of [100, 150, 200]) {
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size}%`
    }, scale)
    await expectTextFits(username)
    await expectTextFits(role)
    await expectTextFits(header.getByText("two-factor on", { exact: true }))
  }
})

test("the profile opens on the account's identity line and what is signed in as it", async ({
  page,
}) => {
  await mockAccount(page)
  await page.goto("/account")
  await expect(page.getByRole("heading", { name: "Ion Popescu" })).toBeVisible()
  await expect(
    page.locator("[data-slot=host-identity]").getByText("@ion", { exact: true }),
  ).toBeVisible()
  await expect(page.getByText(/^member since/)).toBeVisible()
  await expect(page.locator("[data-slot=host-identity]")).toContainText("Chrome on macOS")
  await expect(page.locator("[data-slot=host-identity]")).toContainText("4 accounts")
  await expect(page.locator('img[src="/logos/tailscale.svg"]').first()).toBeVisible()
  await expect(page.getByText("two-factor on").first()).toBeVisible()
  // The verdict stands beside the name, as a project's state does.
  await expect(page.locator("[data-slot=host-identity]")).toHaveAttribute("data-layout", "project")

  // The counts and both destinations stay in view while the details are closed.
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  const activity = page.locator("[data-slot=setting]", { hasText: "Signed in" })
  const preview = activity.getByRole("button", { name: /3 sessions.*2 API keys/ })
  await expect(preview).toHaveAttribute("aria-expanded", "false")
  await expect(activity.getByRole("link", { name: "All sessions" })).toHaveAttribute(
    "href",
    "/account/sessions",
  )
  await expect(activity.getByRole("link", { name: "All keys" })).toHaveAttribute(
    "href",
    "/account/keys",
  )
  await preview.click()
  const signedIn = page.getByRole("region", { name: "Sessions" })
  for (const logo of ["chrome", "safari", "curl"]) {
    await expect(signedIn.locator(`img[src="/logos/${logo}.svg"]`)).toBeVisible()
  }
  await expect(signedIn).toContainText("this device")
  await expect(signedIn).toContainText("203.0.113.7")
  const keyring = page.getByRole("region", { name: "API keys" })
  await expect(keyring.locator('img[src="/logos/github.svg"]')).toBeVisible()
  // Maria's grafana key is hers, not something signed in as this account.
  await expect(keyring.locator('img[src="/logos/grafana.svg"]')).toHaveCount(0)
  await expect(keyring).toContainText("never used")
  // Each key says its role beside when it was used.
  await expect(keyring).toContainText("Limited")

  await preview.press("Enter")
  await expect(signedIn).toBeHidden()
  await expect(keyring).toBeHidden()

  // The role comparison shows what each adds.
  const ladder = page.getByRole("list", { name: "Roles" })
  await expect(ladder).toContainText("your role")
  await expect(ladder.getByText("Open a shell")).toBeVisible()
  await expect(ladder.locator('img[src="/logos/docker.svg"]')).toBeVisible()
  await expect(page.getByText("Granted.")).toHaveCount(6)
  // Names and glyphs: what a power means is its name's tooltip, not a line under it.
  await expect(ladder.getByText(/A root terminal on this server/)).toHaveCount(0)
  await readTip(
    page,
    ladder.getByText("Open a shell").locator(".."),
    /A root terminal on this server/,
  )
  await readTip(
    page,
    ladder.getByText("Administrator", { exact: true }).locator(".."),
    /Everything: a root shell/,
  )

  // The form comes first. All three sections share its edges.
  const column = page.locator("[data-slot=settings-column]")
  const sections = column.locator("[data-slot=setting]")
  await expect(sections.getByRole("heading", { level: 2 })).toHaveText([
    "Profile",
    "Signed in",
    "What this account can do",
  ])
  await risen(page)
  const boxes = await sections.evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect()
      return { x: Math.round(box.x), width: Math.round(box.width) }
    }),
  )
  for (const box of boxes.slice(1)) expect(box).toEqual(boxes[0])
  expect(boxes[0].width).toBeLessThanOrEqual(768)
  await expectSettingsColumn(column, page.locator("[data-slot=page]"))
  // No sentence under a section or a field.
  await expect(column.locator("p.text-hint")).toHaveCount(0)
  await expect(page.getByText(/cropped to a square/)).toHaveCount(0)

  // A rename raises the floating Save rather than a button under the fields,
  // and the name stays in place while the preview changes.
  const name = page.getByLabel("Name", { exact: true })
  const placed = await name.boundingBox()
  await name.fill("Ion P.")
  await expect(page.getByText("Edited", { exact: true })).toBeVisible()
  await expect(
    page.getByRole("img", { name: /The rail draws this account as Ion P\./ }),
  ).toBeVisible()
  expect((await name.boundingBox())!.y).toBe(placed!.y)
  const bar = page.getByRole("region", { name: "Save changes" })
  await expect(bar.getByText("1 unsaved change")).toBeVisible()
  await expect(bar.getByRole("button", { name: /^Save/ })).toBeVisible()
  // The bar's Save is the one write the profile had.
  await page.route("**/api/v1/account/profile", (route) =>
    json(route, { ...me, displayName: "Ion P." }),
  )
  const patched = page.waitForRequest(
    (request) => request.method() === "PATCH" && request.url().endsWith("/api/v1/account/profile"),
  )
  await bar.getByRole("button", { name: /^Save/ }).click()
  expect((await patched).postDataJSON()).toEqual({ displayName: "Ion P." })
})

test("other sessions keep the full address and sign-in time beside their own action", async ({
  page,
}) => {
  await mockAccount(page)
  await page.goto("/account/sessions")
  const phone = page.locator("[data-slot=row]", { hasText: "Safari on iOS" })
  const address = phone.getByText("192.168.1.20", { exact: true })
  const when = phone.getByText(/^signed in \d/)
  for (const width of [320, 360, 390, 820, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await risen(page)
    await expectTextFits(address)
    await expectTextFits(when)
    await expectTextFits(phone.getByText("password and recovery code", { exact: true }))
    const pending = page.locator("[data-slot=row]", { hasText: "curl" })
    await expectTextFits(pending.getByText("password · second factor pending", { exact: true }))
    await expect(phone.getByRole("button", { name: /Sign out Safari/ })).toBeVisible()
  }
})

test("sessions are the browser, the system and the network each came from", async ({ page }) => {
  await mockAccount(page)
  await page.goto("/account/sessions")
  // This device is the identity line, drawn as Chrome, with macOS and the
  // tailnet among its facts.
  await expect(page.locator("[data-slot=host-identity]")).toContainText("this device")
  await expect(page.getByText("password and authenticator code").first()).toBeVisible()

  const rows = page.locator("[data-slot=row]")
  await expect(rows).toHaveCount(2)
  const phone = rows.filter({ hasText: "Safari on iOS" })
  await expect(phone.locator('img[src="/logos/safari.svg"]')).toBeVisible()
  await expect(phone.locator('img[src="/logos/apple.svg"]')).toBeVisible()
  await expect(phone).toContainText("local network")
  await expect(phone).toContainText("active now")
  const script = rows.filter({ hasText: "curl" })
  await expect(script.locator('img[src="/logos/curl.svg"]')).toBeVisible()
  await expect(script).toContainText("internet")
  await expect(page.getByRole("button", { name: "Sign out curl from 203.0.113.7" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Sign out other sessions" })).toBeEnabled()
  await expect(
    page
      .locator("[data-slot=panel]", { hasText: "Other sessions" })
      .getByRole("button", { name: "Sign out other sessions" }),
  ).toBeEnabled()

  // No wired picture of the networks: each row says its own network,
  // address and what let it in.
  await expect(page.getByRole("group", { name: "Networks" })).toHaveCount(0)
  await expect(page.getByRole("group", { name: "Sessions" })).toHaveCount(0)
  await expect(script).toContainText("203.0.113.7")
  await expect(script).toContainText("second factor pending")
  // The rows carry no lifetime line: when a session was seen is its words.
  await expect(phone.getByRole("img", { name: /^Signed in .* expires/ })).toHaveCount(0)
})

for (const width of [1280, 390]) {
  test(`profile previews distinguish the sidebar name from the audit username at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockAccount(page)
    await page.goto("/account")
    const profile = page.locator("[data-slot=setting]").first()
    await expect(profile.getByRole("heading", { name: "Profile" })).toBeVisible()
    await expect(profile.locator("[data-slot=user-avatar]")).toHaveCount(0)
    await expect(profile.getByLabel("Username", { exact: true })).toBeInViewport({ ratio: 1 })
    await expect(profile.getByText("in the audit log", { exact: true })).toHaveCount(0)
    const activity = page.getByRole("button", { name: /3 sessions.*2 API keys/ })
    await expectTextFits(activity)
    await expect(activity).toHaveAttribute("aria-expanded", "false")
    const bar = page.getByRole("region", { name: "Save changes" })
    const name = page.getByLabel("Name", { exact: true })
    await risen(page)
    const before = await name.boundingBox()
    await name.fill("Ion P.")
    await expect(profile.locator("[data-slot=user-avatar]")).toHaveCount(1)
    await expectTextFits(profile.getByText("in the audit log", { exact: true }))
    expect((await name.boundingBox())!.y).toBe(before!.y)
    await expect(
      page.getByRole("img", { name: "The rail draws this account as Ion P., admin" }),
    ).toBeVisible()
    await expect(bar).toHaveCount(1)
    await page.getByLabel("Username", { exact: true }).fill("ionp")
    await expect(
      page.locator("[data-slot=setting]").filter({ hasText: "in the audit log" }),
    ).toContainText("@ionp in the audit log")
    await expect(bar).toHaveCount(1)
  })

  test(`recovery codes and changing the password use separate password fields at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockAccount(page)
    await page.goto("/account/security")
    const regenerate = page.getByRole("button", { name: "Regenerate recovery codes" })
    const protection = page.locator("[data-slot=setting]", { hasText: "Two-factor" })
    await expect(protection.locator("[data-slot=panel-header]")).toContainText(
      "Regenerate recovery codes",
    )
    await expectTextFits(regenerate)
    await expectTextFits(protection.getByRole("button", { name: "Turn off", exact: true }))
    await expect(page.getByText("Signs out all sessions, including this one")).toBeVisible()
    await risen(page)
    const fields = await page
      .getByRole("form", { name: "Password" })
      .locator('input[type="password"]')
      .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().y)))
    expect(fields).toHaveLength(3)
    if (width >= 640) expect(new Set(fields).size).toBe(1)
    else expect(fields[2]).toBeGreaterThan(fields[1])
    await regenerate.click()
    await expect(page.locator("#regenerate-pw")).toBeFocused()
    await expect(page.locator("#regenerate-pw")).toHaveAccessibleDescription(
      /old set stops working/,
    )
    await expect(regenerate).toBeDisabled()
    await expect(page.getByLabel("Current password", { exact: true })).toHaveCount(2)
    await page.locator("#cur-pw").fill("current")
    await page.getByLabel("New password", { exact: true }).fill("Correcthorse1")
    await page.getByLabel("Confirm new password", { exact: true }).fill("Correcthorse1")
    await expect(page.getByRole("region", { name: "Save changes" })).toContainText(
      "Signs out every session, this one included",
    )
    await expect(page.locator("#regenerate-pw")).toHaveValue("")
    await expect(regenerate).toBeDisabled()
  })

  test(`only other sessions can be signed out at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockAccount(page)
    let active = [...sessions]
    const signedOut: string[] = []
    await page.route("**/api/v1/account/sessions", (route) => json(route, active))
    await page.route("**/api/v1/account/sessions/*", (route) => {
      const id = route.request().url().split("/").at(-1)!
      signedOut.push(`${route.request().method()} ${id}`)
      active = active.filter((s) => s.current || (id !== "revoke-others" && s.id !== id))
      return json(route, { revoked: 1 })
    })
    await page.goto("/account/sessions")
    const other = page.locator("[data-slot=panel]", { hasText: "Other sessions" })
    await expect(other.locator("[data-slot=panel-count]")).toHaveText("2 sessions")
    await expect(
      page.locator("[data-slot=host-identity]").getByRole("button", { name: /Sign out/ }),
    ).toHaveCount(0)
    await other.getByRole("button", { name: "Sign out curl from 203.0.113.7" }).click()
    await expect(other.locator("[data-slot=panel-count]")).toHaveText("1 session")
    await other.getByRole("button", { name: "Sign out other sessions" }).click()
    await expect(other).toContainText("Signed in nowhere else.")
    await expect(other.locator("[data-slot=panel-count]")).toHaveCount(0)
    await expect(other.getByRole("button", { name: /Sign out/ })).toHaveCount(0)
    await expect(page.locator("[data-slot=host-identity]")).toContainText("this device")
    expect(signedOut).toEqual(["DELETE s3", "POST revoke-others"])
  })
}

test("keys are drawn as what holds them, with no picture of where they reach", async ({ page }) => {
  await mockAccount(page)
  await page.goto("/account/keys")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)

  await expect(page.getByRole("heading", { name: "Where the keys reach" })).toHaveCount(0)
  await expect(page.getByRole("group", { name: "Keys" })).toHaveCount(0)
  await expect(page.getByRole("group", { name: "Roles" })).toHaveCount(0)

  // The tiles' counts are chips now, and a chip narrows the list.
  const chips = page.getByRole("group", { name: "Show" })
  await expect(chips.getByRole("button", { name: /Never used\s*1/ })).toBeVisible()
  await chips.getByRole("button", { name: /Expiring soon\s*1/ }).click()
  const rows = page
    .locator("[data-slot=panel]", { hasText: "In use" })
    .locator("[data-slot=choice-row]")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("github-actions")
  await expect(page.locator("#keys [data-slot=panel-header]")).toContainText("1 of 3 keys")
  await chips.getByRole("button", { name: /^All/ }).click()
  await expect(rows).toHaveCount(3)

  const github = page.locator("[data-slot=choice-row]", { hasText: "github-actions" })
  await expect(github.locator('img[src="/logos/github.svg"]')).toBeVisible()
  await expect(github).toContainText("expires")
  // An administrator reads everyone's keys, each with its owner's face.
  await expect(page.locator("[data-slot=choice-row]", { hasText: "grafana" })).toContainText(
    "Maria Rusu",
  )
  await expect(page.getByRole("heading", { name: "Revoked or expired" })).toBeVisible()
  await expect(page.getByText(/Authorization: Bearer vpsd_…/)).toBeVisible()
  // The heading names the page, and In use counts the matching keys.
  const line = page.locator("[data-slot=host-identity]")
  await expect(line).toHaveAttribute("data-layout", "project")
  await expect(line.getByText("API keys", { exact: true })).toBeVisible()
  await expect(page.locator("#keys [data-slot=panel-header]")).toContainText("3 keys")
  await expect(line).toContainText("1 limited")
  await expect(line).toContainText("2 read-only")
  await expect(line).toContainText("1 expiring in 4 days")
  await expect(line).toContainText("1 revoked or expired")
  await expect(line.getByRole("button", { name: "New key" })).toBeVisible()
  await expect(page.getByRole("button", { name: "New key" })).toHaveCount(1)
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)

  await page.getByRole("button", { name: "New key" }).click()
  await page.getByLabel("Name").fill("uptime-kuma")
  await expect(page.getByRole("dialog").locator('img[src="/logos/uptime-kuma.svg"]')).toBeVisible()
  await expect(
    page
      .getByRole("dialog")
      .getByText("Changes nothing, but reads every file as root, saved secrets included"),
  ).toBeVisible()
})

test("users are cards drawn by their faces, under the line that counts them", async ({ page }) => {
  await mockAccount(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/account/users")
  await expect(page.locator("[data-slot=stat-tile]")).toHaveCount(0)
  const line = page.locator("[data-slot=host-identity]")
  await expect(line).toContainText("4 accounts")
  await expect(line).toContainText("2 administrators")
  const all = page
    .getByRole("group", { name: "Show" })
    .getByRole("button", { name: "All", exact: true })
  const count = page.locator("[data-slot=panel-count]")
  await expect(all).toBeVisible()
  await expect(count).toHaveCount(0)

  // The band of sign-ins, two-factor and roles went: each card says them.
  await expect(page.locator("[data-slot=people-band]")).toHaveCount(0)

  const cards = page.locator("[data-slot=choice-row]")
  await expect(cards).toHaveCount(4)
  // Administrators first.
  await expect(cards.first()).toContainText("Ion Popescu")
  await expect(cards.nth(1)).toContainText("Maria Rusu")
  await expect(cards.filter({ hasText: "Deploy bot" })).toContainText("never signed in")
  await expect(page.getByRole("button", { name: "New user" })).toBeVisible()

  // The verdict narrows the cards to exactly the accounts it counts.
  await page.getByRole("button", { name: "Only the accounts a password alone opens" }).click()
  await expect(cards).toHaveCount(2)
  await expect(count).toHaveText("2 of 4")
  await expect(cards.filter({ hasText: "Guest" })).toHaveCount(0)
  await all.click()
  await expect(cards).toHaveCount(4)
  await expect(count).toHaveCount(0)

  // The picker on a card says what each role is, not only its word.
  await page.getByRole("combobox", { name: "Role of Deploy bot" }).click()
  await expect(page.getByRole("option", { name: /^Limited/ })).toContainText("as good as root")
  await expect(page.getByRole("option", { name: /^Read-only/ })).toContainText(
    "saved secrets included",
  )
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)

  // Changing the role from its picker does not open the editor behind it.
  await page.getByRole("button", { name: "Edit Maria Rusu" }).click()
  await expect(page.getByRole("dialog", { name: "Edit Maria Rusu" })).toBeVisible()
})

test.describe("account controls on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("help keeps its touch target clear of account actions after rotation", async ({ page }) => {
    await mockAccount(page)
    for (const [route, name] of [
      ["/account", "What happens to the picture"],
      ["/account/keys", "How a key is sent"],
      ["/account/security", "What recovery codes are for"],
    ]) {
      await page.goto(route)
      const help = page.getByRole("button", { name, exact: true })
      await expect(help).toBeVisible()
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 844, height: 390 },
      ]) {
        await page.setViewportSize(viewport)
        await risen(page)
        await help.scrollIntoViewIfNeeded()
        await expectPressBox(help)
      }
    }
    const help = page.getByRole("button", { name: "What recovery codes are for" })
    await help.tap({ position: { x: 2, y: 22 } })
    await expect(page.getByRole("dialog", { name: "What recovery codes are for" })).toBeVisible()
    await expect(page.locator("#disable-pw")).toHaveCount(0)
  })

  test("the user filter shares the Accounts heading and can return to everyone", async ({
    page,
  }) => {
    await mockAccount(page, session(true))
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto("/account/users")
    const head = page.locator("[data-slot=panel-header]").filter({ hasText: "Accounts" })
    const trigger = head.getByRole("group", { name: "Show" }).getByRole("button")
    await expect(trigger).toHaveAccessibleName("Filters")
    await expectPressBox(trigger)
    await trigger.tap()
    await page.getByRole("menuitemradio", { name: /^Enrollment required/ }).tap()
    await expect(page.locator("[data-slot=choice-row]")).toHaveCount(2)
    await expectTextFits(trigger)
    await trigger.tap()
    await page.getByRole("menuitemradio", { name: "All", exact: true }).tap()
    await expect(page.locator("[data-slot=choice-row]")).toHaveCount(4)
  })

  test("the full role fits and only another account's sign-in can be switched", async ({
    page,
  }) => {
    await mockAccount(page)
    await page.goto("/account/users")
    await expectPressBox(
      page.getByRole("button", { name: "Only the accounts a password alone opens" }),
    )
    const role = page
      .getByRole("combobox", { name: "Role of Ion Popescu" })
      .locator("[data-slot=select-value]")
    await expect(role).toHaveText("Administrator")
    expect(await role.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    await expect(page.getByText("@deploy · Must reset password")).toBeVisible()
    await expect(page.getByRole("switch", { name: "Ion Popescu can sign in" })).toBeDisabled()
    await expect(page.getByRole("switch", { name: "Maria Rusu can sign in" })).toBeEnabled()
    await page.getByRole("button", { name: "Edit Maria Rusu" }).tap()
    await expect(page.getByRole("dialog", { name: "Edit Maria Rusu" })).toBeVisible()
  })
})

test("security is a form with its state under each head", async ({ page }) => {
  await mockAccount(page, session(false, false))
  await page.goto("/account/security")
  // No picture of a sign-in's path: the Two-factor section's facts say it.
  await expect(page.getByRole("list", { name: "What a sign-in passes" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Two-factor" })).toBeVisible()
  // The section header carries both the reading and its action.
  const twoFactor = page.locator("[data-slot=setting]", { hasText: "Two-factor" })
  await expect(
    twoFactor.getByText("your password alone is enough · optional on this install"),
  ).toBeVisible()
  await expect(
    twoFactor.getByRole("button", { name: "Enable two-factor", exact: true }),
  ).toBeVisible()
  await expect(page.getByText(/one stolen credential away/)).toHaveCount(0)
  await readTip(
    page,
    twoFactor.getByRole("button", { name: "Why enable two-factor" }),
    /one stolen credential away/,
  )

  // Four sections, one under another on the column's edges.
  const column = page.locator("[data-slot=settings-column]")
  await expect(column.locator("[data-slot=setting]")).toHaveCount(4)
  await risen(page)
  const boxes = await column.locator("[data-slot=setting]").evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect()
      return { x: Math.round(box.x), y: box.y, bottom: box.bottom, width: Math.round(box.width) }
    }),
  )
  for (const [index, box] of boxes.entries()) {
    expect(box.x).toBe(boxes[0].x)
    expect(box.width).toBe(boxes[0].width)
    if (index > 0) expect(box.y).toBeGreaterThanOrEqual(boxes[index - 1].bottom)
  }
  expect(boxes[0].width).toBeLessThanOrEqual(768)
  await expectSettingsColumn(column, page.locator("[data-slot=page]"))
  await expect(page.getByRole("link", { name: "Review where you are signed in" })).toHaveAttribute(
    "href",
    "/account/sessions",
  )

  // The password rule lights as it is met.
  // Nothing is prefilled, and the current password alone raises no bar: a
  // password manager fills it in unasked.
  const bar = page.getByRole("region", { name: "Save changes" })
  for (const label of ["Current password", "New password", "Confirm new password"]) {
    const field = page.getByLabel(label, { exact: true })
    await expect(field).toHaveValue("")
    await expect(field).toHaveAttribute("type", "password")
  }
  await page.getByLabel("Current password", { exact: true }).fill("old-password-1A")
  await expect(bar).toHaveCount(0)

  // The password rule lights as it is met, and the change is the floating bar's.
  await page.getByLabel("New password", { exact: true }).fill("Correcthorse1")
  await expect(page.getByText("12 characters or more")).toHaveClass(/text-success/)
  await expect(page.getByText(/three of upper case/)).toHaveClass(/text-success/)
  const change = bar.getByRole("button", { name: /^Change password/ })
  await expect(bar.getByText("Password · The new passwords do not match yet")).toBeVisible()
  await expect(change).toBeDisabled()
  await page.getByLabel("Confirm new password", { exact: true }).fill("Correcthorse1")
  await expect(bar.getByText("Password · Signs out every session, this one included")).toBeVisible()
  const sent = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().endsWith("/api/v1/account/password"),
  )
  // Enter in a field is the bar's command.
  await page.getByLabel("Confirm new password", { exact: true }).press("Enter")
  expect((await sent).postDataJSON()).toEqual({
    currentPassword: "old-password-1A",
    newPassword: "Correcthorse1",
  })
})

test("security keeps its sections where they are as a factor is read, and fits a phone", async ({
  page,
}) => {
  await mockAccount(page)
  await page.goto("/account/security")
  const twoFactor = page.locator("[data-slot=setting]", { hasText: "Two-factor" })
  await expect(
    twoFactor.getByText("code after password or passkey · optional on this install"),
  ).toBeVisible()
  await expect(twoFactor.getByRole("button", { name: "Regenerate recovery codes" })).toBeVisible()
  await twoFactor.getByRole("button", { name: "Turn off" }).click()
  await expect(twoFactor.getByText("A password alone will be enough")).toBeVisible()
  await expect(twoFactor.getByRole("button", { name: "Turn two-factor off" })).toBeDisabled()
  await twoFactor.getByRole("button", { name: "Cancel" }).click()
  await expect(page.locator("#disable-pw")).toHaveCount(0)
  // Discard empties what was typed.
  await page.getByLabel("New password", { exact: true }).fill("x")
  const bar = page.getByRole("region", { name: "Save changes" })
  await bar.getByRole("button", { name: "Discard" }).click()
  await expect(page.getByLabel("New password", { exact: true })).toHaveValue("")
  await expect(bar).toHaveCount(0)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/account/security")
  await expect(page.getByRole("heading", { name: "Password" })).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    ),
  ).toBe(false)

  await expect(page.getByText("3 sessions signed in · 1 awaiting a second factor")).toBeVisible()
  const methods = page.getByRole("button", { name: "Sign-in methods" })
  await expect(methods).toHaveAttribute("aria-expanded", "false")
  await methods.click()
  const phone = page.locator("[data-slot=row]", { hasText: "Safari on iOS" })
  await expect(phone).toContainText("recovery code")
  await phone.scrollIntoViewIfNeeded()
  await expectTextFits(phone.getByText("192.168.1.20", { exact: true }))
  await expect(page.locator("[data-slot=row]", { hasText: "curl" })).toContainText("owes a code")

  // An install requiring two-factor still offers recovery, never the off switch.
  await mockAccount(page, session(true))
  await page.goto("/account/security")
  await expect(twoFactor.getByRole("button", { name: "Regenerate recovery codes" })).toBeVisible()
  await expect(twoFactor.getByRole("button", { name: "Turn off" })).toHaveCount(0)
})

for (const width of [1280, 1720, 390]) {
  test(`the account pages look right at ${width}`, async ({ page }) => {
    await mockAccount(page)
    await page.setViewportSize({ width, height: 1200 })
    for (const path of [
      "/account",
      "/account/sessions",
      "/account/keys",
      "/account/users",
      "/account/workspace",
    ]) {
      await page.goto(path)
      await page.waitForLoadState("networkidle")
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        ),
        `${path} scrolls sideways at ${width}`,
      ).toBe(false)
      const name = path.replaceAll("/", "-").slice(1)
      await page.screenshot({ path: `test-results/${name}-${width}.png`, fullPage: true })
    }
    await mockAccount(page, session(false, false))
    await page.goto("/account/security")
    await page.waitForLoadState("networkidle")
    await page.screenshot({ path: `test-results/account-security-${width}.png`, fullPage: true })
  })
}

test("acknowledging a one-time key clears it and the next creation starts with a blank form", async ({
  page,
}) => {
  await mockAccount(page)
  let minted = 0
  await page.route("**/api/v1/tokens/", async (route) => {
    if (route.request().method() === "POST")
      return json(route, { secret: `synthetic-key-${++minted}` })
    return json(route, tokens)
  })
  await page.goto("/account/keys")
  await page.getByRole("button", { name: "New key" }).click()
  await page.getByLabel("Name").fill("first key")
  await page.getByRole("button", { name: "Create key" }).click()
  await expect(page.getByRole("dialog")).toContainText("synthetic-key-1")
  await page.getByRole("button", { name: "I have saved it", exact: true }).click()
  await page.getByRole("button", { name: "New key" }).click()
  await expect(page.getByLabel("Name")).toHaveValue("")
  await expect(page.getByRole("dialog")).not.toContainText("synthetic-key-1")
  await page.getByLabel("Name").fill("second key")
  await page.getByRole("button", { name: "Create key" }).click()
  await expect(page.getByRole("dialog")).toContainText("synthetic-key-2")
  expect(minted).toBe(2)
})

// A session Just Hub opened says so, with the hub user whose ticket opened it (hub-link-protocol
// §9.9), in the same words Settings → Hub lists the account's choice with.
test("a session opened through Just Hub names the hub user", async ({ page }) => {
  await mockAccount(page, session(false, false))
  await page.route("**/api/v1/account/sessions", (route) =>
    json(route, [sessions[0], { ...sessions[1], authMethod: "hub", hubUser: "owner" }]),
  )
  await page.goto("/account/sessions")
  await expect(page.getByText("signed in through Just Hub by hub user owner")).toBeVisible()
})

for (const method of ["password", "unknown"]) {
  test(`completed ${method} session reports its recorded proof honestly`, async ({ page }) => {
    await mockAccount(page, session(false, false))
    await page.route("**/api/v1/account/sessions", (route) =>
      json(route, [{ ...sessions[0], authMethod: method }]),
    )
    await page.goto("/account/sessions")
    await expect(page.locator("[data-slot=host-identity]")).toContainText(
      method === "password" ? "password only" : "authentication method not recorded",
    )
    await expect(page.locator("[data-slot=host-identity]")).not.toContainText("password and")
    await page.goto("/account/security")
    await expect(
      page.getByText(
        method === "password" ? /1 on a password alone/ : /1 authentication method not recorded/,
      ),
    ).toBeVisible()
  })
}

for (const required of [false, true]) {
  test(`users describe enrollment and reset under ${required ? "required" : "optional"} two-factor`, async ({
    page,
  }) => {
    await mockAccount(page, session(required))
    await page.goto("/account/users")
    const reading = page.locator("[data-slot=host-identity]")
    await expect(reading).toContainText(
      required
        ? "1 administrator must enrol before signing in"
        : "1 administrator on a password alone",
    )
    const chip = page
      .getByRole("group", { name: "Show" })
      .getByRole("button", { name: required ? /^Enrollment required/ : /^Password only/ })
    await expect(chip).toContainText("2")
    const maria = page.locator("[data-slot=choice-row]", { hasText: "Maria Rusu" })
    await expect(maria).toContainText(required ? "enrolment required" : "password only")
    if (required) {
      await expect(reading).toContainText("3 enabled accounts")
      await expect(page.getByText("password only", { exact: true })).toHaveCount(0)
      await expect(page.getByText(/on a password alone/)).toHaveCount(0)
    }
    await chip.click()
    await expect(page.locator("[data-slot=choice-row]")).toHaveCount(2)
    await expect(page.locator("[data-slot=choice-row]", { hasText: "Guest" })).toHaveCount(0)
    await page.getByRole("group", { name: "Show" }).getByRole("button", { name: /^All/ }).click()
    await page.getByRole("button", { name: "More actions for Ion Popescu" }).click()
    await page.getByRole("menuitem", { name: "Reset two-factor" }).click()
    const reset = page.getByRole("dialog", { name: "Reset two-factor" })
    await expect(reset).toContainText(
      required
        ? "must enrol an authenticator again before completing sign-in"
        : "signs in with a password alone until they enrol an authenticator again",
    )
    await reset.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(reset).toHaveCount(0)
  })
}

test("required enrollment remains visible when only non-administrators need a factor", async ({
  page,
}) => {
  await mockAccount(page, session(true))
  await page.route("**/api/v1/dashboard-users/", (route) =>
    json(
      route,
      users.map((user) => (user.id === 2 ? { ...user, role: "limited" } : user)),
    ),
  )
  await page.goto("/account/users")
  const reading = page.locator("[data-slot=host-identity]")
  await expect(reading).toContainText("2 accounts must enrol before signing in")
  await expect(reading).not.toContainText("password alone")
  await expect(
    page.getByRole("group", { name: "Show" }).getByRole("button", { name: /^Enrollment required/ }),
  ).toContainText("2")
})

test("profile and security distinguish required enrollment from a password-only path", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  for (const required of [false, true]) {
    await mockAccount(page, session(required, false))
    await page.goto("/account")
    const line = page.locator("[data-slot=host-identity]")
    await expect(
      line.getByText(required ? "enrolment required" : "password only", { exact: true }),
    ).toBeVisible()
    if (required) await expect(line.getByText("password only", { exact: true })).toHaveCount(0)
    await page.goto("/account/security")
    const twoFactor = page.locator("[data-slot=setting]", { hasText: "Two-factor" })
    await expect(twoFactor).toContainText(
      required ? "set up an authenticator to finish signing in" : "your password alone is enough",
    )
    if (required) await expect(twoFactor).not.toContainText("your password alone is enough")
    await expect(twoFactor).toContainText(
      required ? "required on this install" : "optional on this install",
    )
  }
})

test("a long account name and sign-in controls have their own space", async ({ page }) => {
  await mockAccount(page)
  const name = "Alexandra Ionescu · Platform Operations"
  await page.route("**/api/v1/dashboard-users/", (route) =>
    json(
      route,
      users.map((user) => (user.id === 2 ? { ...user, displayName: name } : user)),
    ),
  )
  await page.goto("/account/users")
  const header = page.locator("[data-slot=host-identity]")
  await expect(header.getByRole("button", { name: "New user" })).toBeVisible()
  const account = page.locator("[data-slot=choice-row]").filter({ hasText: name })
  for (const width of [320, 360, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await risen(page)
    await expectTextFits(account.getByText(name, { exact: true }))
    await expectTextFits(account.getByText("password only", { exact: true }))
    const role = account.getByRole("combobox")
    await expectTextFits(role.getByText("Administrator", { exact: true }))
    const toggle = account.getByRole("switch")
    const menu = account.getByRole("button", { name: /^More actions/ })
    await expect(toggle).toBeEnabled()
    const [roleBox, toggleBox, menuBox] = await Promise.all([
      role.boundingBox(),
      toggle.boundingBox(),
      menu.boundingBox(),
    ])
    expect(roleBox!.x + roleBox!.width).toBeLessThan(toggleBox!.x)
    if (width < 1280) {
      expect(toggleBox!.y).toBeGreaterThan(menuBox!.y + menuBox!.height)
      expect(
        Math.abs(roleBox!.y + roleBox!.height / 2 - toggleBox!.y - toggleBox!.height / 2),
      ).toBeLessThan(2)
    }
  }

  // Enlarged text must leave an actual target for the name, with the role below it.
  await page.setViewportSize({ width: 320, height: 900 })
  for (const scale of [150, 200]) {
    const large = await page.addStyleTag({ content: `html {font-size:${scale}% !important}` })
    await header.scrollIntoViewIfNeeded()
    const warning = header.getByRole("button", { name: /Only the accounts a password alone opens/ })
    await expectTextFits(warning.getByText("1 admin without 2FA", { exact: true }))
    await expectPressBox(warning, 24)
    await account.evaluate((card) => card.scrollIntoView({ block: "center" }))
    await expectTextFits(account.getByText(name, { exact: true }))
    await expectTextFits(account.getByText("@maria", { exact: true }))
    await expectPressBox(account.getByRole("button", { name: `Edit ${name}` }))
    const role = account.getByRole("combobox")
    await expectTextFits(role.getByText("Administrator", { exact: true }))
    const toggle = account.getByRole("switch")
    await expectPressBox(toggle, 24)
    const box = (await role.boundingBox())!
    expect((await toggle.boundingBox())!.y).toBeGreaterThan(box.y + box.height)
    await large.evaluate((style) => {
      style.parentNode?.removeChild(style)
    })
  }
})

test("a cancelled factor change clears its challenge and returns to the right action", async ({
  page,
}) => {
  await mockAccount(page)
  await page.goto("/account/security")
  const factor = page.locator("[data-slot=setting]", { hasText: "Two-factor" }).first()
  const regenerate = factor.getByRole("button", { name: "Regenerate recovery codes" })
  const turnOff = factor.getByRole("button", { name: "Turn off", exact: true })
  await regenerate.click()
  await factor.getByLabel("Current password").fill("sample")
  await factor.getByRole("button", { name: "Cancel" }).click()
  await expect(regenerate).toBeFocused()
  await turnOff.click()
  await expect(factor.getByLabel("Current password")).toHaveValue("")
  await expect(factor.getByLabel("Current password")).toHaveAccessibleDescription(
    /password alone will be enough/,
  )
  await factor.getByRole("button", { name: "Cancel" }).click()
  await expect(turnOff).toBeFocused()
})

test("at double text each operator keeps an editor, identity and independent access controls", async ({
  page,
}) => {
  await mockAccount(page)
  await page.goto("/account/users")
  const accounts = page.locator("[data-slot=choice-row]")
  await expect(accounts).toHaveCount(users.length)
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    for (const user of users) {
      const row = accounts.filter({ hasText: user.displayName })
      await row.evaluate((el) => el.scrollIntoView({ block: "center" }))
      const edit = row.getByRole("button", { name: `Edit ${user.displayName}` })
      await expectTextFits(row.getByText(user.displayName, { exact: true }))
      await expectTextFits(row.getByText(`@${user.username}`))
      await expectPressBox(edit, 24)
      await expectPressBox(row.getByRole("button", { name: /^More actions/ }), 24)
      const toggle = row.getByRole("switch")
      if (user.id === me.id) await expect(toggle).toBeDisabled()
      else await expectPressBox(toggle, 24)
      expect((await row.getByRole("combobox").boundingBox())!.y).toBeGreaterThan(
        (await edit.boundingBox())!.y,
      )
    }
    for (const row of [accounts.first(), accounts.last()]) {
      const edit = row.getByRole("button", { name: /^Edit / })
      await edit.focus()
      await page.keyboard.press("Enter")
      const dialog = page.getByRole("dialog")
      await expect(dialog.getByLabel("Name", { exact: true })).toBeFocused()
      await dialog.getByRole("button", { name: "Cancel" }).click()
      await expect(edit).toBeFocused()
    }
  }
})

test("cancelling a new operator discards only that form", async ({ page }) => {
  await mockAccount(page)
  await page.goto("/account/users")
  const create = page.getByRole("button", { name: "New user" })
  await create.click()
  const dialog = page.getByRole("dialog", { name: "New dashboard user" })
  await dialog.getByLabel("Name", { exact: true }).fill("Operator")
  await dialog.getByLabel("Temporary password").fill("test only")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(create).toBeFocused()
  await create.click()
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("")
  await expect(dialog.getByLabel("Temporary password")).toHaveValue("")
  await expect(dialog.getByRole("radio", { name: /^Read-only/ })).toHaveAttribute(
    "aria-checked",
    "true",
  )
})
