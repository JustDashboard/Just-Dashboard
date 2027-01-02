import type { Page, Route } from "@playwright/test"
import { host, snapshot } from "./host-fixture"
import { admin, exposure, iso } from "./network-fixture"

/**
 * What the Logins page and the Security overview read, mocked from the shapes
 * `backend/internal/netsec` writes: one shell held over the tailnet, a login
 * record with a second account and a boot in it, a failed-login record folded
 * to three addresses (one of which the firewall already turns away), sshd's
 * settings, fail2ban's jails, the peers connected now and the access boundary.
 * Addresses are documentation ranges and made-up tailnet ones.
 */

export type Mutation = { method: string; path: string; body: unknown }

export { admin, iso }

/** An account that may read the section and change nothing in it. */
export const viewer = {
  ...admin,
  capabilities: ["read"],
  user: { ...admin.user, username: "viewer", role: "readonly" },
}

/** An administrator whose session was narrowed: it may not end a session. */
export const narrowed = {
  ...admin,
  capabilities: admin.capabilities.filter((capability) => capability !== "destructive"),
}

export const sessions = [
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

/** A busier server: two addresses, the console, and a session with no idle time or process. */
export const manySessions = [
  ...sessions,
  {
    user: "deploy",
    tty: "pts/1",
    from: "198.51.100.77",
    loginTime: iso(6),
    idle: "00:04",
    pid: 5151,
    isSsh: true,
  },
  { user: "root", tty: "tty1", from: "", loginTime: iso(60 * 30), isSsh: false },
]

export const logins = [
  {
    kind: "login",
    user: "ubuntu",
    tty: "pts/0",
    from: "100.110.34.9",
    loginTime: iso(40),
    active: true,
  },
  {
    kind: "login",
    user: "deploy",
    tty: "pts/1",
    from: "198.51.100.77",
    loginTime: iso(60 * 5),
    endTime: iso(60 * 4),
    duration: "1 hour",
    active: false,
  },
  {
    kind: "boot",
    user: "reboot",
    tty: "",
    from: "6.14.0-37-generic",
    loginTime: iso(60 * 24),
    duration: "1 day",
    active: false,
  },
]

export const failedLogins = [
  {
    kind: "login",
    user: "root",
    tty: "ssh:notty",
    from: "203.0.113.9",
    loginTime: iso(12),
    active: false,
  },
  {
    kind: "login",
    user: "admin",
    tty: "ssh:notty",
    from: "203.0.113.9",
    loginTime: iso(13),
    active: false,
  },
]

export const attackers = {
  attempts: 2330,
  addresses: 3,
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
    {
      address: "2001:db8:52:7::19",
      attempts: 18,
      users: [],
      first: iso(60 * 30),
      last: iso(60 * 26),
    },
  ],
}

/** ufw refusing by default, open on 22 and 443, and turning the first attacker away by name. */
export const firewall = {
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
  ],
}

