import { expectPhoneScreen } from "./phone-screen"
import { expectSettingsColumn } from "./detail-frame"
import { choosePageView } from "./page-views"
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test"
import { iso, mockIntrusion, sshd, viewer, type Mutation } from "./security-intrusion-fixture"
import { loaded } from "./network-fixture"
import { risen, stillFrame } from "./risen"
import { expectPressBox } from "./press-box"
import { rowHeights } from "./row-heights"
import { fadedText } from "./faded"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * The SSH page (`/security/ssh`) against a mocked API: sshd's line, then
 * Overview, Settings and Log as views in the address. No picture: findings,
 * the ways a login gets in as a table, the day's counts that press into the
 * Log view, the keys and the host's own keys. Settings is the staged form
 * behind the product's save bar, whose draft outlives a switch of view; the
 * review names what a change does before anything is sent. Every state the
 * page can be in is drawn and asserted: no admin, no sshd, sshd stopped, a
 * configuration sshd refuses, reads still out or failed, nothing to list and
 * a very long list.
 *
 * The auth log's own tests (lens, journal fallback, the block from a line)
 * are in `security-ui.spec.ts`. Example data only.
 */

const JUMP_KEYS = [
  "allowtcpforwarding",
  "allowagentforwarding",
  "gatewayports",
  "permittunnel",
  "maxsessions",
]

const ED = "SHA256:Xq3v8m0b9N2kQ7sJt1yHf4LrP6wZcV5aU8eD2gKiO0A"
const RSA = "SHA256:b7T1nQ9zR3xY5wL2kJ8hF6dS4aP0mN1vC7eB3gH5iUk"
const DEPLOY = "SHA256:m4K8pW2rT6yU0iO9lZ3xC5vB7nM1aS2dF4gH6jQ8eR0"

/** sshd as the page reads it from a current backend: keys, host keys, the unit, the facts. */
const full = {
  ...sshd,
  managedFile: "/etc/ssh/sshd_config.d/00-just-dashboard.conf",
  configFile: "/etc/ssh/sshd_config",
  version: "OpenSSH_9.6p1",
  facts: { usePam: "yes" },
  service: { unit: "ssh.service", active: "active", enabled: "enabled", running: true },
  keySources: { files: [".ssh/authorized_keys", ".ssh/authorized_keys2"] },
  keyedAccounts: [
    {
      user: "ubuntu",
      keys: 2,
      entries: [
        {
          type: "ssh-ed25519",
          bits: 256,
          fingerprint: ED,
          comment: "ubuntu@laptop",
          file: "/home/ubuntu/.ssh/authorized_keys",
          line: 1,
        },
        {
          type: "ssh-rsa",
          bits: 4096,
          fingerprint: RSA,
          comment: "backup",
          file: "/home/ubuntu/.ssh/authorized_keys",
          line: 2,
        },
      ],
    },
    {
      user: "deploy",
      keys: 1,
      entries: [
        {
          type: "ssh-ed25519",
          bits: 256,
          fingerprint: DEPLOY,
          comment: "ci@web-1",
          options: ["restrict"],
          file: "/home/deploy/.ssh/authorized_keys",
          line: 1,
        },
      ],
    },
  ],
  hostKeys: [
    {
      type: "ssh-ed25519",
      bits: 256,
      fingerprint: "SHA256:h0StK3yE9d25519FiNgErPr1nT0nThEfIrStCoNnEcT",
      file: "/etc/ssh/ssh_host_ed25519_key.pub",
    },
    {
      type: "ecdsa-sha2-nistp256",
      bits: 256,
      fingerprint: "SHA256:eCdSaH0sTkEy9nIsTp256FiNgErPr1nTaBcDeFgHiJk",
      file: "/etc/ssh/ssh_host_ecdsa_key.pub",
    },
  ],
  settings: [
    ...sshd.settings,
    {
      key: "kbdinteractiveauthentication",
      label: "Keyboard-interactive",
      value: "no",
      default: "yes",
      group: "Authentication",
      detail: "Whether sshd may ask questions at login: PAM's password prompt, or a second factor.",
      options: ["no", "yes"],
      kind: "choice",
    },
  ],
}

const sessions = [
  {
    user: "ubuntu",
    tty: "pts/0",
    from: "100.64.12.7",
    loginTime: iso(40),
    idle: "active",
    pid: 4242,
    isSsh: true,
  },
  {
    user: "deploy",
    tty: "pts/1",
    from: "198.51.100.20",
    loginTime: iso(5),
    pid: 4310,
    isSsh: true,
  },
]

/** A session from an IPv6 address, the longest an address is. */
const V6 = "2001:db8:85a3:1f2e:8a2e:370:7334:1a2b"
/** A name wtmp wrote where the resolver gave it one, for an address: too long for any From. */
const HOST = "ec2-198-51-100-200.eu-central-1.compute.amazonaws.com"
const withV6 = [
  ...sessions,
  { user: "ubuntu", tty: "pts/2", from: V6, loginTime: iso(90), pid: 4400, isSsh: true },
  { user: "deploy", tty: "pts/3", from: HOST, loginTime: iso(120), pid: 4410, isSsh: true },
]

const bar = (page: Page) => page.getByRole("region", { name: "Save changes" })
const views = (page: Page) => page.getByRole("tablist", { name: "Views of sshd" })
const line = (page: Page) => page.locator("[data-slot=ssh-identity]")
const ways = (page: Page) => page.getByRole("table", { name: "How a login gets in" })

/** A row of the day's counts, by what it counts. */
function reading(page: Page, label: string) {
  return page
    .locator("[data-slot=day-count]")
    .filter({ has: page.getByText(label, { exact: true }) })
}

async function mock(
  page: Page,
  mutations: Mutation[] = [],
  options: Parameters<typeof mockIntrusion>[2] = {},
) {
  return mockIntrusion(page, mutations, {
    ...options,
    overrides: { "/ssh/config": full, ...options.overrides },
  })
}

/** Holds the named reads until released. */
async function gate(page: Page, paths: string[]) {
  let release = () => {}
  const open = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    if (paths.includes(path)) await open
    return route.fallback()
  })
  return release
}

async function boxes(blocks: Locator) {
  return Promise.all((await blocks.all()).map(async (block) => (await block.boundingBox())!))
}

/* The page */

