import { expect, test, type Page, type Route } from "@playwright/test"
import { expectLogTools } from "./log-tools"
import { HOST_LOG_SOURCES, mockHostLogs } from "./host-logs-fixture"
import { loaded } from "./network-fixture"
import { expectPressBox } from "./press-box"
import { risen, stillFrame } from "./risen"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * The Security section against a mocked API: every page renders its readings
 * from the shapes the backend sends, the joins between pages hold (an address
 * in one list is a block, a ban or a lookup in another), and the design
 * system's structural rules — framed tables and workspaces, every icon-only
 * control named, row controls reachable without a pointer — hold on all eight.
 * SSH, Firewall and Intrusion each read their service's log in place, through
 * its lens, with the day's counts in the page's one grid; the host's logs are
 * `host-logs-fixture.ts`'s.
 *
 * Nothing here needs a firewall, an sshd or a fail2ban: the checks are about
 * what the page does with the answers, which is the part a Go test cannot see.
 */

const now = new Date()
const iso = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString()

const admin = {
  authenticated: true,
  needsTotp: false,
  needsEnrollment: false,
  require2fa: false,
  capabilities: [
    "read",
    "service.control",
    "file.write",
    "terminal",
    "destructive",
    "system.admin",
  ],
  user: {
    id: 1,
    username: "operator",
    role: "admin",
    totpEnabled: true,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: iso(60),
    createdAt: iso(60 * 24 * 30),
  },
}

const exposure = {
  grade: "tailscale",
  summary: "Reachable only from your tailnet. Nothing is exposed to the internet.",
  allowlist: ["100.64.0.0/10"],
  interfaces: ["tailscale0"],
  tailscaleIp: "100.110.34.31",
  client: "100.110.34.9",
}

const posture = {
  status: "warning",
  checkedAt: iso(2),
  checks: 7,
  skipped: ["security updates"],
  findings: [
    {
      id: "ssh.password-auth",
      level: "warning",
      area: "ssh",
      title: "SSH accepts passwords",
      detail: "PasswordAuthentication is yes, and 1 account(s) already have an authorized key.",
      advice: "Turn it off and use keys.",
      fix: "ssh.passwordauthentication=no",
      fixLabel: "Turn off passwords",
    },
    {
      id: "firewall.logging-off",
      level: "notice",
      area: "firewall",
      title: "The firewall is not logging",
      detail: "ufw logging is off, so refused connections leave no record.",
      advice: "Turn logging on at low.",
    },
  ],
}

const firewall = {
  backend: "ufw",
  available: true,
  enabled: true,
  defaultPolicy: "deny (incoming), allow (outgoing), disabled (routed)",
  policy: { incoming: "deny", outgoing: "allow", routed: "disabled" },
  logging: "off",
  capabilities: {
    editable: true,
    toggle: true,
    defaultPolicy: true,
    logging: true,
    reset: true,
    profiles: true,
  },
  rules: [
    {
      number: 1,
      action: "ALLOW",
      direction: "IN",
      to: "22/tcp",
      from: "Anywhere",
      port: "22",
      protocol: "tcp",
      service: "SSH",
      raw: "22/tcp ALLOW IN Anywhere",
    },
    {
      number: 2,
      action: "ALLOW",
      direction: "IN",
      to: "443/tcp",
      from: "Anywhere",
      port: "443",
      protocol: "tcp",
      service: "HTTPS",
      raw: "443/tcp ALLOW IN Anywhere",
    },
    {
      number: 3,
      action: "DENY",
      direction: "IN",
      to: "Anywhere",
      from: "203.0.113.9",
      comment: "repeat offender",
      raw: "Anywhere DENY IN 203.0.113.9 # repeat offender",
    },
    {
      number: 4,
      action: "ALLOW",
      direction: "IN",
      to: "22/tcp",
      from: "Anywhere",
      port: "22",
      protocol: "tcp",
      ipv6: true,
      raw: "22/tcp (v6) ALLOW IN Anywhere (v6)",
    },
  ],
}

const jails = {
  available: true,
  running: true,
  jails: [
    {
      name: "sshd",
      currentlyFailed: 3,
      totalFailed: 812,
      currentlyBanned: 2,
      totalBanned: 41,
      bannedIps: ["203.0.113.9", "198.51.100.4"],
      fileList: ["/var/log/auth.log"],
    },
    {
      name: "nginx-http-auth",
      currentlyFailed: 0,
      totalFailed: 0,
      currentlyBanned: 0,
      totalBanned: 0,
      bannedIps: [],
      fileList: ["/var/log/nginx/error.log"],
    },
  ],
}

const offenders = {
  total: 60,
  bans: 41,
  unbans: 19,
  offenders: [
    { ip: "203.0.113.9", bans: 11, jails: ["sshd"], first: iso(60 * 24 * 6), last: iso(30) },
    { ip: "198.51.100.4", bans: 2, jails: ["sshd"], first: iso(60 * 5), last: iso(90) },
  ],
  byJail: { sshd: 41 },
  perDay: [
    { day: "2026-09-15", count: 12 },
    { day: "2026-09-16", count: 20 },
    { day: "2026-09-17", count: 9 },
  ],
  since: iso(60 * 24 * 6),
}

const connections = {
  total: 14,
  listening: 6,
  loopback: 4,
  peers: [
    {
      address: "203.0.113.50",
      count: 3,
      established: 3,
      ports: [443],
      processes: ["caddy"],
      private: false,
      service: "HTTPS",
    },
    {
      address: "100.110.34.9",
      count: 2,
      established: 1,
      ports: [8443],
      processes: ["caddy"],
      private: true,
    },
  ],
}

const sessions = [
  {
    user: "ubuntu",
    tty: "pts/0",
    from: "100.110.34.9",
    loginTime: iso(40),
    idle: "active",
    pid: 4242,
    isSsh: true,
  },
]

const logins = [
  {
    kind: "login",
    user: "ubuntu",
    tty: "pts/0",
    from: "100.110.34.9",
    loginTime: iso(40),
    active: true,
  },
  {
    kind: "boot",
    user: "reboot",
    tty: "",
    from: "6.14.0-37-generic",
    loginTime: iso(60 * 24),
    duration: "1 day",
  },
]

const attackers = {
  attempts: 2312,
  addresses: 2,
  windowHours: 168,
  capped: false,
  since: iso(60 * 24 * 6),
  attackers: [
    {
      address: "203.0.113.9",
      attempts: 2200,
      users: ["root", "admin", "ubuntu"],
      first: iso(60 * 24 * 6),
      last: iso(12),
    },
    {
      address: "198.51.100.4",
      attempts: 112,
      users: ["deploy"],
      first: iso(60 * 8),
      last: iso(70),
    },
  ],
}

const network = {
  interfaces: [
    {
      name: "eth0",
      addresses: ["203.0.113.20/24"],
      mtu: 1500,
      up: true,
      loopback: false,
      kind: "physical",
      bytesSent: 1e9,
      bytesRecv: 4e9,
      public: true,
    },
    {
      name: "tailscale0",
      addresses: ["100.110.34.31/32"],
      mtu: 1280,
      up: true,
      loopback: false,
      kind: "tunnel",
      bytesSent: 1e7,
      bytesRecv: 2e7,
      public: false,
    },
    {
      name: "docker0",
      addresses: ["172.17.0.1/16"],
      mtu: 1500,
      up: true,
      loopback: false,
      kind: "bridge",
      bytesSent: 0,
      bytesRecv: 0,
      public: false,
    },
    {
      name: "veth1a2b",
      addresses: [],
      mtu: 1500,
      up: true,
      loopback: false,
      kind: "virtual",
      bytesSent: 0,
      bytesRecv: 0,
      public: false,
    },
  ],
  routes: [
    {
      destination: "default",
      gateway: "203.0.113.1",
      interface: "eth0",
      metric: "100",
      family: "ipv4",
      raw: "default via 203.0.113.1 dev eth0 metric 100",
    },
    {
      destination: "172.17.0.0/16",
      interface: "docker0",
      family: "ipv4",
      raw: "172.17.0.0/16 dev docker0",
    },
  ],
  resolvers: ["127.0.0.53"],
  search: ["example.internal"],
}

const sshd = {
  available: true,
  source: "/usr/sbin/sshd -T",
  ports: ["22"],
  managedFile: "/etc/ssh/sshd_config.d/99-just-dashboard.conf",
  keyedAccounts: [{ user: "ubuntu", keys: 2 }],
  hasMatchBlocks: false,
  socket: { unit: "ssh.socket", ports: ["22"] },
  settings: [
    {
      key: "permitrootlogin",
      label: "Root login",
      value: "prohibit-password",
      recommended: "prohibit-password",
      secure: true,
      detail: "Whether root may log in over SSH at all.",
      options: ["no", "prohibit-password", "forced-commands-only", "yes"],
      kind: "choice",
    },
    {
      key: "passwordauthentication",
      label: "Password authentication",
      value: "yes",
      recommended: "no",
      secure: false,
      detail: "Whether a password alone is enough to get a shell.",
      risk: "With this on, your server's security is whatever the weakest password on it is.",
      options: ["no", "yes"],
      kind: "choice",
    },
    {
      key: "maxauthtries",
      label: "Attempts per connection",
      value: "6",
      recommended: "3 or fewer",
      secure: false,
      detail: "How many guesses one connection gets.",
      risk: "Six passwords per handshake instead of one.",
      kind: "number",
    },
    {
      key: "port",
      label: "Port",
      value: "22",
      recommended: "any",
      secure: true,
      detail: "Where sshd listens.",
      kind: "number",
    },
    {
      key: "allowusers",
      label: "Only these accounts may log in",
      value: "",
      recommended: "",
      secure: true,
      detail: "A space-separated list.",
      kind: "list",
    },
  ],
}

