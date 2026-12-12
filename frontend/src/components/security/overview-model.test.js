import { describe, expect, test } from "bun:test"
import {
  ATTEMPTS_WORTH_A_LOOK,
  held,
  overdue,
  overviewFindings,
  protectionLayers,
  settled,
  unreadLine,
  waitingLayers,
} from "./overview-model"

// Example data only: documentation ranges and made-up tailnet addresses.

const done = (data) => ({ data, failed: false })
const out = { data: undefined, failed: false }
const failed = { data: undefined, failed: true }
const closed = { data: undefined, failed: false, closed: true }

const sshd = (settings = {}, over = {}) => ({
  available: true,
  source: "sshd -T",
  settings: Object.entries({
    passwordauthentication: "no",
    permitrootlogin: "prohibit-password",
    ...settings,
  }).map(([key, value]) => ({ key, label: key, value, detail: "", kind: "choice" })),
  ports: ["22"],
  keyedAccounts: [{ user: "deploy", keys: 2 }],
  hasMatchBlocks: false,
  ...over,
})

const firewall = (over = {}) => ({
  backend: "ufw",
  available: true,
  enabled: true,
  policy: { incoming: "deny", outgoing: "allow" },
  capabilities: {},
  rules: [
    { number: 1, action: "ALLOW", direction: "IN", from: "Anywhere", port: "22", to: "22/tcp" },
    { number: 2, action: "ALLOW", direction: "IN", from: "Anywhere", port: "443", to: "443/tcp" },
  ],
  ...over,
})

const fail2ban = (over = {}) => ({
  available: true,
  running: true,
  jails: [
    {
      name: "sshd",
      currentlyFailed: 1,
      totalFailed: 20,
      currentlyBanned: 2,
      totalBanned: 9,
      bannedIps: [],
      fileList: [],
    },
  ],
  ...over,
})

const boundary = (states = {}) => ({
  checkedAt: "2026-12-11T00:00:00Z",
  allowlist: ["100.64.0.0/10"],
  caddyPort: 8443,
  sshPorts: ["22"],
  previewMin: 21000,
  previewMax: 21999,
  checks: ["ingress", "allowlist", "tailnet", "ssh", "previews"].map((id) => ({
    id,
    state: states[id] ?? "held",
    title: id,
    detail: `${id} detail.`,
  })),
})

/** A healthy server: tailnet-only, ufw denying inbound, keys only, fail2ban running. */
const healthy = (over = {}) => ({
  exposure: done({
    grade: "tailscale",
    summary: "",
    allowlist: ["127.0.0.1/32", "::1/128", "100.64.0.0/10"],
    interfaces: ["tailscale0"],
    tailscaleIp: "100.110.34.31",
    client: "100.110.34.9",
  }),
  firewall: done(firewall()),
  fail2ban: done(fail2ban()),
  crowdsec: done({ installed: false, active: false, decisions: [], alerts: [], bouncers: [] }),
  suricata: closed,
  sshd: done(sshd()),
  sessions: done([]),
  connections: done({ peers: [], total: 3, listening: 4, loopback: 1 }),
  boundary: done(boundary()),
  attempts: done({ attempts: 12, addresses: 2, windowHours: 24, capped: false, attackers: [] }),
  ...over,
})

const ids = (reads) => overviewFindings(reads).map((finding) => finding.id)
const layerOf = (reads, id) => protectionLayers(reads).find((l) => l.id === id).state