test("the page opens on sshd's line and its Overview, with no picture", async ({ page }) => {
  await mock(page)
  await page.goto("/security/ssh")
  await loaded(page)

  await expect(page.locator("[data-slot=setting-picture]")).toHaveCount(0)
  await expect(page.locator("[data-slot=wire-flow]")).toHaveCount(0)
  // The first list opens the log. The table below explains the ways in.
  await expect(page.locator("[data-slot=stat-grid], [data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.locator("[data-slot=day-counts] [data-slot=day-filters]")).toHaveCount(1)
  const counts = (await page.getByRole("group", { name: "Last 24 hours" }).boundingBox())!
  expect(counts.y).toBeLessThan((await ways(page).boundingBox())!.y)

  await expect(line(page)).toContainText("sshd")
  await expect(line(page).locator("[data-slot=identity-facts]")).toContainText("port 22")
  // How a login gets in is the line's state: the fixture accepts passwords.
  await expect(line(page)).toContainText("Passwords accepted")
  // The socket holding the listener is not the expected answer, so it is said.
  await expect(line(page)).toContainText("held by ssh.socket")
  await expect(line(page)).not.toContainText("read from the file")
  await expect(line(page).getByRole("link", { name: "Add a key" })).toHaveAttribute(
    "href",
    "/system-users",
  )
  await line(page).getByRole("button", { name: "SSH actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Use it as a jump host" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Service details" })).toHaveAttribute(
    "href",
    "/processes/services/ssh.service",
  )
  await page.keyboard.press("Escape")

  await expect(views(page).getByRole("tab")).toHaveText(["Overview", "Settings", "Log"])
  await expect(views(page).getByRole("tab", { name: "Overview" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  // The settings are a view of their own, not the foot of the Overview.
  await expect(page.locator("[data-slot=ssh-setting]")).toHaveCount(0)
  await expect(page.getByLabel("Log lines")).toHaveCount(0)
})

test("the views are kept in the address, and Back leaves the page", async ({ page }) => {
  await mock(page)
  await page.goto("/security")
  await page.goto("/security/ssh")
  await loaded(page)

  await views(page).getByRole("tab", { name: "Settings" }).click()
  await expect(page).toHaveURL(/\/security\/ssh\?tab=settings$/)
  await expect(page.getByRole("switch", { name: "Password authentication" })).toBeVisible()
  await views(page).getByRole("tab", { name: "Log" }).click()
  await expect(page).toHaveURL(/\/security\/ssh\?tab=log$/)
  await expect(page.getByLabel("Log lines")).toBeVisible()
  await views(page).getByRole("tab", { name: "Overview" }).click()
  await expect(page).toHaveURL(/\/security\/ssh$/)

  // A view is not a place Back steps through: Back is the page before. The
  // address is the claim; waiting on the Security page's load is not.
  await page.goBack({ waitUntil: "commit" })
  await expect(page).toHaveURL(/\/security$/)
})

for (const [tab, shown] of [
  ["log", "[aria-label='Log lines']"],
  ["settings", "[data-slot=ssh-setting]"],
] as const) {
  test(`?tab=${tab} opens that view`, async ({ page }) => {
    await mock(page)
    await page.goto(`/security/ssh?tab=${tab}`)
    await expect(page.locator(shown).first()).toBeVisible()
    await expect(views(page).getByRole("tab", { selected: true })).toHaveText(
      tab === "log" ? "Log" : "Settings",
    )
  })
}

test("findings say what is wrong, each with the one button that changes it", async ({ page }) => {
  await mock(page)
  await page.goto("/security/ssh")
  await loaded(page)
  const findings = page.locator("[data-slot=finding-list]")
  // The fixture accepts passwords and lets a login open an Ethernet tunnel.
  await expect(findings.locator("[data-finding]")).toHaveCount(2)
  await expect(findings.locator("[data-finding=passwords]")).toContainText("Passwords are accepted")
  await expect(findings.locator("[data-finding=tunnels]")).toContainText("tunnel device")
  await findings.locator("[data-finding=passwords]").getByRole("button", { name: "Change" }).click()
  await expect(page).toHaveURL(/tab=settings/)
  await expect(page.getByRole("switch", { name: "Password authentication" })).toBeFocused()
})

test("a server with nothing wrong draws no findings", async ({ page }) => {
  await mock(page, [], {
    overrides: {
      "/ssh/config": {
        ...full,
        settings: full.settings.map((s) =>
          s.key === "passwordauthentication"
            ? { ...s, value: "no" }
            : s.key === "permittunnel"
              ? { ...s, value: "no" }
              : s,
        ),
      },
    },
  })
  await page.goto("/security/ssh")
  await loaded(page)
  await expect(line(page)).toContainText("Keys only")
  await expect(page.locator("[data-slot=finding-list]")).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Needs attention" })).toHaveCount(0)
})

test("how a login gets in is a table, and each Change lands on its directive", async ({ page }) => {
  await mock(page)
  await page.goto("/security/ssh")
  await loaded(page)
  const table = ways(page)
  const row = (way: string) => table.getByRole("row").filter({ hasText: way })
  await expect(row("Public keys")).toContainText("accepted")
  await expect(row("Public keys")).toContainText("3 keys in 2 accounts")
  await expect(row("Passwords")).toContainText("a guessed one is a shell")
  await expect(row("Root")).toContainText("keys only")
  await expect(row("Forwarding")).toContainText("refused")
  // Keyboard-interactive is off in the fixture: no row for it.
  await expect(row("Keyboard-interactive")).toHaveCount(0)
  // No list narrows who may log in: no row for it either.
  await expect(row("Who may sign in")).toHaveCount(0)
  // Every row one height.
  expect(new Set(await rowHeights(table.locator("tbody tr"))).size).toBe(1)

  await row("Root").getByRole("button", { name: "Change root" }).click()
  await expect(page.locator("#ssh-permitrootlogin")).toBeFocused()
  await views(page).getByRole("tab", { name: "Overview" }).click()
  await row("Forwarding").getByRole("button", { name: "Change forwarding" }).click()
  await expect(page.getByRole("combobox", { name: "TCP forwarding" })).toBeFocused()
})

test("a staged draft survives a switch of view, and the strip and the table say so", async ({
  page,
}) => {
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("switch", { name: "Password authentication" }).click()
  await expect(bar(page)).toContainText("1 unsaved change")
  const settingsTab = views(page).getByRole("tab", { name: /^Settings/ })
  await expect(settingsTab).toContainText("Unsaved changes")

  await views(page).getByRole("tab", { name: "Overview" }).click()
  // The bar is the form's; the draft is the page's.
  await expect(bar(page)).toHaveCount(0)
  await expect(settingsTab).toContainText("Unsaved changes")
  const passwords = ways(page).getByRole("row").filter({ hasText: "Passwords" })
  await expect(passwords).toHaveAttribute("data-staged", "true")
  await expect(passwords).toContainText("staged")
  // The table reads what sshd runs, not the draft.
  await expect(passwords).toContainText("accepted")

  await line(page).getByRole("link", { name: "Add a key" }).click()
  const leave = page.getByRole("dialog", { name: "Unsaved changes" })
  await expect(leave).toContainText("sshd settings")
  await leave.getByRole("button", { name: "Keep editing" }).click()
  await expect(page).toHaveURL(/\/security\/ssh$/)

  await views(page)
    .getByRole("tab", { name: /^Settings/ })
    .click()
  await expect(page.getByRole("switch", { name: "Password authentication" })).not.toBeChecked()
  await expect(bar(page)).toContainText("1 unsaved change")
  await bar(page).getByRole("button", { name: "Discard" }).click()
  await expect(settingsTab).not.toContainText("Unsaved changes")
})

test("a day's count is a press into the Log view, narrowed to what it counts", async ({ page }) => {
  const logs = await mock(page)
  await page.goto("/security/ssh")
  await loaded(page)
  const counts = page.getByRole("group", { name: "Last 24 hours" })
  await expect(counts.locator("[data-slot=day-count]")).toHaveCount(4)
  await reading(page, "Accepted logins").scrollIntoViewIfNeeded()
  await expect(reading(page, "Accepted logins").locator("[data-slot=day-count-figure]")).toHaveText(
    "2",
  )
  await risen(page)
  await expect(counts.locator("svg")).toHaveCount(0)
  const buttons = counts.getByRole("button")
  await expect(buttons).toHaveCount(4)
  const sizes = await boxes(buttons)
  expect(new Set(sizes.map((b) => Math.round(b.y))).size).toBe(1)
  for (const press of await buttons.all()) {
    const hit = (await press.boundingBox())!
    expect(hit.height).toBeGreaterThanOrEqual(36)
    expect(hit.height).toBeLessThanOrEqual(44)
    const figure = press.locator("[data-slot=day-count-figure]")
    const at = (await figure.boundingBox())!
    const label = (await press.locator("span").first().boundingBox())!
    expect(at.x).toBeGreaterThanOrEqual(label.x + label.width)
    expect(at.x + at.width).toBeLessThanOrEqual(hit.x + hit.width)
    expect(Math.abs(label.y + label.height / 2 - at.y - at.height / 2)).toBeLessThan(2)
  }

  await reading(page, "Failed attempts").getByRole("button").click()
  await expect(page).toHaveURL(/tab=log/)
  await expect
    .poll(() => logs.sockets.at(-1)?.getAll("f"))
    .toEqual(["event:ssh_failed", "event:ssh_invalid_user", "event:ssh_max_attempts"])
})

test("a pressed count pressed again lets its narrowing go, and so does a filter changed in the Log", async ({
  page,
}) => {
  const logs = await mock(page)
  await page.goto("/security/ssh")
  await loaded(page)
  const failed = () => reading(page, "Failed attempts").getByRole("button")
  const overview = () => views(page).getByRole("tab", { name: "Overview" }).click()
  const FAILED = ["event:ssh_failed", "event:ssh_invalid_user", "event:ssh_max_attempts"]

  await expect(failed()).toHaveAttribute("aria-pressed", "false")
  await expect(failed()).toHaveAccessibleName(/, show only its lines$/)
  await failed().click()
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual(FAILED)
  await overview()
  // The row offers to undo the filter selected in the log.
  await expect(failed()).toHaveAttribute("aria-pressed", "true")
  // A visible tick identifies the selection even on a hovered row.
  await expect(failed().locator('svg[aria-hidden="true"]')).toHaveCount(1)
  await expect(failed()).toHaveAccessibleName(/^Failed attempts \d+, show every line again$/)
  const asked = logs.sockets.length
  await failed().click()
  await expect(page).toHaveURL(/tab=log/)
  // Every line: no field narrows the log.
  await expect.poll(() => logs.sockets.length).toBeGreaterThan(asked)
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual([])
  await overview()
  await expect(failed()).toHaveAttribute("aria-pressed", "false")
  await expect(failed()).toHaveAccessibleName(/, show only its lines$/)

  // Changing the filter in the Log selects the corresponding row on Overview.
  await failed().click()
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual(FAILED)
  await page.getByRole("button", { name: /^Accepted\b/ }).click()
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual(["event:ssh_accepted"])
  await overview()
  await expect(failed()).toHaveAttribute("aria-pressed", "false")
  const accepted = reading(page, "Accepted logins").getByRole("button")
  await expect(page.locator("[data-slot=day-count] [aria-pressed=true]")).toHaveCount(1)
  await expect(accepted).toHaveAttribute("aria-pressed", "true")
  const opened = logs.sockets.length
  await views(page).getByRole("tab", { name: "Log" }).click()
  await expect(page.getByLabel("Log lines")).toBeVisible()
  await expect.poll(() => logs.sockets.length).toBeGreaterThan(opened)
  expect(logs.sockets.at(-1)?.getAll("f")).toEqual(["event:ssh_accepted"])

  // The narrowing is the Log's, kept for the tab: the page opened again
  // draws the row it matches as pressed.
  await page.reload()
  await loaded(page)
  await overview()
  await expect(accepted).toHaveAttribute("aria-pressed", "true")
})

test("a press left before the Log took it is not drawn as pressed", async ({ page }) => {
  await mock(page)
  // The auth log's source is held, so the pane never takes the ask.
  const release = await gate(page, ["/logs/source"])
  await page.goto("/security/ssh")
  await expect(line(page)).toBeVisible()
  const failed = reading(page, "Failed attempts").getByRole("button")
  await failed.click()
  await expect(page).toHaveURL(/tab=log/)
  await views(page).getByRole("tab", { name: "Overview" }).click()
  await expect(failed).toHaveAttribute("aria-pressed", "false")
  release()
})

// The count drawn pressed is the one the Log shows: not a press let go in
// the Log and then outmatched by a narrowing picked there, even in the same
// visit to the Log, and not while words typed in the Log narrow it further,
// though the count pressed is drawn again once they are cleared.
test("the count drawn pressed is the narrowing the Log shows now", async ({ page }) => {
  const logs = await mock(page)
  await page.goto("/security/ssh")
  await loaded(page)
  const overview = () => views(page).getByRole("tab", { name: "Overview" }).click()
  const failed = reading(page, "Failed attempts").getByRole("button")
  const attackers = reading(page, "Attackers").getByRole("button")
  const words = () => page.getByLabel("Filter the stream")
  const FAILED = ["event:ssh_failed", "event:ssh_invalid_user", "event:ssh_max_attempts"]

  // Attackers asks the failures' lines, as Failed attempts does. Words typed
  // over them: no count says those lines. Cleared: Attackers again.
  await attackers.click()
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual(FAILED)
  await words().fill("root")
  await expect.poll(() => logs.sockets.at(-1)?.get("q")).toBe("root")
  await overview()
  await expect(page.locator("[data-slot=day-count] [aria-pressed=true]")).toHaveCount(0)
  await views(page).getByRole("tab", { name: "Log" }).click()
  await words().fill("")
  await expect.poll(() => logs.sockets.at(-1)?.get("q") ?? "").toBe("")
  await overview()
  await expect(attackers).toHaveAttribute("aria-pressed", "true")
  await expect(failed).toHaveAttribute("aria-pressed", "false")

  // Attackers pressed, let go in the Log and the same lines picked there, in
  // one visit: the first count that asks them is drawn, not the press.
  await attackers.click()
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual([])
  await overview()
  await attackers.click()
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual(FAILED)
  await page.getByRole("button", { name: "Clear filters", exact: true }).click()
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual([])
  await page.getByRole("button", { name: /^Failed\b/ }).click()
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual(FAILED)
  await overview()
  await expect(failed).toHaveAttribute("aria-pressed", "true")
  await expect(attackers).toHaveAttribute("aria-pressed", "false")
})

test("the keys table names every key, and the host's own keys are listed", async ({ page }) => {
  await mock(page)
  await page.goto("/security/ssh")
  await loaded(page)
  const keys = page.getByRole("table", { name: "Authorized keys" })
  await expect(keys.locator("tbody tr")).toHaveCount(3)
  const first = keys.locator("tbody tr").first()
  await expect(first).toContainText("ubuntu")
  await expect(first).toContainText("2 keys")
  await expect(first).toContainText("ED25519 256")
  await expect(first).toContainText(ED)
  await expect(keys).toContainText("RSA 4096")
  await expect(keys).toContainText(DEPLOY)
  // Adding and removing keys stays on the Users page.
  await expect(
    page.locator("[data-slot=ssh-keys]").getByRole("link", { name: "Users" }),
  ).toHaveAttribute("href", "/system-users")
  const host = page.getByRole("table", { name: "Host keys" })
  await expect(host.locator("tbody tr")).toHaveCount(2)
  await expect(host).toContainText("ECDSA")
})

test("who is signed in now is drawn only when somebody is", async ({ page }) => {
  await mock(page)
  await page.goto("/security/ssh")
  await loaded(page)
  await expect(page.locator("[data-slot=ssh-sessions]")).toHaveCount(0)

  await mock(page, [], { overrides: { "/ssh-sessions": sessions } })
  await page.reload()
  const table = page.getByRole("table", { name: "Signed in over SSH" })
  await expect(table.locator("tbody tr")).toHaveCount(2)
  await expect(table).toContainText("198.51.100.20")
  await expect(
    page.locator("[data-slot=ssh-sessions]").getByRole("link", { name: "Logins" }),
  ).toHaveAttribute("href", "/security/logins")
})

test("nothing on the Overview moves when who is signed in lands, and only its tables wait", async ({
  page,
}) => {
  // A wide panel puts the sessions beside the ways, which narrows them, and
  // Authorized keys stand under both: a session read that landed after the
  // tables were drawn moved both under the reader.
  await page.setViewportSize({ width: 1720, height: 1000 })
  await mock(page, [], { overrides: { "/ssh-sessions": sessions } })
  const release = await gate(page, ["/ssh-sessions"])
  // Every frame from the first one the tables are drawn in: the ways'
  // width, and how far under the Overview's top the keys stand.
  await page.addInitScript(() => {
    const seen: { ways: number; keys: number }[] = []
    Object.assign(window, { __seen: seen })
    const frame = () => {
      const top = document.querySelector("[data-slot=ssh-overview]")
      const ways = document.querySelector<HTMLElement>("[data-slot=ssh-ways]")
      const keys = document.querySelector("[data-slot=ssh-keys]")
      if (top && ways && keys)
        seen.push({
          ways: ways.offsetWidth,
          keys: keys.getBoundingClientRect().top - top.getBoundingClientRect().top,
        })
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
  const config = page.waitForResponse((response) => response.url().includes("/api/v1/ssh/config"))
  await page.goto("/security/ssh")
  await config
  // The configuration is in: the line, the strip and the day's counts stand,
  // and the tables wait for who is in.
  await expect(page.locator("[data-slot=ssh-overview]")).toBeVisible()
  await expect(page.locator("[data-slot=day-counts]")).toBeVisible()
  await expect(page.locator("[data-slot=ssh-overview] [data-slot=loading-label]")).toHaveText(
    "Reading who is signed in",
  )
  await expect(ways(page)).toHaveCount(0)
  // Settings need no sessions, and do not wait for them.
  await views(page).getByRole("tab", { name: "Settings" }).click()
  await expect(page.locator("[data-slot=ssh-setting]").first()).toBeVisible()
  await views(page).getByRole("tab", { name: "Overview" }).click()
  await page.evaluate(() => document.fonts.ready)
  release()
  await expect(page.getByRole("table", { name: "Signed in over SSH" })).toBeVisible()
  await risen(page)
  await page.evaluate(() => new Promise((done) => setTimeout(done, 300)))
  const seen = await page.evaluate(
    () => (window as unknown as { __seen: { ways: number; keys: number }[] }).__seen,
  )
  expect(seen.length).toBeGreaterThan(0)
  expect(new Set(seen.map((frame) => frame.ways)).size).toBe(1)
  expect(new Set(seen.map((frame) => Math.round(frame.keys))).size).toBe(1)
})

/* Layout */

for (const width of [1100, 1280, 1536, 1720, 2000]) {
  test(`the ways keep their detail, a fingerprint and an address are whole, and no row grows, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 })
    await mock(page, [], { overrides: { "/ssh-sessions": withV6 } })
    await page.goto("/security/ssh")
    await loaded(page)
    await risen(page)
    await page.evaluate(() => document.fonts.ready)
    // Cut is any box in the cell that clips its text: the cell's own, or the
    // address's inside it.
    const whole = (cells: Locator) =>
      cells.evaluateAll((all) =>
        all.map((cell) => ({
          text: cell.textContent,
          cut: [cell, ...cell.querySelectorAll("*")].some(
            (box) =>
              getComputedStyle(box).overflowX !== "visible" && box.scrollWidth > box.clientWidth,
          ),
        })),
      )

    // How a login gets in reads its detail at every desk width: paired at
    // `xl` it lost it from 1280 to about 1500px.
    await expect(ways(page).getByRole("columnheader", { name: "Detail" })).toBeVisible()
    await expect(ways(page).getByRole("cell", { name: "3 keys in 2 accounts" })).toBeVisible()

    // Even at 1536 the views can leave too little room for both tables.
    const waysBox = (await page.locator("[data-slot=ssh-ways]").boundingBox())!
    const sessionsBox = (await page.locator("[data-slot=ssh-sessions]").boundingBox())!
    const table = page.getByRole("table", { name: "Signed in over SSH" })
    if (width >= 1720) {
      expect(sessionsBox.x).toBeGreaterThan(waysBox.x + waysBox.width)
      expect(Math.abs(sessionsBox.y - waysBox.y)).toBeLessThanOrEqual(1)
    } else {
      expect(sessionsBox.y).toBeGreaterThan(waysBox.y + waysBox.height)
      expect(Math.abs(sessionsBox.width - waysBox.width)).toBeLessThanOrEqual(1)
    }
    await expect(table.getByRole("columnheader", { name: "Terminal" })).toBeVisible()

    // The host's keys run the column under them, file and all, and every
    // fingerprint is whole: it is compared with a client's prompt.
    const overview = (await page.locator("[data-slot=ssh-overview]").boundingBox())!
    const host = (await page.locator("[data-slot=ssh-host-keys]").boundingBox())!
    expect(Math.abs(host.x - overview.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(host.width - overview.width)).toBeLessThanOrEqual(1)
    expect(host.y).toBeGreaterThan(Math.max(waysBox.y + waysBox.height, sessionsBox.y))
    const hostTable = page.getByRole("table", { name: "Host keys" })
    await expect(hostTable.getByRole("columnheader", { name: "File" })).toBeVisible()
    const fingerprints = await whole(page.locator("[data-slot=host-key-fingerprint]"))
    expect(fingerprints).toHaveLength(2)
    for (const cell of fingerprints) expect(cell.cut, cell.text!).toBe(false)
    // They stand before who holds a key.
    const keys = (await page.locator("[data-slot=ssh-keys]").boundingBox())!
    expect(keys.y).toBeGreaterThan(host.y + host.height)

    // An IPv4 address is whole; an IPv6 one takes what the row leaves, cut
    // there with the whole of it in its hover, and grows no row.
    const from = page.locator("[data-slot=session-from]")
    const ipv4 = (await whole(from)).filter((c) => /^\s*\d+\.\d+\.\d+\.\d+/.test(c.text ?? ""))
    expect(ipv4.length).toBeGreaterThan(0)
    for (const cell of ipv4) expect(cell.cut, cell.text!).toBe(false)
    await expect(from.filter({ hasText: "2001:db8" })).toHaveAttribute("title", `${V6}, internet`)
    // A host name is cut inside its cell too, never drawn over Since: no box
    // that lets its text run on holds more than it shows (the name's own
    // `.truncate` clips, so it does not count), and nothing is drawn past the
    // cell's padding.
    const named = from.filter({ hasText: "amazonaws" })
    await expect(named).toHaveAttribute("title", HOST)
    const inside = await from.evaluateAll((cells) =>
      cells.map((cell) => {
        const box = cell.getBoundingClientRect()
        const right = box.right - parseFloat(getComputedStyle(cell).paddingRight)
        const spills = [cell, ...cell.querySelectorAll<HTMLElement>("*")].some((node) => {
          const style = getComputedStyle(node)
          return (
            style.display !== "inline" &&
            style.overflowX === "visible" &&
            node.scrollWidth > node.clientWidth + 1
          )
        })
        return (
          !spills &&
          [...cell.querySelectorAll("*")].every(
            (child) => child.getBoundingClientRect().right <= right + 0.5,
          )
        )
      }),
    )
    expect(inside).not.toContain(false)
    // Beside the ways the name is longer than its column, and cut there.
    if (width >= 1720)
      expect(
        await named.locator(".truncate").evaluate((node) => node.scrollWidth > node.clientWidth),
      ).toBe(true)
    expect(new Set(await rowHeights(table.locator("tbody tr"))).size).toBe(1)
    const container = table.locator("xpath=..")
    expect(
      await container.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(0)
    // The time is one line: it never wraps beside a long address.
    for (const since of await table.locator("tbody tr td:nth-child(3)").all())
      expect(await since.evaluate((cell) => getComputedStyle(cell).whiteSpace)).toBe("nowrap")
  })
}

for (const width of [1280, 1720, 2000]) {
  test(`each view has one left edge and one width at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 })
    await mock(page, [], { overrides: { "/ssh-sessions": sessions } })
    await page.goto("/security/ssh")
    await loaded(page)
    await risen(page)

    // Overview: every block on one column of at most 1440px.
    await expect(page.getByRole("table", { name: "Host keys" })).toBeVisible()
    const overview = await boxes(page.locator("[data-slot=ssh-overview] > *"))
    expect(overview.length).toBeGreaterThanOrEqual(4)
    expect(new Set(overview.map((box) => Math.round(box.x))).size).toBe(1)
    expect(new Set(overview.map((box) => Math.round(box.width))).size).toBe(1)
    expect(overview[0].width).toBeLessThanOrEqual(1440)
    const [{ x: left, width: measure }] = overview
    // The content clears the 176px list and 24px gap or starts under the picker.
    const head = (await line(page).boundingBox())!
    const controls = page.locator("[data-slot=page-view-controls]")
    const strip = (await controls.boundingBox())!
    const compact = await page.locator("[data-slot=page-view-picker]").isVisible()
    expect(Math.abs(strip.x - head.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(left - head.x - (compact ? 0 : 200))).toBeLessThanOrEqual(1)
    expect(Math.abs(left + measure - head.x - head.width)).toBeLessThanOrEqual(1)
    if (!compact) expect(strip.width).toBe(176)

    const top = (await page.locator("[data-slot=ssh-overview]").boundingBox())!

    // The form and its jump menu share the centre of the reading area.
    await choosePageView(page, "Settings")
    const column = page.locator("[data-slot=settings-column]")
    await expect(column).toBeVisible()
    await risen(page)
    const index = (await page.locator("[data-slot=settings-index]").boundingBox())!
    await expectSettingsColumn(column, page.getByRole("tabpanel"))
    expect(Math.abs(index.y - top.y)).toBeLessThanOrEqual(1)
    const box = (await column.boundingBox())!
    expect(index.x).toBe(box.x)
    expect(index.width).toBe(box.width)
    const sections = await boxes(column.locator("[data-slot=setting]"))
    expect(sections.length).toBeGreaterThanOrEqual(4)
    expect(new Set(sections.map((s) => Math.round(s.x))).size).toBe(1)
    expect(new Set(sections.map((s) => Math.round(s.width))).size).toBe(1)

    // Log: a pane on the same column, from the same top, to the window's foot.
    await choosePageView(page, "Log")
    await expect(page.getByLabel("Log lines")).toBeVisible()
    await risen(page)
    const sheet = (await page.locator("[data-slot=page]").boundingBox())!
    const log = (await page
      .getByRole("tabpanel")
      .locator("[data-slot=pane]")
      .first()
      .boundingBox())!
    expect(Math.abs(log.x - left)).toBeLessThanOrEqual(1)
    expect(Math.abs(log.width - measure)).toBeLessThanOrEqual(1)
    expect(Math.abs(log.y - top.y)).toBeLessThanOrEqual(1)
    expect(log.y + log.height).toBeLessThanOrEqual(sheet.y + sheet.height)
    expect(log.height).toBeGreaterThan(500)
    // The head never moved while the views changed under it.
    expect((await line(page).boundingBox())!).toEqual(head)
    expect((await controls.boundingBox())!).toEqual(strip)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0)
  })
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("the phone section index hands focus to the chosen heading", async ({ page }) => {
    await mock(page)
    await page.goto("/security/ssh?tab=settings")
    await loaded(page)
    await index(page).tap()
    const menu = page.getByRole("menu", { name: "Sections of sshd's settings" })
    await expectPhoneScreen(menu, "destinations", 390, 844)
    await entry(page, "Access").tap()
    await expect(menu).toHaveCount(0)
    await expect(
      page.locator("#ssh-section-access").getByRole("heading", { name: "Access", exact: true }),
    ).toBeFocused()
    await expect(index(page)).toContainText("Access")
  })

  test("every view is one pane and nothing scrolls sideways", async ({ page }) => {
    await mock(page, [], { overrides: { "/ssh-sessions": sessions } })
    const sideways = () =>
      page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    await page.goto("/security/ssh")
    await loaded(page)
    await expect(ways(page)).toBeVisible()
    // A detail cut to a letter is left out, not drawn.
    await expect(ways(page).getByRole("columnheader", { name: "Detail" })).toBeHidden()
    expect(await sideways()).toBeLessThanOrEqual(0)
    for (const view of ["Settings", "Log"]) {
      await choosePageView(page, view)
      await risen(page)
      expect(await sideways(), view).toBeLessThanOrEqual(0)
    }
    // The log fills the available width and starts 16px below the picker.

    await expect(page.getByLabel("Log lines")).toBeVisible()
    await risen(page)
    const sheet = (await page.locator("[data-slot=page]").boundingBox())!
    const pane = page.getByRole("tabpanel").locator("[data-slot=pane]").first()
    const log = (await pane.boundingBox())!
    expect(Math.abs(log.x - sheet.x)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(log.width - sheet.width)).toBeLessThanOrEqual(0.5)
    // Its foot, with the count of lines, stands clear of the tab bar and close over it.
    const tabs = (await page.locator("[data-slot=tab-bar]").boundingBox())!
    const clear = tabs.y - log.y - log.height
    expect(clear).toBeGreaterThanOrEqual(0)
    expect(clear).toBeLessThanOrEqual(12)
    const strip = (await page.locator("[data-slot=page-view-controls]").boundingBox())!
    expect(Math.abs(log.y - (strip.y + strip.height + 16))).toBeLessThanOrEqual(0.5)

    expect(
      await pane.evaluate((node) => {
        const style = getComputedStyle(node)
        return [style.borderLeftWidth, style.borderTopWidth, style.borderRightWidth]
      }),
    ).toEqual(["0px", "0px", "0px"])
  })
})

test("on a short window the log's foot is reached, not cut off", async ({ page }) => {
  // The pane keeps a floor a log is readable at (320px). Where the window
  // leaves less, the view scrolls as a page, so the pane's last lines and
  // its foot are under the reader's hand rather than past the sheet's edge.
  await page.setViewportSize({ width: 1280, height: 480 })
  await mock(page)
  await page.goto("/security/ssh?tab=log")
  await expect(page.getByLabel("Log lines")).toBeVisible()
  await risen(page)
  const view = page.getByRole("tabpanel")
  const pane = view.locator("[data-slot=pane]").first()
  expect((await pane.boundingBox())!.height).toBeGreaterThanOrEqual(319.5)
  expect(await view.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true)
  await view.evaluate((node) => node.scrollTo({ top: node.scrollHeight }))
  const [box, foot] = [(await view.boundingBox())!, (await pane.boundingBox())!]
  expect(foot.y + foot.height).toBeLessThanOrEqual(box.y + box.height)
  // With the gutter's room still under it.
  expect(box.y + box.height - (foot.y + foot.height)).toBeGreaterThanOrEqual(31)
})

test("with no sshd on a phone turned sideways, the install command scrolls into reach", async ({
  page,
}) => {
  // The state stands where the views would, in a page that does not scroll
  // itself, so a short window cut the command off unless the state scrolls.
  await page.setViewportSize({ width: 740, height: 240 })
  await mock(page, [], {
    overrides: {
      "/ssh/config": {
        ...full,
        available: false,
        install: {
          distribution: "Ubuntu",
          package: "openssh-server",
          command: "apt install openssh-server",
        },
      },
    },
  })
  await page.goto("/security/ssh")
  const copy = page.getByRole("button", { name: "Copy the install command" })
  await expect(copy).toBeAttached()
  await risen(page)
  // Cut at the window's foot as it opens, or there is nothing to reach.
  const opened = (await copy.boundingBox())!
  expect(opened.y + opened.height).toBeGreaterThan(240)
  // A reader's wheel, not a script's scroll: a box that hides its overflow
  // can still be scrolled from script.
  await page.getByText("No SSH server on this host", { exact: true }).hover()
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 200)
  await expect.poll(async () => (await copy.boundingBox())!.y).toBeLessThan(opened.y)
  const box = (await copy.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(240)
  expect(box.y).toBeGreaterThanOrEqual(0)
})

test.describe("with scrollbars that take room", () => {
  // Headless Chromium hides scrollbars; a desktop set to show them (Windows,
  // or Linux and macOS set to always) gives a scrolling view a gutter, and
  // with it the views centred their column on less width than the head did.
  // A browser of its own, launched without the flag that hides them: launch
  // options cannot change for one group of a file's tests.
  let browser: Browser
  let context: BrowserContext | undefined
  test.beforeAll(async ({ playwright }) => {
    browser = await playwright.chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] })
  })
  test.afterAll(async () => browser?.close())
  test.afterEach(async () => {
    await context?.close()
    context = undefined
  })
  const open = async (baseURL: string | undefined, width: number, height: number) => {
    context = await browser.newContext({
      baseURL,
      viewport: { width, height },
      timezoneId: "UTC",
      locale: "en-US",
    })
    return context.newPage()
  }

  for (const width of [1280, 1720]) {
    test(`the head, the strip and every view keep one left and right edge, at ${width}`, async ({
      baseURL,
    }) => {
      const page = await open(baseURL, width, 900)
      await mock(page, [], { overrides: { "/ssh-sessions": sessions } })
      await page.goto("/security/ssh")
      await loaded(page)
      await risen(page)
      // Scrollbars are drawn here: the Overview is longer than the window.
      const gutter = await page
        .getByRole("tabpanel")
        .evaluate((node) => (node as HTMLElement).offsetWidth - node.clientWidth)
      expect(gutter).toBeGreaterThan(0)

      const edges = (box: { x: number; width: number }) => [box.x, box.x + box.width]
      const near = (a: number[], b: number[], what: string) => {
        expect(Math.abs(a[0] - b[0]), `${what}, left`).toBeLessThanOrEqual(1)
        expect(Math.abs(a[1] - b[1]), `${what}, right`).toBeLessThanOrEqual(1)
      }
      const strip = edges((await page.locator("[data-slot=page-view-controls]").boundingBox())!)
      const expected = edges((await line(page).boundingBox())!)
      expect(Math.abs(strip[0] - expected[0])).toBeLessThanOrEqual(1)
      if (!(await page.locator("[data-slot=page-view-picker]").isVisible())) expected[0] += 200
      for (const block of await page.locator("[data-slot=ssh-overview] > *").all())
        near(edges((await block.boundingBox())!), expected, "an Overview block")

      await choosePageView(page, "Settings")
      await expect(page.locator("[data-slot=settings-column]")).toBeVisible()
      await risen(page)
      const index = (await page.locator("[data-slot=settings-index]").boundingBox())!
      expect(
        Math.abs(index.x + index.width / 2 - (expected[0] + expected[1]) / 2),
      ).toBeLessThanOrEqual(1)

      await choosePageView(page, "Log")
      await expect(page.getByLabel("Log lines")).toBeVisible()
      await risen(page)
      const pane = page.getByRole("tabpanel").locator("[data-slot=pane]").first()
      near(edges((await pane.boundingBox())!), expected, "the log")
      near(
        edges((await page.locator("[data-slot=page-view-controls]").boundingBox())!),
        strip,
        "the strip, after the views",
      )
    })
  }

  test("a focus ring in the head or the strip is not cut by the room kept for a scrollbar", async ({
    baseURL,
  }) => {
    const page = await open(baseURL, 1440, 900)
    await mock(page)
    await page.goto("/security/ssh")
    await loaded(page)
    await risen(page)
    // Where the keyboard starts on the page: its own column, before the head.
    await page.evaluate(() => {
      const start = document.querySelector<HTMLElement>("[data-slot=page]")!
      start.tabIndex = -1
      start.focus()
    })
    const checked: string[] = []
    for (let step = 0; step < 30; step++) {
      await page.keyboard.press("Tab")
      const at = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        if (!el) return undefined
        const style = getComputedStyle(el)
        const out = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)
        const box = el.getBoundingClientRect()
        const ring = {
          left: box.left - out,
          right: box.right + out,
          top: box.top - out,
          bottom: box.bottom + out,
        }
        const cut: string[] = []
        for (let up = el.parentElement; up; up = up.parentElement) {
          const clip = getComputedStyle(up)
          if (clip.overflowX === "visible" && clip.overflowY === "visible") continue
          const edge = up.getBoundingClientRect()
          const left = edge.left + up.clientLeft
          const top = edge.top + up.clientTop
          if (
            ring.left < left - 0.5 ||
            ring.top < top - 0.5 ||
            ring.right > left + up.clientWidth + 0.5 ||
            ring.bottom > top + up.clientHeight + 0.5
          )
            cut.push(`${up.tagName} ${String(up.className).slice(0, 60)}`)
        }
        return {
          name: el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 30) || el.tagName,
          visible: el.matches(":focus-visible"),
          tab: el.getAttribute("role") === "tab",
          inHead: Boolean(el.closest("[data-slot=ssh-identity]")),
          cut,
        }
      })
      if (!at || (!at.inHead && !at.tab)) {
        if (checked.some((name) => name.startsWith("tab "))) break
        continue
      }
      expect(at.visible, at.name).toBe(true)
      expect(at.cut, at.name).toEqual([])
      checked.push(`${at.tab ? "tab" : "head"} ${at.name}`)
      // The strip is one stop: the arrows walk its tabs.
      if (at.tab) {
        for (const key of ["ArrowDown", "ArrowDown"]) {
          await page.keyboard.press(key)
          const cut = await page.evaluate(() => {
            const el = document.activeElement as HTMLElement
            const box = el.getBoundingClientRect()
            const list = el.closest("[role=tablist]")!.getBoundingClientRect()
            return box.top < list.top - 0.5 || box.bottom > list.bottom + 0.5
          })
          expect(cut).toBe(false)
        }
        break
      }
    }
    expect(checked.filter((name) => name.startsWith("head")).length).toBeGreaterThan(0)
    expect(checked.some((name) => name.startsWith("tab"))).toBe(true)
  })
})

