import { prefixRelation } from "@/components/network/tools/subnet-math"
import { heldBy } from "@/components/security/blocks"
import { networkOf } from "@/lib/clients"
import { dayHeading, duration } from "@/lib/format"
import type {
  AttackSummary,
  Attacker,
  BlockEngine,
  BlocksView,
  Exposure,
  LoginHistory,
  LoginRecord,
  LoginSession,
  TriedAccount,
} from "@/lib/types"

/**
 * What the Logins page says about its reads, kept apart from React so it is
 * tested in `bun test src`: the words for a session and a record, the
 * findings the three reads add up to, the record as day groups, and what
 * already refuses an address.
 */

export const LOGIN_VIEWS = ["sessions", "history", "failed"] as const
export type LoginView = (typeof LOGIN_VIEWS)[number]

/** The windows the failed attempts are counted over, in hours. */
export const FAILED_WINDOWS = [24, 168, 720] as const

/** "Nobody signed in", "1 signed in": the line's state, as its words. */
export function signedInWords(sessions: number) {
  return sessions === 0 ? "Nobody signed in" : `${sessions.toLocaleString()} signed in`
}

/** The window the failed-login record was folded over: "7 days", "24 hours". */
export function windowWords(hours: number) {
  if (hours >= 48) return `${Math.round(hours / 24)} days`
  return hours === 1 ? "hour" : `${hours} hours`
}

/** "2,312", or "at least 2,312" where the read stopped inside the window. */
export function attemptsWords(summary: Pick<AttackSummary, "attempts" | "capped">) {
  return `${summary.capped ? "at least " : ""}${summary.attempts.toLocaleString()}`
}

/**
 * Whether the firewall already turns an address away by name: a deny rule for
 * exactly it, or for a network it sits in. A source that is not an address
 * (a rule written against a name) holds nothing.
 */
export function refusedBy(address: string, denied: string[]) {
  const single = `${address}/${address.includes(":") ? 128 : 32}`
  return denied.some((source) => {
    const prefix = source.includes("/") ? source : `${source}/${source.includes(":") ? 128 : 32}`
    try {
      const { relation } = prefixRelation(prefix, single)
      return relation === "same" || relation === "contains"
    } catch {
      return false
    }
  })
}

const ENGINE_WORDS: Record<BlockEngine, string> = {
  firewall: "firewall",
  fail2ban: "fail2ban",
  crowdsec: "CrowdSec",
}

/**
 * Who already refuses an address: the engines of `/security/blocks` that hold
 * it or a range it sits in, and the firewall's own deny rules (read faster
 * than the merged view, and just written by this page's Block). Empty when
 * nothing does.
 */
export function blockedBy(address: string, blocks: BlocksView | undefined, denied: string[]) {
  // A view that did not arrive whole holds nothing rather than throwing.
  const { same, inside } = heldBy(address, Array.isArray(blocks?.entries) ? blocks : undefined)
  const engines = new Set<BlockEngine>()
  for (const entry of [...(same ? [same] : []), ...inside])
    for (const engine of entry.engines) engines.add(engine)
  if (refusedBy(address, denied)) engines.add("firewall")
  return [...engines].map((engine) => ENGINE_WORDS[engine])
}

/** Whether a login came from somewhere on the public internet. */
export function fromInternet(from: string) {
  return isAddress(from) && networkOf(from).kind === "internet"
}

/** An address, rather than the console's empty field, a hostname or a kernel version. */
export function isAddress(from: string) {
  return /^[0-9a-f.:]+$/i.test(from) && /[.:]/.test(from)
}

/**
 * The request that ends a session: by its leader's process, or by logind's id
 * for a session whose leader has gone (it lists with no process, and its scope
 * still holds what it started). Nothing for a session with neither.
 */
export function sessionEndPath(session: Pick<LoginSession, "pid" | "id">): string | undefined {
  if (session.pid) return `/ssh-sessions/${session.pid}/disconnect`
  if (session.id) return `/ssh-sessions/logind/${encodeURIComponent(session.id)}/disconnect`
  return undefined
}

/** Where a session is held from, in words when it is not an address. */
export function sessionFrom(session: Pick<LoginSession, "from" | "how" | "isSsh">) {
  const from = session.from.trim()
  if (from) return from
  if (session.how === "dashboard") return "this dashboard"
  return session.how === "local" ? "local" : "console"
}