describe("findings", () => {
  test("a healthy server has nothing to say", () => {
    expect(overviewFindings(healthy())).toEqual([])
  })

  test("an unprotected server leads with what to do, worst first, each with its control", () => {
    const findings = overviewFindings(
      healthy({
        exposure: done({
          grade: "open",
          summary: "",
          allowlist: ["0.0.0.0/0"],
          interfaces: [],
          client: "203.0.113.77",
        }),
        firewall: done(firewall({ enabled: false })),
        fail2ban: done({ available: false, running: false, jails: [] }),
        sshd: done(sshd({ passwordauthentication: "yes" })),
      }),
    )
    expect(findings.map((f) => [f.id, f.level, f.action.label, f.action.href])).toEqual([
      ["exposure.open", "critical", "Restrict", "/dashboard/configuration#allowlist"],
      ["firewall.off", "critical", "Enable", "/network/firewall"],
      [
        "ssh.passwords-unguarded",
        "warning",
        "Change",
        "/security/ssh?tab=settings&setting=passwordauthentication",
      ],
    ])
    // Said once: "nothing bans" is the passwords finding, not a second line.
    expect(findings.map((f) => f.id)).not.toContain("intrusion.none")
  })

  test("root by password and empty passwords are the red ones", () => {
    const reads = healthy({
      sshd: done(
        sshd({
          passwordauthentication: "yes",
          permitrootlogin: "yes",
          permitemptypasswords: "yes",
        }),
      ),
    })
    const findings = overviewFindings(reads)
    expect(findings.slice(0, 2).map((f) => [f.id, f.level, f.action.href])).toEqual([
      ["ssh.root-password", "critical", "/security/ssh?tab=settings&setting=permitrootlogin"],
      [
        "ssh.empty-passwords",
        "critical",
        "/security/ssh?tab=settings&setting=permitemptypasswords",
      ],
    ])
    // Root by key alone is not a finding.
    expect(ids(healthy({ sshd: done(sshd({ permitrootlogin: "yes" })) }))).toEqual([])
  })

  test("keys only is never offered to a server where nobody holds a key", () => {
    const reads = healthy({
      sshd: done(sshd({ passwordauthentication: "yes" }, { keyedAccounts: [] })),
      fail2ban: done({ available: false, running: false, jails: [] }),
    })
    const finding = overviewFindings(reads).find((f) => f.id === "ssh.passwords-unguarded")
    expect(finding.action).toEqual({ label: "Install", href: "/security/intrusion" })
    // And passwords with something banning guesses is no finding at all.
    expect(
      ids(healthy({ sshd: done(sshd({ passwordauthentication: "yes" }, { keyedAccounts: [] })) })),
    ).toEqual([])
  })

  test("the firewall: absent, off, admitting by default, and a dangerous port open to anyone", () => {
    expect(
      ids(healthy({ firewall: done(firewall({ available: false, enabled: false })) })),
    ).toEqual(["firewall.absent"])
    expect(ids(healthy({ firewall: done(firewall({ enabled: false })) }))).toEqual(["firewall.off"])
    expect(ids(healthy({ firewall: done(firewall({ policy: { incoming: "allow" } })) }))).toEqual([
      "firewall.inbound-allow",
    ])
    // firewalld's reject and drop are refusals, and an unknown policy says nothing.
    expect(ids(healthy({ firewall: done(firewall({ policy: { incoming: "reject" } })) }))).toEqual(
      [],
    )
    expect(ids(healthy({ firewall: done(firewall({ policy: {} })) }))).toEqual([])
    const redis = firewall({
      rules: [
        {
          number: 1,
          action: "ALLOW",
          direction: "IN",
          from: "Anywhere",
          port: "6379",
          service: "Redis",
          danger: "Never open this to the world.",
        },
      ],
    })
    const [finding] = overviewFindings(healthy({ firewall: done(redis) }))
    expect(finding.id).toBe("firewall.open.6379")
    expect(finding.text).toBe("ufw admits anyone to Redis 6379. Never open this to the world.")
  })

  test("an engine that is stopped or protects nothing is said, with where to start it", () => {
    const findings = overviewFindings(
      healthy({
        fail2ban: done(fail2ban({ running: false })),
        crowdsec: done({
          installed: true,
          active: true,
          decisions: [],
          alerts: [],
          bouncers: [],
          enforcement: {
            state: "unenforced",
            summary: "",
            bouncers: [],
            checkedAt: "",
            freshness: "3m0s",
            enforcedBy: [],
          },
        }),
      }),
    )
    expect(findings.map((f) => [f.id, f.action.label, f.action.href])).toEqual([
      ["intrusion.stopped.fail2ban", "Start", "/security/intrusion?tab=fail2ban"],
      ["intrusion.failing.crowdsec", "Review", "/security/intrusion?tab=crowdsec"],
    ])
  })

  test("no engine at all is a quiet notice, and only once every engine has answered", () => {
    const none = healthy({ fail2ban: done({ available: false, running: false, jails: [] }) })
    expect(overviewFindings(none).map((f) => [f.id, f.level])).toEqual([
      ["intrusion.none", "notice"],
    ])
    expect(ids({ ...none, crowdsec: failed })).toEqual([])
  })

  test("the dashboard reachable from public addresses is a warning", () => {
    const reads = healthy({
      exposure: done({
        grade: "public",
        summary: "",
        allowlist: ["203.0.113.0/24"],
        interfaces: [],
      }),
    })
    expect(overviewFindings(reads).map((f) => [f.id, f.level])).toEqual([
      ["exposure.public", "warning"],
    ])
  })

  test("a broken boundary is a finding in the backend's own sentence", () => {
    const findings = overviewFindings(
      healthy({
        boundary: done(boundary({ previews: "broken", ssh: "unknown", ingress: "broken" })),
      }),
    )
    expect(findings.map((f) => [f.id, f.level, f.text, f.action.href])).toEqual([
      ["boundary.ingress", "critical", "ingress detail.", "/dashboard/configuration"],
      ["boundary.previews", "warning", "previews detail.", "/network/vpn"],
    ])
  })

  test("many failed sign-ins matter only while a password can get in", () => {
    const busy = done({
      attempts: ATTEMPTS_WORTH_A_LOOK * 30,
      addresses: 41,
      windowHours: 24,
      capped: true,
      attackers: [],
    })
    const passwords = healthy({
      attempts: busy,
      sshd: done(sshd({ passwordauthentication: "yes" })),
    })
    const finding = overviewFindings(passwords).find((f) => f.id === "logins.failed-day")
    expect(finding.title).toBe("3,000+ failed sign-ins in the last day")
    expect(finding.text).toBe("From 41 addresses, while sshd accepts passwords.")
    expect(finding.action.href).toBe("/security/logins?tab=failed")
    expect(ids(healthy({ attempts: busy }))).toEqual([])
  })

  test("root holding a shell from the internet is a finding; from the tailnet it is not", () => {
    const shell = (from) =>
      done([{ user: "root", tty: "pts/0", from, isSsh: true, loginTime: "2026-12-11T09:00:00Z" }])
    expect(ids(healthy({ sessions: shell("203.0.113.5") }))).toEqual(["sessions.root-public"])
    expect(ids(healthy({ sessions: shell("100.110.34.9") }))).toEqual([])
    expect(ids(healthy({ sessions: shell("::ffff:192.168.1.4") }))).toEqual([])
  })

  test("a failed read is said, so an empty list is never an all-clear", () => {
    const layers = "Not every layer could be read"
    expect(unreadLine(healthy())).toBeUndefined()
    expect(unreadLine(healthy({ suricata: closed, sshd: closed, attempts: closed }))).toBe(
      undefined,
    )
    expect(unreadLine(healthy({ connections: failed }))).toBe(layers)
    expect(unreadLine(healthy({ exposure: failed }))).toBe(layers)
    expect(unreadLine(healthy({ boundary: failed }))).toBe(layers)
    // An answer held through a later failure is still read.
    expect(
      unreadLine(healthy({ firewall: { ...done(firewall()), stale: new Error("x") } })),
    ).toBeUndefined()
  })

  test("failed sign-ins that could not be read are said only when they could make a finding", () => {
    // Keys only: the day's failures make no finding, and no row would say
    // which layer was unread, so the page stays calm. A host with no sign-in
    // record at all was amber for ever.
    expect(unreadLine(healthy({ attempts: failed }))).toBeUndefined()
    const passwords = done(sshd({ passwordauthentication: "yes" }))
    expect(unreadLine(healthy({ sshd: passwords, attempts: failed }))).toBe(
      "Failed sign-ins could not be read",
    )
    // Keyboard-interactive through PAM asks for the same password.
    const kbd = (usePam) =>
      done(sshd({ kbdinteractiveauthentication: "yes" }, { facts: { usePam } }))
    expect(unreadLine(healthy({ sshd: kbd("yes"), attempts: failed }))).toBe(
      "Failed sign-ins could not be read",
    )
    expect(unreadLine(healthy({ sshd: kbd("no"), attempts: failed }))).toBeUndefined()
    // A layer that failed too is the general line: its row says which.
    expect(unreadLine(healthy({ sshd: passwords, attempts: failed, connections: failed }))).toBe(
      "Not every layer could be read",
    )
  })

  test("a refused read is the reader's limit, not a layer that could not be read", () => {
    const refused = Object.assign(new Error("forbidden"), { status: 403, code: "forbidden" })
    expect(held(undefined, refused)).toEqual({
      data: undefined,
      failed: false,
      closed: true,
      stale: undefined,
    })
    expect(unreadLine(healthy({ connections: held(undefined, refused) }))).toBeUndefined()
    expect(layerOf(healthy({ connections: held(undefined, refused) }), "connections").kind).toBe(
      "closed",
    )
    // A 403 that is not about the role is a failure: an administrator whose
    // address the allowlist stopped admitting is not told "administrators only".
    for (const code of [
      "network_denied",
      "password_change_required",
      "account_disabled",
      undefined,
    ]) {
      const denied = Object.assign(new Error("denied"), { status: 403, code })
      expect(held(undefined, denied)).toMatchObject({ failed: true, closed: false })
      expect(layerOf(healthy({ connections: held(undefined, denied) }), "connections").kind).toBe(
        "failed",
      )
    }
    // Any other failure is one; an answer held through it is the last reading.
    const down = Object.assign(new Error("unavailable"), { status: 503 })
    expect(held(undefined, down)).toMatchObject({ failed: true, closed: false })
    expect(held([], down)).toMatchObject({ data: [], failed: false, stale: down })
    expect(held([], undefined, true)).toMatchObject({ data: undefined, closed: true })
  })

  test("past the wait a read still out is unreadable, and nothing else changes", () => {
    const reads = healthy({ attempts: out, fail2ban: out, sshd: closed })
    expect(settled(reads)).toBe(false)
    const late = overdue(reads)
    expect(settled(late)).toBe(true)
    expect(late.attempts).toEqual({ data: undefined, failed: true })
    expect(late.fail2ban.failed).toBe(true)
    // Closed and answered reads are left as they were.
    expect(late.sshd).toBe(reads.sshd)
    expect(late.firewall).toBe(reads.firewall)
    expect(layerOf(late, "intrusion").kind).toBe("failed")
    expect(unreadLine(late)).toBe("Not every layer could be read")
  })

  test("reads still out or failed say nothing", () => {
    const quiet = {
      exposure: out,
      firewall: failed,
      fail2ban: out,
      crowdsec: out,
      suricata: closed,
      sshd: failed,
      sessions: failed,
      connections: out,
      boundary: out,
      attempts: closed,
    }
    expect(overviewFindings(quiet)).toEqual([])
    expect(settled(quiet)).toBe(false)
    expect(
      settled({
        ...quiet,
        exposure: failed,
        fail2ban: failed,
        crowdsec: failed,
        connections: failed,
        boundary: failed,
      }),
    ).toBe(true)
  })
})

