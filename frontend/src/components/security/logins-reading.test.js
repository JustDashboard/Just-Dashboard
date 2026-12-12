import { expect, test } from "bun:test"
import {
  askedView,
  attemptsWords,
  blockedBy,
  filterRecords,
  historyRows,
  historySourceWords,
  howWords,
  idleWords,
  lastedWords,
  loginFindings,
  machineWords,
  methodWords,
  recordAccounts,
  refusedBy,
  sessionEndPath,
  sessionFrom,
  signedInWords,
  sourceName,
  triedAccountWords,
  triedWords,
  unexpectedSession,
  windowWords,
} from "./logins-reading"

const NOW = Date.parse("2026-12-11T12:00:00Z")
const hoursAgo = (h) => new Date(NOW - h * 3600_000).toISOString()

const session = (user, from, over = {}) => ({
  user,
  tty: "pts/0",
  from,
  isSsh: Boolean(from),
  how: from ? "ssh" : "console",
  pid: 4100,
  ...over,
})
const login = (user, from, loginTime, over = {}) => ({
  kind: "login",
  user,
  tty: "pts/0",
  from,
  loginTime,
  active: false,
  ...over,
})
const boot = (loginTime, kernel = "6.8.0-31-generic") => ({
  kind: "boot",
  user: "reboot",
  tty: "system boot",
  from: kernel,
  loginTime,
  active: false,
})

test("the line's words", () => {
  expect(signedInWords(0)).toBe("Nobody signed in")
  expect(signedInWords(3)).toBe("3 signed in")
  expect(windowWords(24)).toBe("24 hours")
  expect(windowWords(168)).toBe("7 days")
  expect(windowWords(720)).toBe("30 days")
  expect(attemptsWords({ attempts: 2312, capped: true })).toBe("at least 2,312")
  expect(attemptsWords({ attempts: 9, capped: false })).toBe("9")
})

test("a session's origin and how it got in, in words where it is not an address", () => {
  expect(sessionFrom(session("deploy", "203.0.113.7"))).toBe("203.0.113.7")
  expect(sessionFrom(session("root", "", { how: "console" }))).toBe("console")
  expect(sessionFrom(session("ubuntu", "", { how: "local" }))).toBe("local")
  expect(sessionFrom(session("ubuntu", "", { how: "dashboard" }))).toBe("this dashboard")
  expect(howWords({ how: "dashboard" })).toBe("dashboard terminal")
  expect(howWords({ isSsh: true })).toBe("ssh")
  expect(howWords({ isSsh: false })).toBe("local")
})

test("idle time reads from seconds when the backend measured it", () => {
  expect(idleWords({ idleSeconds: 12 })).toBe("active")
  expect(idleWords({ idleSeconds: 3 * 3600 + 4 * 60 })).toBe("3h 4m")
  expect(idleWords({ idle: "." })).toBe("active")
  expect(idleWords({ idle: "00:12" })).toBe("00:12")
  expect(idleWords({})).toBe("—")
})

test("how a login ended and how it signed in", () => {
  expect(lastedWords(login("a", "", hoursAgo(1), { active: true }))).toBe("still open")
  expect(lastedWords(login("a", "", hoursAgo(1), { ended: "crash" }))).toBe("ended by a crash")
  expect(lastedWords(login("a", "", hoursAgo(1), { ended: "down" }))).toBe("ended by a restart")
  expect(lastedWords(login("a", "", hoursAgo(1), { duration: "2h 13m" }))).toBe("2h 13m")
  expect(methodWords({ method: "publickey", key: "ED25519 SHA256:abcDEF123" })).toEqual({
    label: "key",
    detail: "SHA256:abcDEF123",
    password: false,
  })
  expect(methodWords({ method: "password" }).password).toBe(true)
  expect(methodWords({ method: "keyboard-interactive/pam" }).label).toBe("password")
  expect(methodWords({})).toBeUndefined()
  expect(machineWords(boot(hoursAgo(1)))).toBe("Restarted · kernel 6.8.0-31-generic")
  expect(machineWords({ ...boot(hoursAgo(1)), kind: "shutdown" })).toBe("Shut down")
})

test("the accounts an address tried: the first few, then how many more", () => {
  expect(triedWords({ users: ["root", "admin", "oracle", "test"], accounts: 9 })).toEqual({
    head: "root, admin, oracle",
    more: 6,
  })
  expect(triedWords({ users: ["root"] })).toEqual({ head: "root", more: 0 })
  expect(triedWords({ users: [] })).toEqual({ head: "", more: 0 })
})

