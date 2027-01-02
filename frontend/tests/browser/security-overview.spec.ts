import { expect, test, type Locator, type Page } from "@playwright/test"
import { exposure } from "./network-fixture"
import { expectPhoneScreen } from "./phone-screen"
import { expectPressBox } from "./press-box"
import { risen, stillFrame } from "./risen"
import { rowHeights } from "./row-heights"
import {
  PENDING,
  failure,
  firewall,
  jails,
  mockLogins,
  sshd,
  viewer,
} from "./security-logins-fixture"
import { navigationButton } from "./navigation-button"
import { expectTextFits } from "./text-fit"

/**
 * The Security overview (`/security`) against the fixtures the Logins page
 * shares: the identity line, what needs attention with the control that fixes
 * each, the Protection table and the access boundary. No picture of the ways
 * in: the operator had it taken out on 11 Dec 2026, and every figure its
 * nodes carried is a cell, a fact or a finding here.
 *
 * Addresses are documentation ranges and made-up tailnet ones.
 */

const unreadable = failure(503, "unavailable", "the host could not be read")

/** An unprotected server: the panel open, ufw off, passwords on, nothing banning. */
const UNPROTECTED = {
  "/exposure": {
    grade: "open",
    summary: "The allowlist admits every address on the internet.",
    allowlist: ["0.0.0.0/0"],
    interfaces: [],
    client: "203.0.113.77",
  },
  "/firewall/": { ...firewall, enabled: false },
  "/fail2ban/": { available: false, running: false, jails: [] },
  "/ssh-sessions": [],
  "/logins/attackers": { attempts: 0, addresses: 0, windowHours: 24, capped: false, attackers: [] },
}

/** A calm server: keys only, nothing broken, a quiet day. */
const HEALTHY = {
  "/ssh/config": {
    ...sshd,
    settings: sshd.settings.map((setting) =>
      setting.key === "passwordauthentication" ? { ...setting, value: "no" } : setting,
    ),
  },
  "/logins/attackers": { attempts: 3, addresses: 1, windowHours: 24, capped: false, attackers: [] },
  "/security/boundary": {
    checkedAt: new Date().toISOString(),
    allowlist: ["127.0.0.1/32", "100.64.0.0/10"],
    client: "100.110.34.9",
    caddyPort: 8443,
    sshPorts: ["22"],
    tailnetIp: "100.110.34.31",
    previewMin: 21000,
    previewMax: 21999,
    checks: ["ingress", "allowlist", "tailnet", "ssh", "previews"].map((id) => ({
      id,
      state: "held",
      title: `${id} holds`,
      detail: `${id} evidence.`,
    })),
  },
}

const layer = (page: Page, id: string) =>
  page.locator(`[data-section=overview-protection] [data-layer="${id}"]:visible`)

const findings = (page: Page) => page.locator("[data-slot=overview-findings] [data-finding]")

async function settledPage(page: Page) {
  await page.waitForSelector("[data-slot=page]")
  await page.waitForFunction(() => !document.querySelector("[data-slot=page] [data-slot=skeleton]"))
  await risen(page)
}

/** Open a verdict that arrived late before inspecting its controls. */
async function readFindings(page: Page) {
  await settledPage(page)
  await expect(findings(page).first()).toBeAttached()
  const summary = page.getByRole("button", { name: /^\d+ findings?\b/, expanded: false })
  if (await summary.isVisible()) await summary.click()
  await expect(findings(page).first()).toBeVisible()
}

async function overflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
}

/** The tops of these landmarks, rounded. */
async function tops(locators: Locator[]) {
  return Promise.all(locators.map(async (locator) => Math.round((await locator.boundingBox())!.y)))
}

test("the overview has no picture: identity, findings, the protection table and the boundary", async ({
  page,
}) => {
  await mockLogins(page)
  await page.goto("/security")
  await settledPage(page)

  const main = page.locator("[data-slot=page]")
  await expect(main.locator("[data-slot=wire-flow]")).toHaveCount(0)
  await expect(main.locator("[data-slot=animated-beam], svg path[stroke-dasharray]")).toHaveCount(0)
  await expect(main.getByRole("list", { name: "The ways onto this machine" })).toHaveCount(0)
  await expect(main.locator("[data-slot=stat-grid], [data-slot=stat-tile]")).toHaveCount(0)

  const order = await page.evaluate(() =>
    Array.from(document.querySelector("[data-slot=page]")!.children)
      .filter((el) => el.getBoundingClientRect().height > 1)
      .map(
        (el) =>
          el.getAttribute("data-section") ??
          el.getAttribute("data-slot") ??
          el.querySelector("[data-slot=overview-findings]")?.getAttribute("data-slot") ??
          el.tagName.toLowerCase(),
      ),
  )
  expect(order).toEqual([
    "host-identity",
    "overview-findings",
    "overview-protection",
    "access-boundary",
  ])

  const line = main.getByRole("region", { name: "About dashboard access" })
  await expect(line.getByText("Dashboard access", { exact: true })).toBeVisible()
  await expect(line.locator("[data-slot=identity-state]")).toContainText("Tailscale only")
  await expect(line).toContainText("100.110.34.9")
  await expect(line).toContainText("100.110.34.31")
  await expect(line).not.toContainText("100.64.0.0/10")
})