describe("protection layers", () => {
  const layer = (reads, id) => protectionLayers(reads).find((l) => l.id === id).state

  test("every layer, in the order a connection meets them", () => {
    expect(protectionLayers(healthy()).map((l) => [l.id, l.name, l.href])).toEqual([
      ["firewall", "Firewall", "/network/firewall"],
      ["intrusion", "Intrusion prevention", "/security/intrusion"],
      ["ssh", "SSH", "/security/ssh"],
      ["access", "Dashboard access", "/dashboard/configuration"],
      ["signed-in", "Signed in", "/security/logins"],
      ["connections", "Connections", "/network/connections"],
    ])
  })

  test("the firewall says its backend, its rules and what it opens to anyone", () => {
    expect(layer(healthy(), "firewall")).toMatchObject({
      kind: "read",
      tone: "running",
      word: "enforcing",
      through: [{ text: "ufw", mono: true }],
      now: [{ text: "2 rules" }, { text: "deny inbound" }],
      open: [
        { text: "22", port: true },
        { text: "443", port: true },
      ],
    })
    const off = layer(healthy({ firewall: done(firewall({ enabled: false })) }), "firewall")
    expect(off).toMatchObject({
      tone: "danger",
      word: "not enforcing",
      open: [{ text: "every port" }],
    })
    expect(
      layer(healthy({ firewall: done(firewall({ available: false })) }), "firewall"),
    ).toMatchObject({ tone: "warning", word: "none" })
  })

  test("a read out, failed or closed is its own state, never a missing layer", () => {
    expect(layer(healthy({ firewall: out }), "firewall")).toEqual({ kind: "reading" })
    expect(layer(healthy({ firewall: failed }), "firewall")).toEqual({ kind: "failed" })
    expect(layer(healthy({ sshd: closed }), "ssh")).toEqual({ kind: "closed" })
    expect(layer(healthy({ fail2ban: out }), "intrusion")).toEqual({ kind: "reading" })
    expect(
      layer(healthy({ fail2ban: failed, crowdsec: failed, suricata: closed }), "intrusion"),
    ).toEqual({ kind: "failed" })
  })

  test("intrusion names each engine and what it holds", () => {
    expect(layer(healthy(), "intrusion")).toMatchObject({
      tone: "running",
      word: "watching",
      through: [{ text: "fail2ban", product: "fail2ban" }],
      now: [{ text: "2 banned now · 1 jail" }],
    })
    const none = layer(
      healthy({ fail2ban: done({ available: false, running: false, jails: [] }) }),
      "intrusion",
    )
    expect(none).toMatchObject({ tone: "stopped", word: "none installed" })
    const stopped = layer(healthy({ fail2ban: done(fail2ban({ running: false })) }), "intrusion")
    expect(stopped).toMatchObject({ tone: "warning", word: "fail2ban not running" })
  })

  test("SSH says how a login gets in, its listener, keys and ports", () => {
    const state = layer(
      healthy({
        sshd: done(
          sshd(
            { passwordauthentication: "yes" },
            { ports: ["22", "2222"], socket: { unit: "ssh.socket", ports: ["22", "2222"] } },
          ),
        ),
      }),
      "ssh",
    )
    expect(state).toMatchObject({
      tone: "warning",
      word: "passwords allowed",
      through: [{ text: "sshd" }, { text: "ssh.socket" }],
      now: [{ text: "2 keys · 1 account" }],
      open: [{ text: "22" }, { text: "2222" }],
    })
    expect(layer(healthy({ sshd: done({ ...sshd(), available: false }) }), "ssh")).toMatchObject({
      word: "no SSH server",
    })
  })

  test("dashboard access shows the ranges past loopback, and every address in red", () => {
    expect(layer(healthy(), "access")).toMatchObject({
      tone: "running",
      word: "allowlisted",
      through: [{ text: "Caddy" }, { text: "8443", port: true }],
      now: [{ text: "tailscale0" }],
      open: [{ text: "100.64.0.0/10", mono: true }],
    })
    const access = (allowlist, grade) =>
      layer(
        healthy({ exposure: done({ grade, summary: "", allowlist, interfaces: [] }) }),
        "access",
      )
    expect(access(["100.64.0.0/10", "0.0.0.0/0"], "open")).toMatchObject({
      tone: "danger",
      word: "anyone",
      open: [
        { text: "100.64.0.0/10", tone: undefined },
        { text: "0.0.0.0/0", tone: "danger" },
      ],
    })
    // Two halves admit everyone between them: both are said in red.
    expect(access(["0.0.0.0/1", "128.0.0.0/1"], "open")).toMatchObject({
      open: [
        { text: "0.0.0.0/1", tone: "danger" },
        { text: "128.0.0.0/1", tone: "danger" },
      ],
    })
    // The backend grades an empty list as loopback, so the row never says
    // "every address" beside a green state.
    expect(access([], "tunnel")).toMatchObject({
      tone: "running",
      open: [{ text: "loopback only" }],
    })
  })

  test("until every read has answered each row waits, but for one the reader may not read", () => {
    const layers = protectionLayers(healthy({ sshd: closed, firewall: failed }))
    expect(waitingLayers(layers).map((l) => l.state.kind)).toEqual([
      "reading",
      "reading",
      "closed",
      "reading",
      "reading",
      "reading",
    ])
  })

  test("a layer whose read failed after it answered is its last reading, marked so", () => {
    const why = new Error("the host could not be read")
    const stale = (data) => ({ data, failed: false, stale: why })
    const reads = healthy({
      firewall: stale(firewall()),
      fail2ban: stale(fail2ban()),
      sshd: stale(sshd()),
      exposure: stale(healthy().exposure.data),
      sessions: stale([]),
      connections: stale({ peers: [], total: 3, listening: 4, loopback: 1 }),
    })
    for (const id of ["firewall", "intrusion", "ssh", "access", "signed-in", "connections"])
      expect(layer(reads, id)).toMatchObject({ kind: "read", stale: why })
    expect(layer(healthy(), "firewall").stale).toBeUndefined()
    // The findings still read the last answer: a stale read is not a missing one.
    expect(settled(reads)).toBe(true)
  })

  test("who is signed in, and peers from the internet now", () => {
    const sessions = done([
      { user: "deploy", tty: "pts/0", from: "100.110.34.9", isSsh: true },
      { user: "deploy", tty: "pts/1", from: "100.110.34.9", isSsh: true },
      { user: "root", tty: "tty1", from: "", isSsh: false },
    ])
    expect(layer(healthy({ sessions }), "signed-in")).toMatchObject({
      word: "3 sessions",
      through: [{ text: "deploy" }, { text: "root" }],
      now: [{ text: "2 over ssh" }],
      open: [{ text: "100.110.34.9", product: "tailscale" }],
    })
    expect(layer(healthy(), "signed-in")).toMatchObject({ tone: "stopped", word: "nobody" })
    const connections = done({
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
    })
    expect(layer(healthy({ connections }), "connections")).toMatchObject({
      word: "1 from the internet",
      through: [{ text: "caddy" }],
      now: [{ text: "2 addresses · 14 sockets" }],
      open: [{ text: "203.0.113.50" }],
    })
  })
})

test("an engine unread beside nothing known to be there is an unreadable layer", () => {
  const layers = (reads) => protectionLayers(reads).find((l) => l.id === "intrusion").state
  // fail2ban and CrowdSec unread, Suricata absent: nothing is known to protect.
  const absentSuricata = done({ installed: false, active: false })
  expect(layers(healthy({ fail2ban: failed, crowdsec: failed, suricata: absentSuricata }))).toEqual(
    { kind: "failed" },
  )
  // fail2ban watching beside an unread CrowdSec: the layer reads, and says it.
  expect(layers(healthy({ crowdsec: failed }))).toMatchObject({
    kind: "read",
    tone: "warning",
    word: "CrowdSec not read",
    through: [{ text: "fail2ban" }],
  })
})