test.describe("A narrow phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 900 } })

  test("signed-in accounts keep their whole source and time at 200% text", async ({ page }) => {
    await mock(page, [], { overrides: { "/ssh-sessions": withV6 } })
    await page.goto("/security/ssh")
    await loaded(page)
    const table = page.getByRole("table", { name: "Signed in over SSH" })
    const sources = table.locator("[data-slot=session-from] .font-id")
    await expect(sources).toHaveText(withV6.map((session) => session.from))
    for (const [width, size] of [
      [320, "100%"],
      [320, "200%"],
      [390, "200%"],
    ] as const) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size
      }, size)
      await stillFrame(page)
      const clipped = await sources.evaluateAll((nodes) =>
        nodes
          .filter(
            (node) =>
              node.clientWidth === 0 ||
              node.scrollWidth > node.clientWidth + 1 ||
              node.scrollHeight > node.clientHeight + 1,
          )
          .map((node) => node.textContent),
      )
      expect(clipped).toEqual([])
      const times = table.locator("tbody td:nth-child(3):visible")
      await expect(times).toHaveCount(withV6.length)
      expect(
        await table.evaluate((node) => {
          const box = node.parentElement!
          return box.scrollWidth - box.clientWidth
        }),
      ).toBeLessThanOrEqual(1)
    }
  })

  test("a finding shares its line with Change where both fit, and keeps the whole title when enlarged", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 900 })
    await mock(page)
    await page.goto("/security/ssh")
    await loaded(page)
    await stillFrame(page)
    const finding = page.locator("[data-finding=passwords]")
    const title = finding.getByText("Passwords are accepted", { exact: true })
    const remedy = finding.getByRole("button", { name: "Change" })
    await expectPressBox(remedy)
    await expect(remedy.locator("svg")).toHaveCount(0)
    const text = (await title.boundingBox())!
    const action = (await remedy.boundingBox())!
    expect(text.x + text.width).toBeLessThan(action.x)
    expect(Math.abs(text.y + text.height / 2 - action.y - action.height / 2)).toBeLessThan(2)

    // With less room than both need, Change goes under the words, not the dot.
    await page.setViewportSize({ width: 320, height: 900 })
    await stillFrame(page)
    const words = (await title.boundingBox())!
    const below = (await remedy.boundingBox())!
    expect(below.y).toBeGreaterThanOrEqual(words.y + words.height)
    expect(Math.abs(below.x - words.x)).toBeLessThanOrEqual(1)

    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%"
    })
    await stillFrame(page)
    for (const item of [title, remedy]) {
      const fits = await item.evaluate((node) => {
        const box = node.getBoundingClientRect()
        return (
          box.x >= 0 &&
          box.right <= innerWidth &&
          node.scrollWidth <= node.clientWidth + 1 &&
          node.scrollHeight <= node.clientHeight + 1
        )
      })
      expect(fits).toBe(true)
    }
    await remedy.scrollIntoViewIfNeeded()
    await expectPressBox(remedy)
    await remedy.tap()
    await expect(page).toHaveURL(/tab=settings/)
  })

  test("the day filters keep their label and count at double text size and open the log on tap", async ({
    page,
  }) => {
    await mock(page)
    await page.goto("/security/ssh")
    await loaded(page)
    const list = page.getByRole("group", { name: "Last 24 hours" })
    const rows = list.getByRole("button")
    await expect(rows).toHaveCount(4)
    await expect(
      reading(page, "Accepted logins").locator("[data-slot=day-count-figure]"),
    ).toHaveText("2")
    await risen(page)
    for (const scale of ["100%", "200%"]) {
      await page.evaluate((fontSize) => {
        document.documentElement.style.fontSize = fontSize
      }, scale)
      await page.evaluate(() => document.fonts.ready)
      await expect(list.locator("svg:visible")).toHaveCount(0)
      for (const row of await rows.all()) {
        const bounds = (await row.boundingBox())!
        expect(bounds.height).toBeGreaterThanOrEqual(44)
        expect(bounds.x).toBeGreaterThanOrEqual(0)
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(320)
        expect(
          await row
            .locator("span:visible")
            .evaluateAll((nodes) =>
              nodes.every(
                (node) =>
                  node.scrollWidth <= node.clientWidth + 1 &&
                  node.scrollHeight <= node.clientHeight + 1,
              ),
            ),
        ).toBe(true)
      }
    }
    await reading(page, "Failed attempts").getByRole("button").tap()
    await expect(page).toHaveURL(/tab=log/)
  })
})