test("a Tailscale-only line labels both addresses without repeating the network", async ({
  page,
}) => {
  await mockLogins(page)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/security")
    await settledPage(page)
    const line = page.locator("[data-slot=host-identity] [data-slot=fact-line]")
    await expect(line).not.toContainText("Tailscale")
    const facts = line.locator("[data-slot=fact]")
    await expect(facts.first()).toContainText("you")
    await expect(facts.last()).toContainText("this host")
    const addresses = ["100.110.34.9", "100.110.34.31"].map((ip) =>
      line.getByText(ip, { exact: true }),
    )
    await page.evaluate(() => document.fonts.ready)
    if (width > 640) {
      expect(new Set(await tops(addresses)).size, `${width}`).toBe(1)
      continue
    }
    // A phone's line leads with the state, then this visitor's own address.
    // The host's is left off whole rather than cut.
    await expectTextFits(addresses[0])
    await expect(facts.first()).toBeVisible()
    await expect(facts.last()).toBeHidden()
  }
})

test("every layer is a row with its state, its facts and the way to its page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockLogins(page)
  await page.goto("/security")
  await settledPage(page)

  for (const [id, name, href, state, facts] of [
    [
      "firewall",
      "Firewall",
      "/network/firewall",
      "enforcing",
      ["ufw", "3 rules", "deny inbound", ":22", ":443"],
    ],
    [
      "intrusion",
      "Intrusion prevention",
      "/security/intrusion",
      "watching",
      ["fail2ban", "2 banned now · 2 jails"],
    ],
    ["ssh", "SSH", "/security/ssh", "passwords allowed", ["sshd", "2 keys · 1 account", ":22"]],
    [
      "access",
      "Dashboard access",
      "/dashboard/configuration",
      "allowlisted",
      ["Caddy", ":8443", "100.64.0.0/10"],
    ],
    [
      "signed-in",
      "Signed in",
      "/security/logins",
      "1 session",
      ["ubuntu", "1 over ssh", "100.110.34.9"],
    ],
    [
      "connections",
      "Connections",
      "/network/connections",
      "1 from the internet",
      ["caddy", "2 addresses · 14 sockets", "203.0.113.50"],
    ],
  ] as const) {
    const row = layer(page, id)
    await expect(row).toHaveCount(1)
    await expect(row.getByRole("link", { name, exact: true })).toHaveAttribute("href", href)
    await expect(row.locator("[data-slot=status]")).toContainText(state)
    for (const fact of facts) await expect(row).toContainText(fact)
  }
  // Passwords are the amber one. A port asks for nothing, so it is in the page's ink.
  await expect(layer(page, "ssh").getByText("passwords allowed", { exact: true })).toHaveClass(
    /text-warning/,
  )
  await expect(layer(page, "firewall").getByText(":22", { exact: true })).toHaveClass(
    /text-foreground/,
  )
  // The products are their own marks, small, beside their names.
  await expect(layer(page, "intrusion").locator('img[src="/logos/fail2ban.webp"]')).toHaveCount(1)
  await expect(layer(page, "connections").locator('img[src="/logos/caddy.svg"]')).toHaveCount(1)
  await expect(layer(page, "signed-in").locator('img[src="/logos/tailscale.svg"]')).toHaveCount(1)

  // Rows read across: every row is one line, the same height.
  const heights = await rowHeights(page.locator("[data-section=overview-protection] tbody tr"))
  expect(new Set(heights).size).toBe(1)

  await layer(page, "signed-in").getByRole("link", { name: "Signed in" }).click()
  await expect(page).toHaveURL(/\/security\/logins$/)
})

test("an unprotected server leads with what to do, each button going to its control", async ({
  page,
}) => {
  // Hold the disclosure timer still to exercise the immediate verdict even
  // when a busy test machine takes longer than the server to answer.
  const now = Date.now()
  await page.clock.install({ time: new Date(now) })
  await page.clock.pauseAt(new Date(now + 1000))
  await mockLogins(page, [], { overrides: UNPROTECTED })
  await page.goto("/security")
  await expect(page.getByRole("heading", { name: "Needs attention" })).toBeVisible()
  await page.clock.resume()
  await settledPage(page)
  const rows = findings(page)
  // The fixture's boundary leaves one preview port outside it, the last word.
  await expect(rows).toHaveCount(4)
  const expected = [
    ["exposure.open", "critical", "Restrict", "/dashboard/configuration#allowlist"],
    ["firewall.off", "critical", "Enable", "/network/firewall"],
    [
      "ssh.passwords-unguarded",
      "warning",
      "Change",
      "/security/ssh?tab=settings&setting=passwordauthentication",
    ],
    ["boundary.previews", "warning", "Review", "/network/vpn"],
  ] as const
  for (const [index, [id, level, label, href]] of expected.entries()) {
    const row = rows.nth(index)
    await expect(row).toHaveAttribute("data-finding", id)
    // The level is the row's dot, and its word for a screen reader.
    await expect(row).toHaveAttribute("data-level", level)
    const button = row.getByRole("link", { name: label, exact: true })
    await expect(button).toHaveAttribute("href", href)
    await expect(button).toHaveAttribute("data-variant", "outline")
  }
  await expect(layer(page, "firewall").locator("[data-slot=status]")).toContainText("not enforcing")
  await expect(layer(page, "intrusion").locator("[data-slot=status]")).toContainText(
    "none installed",
  )
  await expect(layer(page, "access").locator("[data-slot=status]")).toContainText("anyone")
  await expect(page.locator("[data-slot=host-identity]")).toContainText("Open to the internet")

  // The button lands on the control.
  await rows.nth(1).getByRole("link").click()
  await expect(page).toHaveURL(/\/network\/firewall$/)
})