const services = [
  { key: "ssh", name: "SSH", port: "22", protocol: "tcp", detail: "Remote shell." },
  {
    key: "redis",
    name: "Redis",
    port: "6379",
    protocol: "tcp",
    detail: "Cache.",
    danger: "Never open this to the world.",
  },
]

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

type Mutation = { method: string; path: string; body: unknown }

/** An account that may read the section and change nothing in it. */
const readonly = {
  ...admin,
  capabilities: ["read"],
  user: { ...admin.user, username: "viewer", role: "readonly" },
}

/**
 * The whole Security API, answered from the fixtures above; every write is
 * recorded. The session, the firewall's status and the host's log files can
 * be swapped for the case under test, and any route answered with a body of
 * its own; what the logs routes were asked is returned.
 */
async function mockSecurity(
  page: Page,
  mutations: Mutation[] = [],
  options: {
    session?: typeof admin
    firewall?: typeof firewall
    sources?: typeof HOST_LOG_SOURCES
    outside?: string[]
    overrides?: Record<string, unknown>
  } = {},
) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    if (request.method() !== "GET") {
      mutations.push({ method: request.method(), path, body: request.postDataJSON() })
      return json(route, { output: "ok" })
    }
    const overrides = options.overrides ?? {}
    if (path in overrides) return json(route, overrides[path])
    switch (path) {
      case "/auth/session":
        return json(route, options.session ?? admin)
      case "/exposure":
        return json(route, exposure)
      case "/security/posture":
        return json(route, posture)
      case "/security/services":
        return json(route, services)
      case "/firewall/":
        return json(route, options.firewall ?? firewall)
      case "/firewall/apps":
        return json(route, [{ name: "OpenSSH", ports: ["22/tcp"] }])
      case "/firewall/history":
        return json(route, { events: [], limits: [] })
      case "/firewall/access":
        return json(route, { backend: "ufw", checks: [] })
      case "/firewall/preflight":
        return json(route, { backend: "ufw", findings: [], checks: [] })
      case "/fail2ban/":
        return json(route, jails)
      case "/fail2ban/offenders":
        return json(route, offenders)
      case "/security/boundary":
        return json(route, {
          checkedAt: new Date().toISOString(),
          allowlist: ["127.0.0.1/32", "100.64.0.0/10"],
          client: "100.110.34.9",
          caddyPort: 8443,
          sshPorts: ["22"],
          tailnetIp: "100.110.34.31",
          previewMin: 21000,
          previewMax: 21999,
          checks: [
            {
              id: "ingress",
              state: "held",
              title: "Caddy is the only routable listener",
              detail: "Caddy holds port 8443 on 100.110.34.31:8443, 127.0.0.1:8443.",
            },
            {
              id: "allowlist",
              state: "held",
              title: "The allowlist admits this session before sign-in",
              detail: "100.110.34.9 is inside the allowlist that runs before authentication.",
            },
            {
              id: "tailnet",
              state: "held",
              title: "The tailnet path is up",
              detail: "tailscale0 is up with 100.110.34.31.",
            },
            {
              id: "ssh",
              state: "held",
              title: "SSH answers for a tunnel",
              detail: "Port 22 is listening.",
            },
            {
              id: "previews",
              state: "broken",
              title: "Previews stay tailnet-only",
              detail:
                "Preview ports outside the boundary: 21001 is funnelled or serves something other than a loopback port.",
            },
          ],
        })
      case "/fail2ban/sshd/policy":
        return json(route, {
          name: "sshd",
          rule: "5 failures within 10 minutes earn a 10-minute ban",
          values: [
            { key: "bantime", running: "600" },
            { key: "findtime", running: "600" },
            { key: "maxretry", running: "5" },
          ],
          watches: { kind: "files", files: ["/var/log/auth.log"] },
          actions: [
            {
              name: "iptables-multiport",
              kind: "firewall",
              enforces: true,
              allPorts: false,
              ports: ["ssh"],
              words: "drops a banned address on ssh in the firewall",
            },
          ],
          coverage: { service: "sshd", listening: ["22"], covered: ["22"], uncovered: [] },
          ignoreSelf: true,
          ignoreIp: ["127.0.0.0/8"],
          findings: [],
        })
      case "/security/blocks":
        return json(route, {
          entries: [],
          distinct: 0,
          duplicated: 0,
          covered: 0,
          communityOnly: 0,
          truncated: false,
          engines: [
            { engine: "fail2ban", read: true, count: 0 },
            { engine: "crowdsec", read: false, count: 0, note: "not read" },
            { engine: "firewall", read: true, count: 0 },
          ],
        })
      case "/fail2ban/sshd/config":
        return json(route, {
          name: "sshd",
          banTime: 600,
          findTime: 600,
          maxRetry: 5,
          ignoreIp: ["127.0.0.0/8"],
          actions: ["iptables-multiport"],
        })
      case "/connections":
        return json(route, connections)
      case "/ssh-sessions":
        return json(route, sessions)
      case "/logins":
        return json(route, logins)
      case "/logins/failed":
        return json(route, [])
      case "/logins/attackers":
        return json(route, attackers)
      case "/logins/history":
        return json(route, { source: "wtmp", more: false, records: logins })
      case "/network":
        return json(route, network)
      case "/ssh/config":
        return json(route, sshd)
      case "/jobs":
      case "/jobs/":
        return json(route, [])
      case "/updates/self":
        return json(route, { current: "0.6.7", latest: "0.6.7" })
      default:
        return json(route, [])
    }
  })
  return mockHostLogs(page, { sources: options.sources, outside: options.outside })
}

const PAGES = [
  "/security",
  "/network/firewall",
  "/security/ssh",
  "/security/intrusion",
  "/network/connections",
  "/security/logins",
  "/network/tools",
] as const

/**
 * §2: a group holds a table or a list of rows, and the firewall's defaults are
 * a list of settings, a row each. Findings and other forms stay plain;
 * pictures and the Tools panes own their separate edges under §7.
 *
 * Asserted structurally rather than as a count, so the rule keeps holding as
 * pages gain and lose tables.
 */
async function framedNonTables(page: Page) {
  // By the frame itself rather than the slot: a caller's `data-slot` takes
  // the Panel's own, and hid the one framed block that was not a table.
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("[data-slot=page] [data-framed]"))
      .filter(
        (el) =>
          !el.querySelector(
            "[data-slot=table-container],[data-slot=row-list],[data-slot=firewall-default]",
          ),
      )
      .map((el) => el.outerHTML.slice(0, 120)),
  )
}

for (const path of PAGES) {
  test(`${path} keeps non-table Panels plain`, async ({ page }) => {
    await mockSecurity(page)
    await page.goto(path)
    await loaded(page)
    // A dialog or sheet may frame itself, and so may a table (§2); any other
    // block in the page's flow may not.
    expect(await framedNonTables(page), `framed non-table blocks on ${path}`).toEqual([])
  })

  test(`every icon-only control on ${path} has an accessible name`, async ({ page }) => {
    await mockSecurity(page)
    await page.goto(path)
    await loaded(page)
    const unnamed = await page.evaluate(() => {
      const bad: string[] = []
      for (const el of document.querySelectorAll<HTMLElement>("button, [role='button']")) {
        if (el.offsetParent === null && el.getAttribute("aria-hidden") !== "true") continue
        if ((el.textContent ?? "").trim().length > 0) continue
        const named =
          el.getAttribute("aria-label") ||
          el.getAttribute("aria-labelledby") ||
          el.querySelector(".sr-only")
        if (!named) bad.push(el.outerHTML.slice(0, 160))
      }
      return bad
    })
    expect(unnamed, `unlabelled icon-only controls on ${path}`).toEqual([])
  })
}