for (const width of [640, 820]) {
  test(`the login methods and daily figures fit their panels at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1180 })
    await mock(page, [], { overrides: { "/ssh-sessions": sessions } })
    await page.goto("/security/ssh")
    await loaded(page)
    await risen(page)
    await page.evaluate(() => document.fonts.ready)
    const detail = ways(page).getByRole("columnheader", { name: "Detail" })
    if (width === 820) await expect(detail).toBeVisible()
    else await expect(detail).toBeHidden()
    for (const [slot, parts] of [
      ["ssh-ways", "th:visible, td:visible"],
      ["day-counts", "[data-slot=day-count], [data-slot=day-count-figure]"],
    ] as const) {
      const block = page.locator(`[data-slot=${slot}]`)
      await expect(block.locator(parts).first()).toBeVisible()
      const panel = (await block.boundingBox())!
      const cells = await boxes(block.locator(parts))
      expect(cells.length, slot).toBeGreaterThan(0)
      for (const cell of cells)
        expect(cell.x + cell.width, slot).toBeLessThanOrEqual(panel.x + panel.width + 0.5)
    }
    const rows = await boxes(page.locator("[data-slot=day-counts] [data-slot=day-count]"))
    expect(new Set(rows.map((row) => Math.round(row.y))).size).toBe(
      (await page.locator("[data-slot=day-counts]").boundingBox())!.width >= 672 ? 1 : 2,
    )
    // One reading of the day, not a grid of tiles: no count has an edge or a
    // fill of its own, and each is still a control.
    const counts = page.locator("[data-slot=day-counts] [data-slot=day-count] button")
    await expect(counts).toHaveCount(4)
    for (const count of await counts.all()) {
      await expect(count).toHaveCSS("border-top-width", "0px")
      await expect(count).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
    }
  })
}

/* States */

test("without the admin capability the page says so and asks for nothing", async ({ page }) => {
  const logs = await mock(page, [], { session: viewer })
  const asked: string[] = []
  page.on("request", (request) => {
    if (/\/api\/v1\/(ssh|ssh-sessions)/.test(request.url())) asked.push(request.url())
  })
  await page.goto("/security/ssh")
  await expect(page.getByText("SSH needs the admin capability")).toBeVisible()
  await expect(page.locator("[data-slot=ssh-setting]")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Add a key" })).toHaveCount(0)
  await expect(page.getByRole("switch")).toHaveCount(0)
  await expect(views(page)).toHaveCount(0)
  expect(asked).toEqual([])
  expect(logs.requests).toEqual([])
})

for (const [family, install] of [
  [
    "Debian",
    {
      distribution: "Debian GNU/Linux 13 (trixie)",
      package: "openssh-server",
      command: "apt install openssh-server",
    },
  ],
  [
    "Fedora",
    {
      distribution: "Fedora Linux 43",
      package: "openssh-server",
      command: "dnf install openssh-server",
    },
  ],
  [
    "openSUSE",
    {
      distribution: "openSUSE Tumbleweed",
      package: "openssh-server",
      command: "zypper install openssh-server",
    },
  ],
  ["Arch", { distribution: "Arch Linux", package: "openssh", command: "pacman -S openssh" }],
] as const) {
  test(`a ${family} host with no sshd is told how to install it`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await mock(page, [], {
      overrides: {
        "/ssh/config": {
          available: false,
          source: "",
          settings: [],
          ports: [],
          keyedAccounts: [],
          keySources: { files: [] },
          hasMatchBlocks: false,
          socket: {},
          facts: {},
          install,
        },
      },
    })
    await page.goto("/security/ssh")
    await expect(page.getByText("No SSH server on this host", { exact: true })).toBeVisible()
    await expect(page.getByText(`Install ${install.package} to sign in over SSH.`)).toBeVisible()
    await expect(page.locator("[data-slot=ssh-install]")).toContainText(install.command)
    await page.getByRole("button", { name: "Copy the install command" }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(install.command)
    await expect(views(page)).toHaveCount(0)
  })
}

test("a stopped sshd says so and Start asks systemd to start its unit", async ({ page }) => {
  const mutations: Mutation[] = []
  await mock(page, mutations, {
    overrides: {
      "/ssh/config": {
        ...full,
        socket: {},
        service: { unit: "sshd.service", active: "inactive", enabled: "disabled", running: false },
      },
    },
  })
  await page.goto("/security/ssh")
  await loaded(page)
  await expect(line(page)).toContainText("stopped")
  // The page still reads and changes the configuration of a stopped sshd.
  await expect(ways(page)).toBeVisible()
  await line(page).getByRole("button", { name: "Start" }).click()
  await expect
    .poll(() => mutations.map((m) => `${m.method} ${m.path}`))
    .toContain("POST /systemd/sshd.service/start")
})

test("Start is not offered to a reader who may not control services", async ({ page }) => {
  await mock(page, [], {
    session: { ...viewer, capabilities: ["read", "system.admin"] },
    overrides: {
      "/ssh/config": {
        ...full,
        service: { unit: "sshd.service", active: "failed", running: false },
      },
    },
  })
  await page.goto("/security/ssh")
  await loaded(page)
  await expect(line(page)).toContainText("failed")
  await expect(line(page).getByRole("button", { name: "Start" })).toHaveCount(0)
  await expect(line(page).getByRole("link", { name: "Add a key" })).toBeVisible()
})

test("a configuration sshd refuses is shown in its words, and still fixed from here", async ({
  page,
}) => {
  await mock(page, [], {
    overrides: {
      "/ssh/config": {
        ...full,
        source: "/etc/ssh/sshd_config",
        invalid:
          "/etc/ssh/sshd_config.d/50-cloud-init.conf line 3: Bad configuration option: PasswordAuth",
      },
    },
  })
  await page.goto("/security/ssh")
  await loaded(page)
  const notice = page
    .locator("[data-slot=notice]")
    .filter({ hasText: "sshd refuses its configuration" })
  await expect(notice).toContainText("50-cloud-init.conf line 3: Bad configuration option")
  // The values are the file's, and the line says so.
  await expect(line(page)).toContainText("read from the file")
  await notice.getByRole("button", { name: "Settings" }).click()
  await expect(page.getByRole("switch", { name: "Password authentication" })).toBeVisible()
})

for (const width of [1280, 390]) {
  test(`sshd's line is where it will be before its settings are read, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mock(page)
    const release = await gate(page, ["/ssh/config"])
    await page.goto("/security/ssh")
    await expect(line(page)).toContainText("reading")
    await risen(page)
    const before = (await line(page).boundingBox())!
    release()
    await expect(line(page)).toContainText("Passwords accepted")
    await risen(page)
    const after = (await line(page).boundingBox())!
    expect([after.y, after.x]).toEqual([before.y, before.x])
  })
}