test("a finding's button lands on the directive it changes, focused", async ({ page }) => {
  await mockLogins(page, [], { overrides: UNPROTECTED })
  await page.goto("/security")
  await readFindings(page)
  await page
    .locator("[data-finding='ssh.passwords-unguarded']")
    .getByRole("link", { name: "Change", exact: true })
    .click()
  await expect(page).toHaveURL(/\/security\/ssh\?tab=settings&setting=passwordauthentication$/)
  await expect(page.getByRole("switch", { name: "Password authentication" })).toBeFocused()
})

test("a calm server says nothing needs attention in one quiet line", async ({ page }) => {
  await mockLogins(page, [], { overrides: HEALTHY })
  await page.goto("/security")
  await settledPage(page)
  const quiet = page.locator("[data-slot=overview-findings]")
  await expect(quiet).toHaveText("Nothing needs attention")
  await expect(page.getByRole("heading", { name: "Needs attention" })).toHaveCount(0)
  await expect(findings(page)).toHaveCount(0)
  await expect(page.locator("[data-section=access-boundary]")).toContainText("5 of 5 held")
})

test("the boundary counts what holds and names the broken part, which is also a finding", async ({
  page,
}) => {
  await mockLogins(page)
  await page.goto("/security")
  await readFindings(page)
  const boundary = page.locator("[data-section=access-boundary]")
  await expect(boundary).toContainText("4 of 5 held")
  await expect(boundary.locator("[data-check=ingress]")).toContainText(
    "Caddy is the only routable listener",
  )
  const previews = boundary.locator("[data-check=previews]")
  await expect(previews).toHaveAttribute("data-state", "broken")
  await expect(previews).toContainText("broken")
  await expect(previews).toContainText("21001 is funnelled")
  const finding = page.locator("[data-finding='boundary.previews']")
  await expect(finding).toContainText("21001 is funnelled")
  await expect(finding.getByRole("link")).toHaveAttribute("href", "/network/vpn")
  // A day of guessing at a password prompt is the other one here.
  await expect(page.locator("[data-finding='logins.failed-day']")).toContainText(
    "failed sign-ins in the last day",
  )
})

test("long access boundary evidence stays readable on desktop and phone", async ({ page }) => {
  const boundary = HEALTHY["/security/boundary"]
  const detail =
    "Caddy holds port 8443 on " +
    Array.from({ length: 10 }, (_, index) => `[2001:db8::${index + 1}]:8443`).join(", ")
  await mockLogins(page, [], {
    overrides: {
      ...HEALTHY,
      "/security/boundary": {
        ...boundary,
        checks: boundary.checks.map((check) =>
          check.id === "ingress" ? { ...check, detail } : check,
        ),
      },
    },
  })
  await page.goto("/security")
  const evidence = page.getByRole("list", { name: "Access boundary" }).getByText(detail)
  await expect(evidence).toBeVisible()
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await expect.poll(() => evidence.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(await overflow(page)).toBeLessThanOrEqual(0)
  }
})

test("a read that failed is unreadable on its row with Retry, at the row's height", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockLogins(page)
  await page.goto("/security")
  await settledPage(page)
  const rows = page.locator("[data-section=overview-protection] tbody tr")
  const before = await rowHeights(rows)

  await page.unrouteAll({ behavior: "ignoreErrors" })
  await mockLogins(page, [], {
    overrides: {
      "/fail2ban/": unreadable,
      "/security/crowdsec/": unreadable,
      "/connections": unreadable,
      "/ssh-sessions": unreadable,
      "/ssh/config": unreadable,
    },
  })
  await page.goto("/security")
  await settledPage(page)
  for (const id of ["intrusion", "ssh", "signed-in", "connections"]) {
    const row = layer(page, id)
    await expect(row).toHaveAttribute("data-state", "failed")
    await expect(row.locator("[data-slot=status]")).toContainText("unreadable")
    await expect(row.getByRole("button", { name: /^Retry/ })).toBeVisible()
    await expect(row).not.toContainText("not installed")
    await expect(row).not.toContainText("nobody")
  }
  const after = await rowHeights(rows)
  expect(after).toEqual(before)

  // Retry asks again, and the row reads once it answers.
  await page.unrouteAll({ behavior: "ignoreErrors" })
  await mockLogins(page)
  await layer(page, "signed-in").getByRole("button", { name: "Retry Signed in" }).click()
  await expect(layer(page, "signed-in").locator("[data-slot=status]")).toContainText("1 session")
})