test("the firewall page opens on its defaults and offers the controls that set them", async ({
  page,
}) => {
  await mockSecurity(page)
  await page.goto("/network/firewall")
  await loaded(page)

  // No row of tiles: the identity line counts the rules. Three, not four:
  // the IPv6 twin is folded away and said so.
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  const identity = page.getByRole("region", { name: "About the firewall" })
  await expect(identity).toContainText("2 allow · 1 deny")
  await expect(page.getByText("1 IPv6 twin folded away", { exact: true })).toBeVisible()
  await expect(page.getByRole("radiogroup", { name: "Inbound default" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Add rule" })).toBeVisible()
  // Enforcing is the line's state; turning it off is a verb in its menu.
  await expect(identity).toContainText("Active")
  await page.getByRole("button", { name: "Firewall actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Disable" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("row").filter({ hasText: "repeat offender" })).toBeVisible()

  // The inbound path was a picture of the rules folded by where they lead until 0.9.22 (#721);
  // the rule list says each port admitted and ends on the default for everything else.
  await expect(page.locator("[data-slot=firewall-picture], [data-slot=wire-flow]")).toHaveCount(0)
  await expect(page.getByRole("row").filter({ hasText: "22" }).first()).toBeVisible()
  await expect(page.getByRole("row").last()).toContainText("Everything else")
  await page.getByRole("textbox", { name: "Filter rules" }).fill("offender")
  await expect(page.getByRole("row").filter({ hasText: "Everything else" })).toHaveCount(0)
})

test("ssh changes are staged as a page state and applied together", async ({ page }) => {
  await mockSecurity(page)
  await page.goto("/security/ssh")
  await loaded(page)

  // How a login gets in, as a table read from what sshd runs.
  const ways = page.getByRole("table", { name: "How a login gets in" })
  const passwords = ways.getByRole("row").filter({ hasText: "Passwords" })
  await expect(passwords).toContainText("accepted")
  await expect(passwords).toContainText("a guessed one is a shell")
  await expect(ways.getByRole("row").filter({ hasText: "Root" })).toContainText("keys only")
  await expect(ways.getByRole("row").filter({ hasText: "Public keys" })).toContainText("2 keys")
  await expect(page.getByText("held by ssh.socket")).toBeVisible()
  const bar = page.getByRole("region", { name: "Save changes" })
  await expect(bar).toHaveCount(0)

  await page
    .getByRole("tablist", { name: "Views of sshd" })
    .getByRole("tab", { name: "Settings" })
    .click()
  // With nothing edited there is nothing to narrow to: no chip stands over
  // the settings (a lone "All 10" did).
  await expect(page.getByRole("button", { name: /^(All|Edited)\b/ })).toHaveCount(0)
  const column = page.locator("[data-slot=settings-column]")
  const settings = column.locator("[data-slot=setting]")
  // Where the first two sections stand in the settings' own column: the
  // press below scrolls the view to the switch, which moves everything.
  const places = async () => {
    const box = (await column.boundingBox())!
    return Promise.all(
      [settings.first(), settings.nth(1)].map(async (one) => (await one.boundingBox())!.y - box.y),
    )
  }
  await risen(page)
  const before = await places()
  expect(before[0]).toBe(0)

  await page.getByRole("switch", { name: "Password authentication" }).click()
  // The filter arrives at the end of the first section's title line, and
  // moves neither that section nor the one under it.
  await expect(settings.first().getByRole("button", { name: /^Edited/ })).toBeVisible()
  expect(await places()).toEqual(before)
  const row = page.locator("[data-slot=ssh-setting]").filter({ hasText: "Password authentication" })
  await expect(row).toHaveAttribute("data-edited", "true")
  await expect(row).toContainText("sshd runs yes")
  // The section holding it says so, and the save bar counts what changed.
  await expect(settings.filter({ hasText: "Authentication" }).first()).toContainText(
    "Unsaved changes",
  )
  await expect(bar).toContainText("1 unsaved change")
  await page.getByRole("button", { name: /^Edited/ }).click()
  await expect(page.getByRole("switch", { name: "Password authentication" })).toBeVisible()
  await expect(page.getByLabel("Attempts per connection")).toHaveCount(0)
  // The Overview marks the row the draft changes.
  await page
    .getByRole("tablist", { name: "Views of sshd" })
    .getByRole("tab", { name: "Overview" })
    .click()
  await expect(passwords).toHaveAttribute("data-staged", "true")
  await page
    .getByRole("tablist", { name: "Views of sshd" })
    .getByRole("tab", { name: /^Settings/ })
    .click()
  await bar.getByRole("button", { name: "Discard" }).click()
  await expect(bar).toHaveCount(0)
  await page
    .getByRole("tablist", { name: "Views of sshd" })
    .getByRole("tab", { name: "Overview" })
    .click()
  await expect(passwords).not.toHaveAttribute("data-staged", "true")
})

test("a jail's page bans an address by hand and the tuning offers the caller's own", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockSecurity(page, mutations)
  await page.goto("/security/intrusion?tab=fail2ban")
  await loaded(page)

  // The daily rows open the log and the jail names open their own pages.
  await expect(page.locator("[data-slot=stat-grid], [data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.locator("[data-slot=day-counts] [data-slot=day-filters]")).toHaveCount(1)
  await expect(
    page.locator("[data-slot=engine-head]").locator('img[src="/logos/fail2ban.webp"]'),
  ).toHaveCount(1)
  const jails = page.getByRole("table", { name: "Jails" }).locator("[data-slot=jail-row]")
  await expect(jails).toHaveCount(2)
  const jail = jails.filter({ has: page.getByRole("link", { name: "sshd", exact: true }) })
  await jail.getByRole("link", { name: "sshd", exact: true }).click()
  await expect(page).toHaveURL(/\/security\/intrusion\/jails\/sshd$/)
  await page.getByRole("button", { name: "Ban an address" }).click()
  const ban = page.getByRole("dialog", { name: "Ban an address" })
  await ban.getByLabel("Address or range").fill("192.0.2.200")
  await ban.getByRole("button", { name: "Ban", exact: true }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/fail2ban/sshd/ban")?.body)
    .toEqual({ ip: "192.0.2.200" })

  await page.getByRole("button", { name: "More actions for sshd" }).click()
  await page.getByRole("menuitem", { name: "Tune" }).click()
  await page.getByRole("button", { name: "Never ban my address" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/fail2ban/sshd/ignore")?.body)
    .toEqual({ ip: "100.110.34.9", add: true })
})

test("an offender is blocked with a plain deny and looked up on the tools page", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockSecurity(page, mutations)
  await page.goto("/security/intrusion?tab=fail2ban")
  await loaded(page)

  // A ranked list with its figures in columns, no bar under a name, and its
  // verbs words behind the row's one menu.
  const row = page.locator("[data-slot=rank-row]").filter({ hasText: "203.0.113.9" }).first()
  await expect(row.locator("[data-slot=rank-value]")).toContainText("bans")
  await expect(page.getByRole("tabpanel").getByRole("meter")).toHaveCount(0)
  await row.getByRole("button", { name: "Actions for 203.0.113.9" }).click()
  await page.getByRole("menuitem", { name: "Block at the firewall" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/firewall/rules")?.body)
    .toEqual({ action: "deny", direction: "in", from: "203.0.113.9", comment: "repeat offender" })

  // The block's toast stands over the row's menu at this size until it goes.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 })
  await row.getByRole("button", { name: "Actions for 203.0.113.9" }).click()
  await page.getByRole("menuitem", { name: /Who owns this address/ }).click()
  await expect(page).toHaveURL(/\/network\/tools\?tool=asn&target=203\.0\.113\.9/)
  // Arriving narrows the page to the one tool, with the address filled in.
  await expect(page.getByRole("textbox", { name: "Target" })).toHaveValue("203.0.113.9")
  await expect(page.getByRole("textbox", { name: "Target" })).toHaveCount(1)
  await page.getByRole("button", { name: "Every tool" }).click()
  await page.getByRole("button", { name: "DNS", exact: true }).click()
  await expect(page.getByRole("textbox", { name: "Target" })).toHaveCount(1)
  await expect(page.getByRole("textbox", { name: "Target" })).toBeEmpty()
  await page.getByRole("button", { name: "Ownership", exact: true }).click()
  await expect(page.getByRole("textbox", { name: "Target" })).toHaveValue("203.0.113.9")
})

test("connections offers a block only for an address that is not private", async ({ page }) => {
  await mockSecurity(page)
  await page.routeWebSocket("**/api/v1/system/stream**", () => {})
  await page.goto("/network/connections")
  await loaded(page)

  await expect(page.getByRole("button", { name: /^From the internet\s*1$/ })).toBeVisible()
  const internet = page.locator("[data-slot=choice-row]").filter({ hasText: "203.0.113.50" })
  const publicActions = internet.getByRole("button", { name: "Actions for 203.0.113.50" })
  await publicActions.click()
  await expect(page.getByRole("menuitem", { name: "Block at the firewall" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(publicActions).toBeFocused()
  const tailnet = page.locator("[data-slot=choice-row]").filter({ hasText: "100.110.34.9" })
  const privateActions = tailnet.getByRole("button", { name: "Actions for 100.110.34.9" })
  await privateActions.click()
  await expect(page.getByRole("menuitem", { name: "Who owns this address" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Block at the firewall" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(privateActions).toBeFocused()

  // The program moves from its own column to a badge on the network mark.
  // Only one copy should be visible at either width.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(tailnet.locator('img[src="/logos/tailscale.svg"]')).toBeVisible()
    await expect(internet.locator('img[src="/logos/tailscale.svg"]')).toHaveCount(0)
    for (const row of [internet, tailnet]) {
      await expect(
        row.locator('img[src="/logos/caddy.svg"]').filter({ visible: true }),
      ).toHaveCount(1)
    }
  }
})

test("the logins page folds the failed record by address", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockSecurity(page, mutations)
  await page.goto("/security/logins?tab=failed")
  await loaded(page)

  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Logins on this server" })).toContainText(
    "2,312 failed attempts in 7 days",
  )
  const rows = page.getByRole("table", { name: "Failed attempts by address" }).getByRole("row")
  const first = rows.filter({ hasText: "203.0.113.9" })
  await expect(first).toContainText("2,200")
  await expect(first).toContainText("root")
  // The firewall already turns this one away, so it is not offered a second rule.
  await expect(first).toContainText("blocked")
  await expect(first.getByRole("button", { name: "Block 203.0.113.9" })).toHaveCount(0)
  await page.getByRole("button", { name: "Block 198.51.100.4", exact: true }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/firewall/rules")?.body)
    .toEqual({ action: "deny", direction: "in", from: "198.51.100.4", comment: "failed logins" })
})

/** One of the last day's log counts on Intrusion and SSH, by name. */
function reading(page: Page, label: string) {
  return page
    .locator("[data-slot=day-count]")
    .filter({ has: page.getByText(label, { exact: true }) })
}

/** The figure on that row. */
const counted = (page: Page, label: string) =>
  reading(page, label).locator("[data-slot=day-count-figure]")

test("the ssh page reads its auth log through the lens, the day's counts as figures", async ({
  page,
}) => {
  const logs = await mockSecurity(page)
  await page.goto("/security/ssh")
  await loaded(page)

  // Four filters sit above the table of ways in.
  await expect(page.locator("[data-slot=stat-grid], [data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.locator("[data-slot=day-counts] [data-slot=day-filters]")).toHaveCount(1)
  await expect(page.locator("[data-slot=day-count]")).toHaveCount(4)
  await reading(page, "Attackers").scrollIntoViewIfNeeded()
  await expect(counted(page, "Accepted logins")).toHaveText("2")
  // Wrong passwords, unknown accounts and a connection that ran out of tries.
  await expect(counted(page, "Failed attempts")).toHaveText("8")
  await expect(counted(page, "Invalid users")).toHaveText("2")
  await expect(counted(page, "Attackers")).toHaveText("3")

  // The lines' readings are the last day's, through the auth lens.
  const readings = logs.searches.filter((search) => search.get("lens") === "auth")
  expect(readings.length).toBeGreaterThan(0)
  for (const search of readings) {
    expect(search.get("source")).toBe("file:/var/log/auth.log")
    const since = Date.parse(search.get("since")!)
    expect(Math.abs(Date.now() - since - 24 * 3_600_000)).toBeLessThan(5 * 60_000)
  }

  // The Log view as it opens: the lines as what they record, the lens's
  // noise hidden as a chip.
  const views = page.getByRole("tablist", { name: "Views of sshd" })
  await views.getByRole("tab", { name: "Log" }).click()
  const lines = page.getByLabel("Log lines")
  await expect(lines.getByText("invalid user", { exact: true }).first()).toBeVisible()
  await expect(lines.getByText("too many attempts", { exact: true })).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Clear the scans and cron sessions hidden filter" }),
  ).toBeVisible()
  await expect(lines.getByText(/203\.0\.113\.250/)).toHaveCount(0)
  const socket = logs.sockets.at(-1)!
  expect(socket.get("source")).toBe("file:/var/log/auth.log")
  // auth.log is the auth lens's on the server too, and the page hands the
  // pane the server's own description of it: no lens of its own, nothing
  // under Options, and the file is not asked after a second time.
  expect(socket.has("lens")).toBe(false)
  await expect(page.getByRole("button", { name: "Options", exact: true })).not.toContainText(/\d/)
  expect(socket.getAll("f")).toEqual(["event:!cron_session", "event:!ssh_scan"])
  // Found by asking after the two files, not by listing everything the
  // logs page could open.
  expect(logs.requests).not.toContain("/logs/sources")
  expect(logs.requests.filter((path) => path === "/logs/source")).toHaveLength(2)

  // Each filter opens the Log view at the matching lines.
  await views.getByRole("tab", { name: "Overview" }).click()
  const accepted = reading(page, "Accepted logins")
  await accepted.scrollIntoViewIfNeeded()
  const press = accepted.getByRole("button")
  // Named by the words it shows, then what a press does (label in name).
  await expect(press).toHaveAccessibleName("Accepted logins 2, show only its lines")
  await expect(press.locator("[data-slot=day-count-figure]")).toHaveText("2")
  await press.click()
  await expect(page).toHaveURL(/tab=log/)
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual(["event:ssh_accepted"])
  await expect(page.getByRole("button", { name: /^Accepted\b/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )

  // A quick view is the server's question, not a filter over what arrived.
  await page.getByRole("button", { name: /^Failed\b/ }).click()
  await expect
    .poll(() => logs.sockets.at(-1)?.getAll("f"))
    .toEqual(["event:ssh_failed", "event:ssh_invalid_user", "event:ssh_max_attempts"])
  await expect(lines.getByText("sudo", { exact: true })).toHaveCount(0)
})

/** Holds every request to `path` until released. */
async function hold(page: Page, path: string) {
  let release = () => {}
  const open = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/**", async (route) => {
    if (new URL(route.request().url()).pathname === `/api/v1${path}`) await open
    return route.fallback()
  })
  return release
}

/** The same list holds places before fail2ban answers and before the log returns figures. */
function dayRows(page: Page) {
  return page.locator("[data-slot=day-counts] [data-slot=day-filters] > li")
}

function countBoxes(page: Page) {
  return dayRows(page).evaluateAll((rows) =>
    rows.map((row) => {
      const { y, height } = row.getBoundingClientRect()
      return { y, height }
    }),
  )
}

test("the day filters keep their height when the auth log answers", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 })
  await mockSecurity(page)
  const release = await hold(page, "/logs/search")
  await page.goto("/security/ssh")
  await expect(page.locator("[data-slot=day-count]")).toHaveCount(4)
  await expect(counted(page, "Accepted logins")).toHaveText("—")
  await risen(page)
  const waiting = await countBoxes(page)
  expect(waiting).toHaveLength(4)
  release()
  await expect(counted(page, "Accepted logins")).toHaveText("2")
  await expect(counted(page, "Attackers")).toHaveText("3")
  await risen(page)
  const landed = await countBoxes(page)
  expect(new Set(landed.map((box) => Math.round(box.y))).size).toBe(1)
  expect(landed.map((box) => box.height)).toEqual(waiting.map((box) => box.height))
  const first = (await reading(page, "Accepted logins").getByRole("button").boundingBox())!
  const last = (await reading(page, "Attackers").getByRole("button").boundingBox())!
  expect(last.x).toBeGreaterThan(first.x)
  expect(last.height).toBe(first.height)
})

for (const width of [1440, 1100]) {
  test(`fail2ban's day filters keep their height when the log answers at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockSecurity(page)
    const release = await hold(page, "/fail2ban/")
    await page.goto("/security/intrusion?tab=fail2ban")
    await expect(dayRows(page)).toHaveCount(4)
    await expect(page.locator("[data-slot=day-count]")).toHaveCount(0)
    await risen(page)
    const waiting = await countBoxes(page)
    release()
    await expect(counted(page, "Strikes")).toHaveText("8")
    await risen(page)
    const landed = await countBoxes(page)
    expect(landed).toEqual(waiting)
    await expect(dayRows(page).locator("svg")).toHaveCount(0)
    expect(new Set(landed.map((box) => Math.round(box.y))).size).toBe(1)
  })
}

test("an attacker in the auth log is blocked from its line; a tailnet address is not", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockSecurity(page, mutations)
  await page.goto("/security/ssh?tab=log")
  const lines = page.getByLabel("Log lines")

  await lines.getByText(/Failed password for root from 203\.0\.113\.197 port 9051/).click()
  await page.getByRole("button", { name: "Block at the firewall" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/firewall/rules")?.body)
    .toEqual({
      action: "deny",
      direction: "in",
      from: "203.0.113.197",
      comment: "blocked from the auth log",
    })

  // The operator's own session over the tailnet: nothing at the edge to block.
  await lines.getByText(/Accepted password for ubuntu from 100\.64\.12\.7/).click()
  await expect(page.getByRole("button", { name: "Only this event" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Block at the firewall" })).toHaveCount(0)

  // A login from a public address is somebody with a key — a deploy, the
  // operator at home — and one press would lock them out: its address can be
  // looked up, not blocked.
  await lines.getByText(/Accepted publickey for deploy from 198\.51\.100\.20/).click()
  await expect(page.getByRole("button", { name: "Only this event" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Block at the firewall" })).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for this line" }).click()
  await expect(page.getByRole("menuitem", { name: "Who owns this address" })).toBeVisible()
})

test("without the admin capability the ssh page says so and reads no auth data", async ({
  page,
}) => {
  const logs = await mockSecurity(page, [], { session: readonly })
  await page.goto("/security/ssh")
  await loaded(page)

  await expect(page.getByText("SSH needs the admin capability")).toBeVisible()
  await expect(page.getByLabel("Log lines")).toHaveCount(0)
  // Not asked and refused: not asked. The server refuses auth data to this
  // account too (`handlers_logs.go`), but the page never makes it say so.
  expect(logs.requests).toEqual([])
})

test("a host with no auth.log reads sshd and sudo through the journal", async ({ page }) => {
  const logs = await mockSecurity(page, [], {
    sources: HOST_LOG_SOURCES.filter((s) => s.id !== "file:/var/log/auth.log"),
  })
  await page.goto("/security/ssh?tab=log")
  await expect(
    page.getByLabel("Log lines").getByText("invalid user", { exact: true }).first(),
  ).toBeVisible()
  expect(logs.sockets.at(-1)!.get("source")).toBe(
    "journal-id:sshd,sshd-session,sshd-auth,sudo,su,systemd-logind",
  )
  await expect(page.getByText(/This host keeps no auth\.log/)).toBeVisible()
})

test("an auth.log outside the log roots is said to be, not said to be missing", async ({
  page,
}) => {
  const logs = await mockSecurity(page, [], {
    sources: HOST_LOG_SOURCES.filter((s) => s.id !== "file:/var/log/auth.log"),
    outside: ["/var/log/auth.log"],
  })
  await page.goto("/security/ssh?tab=log")
  await expect(
    page.getByLabel("Log lines").getByText("invalid user", { exact: true }).first(),
  ).toBeVisible()
  expect(logs.sockets.at(-1)!.get("source")).toMatch(/^journal-id:sshd,/)
  await expect(page.getByText(/auth\.log is outside JD_LOG_ROOTS/)).toBeVisible()
  await expect(page.getByText(/keeps no auth\.log/)).toHaveCount(0)
})

test("the firewall page reads what its rules did, with the day's counts as two lines", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  const logs = await mockSecurity(page, mutations, {
    firewall: { ...firewall, logging: "on (low)" },
  })
  await page.goto("/network/firewall")
  await loaded(page)

  // What was refused and what a limit turned away are a line each.
  await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(page.getByTestId("refused-reading")).toHaveText("5 refused from 2 addresses in 24h")
  await expect(page.getByTestId("limited-reading")).toHaveText("2 turned away in 24h")

  const lines = page.getByLabel("Log lines")
  await expect(lines.getByText("rate limited", { exact: true }).first()).toBeVisible()
  expect(logs.sockets.at(-1)!.get("source")).toBe("file:/var/log/ufw.log")
  // ufw.log is the firewall lens's on the server too.
  expect(logs.sockets.at(-1)!.has("lens")).toBe(false)

  // A drop is already the firewall's answer, and an allowed connection may
  // be the operator's own; a rate limit is where a deny is the next one.
  await lines.getByText(/SRC=203\.0\.113\.11 .*DPT=4448/).click()
  await expect(page.getByRole("button", { name: "More actions for this line" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Block at the firewall" })).toHaveCount(0)
  await lines.getByText(/\[UFW ALLOW\] .*SRC=198\.51\.100\.20 /).click()
  await expect(page.getByRole("button", { name: "Only this event" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Block at the firewall" })).toHaveCount(0)
  // A packet this host sent names the host as its source: no verbs for it.
  await lines.getByText(/\[UFW AUDIT\] IN= OUT=ens3 SRC=198\.51\.100\.87/).click()
  // The pane of the line pressed before stays up until this one's is drawn,
  // and its menu is that line's: wait for the press to have opened this line.
  await expect(lines.locator('[aria-current="true"]')).toContainText("[UFW AUDIT] IN= OUT=ens3")
  await page.getByRole("button", { name: "More actions for this line" }).click()
  await expect(page.getByRole("menuitem", { name: "Copy line" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Who owns this address" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await lines.getByText(/SRC=203\.0\.113\.197 /).click()
  await page.getByRole("button", { name: "Block at the firewall" }).click()
  await expect
    .poll(() => mutations.find((m) => m.path === "/firewall/rules")?.body)
    .toMatchObject({ from: "203.0.113.197", comment: "blocked from the firewall log" })

  await page.getByRole("button", { name: /^Blocked\b/ }).click()
  await expect.poll(() => logs.sockets.at(-1)?.getAll("f")).toEqual(["event:block"])
})

test("with no ufw.log the firewall's drops are read from kern.log, then the kernel ring", async ({
  page,
}) => {
  const logs = await mockSecurity(page, [], {
    firewall: { ...firewall, logging: "on (low)" },
    sources: HOST_LOG_SOURCES.filter((s) => s.id !== "file:/var/log/ufw.log"),
  })
  await page.goto("/network/firewall")
  const lines = page.getByLabel("Log lines")
  await expect(lines.getByText("rate limited", { exact: true }).first()).toBeVisible()
  // kern.log is the kernel lens's on the server, and the page asks the
  // firewall's questions of it — the one place it names a lens.
  expect(logs.sockets.at(-1)!.get("source")).toBe("file:/var/log/kern.log")
  expect(logs.sockets.at(-1)!.get("lens")).toBe("firewall")
  await expect(page.getByRole("button", { name: /^Blocked\b/ })).toBeVisible()

  // The page's lens is where the pane starts, not a setting the reader
  // changed: Options counts nothing for it, and Auto under Read as lets it
  // go — which the filter row then says, with its way back.
  const options = page.getByRole("button", { name: "Options", exact: true })
  await expect(options).not.toContainText(/\d/)
  await options.click()
  await page.getByRole("combobox", { name: "Read as" }).click()
  await page.getByRole("option", { name: /^Auto/ }).click()
  await expect.poll(() => logs.sockets.at(-1)?.has("lens")).toBe(false)
  await expect(options).toContainText("1")
  await page.keyboard.press("Escape")
  await expect(
    page.getByRole("button", { name: "Stop reading the log as Auto", exact: true }),
  ).toBeVisible()
})

test("a host with neither file reads the firewall's drops from the kernel ring", async ({
  page,
}) => {
  const logs = await mockSecurity(page, [], {
    firewall: { ...firewall, logging: "on (low)" },
    sources: HOST_LOG_SOURCES.filter(
      (s) => s.id !== "file:/var/log/ufw.log" && s.id !== "file:/var/log/kern.log",
    ),
  })
  await page.goto("/network/firewall")
  await expect(
    page.getByLabel("Log lines").getByText("rate limited", { exact: true }).first(),
  ).toBeVisible()
  expect(logs.sockets.at(-1)!.get("source")).toBe("kernel:")
  expect(logs.sockets.at(-1)!.get("lens")).toBe("firewall")
  await expect(page.getByText(/This host keeps no ufw\.log or kern\.log/)).toBeVisible()
})

test("with logging off the firewall log points at the control that turns it on", async ({
  page,
}) => {
  const logs = await mockSecurity(page)
  await page.goto("/network/firewall")
  await loaded(page)

  await expect(page.getByText("ufw is not logging")).toBeVisible()
  // Zeroes that mean "not recorded" are not drawn as readings.
  await expect(page.getByTestId("refused-reading")).toHaveCount(0)
  await page.getByRole("button", { name: "Choose a logging level" }).click()
  await expect(
    page.getByRole("radiogroup", { name: "Logging level" }).getByRole("radio", { name: "off" }),
  ).toBeFocused()
  expect(logs.sockets).toHaveLength(0)
  expect(logs.searches).toHaveLength(0)
})

test("intrusion's activity is fail2ban's own log, strikes and repeat offenders included", async ({
  page,
}) => {
  const logs = await mockSecurity(page)
  await page.goto("/security/intrusion?tab=fail2ban")
  await loaded(page)

  // Each count opens the matching lines in the log.
  await expect(page.locator("[data-slot=stat-grid], [data-slot=stat-tile]")).toHaveCount(0)
  await expect(page.locator("[data-slot=day-counts] [data-slot=day-filters]")).toHaveCount(1)
  await expect(page.getByRole("tabpanel").locator("[data-slot=day-count]")).toHaveCount(4)
  await expect(dayRows(page).locator("[aria-pressed]")).toHaveCount(0)
  await expect(counted(page, "Strikes")).toHaveText("8")
  await expect(counted(page, "Bans")).toHaveText("3")

  // The log is a view of its own, the window's height: a reading opens it.
  await page.getByRole("button", { name: "Log", exact: true }).click()
  await expect(page.getByRole("tab", { name: "Log" })).toHaveAttribute("aria-selected", "true")
  await expect(page).toHaveURL(/\?tab=log$/)
  const pane = page.getByRole("tabpanel")
  const lines = pane.getByLabel("Log lines")
  await expect(lines.getByText("strike", { exact: true }).first()).toBeVisible()
  await expect(lines.getByText("ban increased", { exact: true })).toBeVisible()
  expect(logs.sockets.at(-1)!.get("source")).toBe("file:/var/log/fail2ban.log")
  expect(logs.sockets.at(-1)!.has("lens")).toBe(false)

  // Every strike and ban is an address a deny answers; one in ignoreip is
  // one the operator trusts.
  await lines.getByText(/\[sshd\] Ignore 198\.51\.100\.20/).click()
  await expect(pane.getByRole("button", { name: "Only this event" })).toBeVisible()
  await expect(pane.getByRole("button", { name: "Block at the firewall" })).toHaveCount(0)
  await lines.getByText(/\[sshd\] Found 198\.51\.100\.61/).click()
  await expect(pane.getByRole("button", { name: "Block at the firewall" })).toBeVisible()

  await pane.getByRole("button", { name: "Insights", exact: true }).click()
  await expect(pane.getByRole("heading", { name: "Strikes by jail" })).toBeVisible()
  await expect(pane.getByRole("heading", { name: "Repeat offenders" })).toBeVisible()
  const offenders = logs.searches.find((s) => s.get("facets") === "client")!
  expect(offenders.getAll("f")).toEqual(["event:ban"])
})

test("with no fail2ban.log the activity is read from its unit's journal", async ({ page }) => {
  const logs = await mockSecurity(page, [], {
    sources: HOST_LOG_SOURCES.filter((s) => s.id !== "file:/var/log/fail2ban.log"),
  })
  await page.route("**/api/v1/fail2ban/offenders**", (route) =>
    json(route, {
      ...offenders,
      bans: 0,
      unbans: 0,
      offenders: [],
      perDay: [],
      since: undefined,
      source: "journal",
    }),
  )
  await page.goto("/security/intrusion?tab=log")
  await expect(
    page.getByLabel("Log lines").getByText("strike", { exact: true }).first(),
  ).toBeVisible()
  expect(logs.sockets.at(-1)!.get("source")).toBe("journal:fail2ban.service")
  // The record is read from the same journal, so an empty one is said plainly.
  await page.getByRole("tab", { name: "fail2ban" }).click()
  await expect(page.getByText("Nothing has been banned yet.")).toBeVisible()
  await expect(page.getByText("fail2ban keeps no record on this host.")).toHaveCount(0)
  // The fold draws no frame (§2).
  expect(await framedNonTables(page), "a framed block that is not a table").toEqual([])
})

test.describe("with no hover available", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("SSH keeps zero, unavailable and large daily counts distinct at double text", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    await mockSecurity(page)
    await page.route("**/api/v1/logs/search**", (route) => {
      // Only the distinct source count failed. The event search found failures alone.
      const params = new URL(route.request().url()).searchParams
      if (params.get("facets") === "client")
        return json(route, { error: { code: "unavailable", message: "No reading yet" } }, 503)
      const count = 991_294_831
      return json(route, {
        lines: [{ event: "ssh_failed", text: "Failed password for root from 192.0.2.7" }],
        scanned: count,
        matched: count,
        complete: true,
        truncated: false,
        files: [],
        lens: "auth",
        bucketSeconds: 3600,
        histogramBy: "event",
        histogram: [500_000_000, count - 500_000_000].map((total, i) => ({
          start: iso(120 - i * 60),
          total,
          counts: { ssh_failed: total },
        })),
        facets: { event: { values: [{ value: "ssh_failed", count }], distinct: 1 } },
        tookMillis: 2,
      })
    })
    await page.goto("/security/ssh")
    await loaded(page)
    const failures = counted(page, "Failed attempts")
    await expect(failures).toHaveText("991,294,831")
    const unavailable = counted(page, "Attackers")
    await expect(unavailable).toBeVisible()
    await expect(unavailable).toHaveText("—")
    for (const label of ["Accepted logins", "Invalid users"]) {
      const row = reading(page, label)
      const zero = counted(page, label)
      await expect(zero).toBeVisible()
      await expect(zero).toHaveText("0")
      const neutral = await row.getByRole("button").evaluate((el) => getComputedStyle(el).color)
      await expect(zero).toHaveCSS("color", neutral)
      await expect(row.locator("svg[role=img]")).toHaveCount(0)
    }

    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"))
    await stillFrame(page)
    await failures.scrollIntoViewIfNeeded()
    await expect(failures).toBeInViewport({ ratio: 1 })
    // A wrapped number can fit its box with no overflow. Measure the text itself.
    const ink = await failures.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const text = range.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return {
        lines: range.getClientRects().length,
        fits:
          text.left >= box.left - 1 &&
          text.right <= box.right + 1 &&
          text.top >= box.top - 1 &&
          text.bottom <= box.bottom + 1,
      }
    })
    expect(ink).toEqual({ lines: 1, fits: true })
  })

  for (const path of ["/network/connections", "/security/logins", "/security/intrusion"] as const) {
    test(`row controls on ${path} are reachable without a pointer`, async ({ page }) => {
      await mockSecurity(page)
      await page.goto(path)
      await loaded(page)
      const hidden = await page.evaluate(() => {
        const bad: string[] = []
        for (const el of document.querySelectorAll<HTMLElement>(
          "[data-slot='table-row'] button, [data-slot='table-row'] a",
        )) {
          if (parseFloat(getComputedStyle(el).opacity) < 0.1) {
            bad.push(el.getAttribute("aria-label") ?? el.outerHTML.slice(0, 120))
          }
        }
        return bad
      })
      expect(hidden, `controls hidden behind hover on ${path}`).toEqual([])
      // The page never scrolls sideways on a phone.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow, `horizontal overflow on ${path}`).toBeLessThanOrEqual(0)
    })
  }
})

/**
 * Review screenshots, for the eyes the checks above do not have. Written only
 * when asked for, into the directory named — never into the tree.
 */
test.describe("screenshots", () => {
  const dir = process.env.JD_SECURITY_SHOTS
  test.skip(!dir, "set JD_SECURITY_SHOTS to a directory to capture them")

  for (const width of [390, 1280, 1720]) {
    test.describe(`${width} wide`, () => {
      test.use({ viewport: { width, height: 1000 } })
      for (const path of PAGES) {
        test(`${path} at ${width}`, async ({ page }) => {
          await mockSecurity(page)
          await page.goto(path)
          await loaded(page)
          await stillFrame(page)
          const name = path.replace(/^\/(security|network)\/?/, "") || "overview"
          await page.screenshot({ path: `${dir}/${name}-${width}.png`, fullPage: true })
          // The shell owns scrolling, so a full-page shot captures only the
          // first screen. Walk the remaining content without changing layout.
          for (let part = 1; part <= 8; part++) {
            const moved = await page.locator("[data-slot=page]").evaluate((element) => {
              let parent = element.parentElement
              while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY)) {
                parent = parent.parentElement
              }
              if (!parent || parent.scrollTop + parent.clientHeight >= parent.scrollHeight - 1)
                return false
              parent.scrollTop += parent.clientHeight - 80
              return true
            })
            if (!moved) break
            await page.screenshot({ path: `${dir}/${name}-${width}-scroll-${part}.png` })
          }
        })
      }
      test(`rule and jail dialogs at ${width}`, async ({ page }) => {
        await mockSecurity(page)
        await page.goto("/network/firewall")
        await page.getByRole("button", { name: "Add rule", exact: true }).click()
        await expect(page.getByRole("dialog")).toBeVisible()
        await expect(page.getByRole("button", { name: "Add rule", exact: true })).toBeInViewport()
        await page.screenshot({ path: `${dir}/rule-dialog-${width}.png` })
        await page.getByRole("button", { name: "Use Tailnet", exact: true }).click()
        const source = page.getByRole("textbox", { name: "Address or CIDR", exact: true })
        await source.scrollIntoViewIfNeeded()
        await expect(source).toHaveValue("100.64.0.0/10")
        await page.screenshot({ path: `${dir}/rule-source-${width}.png` })
        await page.getByRole("button", { name: "Cancel", exact: true }).click()
        await page.goto("/security/intrusion?tab=fail2ban")
        await page.getByRole("button", { name: "Actions for sshd" }).click()
        await page.getByRole("menuitem", { name: "Tune" }).click()
        await expect(page.getByRole("textbox", { name: "Failures", exact: true })).toHaveValue("5")
        await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeInViewport()
        await page.screenshot({ path: `${dir}/jail-dialog-${width}.png` })
      })
    })
  }
})

test("jail policy inputs keep edits and send all three values together", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockSecurity(page, mutations)
  await page.goto("/security/intrusion?tab=fail2ban")
  await page.getByRole("button", { name: "Actions for sshd" }).click()
  await page.getByRole("menuitem", { name: "Tune" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("textbox", { name: "Failures", exact: true })).toHaveValue("5")
  await dialog.getByRole("textbox", { name: "Failures", exact: true }).fill("3")
  await dialog.getByRole("textbox", { name: "Window", exact: true }).fill("900")
  await dialog.getByRole("textbox", { name: "Ban for", exact: true }).fill("1800")
  await expect(dialog.getByRole("textbox", { name: "Failures", exact: true })).toHaveValue("3")
  await expect(dialog.getByRole("textbox", { name: "Window", exact: true })).toHaveValue("900")
  await dialog.getByRole("button", { name: "Apply", exact: true }).click()
  await expect
    .poll(() => mutations.find((entry) => entry.path === "/fail2ban/sshd/config")?.body)
    .toEqual({ params: { maxretry: 3, findtime: 900, bantime: 1800 } })
})

test("reverting an SSH setting removes the pending change", async ({ page }) => {
  await mockSecurity(page)
  await page.goto("/security/ssh?tab=settings")
  const password = page.getByRole("switch", { name: "Password authentication" })
  const bar = page.getByRole("region", { name: "Save changes" })
  await password.click()
  await expect(bar).toContainText("1 unsaved change")
  await password.click()
  await expect(bar).toHaveCount(0)
})

test("a source-only firewall deny stays editable and preserves its source", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockSecurity(page, mutations)
  await page.goto("/network/firewall")
  await page
    .getByRole("row")
    .filter({ hasText: "repeat offender" })
    .getByRole("button", { name: "Edit rule", exact: true })
    .click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("textbox", { name: "Address or CIDR", exact: true })).toHaveValue(
    "203.0.113.9",
  )
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click()
  await expect
    .poll(() => mutations.find((entry) => entry.path === "/firewall/rules/3")?.body)
    .toMatchObject({ action: "deny", direction: "in", from: "203.0.113.9", port: "" })
})

test("the rule builder shows the service warning and requires a deliberate source choice", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockSecurity(page, mutations)
  await page.goto("/network/firewall")
  await page.getByRole("button", { name: "Add rule", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("combobox", { name: "Service", exact: true }).click()
  await page.getByRole("option", { name: /Redis/ }).click()
  await expect(dialog.getByText("Redis open to the internet", { exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Use Tailnet", exact: true }).click()
  await expect(dialog.getByRole("textbox", { name: "Address or CIDR", exact: true })).toHaveValue(
    "100.64.0.0/10",
  )
  await expect(dialog.getByText("Redis open to the internet", { exact: true })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Add rule", exact: true }).click()
  await expect
    .poll(() => mutations.find((entry) => entry.path === "/firewall/rules")?.body)
    .toMatchObject({ action: "allow", port: "6379", from: "100.64.0.0/10" })
})

test("limited readers see no SSH, diagnostic, firewall or failed-login mutations", async ({
  page,
}) => {
  await mockSecurity(page, [], {
    overrides: {
      "/auth/session": {
        ...admin,
        capabilities: ["read"],
        user: { ...admin.user, role: "viewer" },
      },
    },
  })
  await page.goto("/network/firewall")
  await expect(page.getByRole("button", { name: "Add rule", exact: true })).toHaveCount(0)
  await expect(page.getByRole("switch", { name: "Firewall enabled" })).toHaveCount(0)
  await page.goto("/security/logins")
  await expect(page.getByRole("tab", { name: "History" })).toBeVisible()
  await expect(page.getByRole("tab", { name: /Failed attempts/ })).toHaveCount(0)
  await page.goto("/security/ssh")
  await expect(page.getByText("SSH needs the admin capability", { exact: true })).toBeVisible()
  await page.goto("/network/tools")
  await expect(
    page.getByText("Server diagnostics need an administrator", { exact: true }),
  ).toBeVisible()
  await expect(page.getByText("calculated in this browser", { exact: true })).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Target", exact: true })).toHaveCount(0)
})

for (const [path, endpoint, reply, message] of [
  ["firewall", "/firewall/", { available: false }, "No firewall on this host"],
  [
    "ssh",
    "/ssh/config",
    { available: false, settings: [], ports: [], keyedAccounts: [] },
    "No SSH server on this host",
  ],
  ["intrusion?tab=fail2ban", "/fail2ban/", { available: false }, "fail2ban is not installed"],
] as const) {
  test(`${path} keeps its unavailable state distinct from a healthy reading`, async ({ page }) => {
    await mockSecurity(page, [], { overrides: { [endpoint]: reply } })
    await page.goto(`/security/${path}`)
    await expect(page.getByText(message, { exact: true })).toBeVisible()
    await expect(page.locator("[data-slot=stat-grid]")).toHaveCount(0)
  })
}

for (const width of [390, 1280, 1720]) {
  for (const path of PAGES) {
    test(`${path} keeps its content in the viewport at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 })
      await mockSecurity(page)
      await page.goto(path)
      await loaded(page)
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow, path).toBeLessThanOrEqual(0)
      // Tables may scroll on a phone; at desktop every action column must fit.
      if (width >= 1280) {
        const clipped = await page
          .locator('[data-slot="table-container"]')
          .evaluateAll((elements) =>
            elements
              .filter((element) => element.scrollWidth > element.clientWidth + 1)
              .map((element) => element.textContent?.slice(0, 100)),
          )
        expect(clipped, `${path} clips a table at ${width}`).toEqual([])
      }
    })
  }
}

test("diagnostics retain drafts and finish requests while another tool is selected", async ({
  page,
}) => {
  await mockSecurity(page)
  const requests: string[] = []
  let finishDNS: (() => void) | undefined
  const dnsFinished = new Promise<void>((resolve) => {
    finishDNS = resolve
  })
  await page.route("**/api/v1/network/probe", async (route) => {
    const body = route.request().postDataJSON()
    requests.push(body.tool)
    if (body.tool === "dns") await dnsFinished
    await json(route, {
      ok: true,
      tool: body.tool,
      target: body.target,
      duration: "12ms",
      output: `${body.tool} result for ${body.target}`,
    })
  })
  await page.goto("/network/tools")
  await page.getByRole("textbox", { name: "Target", exact: true }).fill("example.com")
  expect(requests).toEqual([])
  await page.getByRole("button", { name: "Run", exact: true }).click()
  await expect.poll(() => requests).toEqual(["dns"])
  await page.getByRole("button", { name: "Ping", exact: true }).click()
  // Both panes keep a Target field. Wait for the switch before editing the new draft.
  await expect(page.getByRole("heading", { name: "Ping", exact: true })).toBeVisible()
  await page.getByRole("textbox", { name: "Target", exact: true }).fill("other.example.com")
  await page.getByRole("button", { name: "Run", exact: true }).click()
  await expect(page.getByText("ping result for other.example.com", { exact: true })).toBeVisible()
  finishDNS!()
  await page.getByRole("button", { name: "DNS", exact: true }).click()
  await expect(page.getByRole("textbox", { name: "Target", exact: true })).toHaveValue(
    "example.com",
  )
  await expect(page.getByText("dns result for example.com", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Ping", exact: true }).click()
  await expect(page.getByRole("textbox", { name: "Target", exact: true })).toHaveValue(
    "other.example.com",
  )
})

test("a new diagnostic deep link overrides only that tool's saved input and never runs itself", async ({
  page,
}) => {
  const mutations: Mutation[] = []
  await mockSecurity(page, mutations)
  await page.goto("/network/tools?tool=dns&target=first.example.com")
  await expect(page.getByRole("textbox", { name: "Target", exact: true })).toHaveValue(
    "first.example.com",
  )
  await page.evaluate(() =>
    window.history.pushState(
      null,
      "",
      "/network/tools?tool=dns&target=second.example.com&record=MX",
    ),
  )
  await expect(page.getByRole("textbox", { name: "Target", exact: true })).toHaveValue(
    "second.example.com",
  )
  await expect(page.getByRole("combobox", { name: "Record type", exact: true })).toContainText("MX")
  await page.getByRole("textbox", { name: "Target", exact: true }).fill("saved.example.com")
  await page.evaluate(() =>
    window.history.pushState(null, "", "/network/tools?tool=ping&target=third.example.com"),
  )
  await expect(page.getByRole("textbox", { name: "Target", exact: true })).toHaveValue(
    "third.example.com",
  )
  await page.getByRole("button", { name: "DNS", exact: true }).click()
  await expect(page.getByRole("textbox", { name: "Target", exact: true })).toHaveValue(
    "saved.example.com",
  )
  await expect(page.getByRole("combobox", { name: "Record type", exact: true })).toContainText("MX")
  expect(mutations).toEqual([])
})

test("the overview reads the access boundary and names the part that broke", async ({ page }) => {
  await mockSecurity(page)
  await page.goto("/security")
  const boundary = page.locator("[data-slot=panel]").filter({ hasText: "Access boundary" })
  await expect(boundary).toContainText("4 of 5 held")
  await expect(boundary).toContainText("Caddy is the only routable listener")
  await expect(boundary.getByRole("listitem").filter({ hasText: "Previews stay" })).toContainText(
    "broken",
  )
  await expect(boundary).toContainText("21001 is funnelled")
})

/** A layer's row in the overview's Protection table, as drawn at this width. */
function layerRow(page: Page, id: "firewall" | "intrusion" | "ssh" | "access" | "signed-in") {
  return page.locator(`[data-section=overview-protection] [data-layer="${id}"]:visible`)
}

// The SSH row is a reading like the rows beside it: the riskiest fact about
// how a login gets in, in its tone, with where sshd listens. The row keeps
// one height whichever reading it holds.
test("the overview's SSH row says how a login gets in, and the firewall's has no bare dash", async ({
  page,
}) => {
  const height = async () => {
    await risen(page)
    const box = await layerRow(page, "ssh").boundingBox()
    return Math.round(box!.height)
  }

  await mockSecurity(page)
  await page.goto("/security")
  await expect(page.getByRole("main").locator("[data-slot=stat-grid]")).toHaveCount(0)
  await expect(layerRow(page, "ssh")).toContainText("passwords allowed")
  await expect(layerRow(page, "ssh")).toContainText(":22")
  await expect(
    layerRow(page, "ssh").getByRole("link", { name: "SSH", exact: true }),
  ).toHaveAttribute("href", "/security/ssh")
  await expect(layerRow(page, "ssh").getByText("passwords allowed", { exact: true })).toHaveClass(
    /text-warning/,
  )
  const passwords = await height()

  // Keys only is the expected answer and is plain; an unknown inbound policy
  // is left unsaid rather than drawn as a dash.
  const keysOnly = {
    ...sshd,
    ports: ["22", "2222"],
    socket: undefined,
    settings: sshd.settings.map((setting) =>
      setting.key === "passwordauthentication" ? { ...setting, value: "no" } : setting,
    ),
  }
  await mockSecurity(page, [], {
    overrides: {
      "/ssh/config": keysOnly,
      "/firewall/": { ...firewall, policy: { outgoing: "allow" } },
    },
  })
  await page.goto("/security")
  await expect(layerRow(page, "ssh")).toContainText("keys only")
  await expect(layerRow(page, "ssh")).toContainText(":22")
  await expect(layerRow(page, "ssh")).toContainText(":2222")
  await expect(
    layerRow(page, "ssh").locator("span.text-warning, span.text-destructive"),
  ).toHaveCount(0)
  await expect(layerRow(page, "firewall")).toContainText("3 rules")
  await expect(layerRow(page, "firewall")).not.toContainText("inbound")
  await expect(layerRow(page, "firewall")).not.toContainText("—")
  expect(await height()).toEqual(passwords)

  // Root by password is the red one, and a finding with the directive's control.
  await mockSecurity(page, [], {
    overrides: {
      "/ssh/config": {
        ...sshd,
        settings: sshd.settings.map((setting) =>
          setting.key === "permitrootlogin" ? { ...setting, value: "yes" } : setting,
        ),
      },
    },
  })
  await page.goto("/security")
  await expect(layerRow(page, "ssh")).toContainText("root can sign in")
  await expect(layerRow(page, "ssh").getByText("root can sign in", { exact: true })).toHaveClass(
    /text-destructive/,
  )
  // Late findings open behind a summary so the protection table stays in place.
  const finding = page.locator("[data-finding='ssh.root-password']")
  await expect(finding).toBeAttached()
  const summary = page.getByRole("button", { name: /^\d+ findings?\b/, expanded: false })
  if (await summary.isVisible()) await summary.click()
  await expect(finding.getByRole("link")).toHaveAttribute(
    "href",
    "/security/ssh?tab=settings&setting=permitrootlogin",
  )
  expect(await height()).toEqual(passwords)
})

test("a reader who may not open sshd's settings is told so on the SSH row", async ({ page }) => {
  let asked = false
  await mockSecurity(page, [], { session: readonly })
  page.on("request", (request) => {
    if (request.url().endsWith("/api/v1/ssh/config")) asked = true
  })
  await page.goto("/security")
  await expect(layerRow(page, "ssh")).toContainText("administrators only")
  expect(asked).toBe(false)
})

for (const available of [false, true]) {
  test(`the overview names ${available ? "stopped" : "absent"} fail2ban without judging other blockers`, async ({
    page,
  }) => {
    await mockSecurity(page, [], {
      overrides: { "/fail2ban/": { available, running: false, jails: [] } },
    })
    await page.goto("/security")
    const reading = layerRow(page, "intrusion")
    await expect(reading).toContainText(available ? "fail2ban not running" : "none installed")
    await expect(reading).not.toContainText("nothing is blocking")
  })
}

test("an unreadable fail2ban status is unknown rather than absent protection", async ({ page }) => {
  await mockSecurity(page)
  await page.route("**/api/v1/fail2ban/", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "unavailable", message: "Status read failed" } }),
    }),
  )
  await page.goto("/security")
  const reading = layerRow(page, "intrusion")
  await expect(reading).toContainText("unreadable")
  await expect(reading.getByRole("button", { name: "Retry Intrusion prevention" })).toBeVisible()
  await expect(reading).not.toContainText("nothing is blocking")
  await expect(reading).not.toContainText("not installed")
  await expect(page.locator("[data-finding^='intrusion.']")).toHaveCount(0)
})

test("firewall and SSH changes use ordinary confirmation", async ({ page }) => {
  const mutations: Mutation[] = []
  await mockSecurity(page, mutations)
  await page.goto("/network/firewall")
  await page.getByRole("button", { name: "Firewall actions" }).click()
  await page.getByRole("menuitem", { name: "Disable" }).click()
  await expect(page.getByRole("dialog").getByPlaceholder("Type the phrase above")).toHaveCount(0)
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Disable", exact: true }),
  ).toBeEnabled()
  expect(mutations).toEqual([])
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click()
  await page.goto("/security/ssh?tab=settings")
  await page.getByRole("switch", { name: "Password authentication" }).click()
  await page
    .getByRole("region", { name: "Save changes" })
    .getByRole("button", { name: "Save" })
    .click()
  await expect(page.getByRole("dialog").getByPlaceholder("Type the phrase above")).toHaveCount(0)
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Test and apply", exact: true }),
  ).toBeEnabled()
  expect(mutations).toEqual([])
})

test("workspace: security filters are shareable and Back restores the previous question", async ({
  page,
}) => {
  await mockSecurity(page)
  await page.goto("/network/connections")
  const query = page.getByRole("textbox", { name: "Filter connections" })
  await query.fill("203.0.113.50")
  await expect(page).toHaveURL(/q=203\.0\.113\.50/)
  await query.fill("100.110.34.9")
  await expect(page).toHaveURL(/q=100\.110\.34\.9/)
  await page.goBack()
  await expect(query).toHaveValue("203.0.113.50")
  await expect(page.locator("[data-workspace-item]")).toHaveCount(1)
  await page.reload()
  await expect(query).toHaveValue("203.0.113.50")
  await query.press("Escape")
  await expect(query).toHaveValue("")
  await expect(page.locator("[data-workspace-item]").first()).toBeFocused()
})

test("empty merged blocks describe only listed evidence when an engine is unread", async ({
  page,
}) => {
  await mockSecurity(page)
  await page.route("**/api/v1/security/blocks", (route) =>
    json(route, {
      entries: [],
      distinct: 0,
      duplicated: 0,
      covered: 0,
      communityOnly: 4,
      truncated: false,
      engines: [
        { engine: "fail2ban", read: true, count: 0 },
        { engine: "crowdsec", read: false, count: 0, note: "not read" },
      ],
    }),
  )
  await page.goto("/security/intrusion?tab=blocked")
  await expect(page.getByText("No blocked addresses are listed in this reading.")).toBeVisible()
  await expect(
    page.getByText("CrowdSec could not be read, so its blocks are missing here."),
  ).toBeVisible()
  await expect(page.getByText(/4 community decisions/)).toBeVisible()
  await expect(page.getByText("No engine is refusing an address right now.")).toHaveCount(0)
})

test.describe("jail tuning on a narrow phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 640 } })

  test("each allowlisted address keeps its own remove target", async ({ page }) => {
    const mutations: Mutation[] = []
    const address = "2001:0db8:0011:2233:4455:6677:8899:aabb/128"
    const ignore = "/fail2ban/sshd/ignore"
    await mockSecurity(page, mutations, {
      overrides: {
        "/fail2ban/sshd/config": {
          name: "sshd",
          banTime: 600,
          findTime: 600,
          maxRetry: 5,
          get ignoreIp() {
            return ["127.0.0.0/8", address].filter(
              (ip) =>
                !mutations.some((m) => m.path === ignore && (m.body as { ip: string }).ip === ip),
            )
          },
          actions: ["iptables-multiport"],
        },
      },
    })
    await page.goto("/security/intrusion/jails/sshd")
    await loaded(page)
    await page.getByRole("button", { name: "More actions for sshd" }).tap()
    await page.getByRole("menuitem", { name: "Tune" }).tap()
    const dialog = page.getByRole("dialog", { name: "Tune sshd" })
    const remove = dialog.getByRole("button", { name: `Stop allowlisting ${address}` })
    await remove.scrollIntoViewIfNeeded()
    await expectPressBox(remove)
    const body = dialog.locator(".overflow-y-auto").first()
    expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await remove.tap()
    await expect
      .poll(() => mutations.filter((m) => m.path === ignore).map((m) => m.body))
      .toEqual([{ ip: address, add: false }])
    await expect(remove).toHaveCount(0)
    const loopback = dialog.getByRole("button", { name: "Stop allowlisting 127.0.0.0/8" })
    await loopback.press("Enter")
    await expect(loopback).toHaveCount(0)
    await expect(dialog.getByLabel("Address or range to never ban")).toBeFocused()
  })
})

test.describe("SSH log tools on touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test("the embedded filter fits and Export stays with Live", async ({ page }) => {
    const logs = await mockSecurity(page)
    await page.goto("/security/ssh?tab=log")
    await expectLogTools(page, true)
    expect(logs.sockets.at(-1)?.get("source")).toBe("file:/var/log/auth.log")
    expect(logs.searches.at(-1)?.get("source")).toBe("file:/var/log/auth.log")
  })
})