test("a read that failed says so and asks again", async ({ page }) => {
  let fail = true
  await mock(page)
  await page.route("**/api/v1/ssh/config", (route) =>
    fail
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "internal", message: "The server could not answer." },
          }),
        })
      : route.fallback(),
  )
  await page.goto("/security/ssh")
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible()
  await expect(views(page)).toHaveCount(0)
  fail = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(views(page)).toBeVisible()
})

test("with no key anywhere the finding sends the reader to add one, and no table is drawn", async ({
  page,
}) => {
  await mock(page, [], { overrides: { "/ssh/config": { ...full, keyedAccounts: [] } } })
  await page.goto("/security/ssh")
  await loaded(page)
  const finding = page.locator("[data-finding=no-keys]")
  await expect(finding).toContainText("No account holds a key")
  await expect(finding.getByRole("link", { name: "Add a key" })).toHaveAttribute(
    "href",
    "/system-users",
  )
  await expect(page.getByRole("table", { name: "Authorized keys" })).toHaveCount(0)
  await expect(ways(page).getByRole("row").filter({ hasText: "Public keys" })).toContainText(
    "no account holds one",
  )
  await views(page).getByRole("tab", { name: "Settings" }).click()
  await expect(page.getByText("No account holds an SSH key")).toBeVisible()
})