test("with a read failed and nothing found, the line does not say all is well", async ({
  page,
}) => {
  await mockLogins(page, [], {
    overrides: { ...HEALTHY, "/connections": unreadable, "/ssh-sessions": unreadable },
  })
  await page.goto("/security")
  await settledPage(page)
  const line = page.locator("[data-slot=overview-findings]")
  await expect(line).toHaveText("Not every layer could be read")
  await expect(line).toHaveAttribute("data-unread", "")
  await expect(layer(page, "connections")).toHaveAttribute("data-state", "failed")
})

test("a pending check holds the verdict only and gets its own retry after the wait", async ({
  page,
}) => {
  await page.clock.install()
  await mockLogins(page, [], {
    overrides: { ...HEALTHY, "/security/boundary": PENDING, "/logins/attackers": PENDING },
  })
  await page.goto("/security")
  const line = page.locator("[data-slot=overview-findings]")
  const boundary = page.locator("[data-section=access-boundary]")
  await expect(line).toHaveAttribute("aria-busy", "true")
  await expect(layer(page, "firewall")).toHaveAttribute("data-state", "read")
  await expect(line).toHaveAttribute("aria-busy", "true")

  // Past the wait each missing read gets its own retry.
  await page.clock.fastForward(5_100)
  await expect(line).not.toHaveAttribute("aria-busy", "true")
  await expect(layer(page, "firewall")).toHaveAttribute("data-state", "read")
  await expect(boundary.getByRole("button", { name: "Retry Access boundary" })).toBeVisible()
  await expect(line).toHaveText("Not every layer could be read")
})

/** A read answered only when `open` is called, and every time after. */
async function heldBack(page: Page, path: string, body: unknown) {
  let open!: () => void
  const gate = new Promise<void>((resolve) => (open = resolve))
  await page.route(`**/api/v1${path}`, async (route) => {
    await gate
    // A Retry may have dropped the first ask; its route is gone with it.
    await route
      .fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
      .catch(() => {})
  })
  return open
}

test("late findings keep completed rows in place and reveal all their remedies", async ({
  page,
}) => {
  await page.clock.install()
  await mockLogins(page, [], { overrides: UNPROTECTED })
  const open = await heldBack(page, "/fail2ban/", UNPROTECTED["/fail2ban/"])
  await page.goto("/security")
  const row = layer(page, "firewall")
  await expect(row).toHaveAttribute("data-state", "read")
  await expect(page.locator("[data-slot=overview-findings]")).toHaveAttribute("aria-busy", "true")
  await page.clock.fastForward(600)
  await risen(page)
  const before = await tops([row])
  open()
  const summary = page.getByRole("button", { name: "4 findings · 2 critical" })
  await expect(summary).toBeVisible()
  await expect(summary).toContainText("The dashboard is open to the internet")
  expect(await tops([row])).toEqual(before)
  await summary.click()
  await expect(findings(page)).toHaveCount(4)
  await expect(findings(page).first().getByRole("link", { name: "Restrict" })).toBeVisible()
})

test("a read that answers after the wait lands in its row, and nothing moves", async ({ page }) => {
  await page.clock.install()
  await mockLogins(page, [], { overrides: HEALTHY })
  const open = await heldBack(page, "/fail2ban/", jails)
  await page.goto("/security")
  // The wait starts once the page is up: the skeleton says it is.
  await expect(page.locator("[data-slot=overview-findings]")).toHaveAttribute("aria-busy", "true")
  await page.clock.fastForward(5_100)
  await expect(layer(page, "intrusion")).toHaveAttribute("data-state", "failed")
  await risen(page)
  await page.evaluate(() => document.fonts.ready)
  const marks = [
    page.locator("[data-section=overview-protection]"),
    page.locator("[data-section=access-boundary]"),
  ]
  const before = await tops(marks)
  const row = (await layer(page, "intrusion").boundingBox())!.height

  open()
  await expect(layer(page, "intrusion")).toHaveAttribute("data-state", "read")
  await expect(page.locator("[data-slot=overview-findings]")).toHaveText("Nothing needs attention")
  expect(await tops(marks)).toEqual(before)
  expect((await layer(page, "intrusion").boundingBox())!.height).toBe(row)
})

test("on a phone a card that answers late takes the lines held for it, and the cards below stay", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.clock.install()
  await mockLogins(page, [], { overrides: HEALTHY })
  const open = await heldBack(page, "/fail2ban/", jails)
  await page.goto("/security")
  await expect(page.locator("[data-slot=overview-findings]")).toHaveAttribute("aria-busy", "true")
  await page.clock.fastForward(5_100)
  const card = page.locator("[data-section=overview-protection] li[data-layer=intrusion]")
  const below = page.locator("[data-section=overview-protection] li[data-layer=ssh]")
  await expect(card).toHaveAttribute("data-state", "failed")
  // Held, not shown: an unreadable card says so on its own line, and its fact
  // lines are kept blank for the answer.
  await expect(card.locator("[data-slot=held-facts]")).toHaveCSS("visibility", "hidden")
  await risen(page)
  await page.evaluate(() => document.fonts.ready)
  const [held, top] = [(await card.boundingBox())!.height, (await below.boundingBox())!.y]

  open()
  await expect(card).toHaveAttribute("data-state", "read")
  await expect(card.locator("dl")).toContainText("fail2ban")
  expect((await card.boundingBox())!.height).toBe(held)
  expect((await below.boundingBox())!.y).toBe(top)
})