export const jails = {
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

export const offenders = {
  total: 60,
  bans: 41,
  unbans: 19,
  offenders: [],
  byJail: { sshd: 41 },
  perDay: [
    { day: "2026-11-10", count: 12 },
    { day: "2026-11-11", count: 20 },
    { day: "2026-11-12", count: 9 },
  ],
  since: iso(60 * 24 * 6),
}

export const connections = {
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

export const sshd = {
  available: true,
  source: "/usr/sbin/sshd -T",
  ports: ["22"],
  keyedAccounts: [{ user: "ubuntu", keys: 2 }],
  hasMatchBlocks: false,
  settings: [
    {
      key: "permitrootlogin",
      label: "Root login",
      value: "prohibit-password",
      detail: "Whether root may log in over SSH at all.",
      options: ["no", "prohibit-password", "forced-commands-only", "yes"],
      kind: "choice",
    },
    {
      key: "passwordauthentication",
      label: "Password authentication",
      value: "yes",
      detail: "Whether a password alone is enough to get a shell.",
      options: ["no", "yes"],
      kind: "choice",
    },
  ],
}

export const boundary = {
  checkedAt: iso(0),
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
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

/** An error as the API writes one. */
export const failure = (status: number, code: string, message: string) => ({
  __status: status,
  error: { code, message },
})

/** A reply that never arrives, for the page as it stands while it waits. */
export const PENDING = { __pending: true }

/**
 * The reads of both pages, answered from the fixtures above; every write is
 * recorded and answered as done. `overrides` swaps one path's answer: a body,
 * a `failure(...)`, or `PENDING` to leave the request hanging.
 */
export async function mockLogins(
  page: Page,
  mutations: Mutation[] = [],
  options: { session?: typeof admin; overrides?: Record<string, unknown> } = {},
) {
  const answers: Record<string, unknown> = {
    "/auth/session": options.session ?? admin,
    "/system/host": host,
    "/system/metrics": snapshot,
    ...securityReads,
    "/updates/self": { current: "0.8.7", latest: "0.8.7" },
    ...options.overrides,
  }
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
    if (request.method() !== "GET") {
      mutations.push({ method: request.method(), path, body: request.postDataJSON() })
      return json(route, { output: "ok" })
    }
    const answer = answers[path]
    if (answer === undefined) return json(route, [])
    if (answer === PENDING) return
    const status = (answer as { __status?: number }).__status
    if (status) return json(route, { error: (answer as { error: unknown }).error }, status)
    return json(route, answer)
  })
}

/**
 * The sessions as the backend now writes them: how each got in, its
 * foreground command and idle seconds, the reader's own marked, and one of the
 * dashboard's own terminals among them.
 */
export const loginSessions = [
  {
    user: "ubuntu",
    tty: "pts/0",
    from: "100.110.34.9",
    loginTime: iso(40),
    idleSeconds: 0,
    pid: 4242,
    id: "12",
    isSsh: true,
    how: "ssh",
    running: "vim deploy.yml",
    you: true,
  },
  {
    user: "deploy",
    tty: "pts/1",
    from: "198.51.100.77",
    loginTime: iso(6),
    idleSeconds: 240,
    pid: 5151,
    id: "14",
    isSsh: true,
    how: "ssh",
    running: "htop",
  },
  {
    user: "root",
    tty: "tty1",
    from: "",
    loginTime: iso(60 * 30),
    idleSeconds: 60 * 60 * 3,
    pid: 812,
    id: "3",
    isSsh: false,
    how: "console",
    running: "-bash",
  },
  {
    user: "ubuntu",
    tty: "pts/3",
    from: "",
    loginTime: iso(12),
    idleSeconds: 30,
    pid: 6020,
    isSsh: false,
    how: "dashboard",
    terminal: "t-7",
    running: "bun run dev",
  },
]

const KEY = "ED25519 SHA256:q3VbX0mJ2p8kYw4nT1cRz7uLh9sE5aDf6gBi"

/** A record login, for the record fixtures below. */
const loginAt = (
  user: string,
  from: string,
  minutesAgo: number,
  over: Record<string, unknown> = {},
) => ({
  kind: "login",
  user,
  tty: "pts/0",
  from,
  loginTime: iso(minutesAgo),
  active: false,
  ...over,
})

/** The record a quiet server keeps: its own people with their keys, a restart between them. */
export const loginRecords = [
  loginAt("ubuntu", "100.110.34.9", 12, { tty: "pts/3", active: true }),
  loginAt("ubuntu", "100.110.34.9", 40, { active: true, method: "publickey", key: KEY }),
  loginAt("deploy", "198.51.100.77", 6, {
    tty: "pts/1",
    active: true,
    method: "publickey",
    key: KEY,
  }),
  loginAt("deploy", "198.51.100.77", 60 * 5, {
    tty: "pts/1",
    endTime: iso(60 * 4),
    duration: "1h",
    method: "publickey",
    key: KEY,
  }),
  { ...loginAt("root", "", 60 * 30, { tty: "tty1" }), active: true },
  {
    kind: "boot",
    user: "reboot",
    tty: "system boot",
    from: "6.14.0-37-generic",
    loginTime: iso(60 * 31),
    active: true,
  },
  loginAt("ubuntu", "100.110.34.9", 60 * 33, { ended: "down" }),
  loginAt("ubuntu", "100.110.34.9", 60 * 50, {
    duration: "2h 13m",
    method: "publickey",
    key: KEY,
  }),
  loginAt("deploy", "198.51.100.77", 60 * 74, { duration: "4m", method: "publickey", key: KEY }),
]

// Sorted newest first, as `last` writes it.
loginRecords.sort((a, b) => (a.loginTime < b.loginTime ? 1 : -1))

export const loginHistory = { source: "wtmp", more: false, records: loginRecords }

/** A record that holds more than one page: Older asks for the next. */
export const longHistory = (count: number) => ({
  source: "wtmp",
  more: true,
  records: Array.from({ length: count }, (_, i) =>
    loginAt(
      i % 3 === 0 ? "deploy" : "ubuntu",
      i % 4 === 0 ? "198.51.100.77" : "100.110.34.9",
      30 + i * 47,
      {
        duration: `${(i % 9) + 1}m`,
        tty: `pts/${i % 5}`,
      },
    ),
  ),
})

/**
 * A record with something to say: a password guessed after failures from
 * the same address, root in with a password, and an account's first login.
 */
export const alarmingHistory = {
  source: "wtmp",
  more: false,
  methodsFrom: "journal",
  records: [
    loginAt("deploy", "198.51.100.4", 3, {
      tty: "pts/2",
      active: true,
      method: "password",
      failedBefore: 112,
    }),
    loginAt("root", "203.0.113.70", 60 * 2, { method: "password", duration: "12m" }),
    loginAt("backup", "100.110.34.12", 60 * 9, {
      first: true,
      duration: "1m",
      method: "publickey",
      key: KEY,
    }),
    ...loginRecords,
  ],
}

/** The sessions open while that record is: the guessed login among them. */
export const alarmingSessions = [
  ...loginSessions,
  {
    user: "deploy",
    tty: "pts/2",
    from: "198.51.100.4",
    loginTime: iso(3),
    idleSeconds: 5,
    pid: 7301,
    id: "19",
    isSsh: true,
    how: "ssh",
    running: "curl",
  },
]

/** The failed attempts with the backend's newer fields: how many names, folded by account. */
export const attackSummary = {
  ...attackers,
  source: "journal",
  attackers: [
    { ...attackers.attackers[0], accounts: 41 },
    { ...attackers.attackers[1], accounts: 1 },
    { ...attackers.attackers[2], accounts: 0 },
  ],
  accounts: [
    { user: "root", attempts: 1840, addresses: 2, invalid: false, last: iso(12) },
    { user: "admin", attempts: 311, addresses: 1, invalid: true, last: iso(13) },
    { user: "deploy", attempts: 112, addresses: 1, exists: true, last: iso(70) },
    { user: "oracle", attempts: 12, addresses: 1, invalid: true, last: iso(60 * 20) },
    {
      user: "www-data",
      attempts: 9,
      addresses: 1,
      exists: true,
      noLogin: true,
      last: iso(60 * 22),
    },
  ],
  breaches: [],
}

/** fail2ban holding the second attacker; the firewall's own deny holds the first. */
export const blocks = {
  entries: [
    {
      value: "198.51.100.4",
      range: false,
      sources: [{ engine: "fail2ban", ref: "sshd" }],
      engines: ["fail2ban"],
    },
    {
      value: "203.0.113.9",
      range: false,
      sources: [{ engine: "firewall", ref: "3" }],
      engines: ["firewall"],
    },
  ],
  distinct: 2,
  duplicated: 0,
  covered: 0,
  communityOnly: 0,
  truncated: false,
  engines: [
    { engine: "fail2ban", read: true, count: 1 },
    { engine: "crowdsec", read: false, count: 0, note: "not installed" },
    { engine: "firewall", read: true, count: 1 },
  ],
}

/** Nothing in either engine: every attacker is offered Block. */
export const noBlocks = { ...blocks, entries: [], distinct: 0 }

/** What Server security's pages read, by path: for a fixture that walks them among others. */
export const securityReads = {
  "/exposure": exposure,
  "/firewall/": firewall,
  "/fail2ban/": jails,
  "/fail2ban/offenders": offenders,
  "/connections": connections,
  "/ssh-sessions": sessions,
  "/logins": logins,
  "/logins/failed": failedLogins,
  "/logins/attackers": attackers,
  "/logins/history": loginHistory,
  "/security/blocks": blocks,
  "/ssh/config": sshd,
  "/security/boundary": boundary,
}