test("keys handed out by a command are not claimed to be missing", async ({ page }) => {
  await mock(page, [], {
    overrides: {
      "/ssh/config": {
        ...full,
        keyedAccounts: [],
        keySources: {
          files: [".ssh/authorized_keys"],
          command: "/usr/bin/sss_ssh_authorizedkeys %u",
          partial: true,
        },
      },
    },
  })
  await page.goto("/security/ssh")
  await loaded(page)
  await expect(page.locator("[data-finding=no-keys]")).toHaveCount(0)
  await expect(page.locator("[data-slot=ssh-keys-partial]")).toContainText("sss_ssh_authorizedkeys")
})

test("a very long key list stops at twenty rows, and one press shows the rest", async ({
  page,
}) => {
  const entries = Array.from({ length: 60 }, (_, n) => ({
    type: "ssh-ed25519",
    bits: 256,
    fingerprint: `SHA256:${String(n).padStart(2, "0")}${"k".repeat(41)}`,
    comment: `deploy-${n}@web-1`,
    file: "/home/deploy/.ssh/authorized_keys",
    line: n + 1,
  }))
  await page.setViewportSize({ width: 1280, height: 900 })
  await mock(page, [], {
    overrides: {
      "/ssh/config": { ...full, keyedAccounts: [{ user: "deploy", keys: 60, entries }] },
    },
  })
  await page.goto("/security/ssh")
  await loaded(page)
  const keys = page.getByRole("table", { name: "Authorized keys" })
  await expect(keys.locator("tbody tr")).toHaveCount(20)
  await page.getByRole("button", { name: "Show all 60" }).click()
  await expect(keys.locator("tbody tr")).toHaveCount(60)
  expect(new Set(await rowHeights(keys.locator("tbody tr"))).size).toBe(1)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0)
})

/* Settings */

test("the settings are four short groups, each directive's control on the label's axis", async ({
  page,
}) => {
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  const column = page.locator("[data-slot=settings-column]")
  for (const group of ["Authentication", "Access", "Forwarding"])
    await expect(column.getByRole("heading", { name: group, exact: true })).toBeVisible()
  // The fixture sends no session directive: no empty section for them.
  await expect(column.getByRole("heading", { name: "Sessions", exact: true })).toHaveCount(0)
  const settings = column.locator("[data-slot=ssh-setting]")
  await expect(settings).toHaveCount(11)
  const lefts = new Set((await boxes(settings)).map((b) => Math.round(b.x)))
  expect(lefts.size).toBe(1)
  // The label and its control share a centre line.
  const row = settings.filter({ hasText: "Password authentication" })
  const label = (await row.locator("label").boundingBox())!
  const control = (await row.getByRole("switch").boundingBox())!
  expect(
    Math.abs(label.y + label.height / 2 - (control.y + control.height / 2)),
  ).toBeLessThanOrEqual(2)
  // A risky value is a word, in its tone.
  await expect(row.locator("[data-slot=ssh-risk]")).toHaveText("risky")
  await expect(row.locator("code")).toHaveText("passwordauthentication")
})

for (const width of [1280, 390]) {
  test(`a directive's row is one height edited or not, and the next row does not move, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mock(page)
    await page.goto("/security/ssh?tab=settings")
    await loaded(page)
    await risen(page)
    const row = page
      .locator("[data-slot=ssh-setting]")
      .filter({ hasText: "Attempts per connection" })
    const next = page.locator("[data-slot=ssh-setting]").filter({ hasText: "Port" }).first()
    // Measured against each other: typing scrolls the field into view.
    const measure = async () => {
      const [a, b] = [(await row.boundingBox())!, (await next.boundingBox())!]
      return [a.height, b.height, b.y - a.y]
    }
    const before = await measure()
    await page.getByRole("textbox", { name: "Attempts per connection" }).fill("3")
    await expect(row).toContainText("sshd runs 6")
    await expect(row).toHaveAttribute("data-edited", "true")
    expect(await measure()).toEqual(before)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  })
}

test("a link to a directive opens Settings on it, with the keyboard there", async ({ page }) => {
  await mock(page)
  await page.goto("/security/ssh?setting=maxauthtries")
  await expect(page.getByRole("textbox", { name: "Attempts per connection" })).toBeFocused()
  await expect(views(page).getByRole("tab", { name: "Settings" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
})

/** The index of the settings' sections, and an entry of it by the name it starts with. */
const index = (page: Page) => page.getByRole("button", { name: /^Jump to/ })
const entry = (page: Page, name: string) =>
  page.getByRole("menuitem", { name: new RegExp("^" + name + "\\b") })

/** How far under the view's top a section stands. */
const fromTop = (page: Page, id: string) =>
  page.evaluate((id) => {
    const section = document.getElementById(id)!
    const view = section.closest("[role=tabpanel]")!
    return section.getBoundingClientRect().top - view.getBoundingClientRect().top
  }, id)
const atFoot = (page: Page) =>
  page
    .getByRole("tabpanel")
    .evaluate((view) => view.scrollTop + view.clientHeight >= view.scrollHeight - 4)

test("the index marks the section being read, and a press takes the keyboard to it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await loaded(page)
  await risen(page)
  // A count is said with what it counts: "3", alone, is three of nothing.
  const indexTop = (await index(page).boundingBox())!.y
  await index(page).click()
  await expect(entry(page, "Access")).toHaveAccessibleName(/^Access \d+ directives?$/)
  await expect(entry(page, "Authentication")).toHaveAttribute("aria-current", "location")

  // The section's heading takes the keyboard, so a screen reader says where
  // it landed; the section stands at the top, and its name is marked.
  await entry(page, "Access").click()
  await expect(
    page.locator("#ssh-section-access").getByRole("heading", { name: "Access", exact: true }),
  ).toBeFocused()
  await expect(index(page)).toContainText("Access")
  await expect.poll(() => fromTop(page, "ssh-section-access")).toBeLessThanOrEqual(66)
  expect(await fromTop(page, "ssh-section-access")).toBeGreaterThanOrEqual(62)

  // The reader's own scroll takes the mark on: at the foot the last section
  // is the one being read, and at the head the first. A browser may cap
  // the distance of a single wheel event to one screen.
  const view = page.getByRole("tabpanel")
  await view.hover()
  await expect
    .poll(async () => {
      if (!(await atFoot(page))) await page.mouse.wheel(0, 6000)
      return atFoot(page)
    })
    .toBe(true)
  await expect(index(page)).toContainText("Connect through it")
  expect(Math.abs((await index(page).boundingBox())!.y - indexTop)).toBeLessThanOrEqual(0.5)
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, -6000)
      return view.evaluate((el) => el.scrollTop)
    })
    .toBe(0)
  await expect(index(page)).toContainText("Authentication")

  // A staged edit is said in place of the count, and named with it.
  await page.getByRole("switch", { name: "Password authentication" }).click()
  await index(page).click()
  await expect(entry(page, "Authentication")).toHaveAccessibleName("Authentication, edited")
  await expect(entry(page, "Authentication")).not.toContainText(/\d/)
})

test("a pressed section stays marked where its scroll stops at the foot", async ({ page }) => {
  // Tall enough that Forwarding cannot reach the reading line: the scroll
  // stops at the form's foot, which used to hand the mark to the last section.
  await page.setViewportSize({ width: 1280, height: 1500 })
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await loaded(page)
  await risen(page)
  await index(page).click()
  await entry(page, "Forwarding").click()
  await expect.poll(() => atFoot(page)).toBe(true)
  expect(await fromTop(page, "ssh-section-forwarding")).toBeGreaterThan(96)
  // Reopening the menu is not a scroll. Make the form read its position
  // again, even when the last scroll event arrived before the press.
  await expect(index(page)).toContainText("Forwarding")
  await index(page).click()
  await page.setViewportSize({ width: 1280, height: 1516 })
  await stillFrame(page)
  await expect(entry(page, "Forwarding")).toHaveAttribute("aria-current", "location")
  await expect(entry(page, "Connect through it")).not.toHaveAttribute("aria-current", "location")
})

test("a form that does not scroll is read from its first section", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1400 })
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await loaded(page)
  await page.getByRole("switch", { name: "Password authentication" }).click()
  await page.getByRole("button", { name: /^Edited/ }).click()
  await expect(page.locator("[data-slot=ssh-setting]")).toHaveCount(1)
  await risen(page)
  // The form is shorter than the view: it is at its head and its foot at
  // once, and the head is what the reader is reading.
  expect(
    await page.getByRole("tabpanel").evaluate((view) => view.scrollHeight <= view.clientHeight),
  ).toBe(true)
  await index(page).click()
  await expect(entry(page, "Authentication")).toHaveAttribute("aria-current", "location")
  await expect(entry(page, "Connect through it")).not.toHaveAttribute("aria-current", "location")
})

test("under reduced motion a press on the index lands at once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.setViewportSize({ width: 1280, height: 900 })
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await loaded(page)
  await risen(page)
  await index(page).click()
  await entry(page, "Access").click()
  await expect(
    page.locator("#ssh-section-access").getByRole("heading", { name: "Access", exact: true }),
  ).toBeFocused()
  const top = await fromTop(page, "ssh-section-access")
  expect(Math.abs(top - 64)).toBeLessThanOrEqual(2)
})

test("with one section to list, the form keeps its own track", async ({ page }) => {
  // No forwarding directives, so no "Connect through it" either, and the
  // Edited filter down to one section: the index draws nothing, and the
  // form used to drop into the index's 12rem track.
  await page.setViewportSize({ width: 1280, height: 900 })
  await mock(page, [], {
    overrides: {
      "/ssh/config": { ...full, settings: full.settings.filter((s) => !JUMP_KEYS.includes(s.key)) },
    },
  })
  await page.goto("/security/ssh?tab=settings")
  await loaded(page)
  await page.getByRole("switch", { name: "Password authentication" }).click()
  await page.getByRole("button", { name: /^Edited/ }).click()
  await expect(index(page)).toHaveCount(0)
  await risen(page)
  const column = (await page.locator("[data-slot=settings-column]").boundingBox())!
  expect(column.width).toBeGreaterThan(600)
})

test("Forwarding's head counts its directives as the index does", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await loaded(page)
  const count = page.locator("#ssh-section-forwarding [data-slot=panel-count]")
  await expect(count).toHaveText(/^\d+ directives?$/)
  await index(page).click()
  await expect(entry(page, "Forwarding")).toHaveAccessibleName(
    `Forwarding ${await count.textContent()}`,
  )
})

for (const width of [1280, 1720]) {
  test(`the save bar stands under the form it saves, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mock(page)
    await page.goto("/security/ssh?tab=settings")
    await loaded(page)
    await page.getByRole("switch", { name: "Password authentication" }).click()
    await expect(bar(page)).toContainText("1 unsaved change")
    await risen(page)
    const column = (await page.locator("[data-slot=settings-column]").boundingBox())!
    const floating = (await bar(page).boundingBox())!
    // Centred on the column beside the index, not on the whole content area.
    expect(
      Math.abs(floating.x + floating.width / 2 - (column.x + column.width / 2)),
    ).toBeLessThanOrEqual(2)
    expect(floating.x).toBeGreaterThanOrEqual(column.x - 1)
    expect(floating.x + floating.width).toBeLessThanOrEqual(column.x + column.width + 1)
    // And on screen, at the view's foot, while the form runs on under it.
    expect(floating.y + floating.height).toBeLessThanOrEqual(900)
    const view = (await page.getByRole("tabpanel").boundingBox())!
    expect(view.y + view.height - (floating.y + floating.height)).toBeLessThanOrEqual(24)
  })
}