test("Retry pressed from the keyboard leaves the focus on the row when the read answers", async ({
  page,
}) => {
  await page.clock.install()
  await mockLogins(page, [], { overrides: HEALTHY })
  const open = await heldBack(page, "/fail2ban/", jails)
  await page.goto("/security")
  // The wait starts once the page is up: the skeleton says it is.
  await expect(page.locator("[data-slot=overview-findings]")).toHaveAttribute("aria-busy", "true")
  await page.clock.fastForward(5_100)
  const retry = layer(page, "intrusion").getByRole("button", { name: "Retry Intrusion prevention" })
  await retry.focus()
  await page.keyboard.press("Enter")
  open()
  await expect(layer(page, "intrusion")).toHaveAttribute("data-state", "read")
  await expect(
    layer(page, "intrusion").getByRole("link", { name: "Intrusion prevention" }),
  ).toBeFocused()
})

test("a Retry answered after the reader clicked elsewhere leaves the focus where they left it", async ({
  page,
}) => {
  await page.clock.install()
  await mockLogins(page, [], { overrides: HEALTHY })
  const open = await heldBack(page, "/fail2ban/", jails)
  await page.goto("/security")
  await expect(page.locator("[data-slot=overview-findings]")).toHaveAttribute("aria-busy", "true")
  await page.clock.fastForward(5_100)
  const retry = layer(page, "intrusion").getByRole("button", { name: "Retry Intrusion prevention" })
  await retry.focus()
  await page.keyboard.press("Enter")
  // A click on a panel's bare title leaves the focus on the body, as the answer's
  // removal of Retry does: only the click says the reader moved on.
  await page.getByRole("heading", { name: "Protection" }).click()
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  open()
  await expect(layer(page, "intrusion")).toHaveAttribute("data-state", "read")
  await expect(
    layer(page, "intrusion").getByRole("link", { name: "Intrusion prevention" }),
  ).not.toBeFocused()
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
})

test("a Retry answered after the reader scrolled on leaves the scroll where it is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.clock.install()
  await mockLogins(page, [], { overrides: HEALTHY })
  const open = await heldBack(page, "/fail2ban/", jails)
  await page.goto("/security")
  await expect(page.locator("[data-slot=overview-findings]")).toHaveAttribute("aria-busy", "true")
  await page.clock.fastForward(5_100)
  const retry = layer(page, "intrusion").getByRole("button", { name: "Retry Intrusion prevention" })
  await retry.focus()
  await page.keyboard.press("Enter")
  // The shell's scroller, not the window, holds the page.
  const scroller = page.locator('[data-slot="sidebar-inset"] > div').last()
  const scrolled = await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })
  expect(scrolled).toBeGreaterThan(0)
  open()
  await expect(layer(page, "intrusion")).toHaveAttribute("data-state", "read")
  await expect(
    layer(page, "intrusion").getByRole("link", { name: "Intrusion prevention" }),
  ).toBeFocused()
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(scrolled)
})

test("the boundary: Retry's answer takes the focus, and a refusal says who may read it", async ({
  page,
}) => {
  await page.clock.install()
  await mockLogins(page, [], { overrides: HEALTHY })
  const open = await heldBack(page, "/security/boundary", HEALTHY["/security/boundary"])
  await page.goto("/security")
  // The wait starts once the page is up: the skeleton says it is.
  await expect(page.locator("[data-slot=overview-findings]")).toHaveAttribute("aria-busy", "true")
  await page.clock.fastForward(5_100)
  const boundary = page.locator("[data-section=access-boundary]")
  await boundary.getByRole("button", { name: "Retry Access boundary" }).focus()
  await page.keyboard.press("Enter")
  open()
  await expect(boundary.getByRole("list", { name: "Access boundary" })).toBeFocused()

  await mockLogins(page, [], {
    overrides: { ...HEALTHY, "/security/boundary": failure(403, "forbidden", "not yours") },
  })
  await page.goto("/security")
  await settledPage(page)
  await expect(boundary).toContainText("administrators only")
  await expect(boundary.getByRole("button", { name: "Retry Access boundary" })).toHaveCount(0)
  await expect(page.locator("[data-slot=overview-findings]")).toHaveText("Nothing needs attention")

  // A 403 that is not about the role (the allowlist stopped admitting this
  // address) is a failure, never "administrators only" to an administrator.
  await mockLogins(page, [], {
    overrides: {
      ...HEALTHY,
      "/security/boundary": failure(403, "network_denied", "your network is not permitted"),
    },
  })
  await page.goto("/security")
  await settledPage(page)
  await expect(boundary.getByRole("button", { name: "Retry Access boundary" })).toBeVisible()
  await expect(boundary).not.toContainText("administrators only")
  await expect(page.locator("[data-slot=overview-findings]")).toHaveText(
    "Not every layer could be read",
  )
})