test("the record filters by text, account and the internet, and restarts go under a filter", () => {
  const records = [
    login("deploy", "203.0.113.7", hoursAgo(1)),
    boot(hoursAgo(2)),
    login("ubuntu", "100.64.0.9", hoursAgo(3)),
    login("deploy", "100.64.0.12", hoursAgo(4)),
  ]
  const all = { q: "", account: "", internet: "" }
  expect(filterRecords(records, all)).toHaveLength(4)
  expect(filterRecords(records, { ...all, account: "deploy" })).toHaveLength(2)
  expect(filterRecords(records, { ...all, internet: "1" }).map((r) => r.from)).toEqual([
    "203.0.113.7",
  ])
  expect(filterRecords(records, { ...all, q: "100.64.0.9" }).map((r) => r.user)).toEqual(["ubuntu"])
  expect(recordAccounts(records)).toEqual(["deploy", "ubuntu"])
})

test("the record groups by day, with unique keys for repeated lines", () => {
  const same = login("deploy", "203.0.113.7", hoursAgo(1))
  const rows = historyRows([same, { ...same }, boot(hoursAgo(30))], NOW)
  expect(rows.map((r) => r.kind)).toEqual(["day", "login", "login", "day", "machine"])
  expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length)
  expect(rows[0].label).toBe("Today")
  expect(rows[3].label).toBe("Yesterday")
})

test("the source is said only when it is not wtmp", () => {
  expect(historySourceWords({ source: "wtmp" })).toBeUndefined()
  expect(historySourceWords({ source: "wtmpdb" })).toBeUndefined()
  expect(historySourceWords({ source: "journal" })).toContain("journal")
  expect(historySourceWords({ source: "auth.log" })).toContain("auth.log")
})

test("a source is named as a sentence names it", () => {
  expect(sourceName("journal")).toBe("the journal")
  expect(sourceName("btmp")).toBe("btmp")
  expect(historySourceWords({ source: "journal" })).toBe(
    "Read from the journal: this server keeps no wtmp",
  )
})

test("a name tried that is an account says whether a right guess opens a shell", () => {
  expect(triedAccountWords({ exists: true })).toEqual({ label: "real account", tone: "warning" })
  expect(triedAccountWords({ exists: true, noLogin: true })).toEqual({
    label: "cannot log in",
    tone: "faint",
  })
  expect(triedAccountWords({ invalid: true })).toEqual({ label: "no such account", tone: "faint" })
  expect(triedAccountWords({})).toBeUndefined()
})

test("failures before a key login are no breach: a key cannot be guessed", () => {
  const found = (method) =>
    loginFindings({
      sessions: [],
      history: {
        source: "wtmp",
        more: false,
        records: [login("deploy", "203.0.113.7", hoursAgo(1), { failedBefore: 3, method })],
      },
      exposure: undefined,
      now: NOW,
    }).map((f) => f.kind)
  expect(found("publickey")).toEqual([])
  expect(found("password")).toEqual(["breach"])
  expect(found("keyboard-interactive/pam")).toEqual(["breach"])
  // wtmp alone does not say how; a run of failures before it is still worth a look.
  expect(found(undefined)).toEqual(["breach"])
})

test("an address is refused by a deny for it or a range it sits in", () => {
  expect(refusedBy("203.0.113.7", ["203.0.113.0/24"])).toBe(true)
  expect(refusedBy("203.0.113.7", ["203.0.113.7"])).toBe(true)
  expect(refusedBy("198.51.100.4", ["203.0.113.0/24", "web-1"])).toBe(false)
  const blocks = {
    entries: [
      {
        value: "198.51.100.4",
        range: false,
        engines: ["fail2ban"],
        sources: [{ engine: "fail2ban", ref: "sshd" }],
      },
      {
        value: "192.0.2.0/24",
        range: true,
        engines: ["crowdsec"],
        sources: [{ engine: "crowdsec", ref: "11" }],
      },
    ],
  }
  expect(blockedBy("198.51.100.4", blocks, [])).toEqual(["fail2ban"])
  expect(blockedBy("192.0.2.9", blocks, ["192.0.2.9"])).toEqual(["CrowdSec", "firewall"])
  expect(blockedBy("203.0.113.1", blocks, [])).toEqual([])
  expect(blockedBy("203.0.113.1", undefined, [])).toEqual([])
})