test("a directive brought into view by focus stands clear of the save bar", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 })
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await loaded(page)
  await page.getByRole("switch", { name: "Password authentication" }).click()
  await expect(bar(page)).toContainText("1 unsaved change")
  await risen(page)
  // A field under the bar, though inside the scroller's box: focus scrolls
  // only what it finds out of view, and only the room the scroller keeps
  // for the bars at its foot makes this one so. Left as it was, Tab stops
  // on a switch nobody can see.
  const scroller = page.getByRole("tabpanel")
  const controls = page.locator(
    "[data-slot=settings-column] :is([role=switch], [role=combobox], [role=radio], input)",
  )
  const target = controls.nth(Math.floor((await controls.count()) / 2))
  const floating = (await bar(page).boundingBox())!
  const before = (await target.boundingBox())!
  await scroller.evaluate(
    (node, by) => node.scrollBy({ top: by, behavior: "instant" }),
    before.y + before.height - (floating.y + floating.height / 2),
  )
  const under = (await target.boundingBox())!
  const view = (await scroller.boundingBox())!
  // Set up as claimed: its foot under the bar, inside the scroller.
  expect(under.y + under.height).toBeGreaterThan(floating.y)
  expect(under.y + under.height).toBeLessThanOrEqual(view.y + view.height)
  await target.focus()
  await expect(target).toBeFocused()
  const field = (await target.boundingBox())!
  expect(field.y + field.height).toBeLessThanOrEqual((await bar(page).boundingBox())!.y)
})

test.describe("the save bar on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("directive names and the running value fit beside touch controls", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 })
    await mock(page)
    await page.goto("/security/ssh?tab=settings")
    await loaded(page)
    const row = page
      .locator("[data-slot=ssh-setting]")
      .filter({ hasText: "Attempts per connection" })
    const field = row.getByRole("textbox")
    await field.fill("3")
    await expect(row).toContainText("sshd runs 6")
    await risen(page)
    const box = (await field.boundingBox())!
    const live = (await row.locator("p").boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.y + box.height).toBeLessThanOrEqual(live.y)
    const clipped = await page
      .locator("[data-slot=ssh-setting] label")
      .evaluateAll((labels) =>
        labels
          .filter((label) => label.scrollWidth > label.clientWidth + 1)
          .map((label) => label.textContent),
      )
    expect(clipped).toEqual([])
  })

  test("stands on the screen with its Save in reach", async ({ page }) => {
    await mock(page)
    await page.goto("/security/ssh?tab=settings")
    await loaded(page)
    await page.getByRole("switch", { name: "Password authentication" }).click()
    await expect(bar(page)).toContainText("1 unsaved change")
    await risen(page)
    const floating = (await bar(page).boundingBox())!
    expect(floating.x).toBeGreaterThanOrEqual(0)
    expect(floating.x + floating.width).toBeLessThanOrEqual(390)
    expect(floating.y + floating.height).toBeLessThanOrEqual(844)
    await expect(bar(page).getByRole("button", { name: "Save" })).toBeInViewport()
  })
})

test("the Log waits as the pane it will be, so nothing appears around the lines", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mock(page)
  const release = await gate(page, ["/logs/source"])
  await page.goto("/security/ssh?tab=log")
  const pane = page.getByRole("tabpanel").locator("[data-slot=pane]").first()
  await expect(pane).toBeVisible()
  await expect(page.getByLabel("Log lines")).toHaveCount(0)
  await risen(page)
  const before = (await pane.boundingBox())!
  release()
  await expect(page.getByLabel("Log lines")).toBeVisible()
  await risen(page)
  const after = (await pane.boundingBox())!
  for (const key of ["x", "y", "width", "height"] as const)
    expect(Math.abs(after[key] - before[key]), key).toBeLessThanOrEqual(1)
})

test("an SSH change applies until confirmed, with what it does to the tunnel shown first", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  const headers: Record<string, string>[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v1/ssh/config"))
      headers.push(request.headers())
  })
  await mock(page, mutations, {
    overrides: {
      "/network/changes/current": { available: true, owned: false, change: null },
      "/security/boundary/check": {
        impacts: [
          {
            boundary: "ssh",
            level: "affects",
            text: "sshd moves from 22 to 2222: every SSH tunnel to the dashboard must be opened on 2222.",
          },
        ],
      },
    },
  })
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("textbox", { name: "Port" }).fill("2222")
  // The product's one save bar, and nothing sent until the review is answered.
  await expect(bar(page)).toContainText("1 unsaved change")
  await bar(page).getByRole("button", { name: "Save" }).click()
  const dialog = page.getByRole("dialog", { name: "Apply SSH changes" })
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused()
  await expect(dialog.getByRole("list", { name: "Staged changes" })).toContainText("Port")
  await expect(dialog.getByRole("list", { name: "Staged changes" })).toContainText("22 → 2222")
  // A move names what it leaves behind: the firewall, and fail2ban's sshd jail on 22.
  const move = dialog.getByRole("list", { name: "Before sshd moves" })
  await expect(move).toContainText("The firewall must already allow 2222")
  await expect(move.getByRole("link", { name: "Firewall" })).toHaveAttribute(
    "href",
    "/network/firewall",
  )
  await expect(move).toContainText("fail2ban’s sshd jail bans on port ssh")
  await expect(
    dialog.getByRole("switch", { name: "Restore unless confirmed after reconnecting" }),
  ).toBeChecked()
  await expect(dialog).toContainText("sshd moves from 22 to 2222")
  await expect(dialog).toContainText("the host restores them and reloads sshd")
  expect(mutations).toHaveLength(0)
  await dialog.getByRole("button", { name: "Test and apply" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/ssh/config")?.body)
    .toEqual({ settings: { port: "2222" }, acknowledgeBoundary: true })
  expect(headers[0]["x-jd-network-apply"]).toBe("pending")
  await expect(dialog).toHaveCount(0)
})

test("a change sshd would not use is refused in the review, in the server's words", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mock(page, mutations, {
    overrides: {
      "/system/host": { hostname: "ssh-gateway.example.test" },
      "/network/changes/current": { available: true, owned: false, change: null },
    },
    refuse: {
      "POST /ssh/config": {
        status: 409,
        code: "not_in_force",
        message:
          "/etc/ssh/sshd_config.d/50-cloud-init.conf line 1 sets PasswordAuthentication first, so sshd would ignore this change",
      },
    },
  })
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("switch", { name: "Password authentication" }).click()
  await bar(page).getByRole("button", { name: "Save" }).click()
  const dialog = page.getByRole("dialog", { name: "Apply SSH changes" })
  await dialog.getByRole("button", { name: "Test and apply" }).click()
  await expect(dialog.getByRole("alert")).toContainText("50-cloud-init.conf line 1 sets")
  await expect(dialog).toContainText("ssh-gateway.example.test")
  await expect(dialog).toContainText("yes → no")
  await expect(dialog).toContainText("Existing sessions stay open")
  await expect(dialog.getByRole("switch", { name: /Restore unless confirmed/ })).toBeChecked()
  // Still staged, still open: the reader decides what to do with it.
  await expect(dialog).toBeVisible()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(bar(page)).toContainText("1 unsaved change")
  await expect(
    page.locator("[data-slot=ssh-setting]").filter({ hasText: "Password authentication" }),
  ).toContainText("sshd runs yes")
})

test("an apply whose job fails after the write stages its change again", async ({ page }) => {
  await mock(page)
  const job = (status: string) => ({
    id: "job-ssh",
    kind: "ssh.apply",
    title: "Applying SSH settings: passwordauthentication",
    status,
    exitCode: status === "failed" ? 1 : 0,
    startedAt: new Date().toISOString(),
    lines: 0,
  })
  await page.route("**/api/v1/ssh/config", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ json: job("running") })
      : route.fallback(),
  )
  let fail: (() => void) | undefined
  await page.routeWebSocket("**/api/v1/jobs/job-ssh/stream**", (socket) => {
    fail = () => socket.send(JSON.stringify({ type: "job", data: job("failed"), ts: Date.now() }))
  })
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("switch", { name: "Password authentication" }).click()
  await bar(page).getByRole("button", { name: "Save" }).click()
  const dialog = page.getByRole("dialog", { name: "Apply SSH changes" })
  await dialog.getByRole("button", { name: "Test and apply" }).click()
  await expect(dialog).toHaveCount(0)
  // Sent: nothing is staged while the job runs.
  await expect(bar(page)).toHaveCount(0)
  await expect.poll(() => fail !== undefined).toBe(true)
  fail?.()
  // sshd refused it after the write and the files went back: the change is
  // the reader's to fix and save again, not to enter twice.
  await expect(bar(page)).toContainText("1 unsaved change")
  await expect(page.getByRole("switch", { name: "Password authentication" })).toHaveAttribute(
    "aria-checked",
    "false",
  )
})

test("the review names the old drop-in it folds in, and a Match block that keeps its own value", async ({
  page,
}) => {
  await mock(page, [], {
    overrides: {
      "/ssh/config": {
        ...full,
        legacyFile: "/etc/ssh/sshd_config.d/99-just-dashboard.conf",
        hasMatchBlocks: true,
        matchBlocks: [
          {
            criteria: "Address 198.51.100.0/24",
            file: "/etc/ssh/sshd_config",
            line: 120,
            keys: ["passwordauthentication"],
          },
        ],
      },
    },
  })
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("switch", { name: "Password authentication" }).click()
  await bar(page).getByRole("button", { name: "Save" }).click()
  const dialog = page.getByRole("dialog", { name: "Apply SSH changes" })
  await expect(dialog.locator("[data-slot=ssh-legacy-fold]")).toContainText(
    "/etc/ssh/sshd_config.d/99-just-dashboard.conf",
  )
  await expect(dialog.getByRole("list", { name: "Kept by Match blocks" })).toContainText(
    "Match Address 198.51.100.0/24 keeps its own Password authentication for whom it matches.",
  )
})