test("failed sign-ins that cannot be read leave a keys-only server calm", async ({ page }) => {
  // No row reads them, and with keys only they make no finding: a host with no
  // sign-in record at all was amber for ever on a page where every row read.
  await mockLogins(page, [], { overrides: { ...HEALTHY, "/logins/attackers": unreadable } })
  await page.goto("/security")
  await settledPage(page)
  await expect(page.locator("[data-slot=overview-findings]")).toHaveText("Nothing needs attention")
})

test("a read that fails after it answered is the last reading, marked so", async ({ page }) => {
  await page.clock.install()
  await mockLogins(page, [], { overrides: HEALTHY })
  await page.goto("/security")
  await settledPage(page)
  const row = layer(page, "connections")
  await expect(row.locator("[data-slot=status]")).toContainText("from the internet")
  await expect(row.locator("[data-slot=stale]")).toHaveCount(0)
  const boundary = page.locator("[data-section=access-boundary]")

  await page.unrouteAll({ behavior: "ignoreErrors" })
  await mockLogins(page, [], {
    overrides: { ...HEALTHY, "/connections": unreadable, "/security/boundary": unreadable },
  })
  await page.clock.fastForward(61_000)
  // Its words stay, and say they are the last reading rather than now.
  await expect(row.locator("[data-slot=stale]")).toContainText("Not updating")
  await expect(row.locator("[data-slot=status]").first()).toContainText("from the internet")
  await expect(row).toHaveAttribute("data-state", "read")
  await expect(boundary.locator("[data-slot=stale]")).toContainText("Not updating")
  await expect(boundary).toContainText("5 of 5 held")
})

test("while the reads are out every row holds its place, and nothing moves as they land", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockLogins(page, [], {
    overrides: {
      "/firewall/": PENDING,
      "/fail2ban/": PENDING,
      "/connections": PENDING,
      "/ssh-sessions": PENDING,
      "/ssh/config": PENDING,
    },
  })
  await page.goto("/security")
  await expect(layer(page, "firewall")).toHaveAttribute("data-state", "reading")
  await expect(layer(page, "firewall")).not.toContainText("none")
  await expect(layer(page, "intrusion")).toHaveAttribute("data-state", "reading")
  await expect(page.locator("[data-slot=overview-findings]")).toHaveAttribute("aria-busy", "true")
  await risen(page)
  const table = page.locator("[data-section=overview-protection]")
  const rows = table.locator("tbody tr")
  const waiting = await rowHeights(rows)

  await page.unrouteAll({ behavior: "ignoreErrors" })
  await mockLogins(page, [], { overrides: HEALTHY })
  await page.goto("/security")
  await settledPage(page)
  const landed = await rowHeights(rows)
  expect(landed).toEqual(waiting)
  // With nothing to say, the quiet line stands where the waiting one stood.
  await expect(page.locator("[data-slot=overview-findings]")).toHaveText("Nothing needs attention")
})

test("the table and the boundary stand still while the findings' reads land", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockLogins(page, [], { overrides: { ...HEALTHY, "/fail2ban/": PENDING } })
  await page.goto("/security")
  const table = page.locator("[data-section=overview-protection]")
  const boundary = page.locator("[data-section=access-boundary]")
  // Only the missing check and the overall verdict wait.
  await expect(page.locator("[data-slot=overview-findings]")).toHaveAttribute("aria-busy", "true")
  await expect(boundary.locator("[data-check]")).toHaveCount(5)
  await expect(boundary).toContainText("5 of 5 held")
  await expect(layer(page, "firewall")).toHaveAttribute("data-state", "read")
  await expect(layer(page, "intrusion")).toHaveAttribute("data-state", "reading")
  await risen(page)
  const before = await tops([table, boundary])

  await page.unrouteAll({ behavior: "ignoreErrors" })
  await mockLogins(page, [], { overrides: HEALTHY })
  await page.goto("/security")
  await settledPage(page)
  expect(await tops([table, boundary])).toEqual(before)
})

test("a reader without system.admin is told who may read sshd, and no admin read is made", async ({
  page,
}) => {
  const asked: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (/\/api\/v1\/(ssh\/config|security\/suricata\/|logins\/attackers)/.test(path))
      asked.push(path)
  })
  await mockLogins(page, [], { session: viewer })
  await page.goto("/security")
  await settledPage(page)
  await expect(layer(page, "ssh").locator("[data-slot=status]")).toContainText(
    "administrators only",
  )
  await expect(layer(page, "ssh")).toHaveAttribute("data-state", "closed")
  // The other layers read as they do for an administrator.
  await expect(layer(page, "firewall").locator("[data-slot=status]")).toContainText("enforcing")
  // Findings that need sshd are not guessed at: the boundary's is still there.
  await expect(page.locator("[data-finding='boundary.previews']")).toHaveCount(1)
  await expect(page.locator("[data-finding^='ssh.']")).toHaveCount(0)
  expect(asked).toEqual([])
})