test("the line's second state: root from the internet, then a never-seen address", () => {
  const records = [login("deploy", "192.0.2.10", hoursAgo(50))]
  expect(unexpectedSession([session("root", "203.0.113.7")], records)?.why).toBe("root")
  expect(unexpectedSession([session("deploy", "198.51.100.4")], records)?.why).toBe("new")
  expect(unexpectedSession([session("deploy", "192.0.2.10")], records)).toBeUndefined()
  // A record with nothing before the open sessions cannot say "never seen".
  expect(unexpectedSession([session("deploy", "198.51.100.4")], [])).toBeUndefined()
  // A root shell on the tailnet from an address the record knows is expected.
  expect(
    unexpectedSession([session("root", "100.64.0.9")], [login("root", "100.64.0.9", hoursAgo(50))]),
  ).toBeUndefined()
})

test("findings: each about one thing, worst first, none for the expected state", () => {
  const sessions = [session("deploy", "203.0.113.7", { tty: "pts/1" })]
  const history = {
    source: "wtmp",
    more: false,
    records: [
      login("deploy", "203.0.113.7", hoursAgo(1), { failedBefore: 14, active: true, tty: "pts/1" }),
      login("root", "198.51.100.4", hoursAgo(5), { method: "password" }),
      login("web", "100.64.0.12", hoursAgo(6), { first: true }),
      // Older than the week a finding looks at.
      login("root", "198.51.100.5", hoursAgo(24 * 9), { method: "password" }),
    ],
  }
  const found = loginFindings({
    sessions,
    history,
    exposure: { grade: "tailscale" },
    now: NOW,
  })
  expect(found.map((f) => f.kind)).toEqual(["breach", "root-password", "public", "first"])
  expect(found[0].title).toBe("deploy signed in after 14 failed attempts")
  expect(found[0].sentence).toBe(
    "deploy signed in from 203.0.113.7 after 14 failed attempts from it.",
  )
  expect(found[0].session?.tty).toBe("pts/1")
  expect(found[0].address).toBe("203.0.113.7")
  expect(found[1].sentence).toContain("198.51.100.4")
  // Every title stands whole on a phone's line.
  for (const finding of found) expect(finding.title.length).toBeLessThanOrEqual(44)
  expect(found[3].address).toBeUndefined()

  const quiet = loginFindings({
    sessions: [session("deploy", "100.64.0.9")],
    history: {
      source: "wtmpdb",
      more: false,
      records: [login("deploy", "100.64.0.9", hoursAgo(1))],
    },
    exposure: { grade: "tailscale" },
    now: NOW,
  })
  expect(quiet).toEqual([])
})

test("findings say the record's source and an unreadable record", () => {
  const fallback = loginFindings({
    sessions: [],
    history: { source: "journal", more: false, records: [] },
    exposure: undefined,
    now: NOW,
  })
  expect(fallback.map((f) => [f.kind, f.level])).toEqual([["record", "notice"]])
  const none = loginFindings({
    sessions: [],
    history: undefined,
    historyError: "The login record cannot be read on this server: tried last and wtmpdb.",
    summaryError: "The failed-login record cannot be read on this server: tried the journal.",
    exposure: undefined,
    now: NOW,
  })
  expect(none.map((f) => f.kind)).toEqual(["record", "failed-record"])
  expect(none[0].sentence).toContain("tried last and wtmpdb")
})

test("the old ?failed=1 lands on Failed attempts", () => {
  expect(askedView(new URLSearchParams("failed=1"))).toBe("failed")
  expect(askedView(new URLSearchParams("tab=history&failed=1"))).toBe("history")
  expect(askedView(new URLSearchParams("tab=nope"))).toBeUndefined()
  expect(askedView(new URLSearchParams(""))).toBeUndefined()
})

test("a session is ended by its process, or by logind's id when its leader has gone", () => {
  expect(sessionEndPath({ pid: 4242, id: "c4" })).toBe("/ssh-sessions/4242/disconnect")
  expect(sessionEndPath({ id: "c7" })).toBe("/ssh-sessions/logind/c7/disconnect")
  expect(sessionEndPath({ pid: 0, id: "12" })).toBe("/ssh-sessions/logind/12/disconnect")
  expect(sessionEndPath({})).toBeUndefined()
})