test("the review's recovery can be turned off, and closing it applies nothing", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  const headers: Record<string, string>[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v1/ssh/config"))
      headers.push(request.headers())
  })
  await mock(page, mutations, {
    overrides: { "/network/changes/current": { available: true, owned: false, change: null } },
  })
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("textbox", { name: "Port" }).fill("2222")
  await bar(page).getByRole("button", { name: "Save" }).click()
  const dialog = page.getByRole("dialog", { name: "Apply SSH changes" })
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toHaveCount(0)
  // The edit is still staged.
  await expect(bar(page)).toContainText("1 unsaved change")
  await expect(page.getByRole("textbox", { name: "Port" })).toHaveValue("2222")
  expect(mutations.filter((m) => m.path === "/ssh/config")).toHaveLength(0)

  await bar(page).getByRole("button", { name: "Save" }).click()
  await dialog.getByRole("switch", { name: "Restore unless confirmed after reconnecting" }).click()
  await expect(dialog).toContainText("confirm you can still log in from a second terminal")
  await dialog.getByRole("button", { name: "Test and apply" }).click()
  await expect.poll(() => headers.length).toBe(1)
  expect(headers[0]["x-jd-network-apply"]).toBeUndefined()
})

test("an SSH change that would cut the way in cannot be applied", async ({ page }) => {
  const mutations: Mutation[] = []
  await mock(page, mutations, {
    overrides: {
      "/security/boundary/check": {
        impacts: [
          {
            boundary: "ssh",
            level: "cuts",
            text: "AllowUsers leaves out ubuntu, the account this tunnel signs in as.",
          },
        ],
      },
    },
  })
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("textbox", { name: "Only these accounts may log in" }).fill("deploy")
  await bar(page).getByRole("button", { name: "Save" }).click()
  const dialog = page.getByRole("dialog", { name: "Apply SSH changes" })
  await expect(dialog.getByText("This would cut your way in")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Test and apply" })).toBeDisabled()
  expect(mutations.filter((m) => m.path === "/ssh/config")).toHaveLength(0)
})

test("an SSH change on a host without the watchdog applies immediately as before", async ({
  page,
}) => {
  const headers: Record<string, string>[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v1/ssh/config"))
      headers.push(request.headers())
  })
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("textbox", { name: "Sessions per connection" }).fill("4")
  await bar(page).getByRole("button", { name: "Save" }).click()
  const dialog = page.getByRole("dialog", { name: "Apply SSH changes" })
  await expect(
    dialog.getByRole("switch", { name: "Restore unless confirmed after reconnecting" }),
  ).toHaveCount(0)
  // Not a port move: nothing about the firewall.
  await expect(dialog.getByRole("list", { name: "Before sshd moves" })).toHaveCount(0)
  await expect(dialog).toContainText("confirm you can still log in from a second terminal")
  await dialog.getByRole("button", { name: "Test and apply" }).click()
  await expect.poll(() => headers.length).toBe(1)
  expect(headers[0]["x-jd-network-apply"]).toBeUndefined()
})

/* The jump host */

test("the jump host's preset stages four values and applies nothing until the review", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mock(page, mutations)
  await page.goto("/security/ssh")
  await loaded(page)

  // The saved file refuses forwarding: the table says so.
  const forwarding = ways(page).getByRole("row").filter({ hasText: "Forwarding" })
  await expect(forwarding).toContainText("refused")
  await expect(bar(page)).toHaveCount(0)

  // The preset is a verb of the page: it stages and opens Settings.
  await line(page).getByRole("button", { name: "SSH actions" }).click()
  await page.getByRole("menuitem", { name: "Use it as a jump host" }).click()
  await expect(page).toHaveURL(/tab=settings/)
  await expect(page.getByText("Jumping through this server is refused")).toHaveCount(0)

  await expect(bar(page)).toContainText("4 unsaved changes")
  // The section that holds them says so, and the Edited chip counts them.
  const section = page.locator("[data-slot=setting]").filter({ hasText: "Forwarding" }).first()
  await expect(section.getByText("Unsaved changes")).toBeVisible()
  await expect(page.getByRole("button", { name: /^Edited/ })).toContainText("4")
  await expect(page.getByRole("combobox", { name: "TCP forwarding" })).toHaveText("yes")
  await expect(page.getByRole("combobox", { name: "Gateway ports" })).toHaveText("no")
  await expect(page.getByRole("switch", { name: "Agent forwarding" })).not.toBeChecked()
  expect(mutations).toHaveLength(0)

  // The Overview's row is marked: the draft changes what it reads.
  await views(page).getByRole("tab", { name: "Overview" }).click()
  await expect(forwarding).toHaveAttribute("data-staged", "true")
  await views(page)
    .getByRole("tab", { name: /^Settings/ })
    .click()

  await bar(page).getByRole("button", { name: "Save" }).click()
  const dialog = page.getByRole("dialog", { name: "Apply SSH changes" })
  // The review names what changed, each with the value sshd runs and the one it would.
  const staged = dialog.getByRole("list", { name: "Staged changes" })
  await expect(staged.getByRole("listitem")).toHaveCount(4)
  await expect(staged).toContainText("TCP forwarding")
  await expect(staged).toContainText("no → yes")
  await expect(staged).toContainText("Tunnel devices")
  await expect(staged).toContainText("ethernet → no")
  await dialog.getByRole("button", { name: "Test and apply" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/ssh/config")?.body)
    .toEqual({
      settings: {
        allowtcpforwarding: "yes",
        allowagentforwarding: "no",
        gatewayports: "no",
        permittunnel: "no",
      },
    })
})

test("a staged jump-host setting goes through the same save bar and can be discarded", async ({
  page,
}) => {
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("textbox", { name: "Sessions per connection" }).fill("4")
  await expect(bar(page)).toContainText("1 unsaved change")
  await expect(bar(page)).toContainText("sshd settings")
  // Only what is edited, where the reader asks for it.
  await page.getByRole("button", { name: /^Edited/ }).click()
  await expect(page.locator("[data-slot=ssh-setting]")).toHaveCount(1)
  await bar(page).getByRole("button", { name: "Discard" }).click()
  await expect(bar(page)).toHaveCount(0)
  await expect(page.locator("[data-slot=ssh-setting]")).toHaveCount(11)
  await expect(page.getByRole("textbox", { name: "Sessions per connection" })).toHaveValue("10")
})

test("the snippet names the jump through this server and each host picked", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("button", { name: "Use it as a jump host" }).click()

  await expect(page.getByText("Pick or type a host and its block appears here.")).toBeVisible()
  // Suggested from the tailnet and from WireGuard's single-address peers; the
  // site's whole network is not a host and is not offered.
  await expect(page.getByRole("button", { name: /^branch-office/ })).toHaveCount(0)
  await page.getByRole("button", { name: /^build-box/ }).click()
  await page.getByRole("button", { name: /^office-nas/ }).click()
  await page.getByLabel("Another host").fill("db.internal")
  await page.getByLabel("Another host").press("Enter")
  // An address beside its name is quieter than it, by its ink.
  expect(await fadedText(page)).toEqual([])

  const config = page.locator("[data-slot=snippet]").first()
  await expect(config).toContainText(
    [
      "Host build-box",
      "  HostName 100.64.0.12",
      "  User ubuntu",
      "  ProxyJump ubuntu@100.110.34.31",
    ].join("\n"),
  )
  await expect(config).toContainText("HostName 10.8.0.2")
  await expect(config).toContainText("Host db.internal")
  const command = page.locator("[data-slot=snippet]").nth(1)
  await expect(command).toHaveText("ssh -J ubuntu@100.110.34.31 ubuntu@100.64.0.12")

  await page.getByRole("button", { name: "Copy the ssh command for 100.64.0.12" }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "ssh -J ubuntu@100.110.34.31 ubuntu@100.64.0.12",
  )
  await page.getByRole("button", { name: "Copy the ~/.ssh/config block" }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("ProxyJump")

  // The address and users are the reader's to correct, and a value that could
  // not be pasted into a shell config safely draws no snippet at all.
  await page.getByLabel("User on those hosts").fill("deploy")
  await expect(config).toContainText("User deploy")
  await page.getByLabel("This server", { exact: true }).fill("bastion.example.net")
  await expect(config).toContainText("ProxyJump ubuntu@bastion.example.net")
  await page.getByLabel("User on those hosts").fill("de ploy")
  await expect(page.getByText("Letters, digits, dot, dash and underscore")).toBeVisible()
  await expect(page.locator("[data-slot=snippet]")).toHaveCount(0)
})

test("a typed host that is not a host is refused beside its field", async ({ page }) => {
  await mock(page)
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("button", { name: "Use it as a jump host" }).click()
  await page.getByLabel("Another host").fill("10.0.0.5; rm -rf")
  await page.getByRole("button", { name: "Add" }).click()
  await expect(page.getByText("A host name or an address, with no spaces")).toBeVisible()
  await expect(page.getByRole("button", { name: "Hosts in the snippet" })).toHaveCount(0)
})

test("a server that sends no forwarding directives has no forwarding section or row", async ({
  page,
}) => {
  await mock(page, [], {
    overrides: {
      "/ssh/config": {
        ...full,
        settings: full.settings.filter((s) => !JUMP_KEYS.includes(s.key)),
      },
    },
  })
  await page.goto("/security/ssh")
  await loaded(page)
  await expect(ways(page).getByRole("row").filter({ hasText: "Forwarding" })).toHaveCount(0)
  await views(page).getByRole("tab", { name: "Settings" }).click()
  await expect(page.getByRole("heading", { name: "Forwarding" })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Connect through it" })).toHaveCount(0)
})

test.describe("without Tailscale or Docker data", () => {
  test("the suggestions are quiet and typing still works", async ({ page }) => {
    await mock(page, [], { forbidden: ["/network/vpn", "/network/overview"] })
    await page.goto("/security/ssh?tab=settings")
    await page.getByRole("button", { name: "Use it as a jump host" }).click()
    await page.getByLabel("Another host").fill("10.0.0.5")
    await page.getByRole("button", { name: "Add" }).click()
    await expect(page.locator("[data-slot=snippet]").first()).toContainText("HostName 10.0.0.5")
  })
})

test.describe("SSH directive help on touch screens", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("Root login help and its policy picker have independent press areas", async ({ page }) => {
    const mutations: Mutation[] = []
    await mock(page, mutations)
    await page.goto("/security/ssh?tab=settings")
    const row = page.locator("[data-slot=ssh-setting]").filter({ hasText: "permitrootlogin" })
    const help = row.getByRole("button", { name: "About Root login" })
    const policy = row.getByRole("combobox", { name: "Root login" })
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      await row.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }))
      await expectPressBox(help)
      await expectPressBox(policy)
      const box = (await help.boundingBox())!
      expect(box.y + box.height).toBeLessThanOrEqual((await policy.boundingBox())!.y)
    }
    await help.tap()
    await expect(page.getByRole("dialog", { name: "About Root login" })).toContainText(
      "Whether root may log in over SSH",
    )
    await expect(policy).toHaveAttribute("aria-expanded", "false")
    await page.keyboard.press("Escape")
    await policy.tap()
    await page.getByRole("option", { name: "no", exact: true }).tap()
    await expect(row).toContainText("sshd runs prohibit-password")
    await bar(page).getByRole("button", { name: "Save" }).tap()
    const review = page.getByRole("dialog", { name: "Apply SSH changes" })
    await expect(review).toContainText("prohibit-password → no")
    await expect(review.getByRole("button", { name: "Cancel" })).toBeFocused()
    await page.keyboard.press("Space")
    await expect(review).toHaveCount(0)
    await expect(policy).toContainText("no")
    await expect(row).toContainText("sshd runs prohibit-password")
    expect(mutations).toEqual([])
  })
})