for (const available of [false, true]) {
  test(`fail2ban ${available ? "stopped" : "absent"} is said on its row and as a finding`, async ({
    page,
  }) => {
    await mockLogins(page, [], {
      overrides: { ...HEALTHY, "/fail2ban/": { available, running: false, jails: [] } },
    })
    await page.goto("/security")
    await readFindings(page)
    const state = layer(page, "intrusion").locator("[data-slot=status]")
    await expect(state).toContainText(available ? "fail2ban not running" : "none installed")
    const finding = page.locator(
      available ? "[data-finding='intrusion.stopped.fail2ban']" : "[data-finding='intrusion.none']",
    )
    await expect(finding).toHaveCount(1)
    await expect(finding.getByRole("link")).toHaveAttribute(
      "href",
      available ? "/security/intrusion?tab=fail2ban" : "/security/intrusion",
    )
  })
}

test("a finding's sentence opens whole inside the screen, on a phone and at a desk", async ({
  page,
}) => {
  await mockLogins(page, [], { overrides: UNPROTECTED })
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto("/security")
    await readFindings(page)
    const row = page.locator("[data-finding='exposure.open']")
    const title = "The dashboard is open to the internet"
    const trigger = row.getByRole("button", { name: title })
    await trigger.click()
    const pop = page.getByRole("dialog", { name: width === 390 ? "Finding details" : title })
    if (width === 390) {
      await expectPhoneScreen(pop, "task", width, 844)
      await expect(pop).toContainText(title)
    }
    await expect(pop).toContainText("admits every address on the internet before sign-in")
    // At rest: a popover grows into place, and a box read on the way there is a hair off.
    await stillFrame(page)
    const box = await pop.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const cut = [...el.querySelectorAll("p")].some((p) => p.scrollWidth > p.clientWidth + 1)
      return {
        left: r.left,
        right: r.right,
        bottom: r.bottom,
        cut,
        tall: el.scrollHeight > el.clientHeight + 1,
      }
    })
    expect(box.bottom).toBeLessThanOrEqual(844)
    expect(box.cut).toBe(false)
    expect(box.tall).toBe(false)
    if (width > 390) {
      expect(box.left).toBeGreaterThanOrEqual(8)
      expect(box.right).toBeLessThanOrEqual(width - 8)
      // At a desk it stands where it always did: under the title, at its start.
      const start = (await trigger.boundingBox())!.x
      expect(Math.abs(box.left - start)).toBeLessThan(1)
    }
    await page.keyboard.press("Escape")
    await expect(pop).toHaveCount(0)
    await expect(trigger).toBeFocused()
  }
})

test("on a phone each layer is a card, nothing is cut and nothing scrolls sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockLogins(page, [], { overrides: UNPROTECTED })
  await page.goto("/security")
  await readFindings(page)
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  await expect(page.locator("[data-section=overview-protection] table")).toBeHidden()
  const cards = page.locator("[data-section=overview-protection] li[data-layer]")
  await expect(cards).toHaveCount(6)
  await expect(layer(page, "firewall")).toContainText("every port")
  await expect(layer(page, "connections")).toContainText("2 addresses · 14 sockets")
  // Every word in a card is inside the card.
  const cut = await cards.evaluateAll((all) =>
    all.flatMap((card) => {
      const edge = card.getBoundingClientRect()
      return [...card.querySelectorAll("span, dd, dt, a")]
        .filter((el) => {
          const box = el.getBoundingClientRect()
          return box.width > 0 && (box.right > edge.right + 0.5 || box.left < edge.left - 0.5)
        })
        .map((el) => el.textContent)
    }),
  )
  expect(cut).toEqual([])
  // The findings' buttons stay in the window.
  for (const button of await findings(page).getByRole("link").all()) {
    const box = (await button.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(390)
  }
})

test("at 820px with the sidebar in a drawer the layers are cards and no evidence is cut", async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 1000 })
  await mockLogins(page, [], { overrides: UNPROTECTED })
  await page.goto("/security")
  await settledPage(page)
  await expect(page.locator("[data-slot=sidebar-container]")).toBeHidden()
  await expect(navigationButton(page)).toBeVisible()
  // Even with the drawer closed the page gutters leave less than 48rem for the table.
  await expect(page.locator("[data-section=overview-protection] table")).toBeHidden()
  await expect(page.locator("[data-section=overview-protection] li[data-layer]")).toHaveCount(6)
  await expect(layer(page, "access")).toContainText("0.0.0.0/0")
  // The boundary's evidence wraps under its title rather than being cut to a word.
  const detail = page.locator("[data-section=access-boundary] [data-check=ingress] > span").nth(1)
  const cut = await detail.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
  expect(cut).toBe(false)
  await expect(detail).toBeVisible()
  expect((await detail.boundingBox())!.width).toBeGreaterThan(300)
  expect(await overflow(page)).toBeLessThanOrEqual(0)
})

test("one width: every block shares the page's left edge and width at 2000px", async ({ page }) => {
  await page.setViewportSize({ width: 2000, height: 1000 })
  await mockLogins(page, [], { overrides: UNPROTECTED })
  await page.goto("/security")
  await readFindings(page)
  const boxes = await page.evaluate(() =>
    [
      "[data-slot=host-identity]",
      "[data-section=overview-protection]",
      "[data-section=access-boundary]",
    ]
      .map((selector) => document.querySelector(selector)!.getBoundingClientRect())
      .concat(
        document
          .querySelector("[data-slot=overview-findings]")!
          .closest("section")!
          .getBoundingClientRect(),
      )
      .map((box) => ({ left: Math.round(box.left), width: Math.round(box.width) })),
  )
  expect(new Set(boxes.map((box) => box.left)).size).toBe(1)
  expect(new Set(boxes.map((box) => box.width)).size).toBe(1)
  // The same outer frame as the detail pages, with a 32px gutter on each side.
  await expect(page.locator("[data-slot=page]")).toHaveCSS("width", "1640px")
  expect(boxes[0].width).toBe(1640 - 2 * 32)
})