const HOW_WORDS: Record<NonNullable<LoginSession["how"]>, string> = {
  ssh: "ssh",
  console: "console",
  dashboard: "dashboard terminal",
  local: "local",
}

/** How a session got in, for its column. */
export function howWords(session: Pick<LoginSession, "how" | "isSsh">) {
  return HOW_WORDS[session.how ?? (session.isSsh ? "ssh" : "local")] ?? "local"
}

/** How long a terminal has had no input: "active" under a minute, "12m", "3h 4m". */
export function idleWords(session: Pick<LoginSession, "idle" | "idleSeconds">) {
  if (session.idleSeconds !== undefined) {
    return session.idleSeconds < 60 ? "active" : duration(session.idleSeconds)
  }
  if (!session.idle) return "—"
  return session.idle === "active" || session.idle === "." ? "active" : session.idle
}

/** One login record's identity, for keys and the list that holds new rows back. */
export function recordKey(record: LoginRecord) {
  return `${record.kind}:${record.user}:${record.tty}:${record.loginTime}:${record.from}`
}

/** How a login ended, or that it has not. */
export function lastedWords(record: LoginRecord) {
  if (record.active) return "still open"
  if (record.ended === "crash") return "ended by a crash"
  if (record.ended === "down") return "ended by a restart"
  if (record.ended === "gone") return "gone without logout"
  return record.duration || "—"
}

/**
 * Whether a login was let in by something a run of failures could have
 * guessed: a password, PAM's keyboard-interactive, or a method the record does
 * not name. A key cannot be guessed; failures before a key login are the
 * client's agent offering its other keys first.
 */
export function guessable(record: Pick<LoginRecord, "method">) {
  return !record.method || record.method === "password" || record.method.startsWith("keyboard")
}

/** A source of the login record as a sentence names it: "the journal", "btmp". */
export function sourceName(source: string) {
  return source === "journal" ? "the journal" : source
}

/** Where a session's address is the reader's own, in the words that are true of it. */
export const YOUR_ADDRESS = "your address"

/**
 * What a name tried is on this server: an account a right guess opens, an
 * account whose shell refuses a login, or nothing by that name. The second is
 * "no shell", not "cannot log in": sshd still takes its password, and a right
 * guess still opens a tunnel (`ssh -N`) where forwarding is allowed.
 */
export function triedAccountWords(
  account: Pick<TriedAccount, "exists" | "noLogin" | "invalid">,
): { label: string; tone: "warning" | "faint" } | undefined {
  if (account.exists && account.noLogin) return { label: "no shell", tone: "faint" }
  if (account.exists) return { label: "real account", tone: "warning" }
  if (account.invalid) return { label: "no such account", tone: "faint" }
  return undefined
}

/** The way an account proved who it was: a key with its fingerprint, or a password. */
export function methodWords(record: Pick<LoginRecord, "method" | "key">) {
  if (!record.method) return undefined
  if (record.method === "publickey") {
    const fingerprint = record.key?.split(/\s+/).find((part) => part.includes(":"))
    return { label: "key", detail: fingerprint, password: false }
  }
  const password = record.method === "password" || record.method.startsWith("keyboard")
  return { label: password ? "password" : record.method, detail: undefined, password }
}

/** A boot or a shutdown in the record, as the quiet line between the logins around it. */
export function machineWords(record: LoginRecord) {
  if (record.kind === "shutdown") return "Shut down"
  const kernel = record.from && /^\d/.test(record.from) ? record.from : ""
  return kernel ? `Restarted · kernel ${kernel}` : "Restarted"
}

/** The accounts a failed address tried: the first few, then how many more. */
export function triedWords(attacker: Pick<Attacker, "users" | "accounts">, shown = 3) {
  const total = Math.max(attacker.accounts ?? 0, attacker.users.length)
  if (total === 0) return { head: "", more: 0 }
  const head = attacker.users.slice(0, shown).join(", ")
  return { head, more: total - Math.min(shown, attacker.users.length) }
}

export type HistoryFilters = { q: string; account: string; internet: string }