test("a failed exposure read says so on the line, with Retry", async ({ page }) => {
  await mockLogins(page, [], { overrides: { "/exposure": unreadable } })
  await page.goto("/security")
  const line = page.locator("[data-slot=host-identity]")
  await expect(line).toContainText("Unreadable")
  await expect(line.getByRole("button", { name: "Retry" })).toBeVisible()
  await expect(layer(page, "access")).toHaveAttribute("data-state", "failed")

  // Answered, Retry goes with the failure: the focus goes to the grade it
  // brought, not to the page's body.
  await page.route("**/api/v1/exposure", (route) => route.fulfill({ json: exposure }))
  await line.getByRole("button", { name: "Retry how the dashboard is reached" }).focus()
  await page.keyboard.press("Enter")
  const grade = line.locator("[data-slot=exposure-grade]")
  await expect(grade).toBeFocused()
  // The state leaves room for a complete focus ring around the grade.
  const room = await grade.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const words = el.firstElementChild!.getBoundingClientRect()
    // Every box round it that cuts what leaves it.
    let shown = true
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(e)
      const clip = e.getBoundingClientRect()
      if (overflowX !== "visible") shown &&= box.left >= clip.left && box.right <= clip.right
      if (overflowY !== "visible") shown &&= box.top >= clip.top && box.bottom <= clip.bottom
    }
    return {
      inside: words.left - box.left >= 4 && box.bottom - words.bottom >= 2,
      shown,
    }
  })
  expect(room).toEqual({ inside: true, shown: true })

  // Refused for the reader's role, the line is unreadable for good, with no
  // Retry that would be refused the same.
  await mockLogins(page, [], {
    overrides: { "/exposure": failure(403, "forbidden", "not yours") },
  })
  await page.goto("/security")
  await settledPage(page)
  await expect(line).toContainText("Unreadable")
  await expect(line.getByRole("button", { name: /^Retry/ })).toHaveCount(0)
})

/**
 * Captures of every state at a desk's widths and a phone's, for looking at
 * rather than asserting on. Run only when `JD_OVERVIEW_SHOTS` names a folder.
 */
const SHOTS = process.env.JD_OVERVIEW_SHOTS
const STATES: {
  name: string
  session?: typeof viewer
  overrides?: Record<string, unknown>
  waiting?: boolean
}[] = [
  { name: "full" },
  { name: "healthy", overrides: HEALTHY },
  { name: "unprotected", overrides: UNPROTECTED },
  {
    name: "failed",
    overrides: {
      "/fail2ban/": unreadable,
      "/security/crowdsec/": unreadable,
      "/connections": unreadable,
      "/ssh-sessions": unreadable,
      "/ssh/config": unreadable,
    },
  },
  {
    name: "loading",
    waiting: true,
    overrides: {
      "/exposure": PENDING,
      "/firewall/": PENDING,
      "/fail2ban/": PENDING,
      "/connections": PENDING,
      "/ssh-sessions": PENDING,
      "/ssh/config": PENDING,
      "/security/boundary": PENDING,
    },
  },
  { name: "readonly", session: viewer },
]

test.describe("Protection on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 844, height: 390 } })

  test("adjacent layer names keep separate tap targets", async ({ page }) => {
    await mockLogins(page)
    await page.goto("/security")
    await settledPage(page)
    for (const id of ["firewall", "intrusion", "ssh", "access", "signed-in", "connections"]) {
      const name = layer(page, id).getByRole("link")
      await name.evaluate((link) => link.scrollIntoView({ block: "center" }))
      await expectPressBox(name)
    }
  })
})

test.describe("captures", () => {
  test.skip(!SHOTS, "set JD_OVERVIEW_SHOTS to a folder to take the captures")
  for (const [width, height] of [
    [1720, 1000],
    [1280, 900],
    [390, 844],
    [2000, 1000],
  ] as const) {
    for (const state of STATES) {
      if (width === 2000 && state.name !== "unprotected") continue
      test(`${state.name} at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height })
        await mockLogins(page, [], { session: state.session, overrides: state.overrides })
        await page.goto("/security")
        if (state.waiting) await page.waitForSelector("[data-slot=page]")
        else await settledPage(page)
        await stillFrame(page)
        await page.screenshot({ path: `${SHOTS}/overview-${state.name}-${width}.png` })
        const full = await page.evaluate(() => {
          const scroller = document.querySelector("[data-workspace-shell-scroll]")
          return scroller ? scroller.scrollHeight - scroller.clientHeight + window.innerHeight : 0
        })
        if (full > height) {
          await page.setViewportSize({ width, height: Math.min(full, 6000) })
          await stillFrame(page)
          await page.screenshot({ path: `${SHOTS}/overview-${state.name}-${width}-full.png` })
        }
      })
    }
  }
})