/** The records a search and the filters keep, in the record's own order. */
export function filterRecords(records: LoginRecord[], filters: HistoryFilters) {
  const q = filters.q.trim().toLowerCase()
  const filtering = Boolean(q || filters.account || filters.internet === "1")
  return records.filter((record) => {
    // A restart explains the logins around it, and is kept while the list is
    // whole; under a filter it is nobody's and goes.
    if (record.kind !== "login") return !filtering
    if (filters.account && record.user !== filters.account) return false
    if (filters.internet === "1" && !fromInternet(record.from)) return false
    if (!q) return true
    return `${record.user} ${record.tty} ${record.from}`.toLowerCase().includes(q)
  })
}

/** The accounts the record names, most frequent first, for the account filter. */
export function recordAccounts(records: LoginRecord[]) {
  const counts = new Map<string, number>()
  for (const record of records)
    if (record.kind === "login" && record.user)
      counts.set(record.user, (counts.get(record.user) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([u]) => u)
}

export type HistoryRow =
  | { kind: "day"; key: string; label: string }
  | { kind: "login"; key: string; record: LoginRecord }
  | { kind: "machine"; key: string; record: LoginRecord }

/**
 * The record as the rows the table draws: a head for each day, then that
 * day's logins, with boots and shutdowns as rows of their own. Keys stay
 * unique when the record repeats a line (two shells opened in one second).
 */
export function historyRows(records: LoginRecord[], now: number): HistoryRow[] {
  const rows: HistoryRow[] = []
  const seen = new Map<string, number>()
  let day = ""
  for (const record of records) {
    const at = record.loginTime
    const label = at ? dayHeading(at, now) : "Undated"
    if (label !== day) {
      day = label
      rows.push({ kind: "day", key: `day:${label}`, label })
    }
    const base = recordKey(record)
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    const key = n === 0 ? base : `${base}#${n}`
    rows.push(
      record.kind === "login" ? { kind: "login", key, record } : { kind: "machine", key, record },
    )
  }
  return rows
}

/** The source of the login record in words, when it is not the usual wtmp. */
export function historySourceWords(history: Pick<LoginHistory, "source">) {
  switch (history.source) {
    case "wtmp":
    case "wtmpdb":
      return undefined
    default:
      return `Read from ${sourceName(history.source)}: this server keeps no wtmp`
  }
}

/** Where the failed attempts were counted from, when it is not the journal. */
export function failedSourceWords(summary: Pick<AttackSummary, "source">) {
  switch (summary.source) {
    case undefined:
    case "":
    case "journal":
      return undefined
    case "btmp":
      return "Counted from btmp, which logs one failed name twice"
    default:
      return `Counted from ${summary.source}`
  }
}

/**
 * Something about the sessions that is not the expected answer, for the
 * line's second state: root in from the public internet, or somebody in from
 * an address the record has never seen a login from. Only the first is said.
 */
export function unexpectedSession(
  sessions: LoginSession[],
  records: LoginRecord[] | undefined,
): { session: LoginSession; why: "root" | "new" } | undefined {
  const root = sessions.find((s) => s.user === "root" && fromInternet(s.from))
  if (root) return { session: root, why: "root" }
  // The record has to reach past the sessions open now to say "never seen".
  const before = records?.filter((r) => r.kind === "login" && !r.active)
  if (!before?.length) return undefined
  const known = new Set(before.map((r) => r.from))
  const fresh = sessions.find((s) => isAddress(s.from) && !known.has(s.from))
  return fresh && { session: fresh, why: "new" }
}

export type LoginFindingKind =
  "root-password" | "breach" | "public" | "first" | "record" | "failed-record"

/** What the page has to say, before the actions are put to it by the component. */
export type LoginFinding = {
  id: string
  kind: LoginFindingKind
  level: "critical" | "warning" | "notice"
  /** Short enough to stand whole on a phone's line. */
  title: string
  /** The whole sentence, with the address: what the title opens to. */
  sentence: string
  /** The open session it is about, which the finding can end. */
  session?: LoginSession
  /** The address it is about, which the finding can block. */
  address?: string
}

/** A finding about a login is about the last week of the record. */
export const FINDING_WINDOW_MS = 7 * 24 * 3600_000

/** The open session a login record stands for, when it is still open. */
export function sessionOf(record: LoginRecord, sessions: LoginSession[]) {
  if (!record.active) return undefined
  return sessions.find(
    (s) =>
      s.user === record.user && s.from === record.from && (!record.tty || s.tty === record.tty),
  )
}

/**
 * The findings the three reads add up to, worst first, each about one thing
 * somebody can act on. Nothing here is said for the expected state.
 */
export function loginFindings({
  sessions,
  history,
  historyError,
  summaryError,
  exposure,
  now,
}: {
  sessions: LoginSession[] | undefined
  history: LoginHistory | undefined
  /** The record could not be read on this server; its sentence names what was tried. */
  historyError?: string
  summaryError?: string
  exposure: Exposure | undefined
  now: number
}): LoginFinding[] {
  const findings: LoginFinding[] = []
  const open = sessions ?? []
  const recent = (history?.records ?? []).filter(
    (r) =>
      r.kind === "login" &&
      r.loginTime &&
      now - new Date(r.loginTime).getTime() <= FINDING_WINDOW_MS,
  )

  const breach = recent.find((r) => (r.failedBefore ?? 0) > 0 && isAddress(r.from) && guessable(r))
  if (breach) {
    findings.push({
      id: `breach:${breach.from}:${breach.loginTime}`,
      kind: "breach",
      level: "critical",
      title: `${breach.user} signed in after ${attemptCount(breach.failedBefore!)}`,
      sentence: `${breach.user} signed in from ${breach.from} after ${attemptCount(breach.failedBefore!)} from it.`,
      session: sessionOf(breach, open),
      address: breach.from,
    })
  }

  const rootPassword = recent.find(
    (r) => r.user === "root" && methodWords(r)?.password && r.from && r !== breach,
  )
  if (rootPassword) {
    findings.push({
      id: `root-password:${rootPassword.loginTime}`,
      kind: "root-password",
      level: "warning",
      title: "root signed in with a password",
      sentence: `root signed in over SSH with a password from ${rootPassword.from}.`,
      session: sessionOf(rootPassword, open),
    })
  }

  // The panel is reachable only on the tailnet, and somebody is on the box
  // from the open internet: SSH is the door the panel's own rule left open.
  if (exposure?.grade === "tailscale") {
    const outside = open.find((s) => fromInternet(s.from))
    if (outside) {
      findings.push({
        id: `public:${outside.from}:${outside.tty}`,
        kind: "public",
        level: "warning",
        title: `${outside.user} is in from the internet`,
        sentence: `${outside.user} is signed in from the internet (${outside.from}) while this panel answers only on the tailnet.`,
        session: outside,
        address: outside.from,
      })
    }
  }

  const first = recent.find((r) => r.first && r !== breach)
  if (first) {
    findings.push({
      id: `first:${first.user}:${first.loginTime}`,
      kind: "first",
      level: "notice",
      title: `${first.user} signed in for the first time`,
      sentence: `${first.user} signed in for the first time${first.from ? ` from ${first.from}` : ""}.`,
      session: sessionOf(first, open),
      address: fromInternet(first.from) ? first.from : undefined,
    })
  }

  if (historyError) {
    findings.push({
      id: "record",
      kind: "record",
      level: "warning",
      title: "No login record can be read",
      sentence: historyError,
    })
  } else {
    const source = history && historySourceWords(history)
    if (source)
      findings.push({
        id: "record",
        kind: "record",
        level: "notice",
        title: `Login record read from ${sourceName(history.source)}`,
        sentence: `${source}.`,
      })
  }
  if (summaryError) {
    findings.push({
      id: "failed-record",
      kind: "failed-record",
      level: "notice",
      title: "No failed-login record can be read",
      sentence: summaryError,
    })
  }
  return findings
}

/** "1 failed attempt", "112 failed attempts". */
function attemptCount(n: number) {
  return `${n.toLocaleString()} failed ${n === 1 ? "attempt" : "attempts"}`
}

/** The view an address asks for, with the old `?failed=1` landing on Failed attempts. */
export function askedView(search: URLSearchParams): LoginView | undefined {
  const tab = search.get("tab")
  if (tab && (LOGIN_VIEWS as readonly string[]).includes(tab)) return tab as LoginView
  if (search.get("failed") === "1") return "failed"
  return undefined
}
