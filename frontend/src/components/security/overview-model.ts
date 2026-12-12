import { networkOf } from "@/lib/clients"
import { plural } from "@/lib/format"
import type {
  AccessBoundary,
  AttackSummary,
  BoundaryCheck,
  Connections,
  CrowdSecView,
  Exposure,
  FirewallStatus,
  LoginSession,
  SSHDConfig,
  SuricataView,
} from "@/lib/types"
import type { DotTone } from "@/components/tone"
import { openings, refusesByDefault } from "@/components/network/firewall-reading"
import {
  crowdsecStanding,
  fail2banStanding,
  suricataStanding,
  type EngineStanding,
  type Fail2banStatus,
} from "@/components/security/intrusion-model"
import { sshReading, sshSettingValue } from "@/components/security/ssh-reading"

/**
 * What the Security overview says, worked out before anything is drawn so it
 * is tested in `bun test src`: the findings across every layer, worst first,
 * and each layer of the Protection table as a state and its facts.
 *
 * The findings are computed here, over the reads the page already makes,
 * rather than by a backend verdict: `GET /security/posture` was retired in
 * 0.7.5 with every other advisory route (`advisory_removal_test.go` holds it
 * at 404), and nothing else (alerts, the assistant, the hub) asks for one.
 * Where a layer has a verdict of its own already — an intrusion engine's
 * standing, sshd's one-line reading, a boundary check's state — this reads
 * that verdict rather than writing a second one that could disagree with it.
 */

/** A read as the page holds it: what it said, whether it failed, whether it may be made. */
export type Read<T> = {
  data: T | undefined
  /** It answered with an error and holds nothing to show. */
  failed: boolean
  /** The reader may not make it (`system.admin`), so it is not asked for. */
  closed?: boolean
  /**
   * The latest read failed while an earlier answer is held: `data` is that
   * answer, drawn as the last reading and never as the live one.
   */
  stale?: Error
}

export type OverviewReads = {
  exposure: Read<Exposure>
  firewall: Read<FirewallStatus>
  fail2ban: Read<Fail2banStatus>
  crowdsec: Read<CrowdSecView>
  suricata: Read<SuricataView>
  sshd: Read<SSHDConfig>
  sessions: Read<LoginSession[]>
  connections: Read<Connections>
  boundary: Read<AccessBoundary>
  /** The failed-login record over the last day, folded by address. */
  attempts: Read<AttackSummary>
}

export type FindingLevel = "critical" | "warning" | "notice"

export type OverviewFinding = {
  id: string
  level: FindingLevel
  /** What is wrong, in a few words: the row's name. */
  title: string
  /** One sentence: what is true, and why it matters. */
  text: string
  /** The one control that fixes it: a word and where it is. */
  action: { label: string; href: string }
}

/** Where each finding's button lands: the control that changes the thing it is about. */
export const FIX = {
  sshSetting: (key: string) => `/security/ssh?tab=settings&setting=${key}`,
  firewall: "/network/firewall",
  intrusion: (engine?: string) =>
    engine ? `/security/intrusion?tab=${engine}` : "/security/intrusion",
  allowlist: "/dashboard/configuration#allowlist",
  dashboard: "/dashboard/configuration",
  vpn: "/network/vpn",
  ssh: "/security/ssh",
  logins: "/security/logins",
  failed: "/security/logins?tab=failed",
} as const

/** Failed sign-ins in a day, with passwords on, that are worth a look rather than the usual noise. */
export const ATTEMPTS_WORTH_A_LOOK = 100

const ORDER: Record<FindingLevel, number> = { critical: 0, warning: 1, notice: 2 }

/**
 * A poll's answer as the overview holds it. An answer that outlived a failure
 * is the last reading (`stale`). A refusal for the reader's role (403
 * `forbidden`) is the server saying this account may not see it, which is the
 * reader's limit and not a layer that could not be read: it is closed, as a
 * read the page never asks for is. Any other 403 is a failure like a 503: an
 * address the allowlist stopped admitting (`network_denied`), a session that
 * must change its password, a disabled account. Said "administrators only",
 * it would tell an administrator a thing that is not so.
 */
export function held<T>(data: T | undefined, error: Error | undefined, closed = false): Read<T> {
  const refusal = error as { status?: unknown; code?: unknown } | undefined
  const refused = data === undefined && refusal?.status === 403 && refusal.code === "forbidden"
  const shut = closed || refused
  return {
    data: shut ? undefined : data,
    failed: !shut && Boolean(error && data === undefined),
    closed: shut,
    stale: !shut && data !== undefined ? error : undefined,
  }
}

/** Every read the findings are worked out from has answered, one way or the other. */
export function settled(reads: OverviewReads): boolean {
  return Object.values(reads).every(
    (read: Read<unknown>) => read.closed || read.failed || read.data !== undefined,
  )
}

/**
 * How long the overview waits for every read before it draws what has
 * answered. The slowest, the day's failed sign-ins, reads sshd's journal, which
 * takes a second or two on a busy host and up to its 25-second bound
 * (`journalTimeout`) on one under a flood; nothing waits as bones for that.
 */
export const OVERVIEW_PATIENCE_MS = 5_000

/**
 * The reads as the overview draws them once its wait is over: one still out
 * is marked as one that failed, so the row says it is unreadable, with Retry,
 * rather than waiting as bones for an answer that may never come. An answer
 * that lands after it is drawn in place, as every later poll is.
 */
export function overdue(reads: OverviewReads): OverviewReads {
  const out = { ...reads } as Record<keyof OverviewReads, Read<unknown>>
  for (const [key, read] of Object.entries(reads) as [keyof OverviewReads, Read<unknown>][])
    if (!read.closed && !read.failed && read.data === undefined)
      out[key] = { ...read, failed: true }
  return out as OverviewReads
}

/** The reads a row, the identity line or the boundary panel says it could not make. */
const SHOWN_READS = [
  "exposure",
  "firewall",
  "fail2ban",
  "crowdsec",
  "suricata",
  "sshd",
  "sessions",
  "connections",
  "boundary",
] as const satisfies readonly (keyof OverviewReads)[]

/**
 * What the line says in place of "Nothing needs attention" when a read failed
 * and holds nothing, or undefined when nothing was missed: an empty list
 * would otherwise be said of layers nobody could look at.
 *
 * A failed layer says which on its own row, with Retry, so the line is
 * general. The day's failed sign-ins have no row: the one finding they make
 * is about guessing while sshd takes passwords, so their failure is missed
 * only then, and the line names them (a host with no sign-in record at all
 * would otherwise be amber for ever, on a page where every row reads).
 */
export function unreadLine(reads: OverviewReads): string | undefined {
  const missed = (read: Read<unknown>) => !read.closed && read.failed
  if (SHOWN_READS.some((key) => missed(reads[key]))) return "Not every layer could be read"
  if (missed(reads.attempts) && passwordsOn(reads.sshd.data))
    return "Failed sign-ins could not be read"
  return undefined
}

/** The intrusion engines as their own page reads them, from the overview's reads. */
export function engineStandings(reads: OverviewReads): EngineStanding[] {
  const standing = (base: EngineStanding, read: Read<unknown>): EngineStanding =>
    base.kind === "unknown" && read.failed
      ? { ...base, kind: "unread", tone: "warning", word: "not read", count: undefined }
      : base
  return [
    standing(fail2banStanding(reads.fail2ban.data), reads.fail2ban),
    standing(crowdsecStanding(reads.crowdsec.data), reads.crowdsec),
    standing(suricataStanding(reads.suricata.data, !reads.suricata.closed), reads.suricata),
  ]
}

/** Whether something bans an address that keeps failing: fail2ban or CrowdSec, doing its job. */
function somethingBans(engines: EngineStanding[]): boolean | undefined {
  const banning = engines.filter((engine) => engine.id !== "suricata")
  if (banning.some((engine) => engine.kind === "watching")) return true
  // Not known while a read is out or failed: nothing is said either way.
  if (banning.some((engine) => engine.kind === "unknown" || engine.kind === "unread"))
    return undefined
  return false
}

/** Whether sshd takes a password, from the settings it reported, as `sshReading` decides it. */
function passwordsOn(config: SSHDConfig | undefined): boolean | undefined {
  if (!config?.available) return undefined
  const reading = sshReading(config)
  return reading?.value !== "Keys only"
}

/**
 * Everything wrong across the layers, worst first, each with the one control
 * that fixes it. Only what somebody can act on: the expected state is never a
 * finding, and a read that is out or failed says nothing here (the Protection
 * table says it is unread). An empty list is the calm page.
 */
export function overviewFindings(reads: OverviewReads): OverviewFinding[] {
  const out: OverviewFinding[] = []
  const add = (finding: OverviewFinding) => out.push(finding)

  // The dashboard is root-equivalent: who can reach it outranks every other layer.
  const exposure = reads.exposure.data
  if (exposure?.grade === "open")
    add({
      id: "exposure.open",
      level: "critical",
      title: "The dashboard is open to the internet",
      text: "The dashboard admits every address on the internet before sign-in.",
      action: { label: "Restrict", href: FIX.allowlist },
    })
  else if (exposure?.grade === "public")
    add({
      id: "exposure.public",
      level: "warning",
      title: "The dashboard admits public addresses",
      text: "The dashboard admits public addresses; sign-in is all that stands in front of it.",
      action: { label: "Restrict", href: FIX.allowlist },
    })

  // sshd: the door that matters most.
  const sshd = reads.sshd.data
  const passwords = passwordsOn(sshd)
  if (sshd?.available) {
    const value = (key: string) => sshSettingValue(sshd, key)
    if (passwords && value("permitrootlogin") === "yes")
      add({
        id: "ssh.root-password",
        level: "critical",
        title: "Root can sign in with a password",
        text: "root can sign in over SSH with a password, so one guessed password is the whole server.",
        action: { label: "Change", href: FIX.sshSetting("permitrootlogin") },
      })
    if (passwords && value("permitemptypasswords") === "yes")
      add({
        id: "ssh.empty-passwords",
        level: "critical",
        title: "An account with no password can sign in",
        text: "sshd lets an account with an empty password sign in.",
        action: { label: "Change", href: FIX.sshSetting("permitemptypasswords") },
      })
  }

  // The firewall.
  const firewall = reads.firewall.data
  if (firewall && !firewall.available)
    add({
      id: "firewall.absent",
      level: "warning",
      title: "No firewall",
      text: "No firewall filters inbound traffic: every listening port is reachable.",
      action: { label: "Install", href: FIX.firewall },
    })
  else if (firewall && !firewall.enabled)
    add({
      id: "firewall.off",
      level: "critical",
      title: `${firewall.backend} is not enforcing`,
      text: `${firewall.backend} is installed and not enforcing: every listening port is reachable.`,
      action: { label: "Enable", href: FIX.firewall },
    })
  else if (firewall) {
    const inbound = firewall.policy?.incoming
    if (inbound && !refusesByDefault(inbound))
      add({
        id: "firewall.inbound-allow",
        level: "warning",
        title: `${firewall.backend} allows inbound by default`,
        text: `${firewall.backend} admits inbound traffic that no rule names.`,
        action: { label: "Change", href: FIX.firewall },
      })
    for (const opening of openings(firewall).filter((o) => o.anyone && o.danger))
      add({
        id: `firewall.open.${opening.key}`,
        level: "warning",
        title: `${opening.service ?? "Port"} ${opening.port ?? opening.key} is open to anyone`,
        text: `${firewall.backend} admits anyone to ${opening.service ?? "port"} ${opening.port ?? opening.key}. ${opening.danger}`,
        action: { label: "Review", href: FIX.firewall },
      })
  }

  // Intrusion prevention, said once: with passwords on, as the reason passwords matter.
  const engines = engineStandings(reads)
  const bans = somethingBans(engines)
  const keyed = (sshd?.keyedAccounts.length ?? 0) > 0
  if (passwords && bans === false)
    add({
      id: "ssh.passwords-unguarded",
      level: "warning",
      title: "Passwords are accepted and nothing bans guessing",
      text: "sshd accepts passwords and nothing bans an address that keeps guessing.",
      // Keys only is never offered to a server where nobody holds a key: it
      // would lock everybody out. Banning the guessers is the fix there.
      action: keyed
        ? { label: "Change", href: FIX.sshSetting("passwordauthentication") }
        : { label: "Install", href: FIX.intrusion() },
    })
  for (const engine of engines) {
    if (engine.kind === "stopped")
      add({
        id: `intrusion.stopped.${engine.id}`,
        level: "warning",
        title: `${engine.name} is not running`,
        text: `${engine.name} is installed and not running, so it bans nothing.`,
        action: { label: "Start", href: FIX.intrusion(engine.id) },
      })
    if (engine.kind === "failing")
      add({
        id: `intrusion.failing.${engine.id}`,
        level: "warning",
        title: `${engine.name} enforces nothing`,
        text: `${engine.name} runs and nothing turns its decisions into dropped traffic.`,
        action: { label: "Review", href: FIX.intrusion(engine.id) },
      })
  }
  const known = engines.every((engine) => engine.kind !== "unknown" && engine.kind !== "unread")
  const installed = engines.some((engine) => engine.kind !== "absent" && engine.kind !== "closed")
  if (known && !installed && !out.some((finding) => finding.id === "ssh.passwords-unguarded"))
    add({
      id: "intrusion.none",
      level: "notice",
      title: "No intrusion engine",
      text: "No intrusion engine watches for an address that keeps failing.",
      action: { label: "Install", href: FIX.intrusion() },
    })

  // The access boundary: each broken part, in its own sentence.
  for (const check of reads.boundary.data?.checks ?? [])
    if (check.state === "broken") add(boundaryFinding(check))

  // What happened: guessing that is actually landing on a password prompt,
  // and root holding a shell from the internet.
  const attempts = reads.attempts.data
  if (passwords && attempts && attempts.attempts >= ATTEMPTS_WORTH_A_LOOK)
    add({
      id: "logins.failed-day",
      level: "warning",
      title: `${attempts.attempts.toLocaleString()}${attempts.capped ? "+" : ""} failed sign-ins in the last day`,
      text: `From ${plural(attempts.addresses, "address", "addresses")}, while sshd accepts passwords.`,
      action: { label: "Review", href: FIX.failed },
    })
  const rootFrom = (reads.sessions.data ?? []).find(
    (session) =>
      session.user === "root" && session.isSsh && networkOf(session.from).kind === "internet",
  )
  if (rootFrom)
    add({
      id: "sessions.root-public",
      level: "warning",
      title: "root is signed in from a public address",
      text: `root holds a shell over SSH from ${rootFrom.from}, a public address.`,
      action: { label: "Review", href: FIX.logins },
    })

  return out
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => ORDER[a.finding.level] - ORDER[b.finding.level] || a.index - b.index)
    .map(({ finding }) => finding)
}

/** Each part of the boundary, said as what is wrong once it is broken. */
const BROKEN: Record<BoundaryCheck["id"], string> = {
  ingress: "The dashboard listens past Caddy",
  allowlist: "The allowlist does not admit this session",
  tailnet: "The tailnet path is down",
  ssh: "SSH does not answer for a tunnel",
  previews: "A preview is reachable past the tailnet",
}

/** A broken part of the boundary, in the backend's own sentence, with where it is mended. */
function boundaryFinding(check: BoundaryCheck): OverviewFinding {
  const where: Record<BoundaryCheck["id"], { label: string; href: string }> = {
    ingress: { label: "Review", href: FIX.dashboard },
    allowlist: { label: "Review", href: FIX.allowlist },
    tailnet: { label: "Review", href: FIX.vpn },
    ssh: { label: "Review", href: FIX.ssh },
    previews: { label: "Review", href: FIX.vpn },
  }
  return {
    id: `boundary.${check.id}`,
    // A dashboard socket on a routable address skips the allowlist's proxy.
    level: check.id === "ingress" || check.id === "allowlist" ? "critical" : "warning",
    title: BROKEN[check.id] ?? check.title,
    text: check.detail,
    action: where[check.id] ?? { label: "Review", href: FIX.dashboard },
  }
}

// ---------------------------------------------------------------------------
// The Protection table.

export type LayerId = "firewall" | "intrusion" | "ssh" | "access" | "signed-in" | "connections"

/** A fact in a layer's columns: plain words, or a name, a port or an address in mono. */
export type LayerFact = {
  text: string
  mono?: boolean
  /** A port, in the port hue the Configuration page gives one. */
  port?: boolean
  tone?: "warning" | "danger"
  /** A product's mark before it. */
  product?: string
  /** A program's name, drawn with its product's mark where it has one. */
  process?: boolean
}

export type LayerState =
  | { kind: "reading" }
  | { kind: "failed" }
  | { kind: "closed" }
  | {
      kind: "read"
      tone: DotTone
      word: string
      /** Who does the work: the firewall's backend, the engines, sshd and its listener. */
      through: LayerFact[]
      /** What it holds now: rules, bans, keys, sessions, sockets. */
      now: LayerFact[]
      /** Who it lets in: ports open to anyone, allowed ranges, where shells come from. */
      open: LayerFact[]
      /** Why the latest read failed, when this is the one before it. */
      stale?: Error
    }

export type Layer = { id: LayerId; name: string; href: string; state: LayerState }

export const LAYER_NAME: Record<LayerId, string> = {
  firewall: "Firewall",
  intrusion: "Intrusion prevention",
  ssh: "SSH",
  access: "Dashboard access",
  "signed-in": "Signed in",
  connections: "Connections",
}

export const LAYER_HREF: Record<LayerId, string> = {
  firewall: "/network/firewall",
  intrusion: "/security/intrusion",
  ssh: "/security/ssh",
  access: "/dashboard/configuration",
  "signed-in": "/security/logins",
  connections: "/network/connections",
}

function gate<T>(read: Read<T>, draw: (data: T) => LayerState): LayerState {
  if (read.closed) return { kind: "closed" }
  if (read.data !== undefined) return staled(draw(read.data), read.stale)
  return read.failed ? { kind: "failed" } : { kind: "reading" }
}

/** A drawn state marked as the last reading when the read after it failed. */
function staled(state: LayerState, stale: Error | undefined): LayerState {
  return stale && state.kind === "read" ? { ...state, stale } : state
}

const LOOPBACK = new Set(["127.0.0.1/32", "::1/128"])

export function firewallLayer(read: Read<FirewallStatus>): LayerState {
  return gate(read, (fw) => {
    if (!fw.available)
      return { kind: "read", tone: "warning", word: "none", through: [], now: [], open: [] }
    const rules = fw.rules.filter((rule) => !rule.ipv6).length
    const inbound = fw.policy?.incoming
    const now: LayerFact[] = [{ text: plural(rules, "rule") }]
    if (inbound)
      now.push({
        text: `${inbound} inbound`,
        tone: refusesByDefault(inbound) ? undefined : "warning",
      })
    const anyone = openings(fw).filter((o) => o.anyone)
    const open: LayerFact[] = anyone.map((o) => ({ text: o.port ?? o.key, port: true, mono: true }))
    return {
      kind: "read",
      tone: fw.enabled ? "running" : "danger",
      word: fw.enabled ? "enforcing" : "not enforcing",
      through: [{ text: fw.zone ? `${fw.backend} · ${fw.zone}` : fw.backend, mono: true }],
      now,
      // A firewall that does not enforce opens everything; naming its allow
      // rules then would read as if the rest were closed.
      open: fw.enabled ? open : [{ text: "every port", tone: "danger" }],
    }
  })
}

export function intrusionLayer(reads: OverviewReads): LayerState {
  const engines = engineStandings(reads)
  const f2b = reads.fail2ban
  const others = [reads.crowdsec, reads.suricata]
  // fail2ban is the engine every install offers; the row waits on it, and on
  // the others only while they are out.
  if (f2b.data === undefined && !f2b.failed) return { kind: "reading" }
  if (others.some((read) => !read.closed && !read.failed && read.data === undefined))
    return { kind: "reading" }
  const stale = [f2b, ...others].find((read) => read.stale)?.stale
  const present = engines.filter(
    (engine) => engine.kind !== "absent" && engine.kind !== "closed" && engine.kind !== "unread",
  )
  const unread = engines.filter((engine) => engine.kind === "unread")
  // Nothing known to be there and something unread: the layer is not known,
  // not empty.
  if (present.length === 0 && unread.length > 0) return { kind: "failed" }
  if (present.length === 0)
    return staled(
      { kind: "read", tone: "stopped", word: "none installed", through: [], now: [], open: [] },
      stale,
    )
  const watching = present.filter((engine) => engine.kind === "watching")
  const worst =
    present.find((engine) => engine.kind === "failing") ??
    present.find((engine) => engine.kind === "stopped") ??
    unread[0]
  // fail2ban's own count already names its jails beside what it holds.
  const now: LayerFact[] = []
  for (const engine of present)
    if (engine.count)
      now.push({ text: engine.id === "fail2ban" ? engine.count : `${engine.name} ${engine.count}` })
  return staled(
    {
      kind: "read",
      tone: worst ? worst.tone : "running",
      word: worst
        ? `${worst.name} ${worst.word}`
        : watching.length === 1
          ? "watching"
          : `${watching.length} watching`,
      through: present.map((engine) => ({ text: engine.name, product: engine.id })),
      now,
      open: [],
    },
    stale,
  )
}

export function sshLayer(read: Read<SSHDConfig>): LayerState {
  return gate(read, (config) => {
    const reading = sshReading(config)!
    if (!config.available)
      return {
        kind: "read",
        tone: "stopped",
        word: "no SSH server",
        through: [],
        now: [],
        open: [],
      }
    const keyed = config.keyedAccounts.reduce((n, account) => n + account.keys, 0)
    const through: LayerFact[] = [{ text: "sshd", mono: true }]
    if (config.socket?.unit) through.push({ text: config.socket.unit, mono: true })
    const ports = config.ports.length > 0 ? config.ports : ["22"]
    return {
      kind: "read",
      tone:
        reading.tone === "danger" ? "danger" : reading.tone === "warning" ? "warning" : "running",
      word: reading.value.toLowerCase(),
      through,
      now: [
        {
          text:
            config.keyedAccounts.length === 0
              ? "no key"
              : `${plural(keyed, "key")} · ${plural(config.keyedAccounts.length, "account")}`,
        },
      ],
      open: ports.map((port) => ({ text: port, port: true, mono: true })),
    }
  })
}

export function accessLayer(read: Read<Exposure>, boundary?: AccessBoundary): LayerState {
  return gate(read, (exposure) => {
    const ranges = exposure.allowlist.filter((cidr) => !LOOPBACK.has(cidr))
    // A list graded open with no /0 in it is one whose entries admit every
    // address between them (0.0.0.0/1 and 128.0.0.0/1): each is part of it.
    const everything = (cidr: string) => cidr.endsWith("/0")
    const split = exposure.grade === "open" && !ranges.some(everything)
    // An empty list is loopback to the backend (`DescribeExposure`), as the
    // configuration's own default is; only the grade says "anyone".
    const open: LayerFact[] =
      ranges.length === 0
        ? [{ text: "loopback only" }]
        : ranges.map((cidr) => ({
            text: cidr,
            mono: true,
            tone: split || everything(cidr) ? "danger" : undefined,
          }))
    const through: LayerFact[] = [{ text: "Caddy", product: "caddy" }]
    if (boundary?.caddyPort)
      through.push({ text: String(boundary.caddyPort), port: true, mono: true })
    const tone: DotTone =
      exposure.grade === "open" ? "danger" : exposure.grade === "public" ? "warning" : "running"
    return {
      kind: "read",
      tone,
      word:
        exposure.grade === "open"
          ? "anyone"
          : exposure.grade === "public"
            ? "public ranges"
            : "allowlisted",
      through,
      now: exposure.interfaces.map((name) => ({ text: name, mono: true })),
      open,
    }
  })
}

export function signedInLayer(read: Read<LoginSession[]>): LayerState {
  return gate(read, (sessions) => {
    if (sessions.length === 0)
      return { kind: "read", tone: "stopped", word: "nobody", through: [], now: [], open: [] }
    const users = [...new Set(sessions.map((session) => session.user))]
    const remote = sessions.filter((session) => session.isSsh)
    const from = [...new Set(remote.map((session) => session.from).filter(Boolean))]
    const rootPublic = remote.some(
      (session) => session.user === "root" && networkOf(session.from).kind === "internet",
    )
    return {
      kind: "read",
      // Somebody holding a shell is a fact, not a good thing: plain unless
      // it is root from the internet.
      tone: rootPublic ? "warning" : "notice",
      word: plural(sessions.length, "session"),
      through: users.map((user) => ({ text: user, mono: true })),
      now: [{ text: remote.length > 0 ? `${remote.length} over ssh` : "none over ssh" }],
      open: from.map((address) => ({
        text: address,
        mono: true,
        product: networkOf(address).product,
      })),
    }
  })
}

export function connectionsLayer(read: Read<Connections>): LayerState {
  return gate(read, (connections) => {
    const internet = connections.peers.filter((peer) => !peer.private)
    const programs = [...new Set(internet.flatMap((peer) => peer.processes))]
    return {
      kind: "read",
      tone: "notice",
      word: internet.length > 0 ? `${internet.length} from the internet` : "none from the internet",
      through: programs.map((name) => ({ text: name, mono: true, process: true })),
      now: [
        {
          text: `${plural(connections.peers.length, "address", "addresses")} · ${plural(connections.total, "socket")}`,
        },
      ],
      open: internet.slice(0, 3).map((peer) => ({ text: peer.address, mono: true })),
    }
  })
}

/**
 * The rows as they stand until every read has answered: each layer that
 * would read, or say it is unreadable, waits with its bones. The findings
 * above the table are not known until then, and a table drawn early was
 * pushed down by them the moment they landed (D11); only "administrators
 * only", which is known before anything is asked, is said at once.
 */
export function waitingLayers(layers: Layer[]): Layer[] {
  return layers.map((layer) =>
    layer.state.kind === "closed" ? layer : { ...layer, state: { kind: "reading" } },
  )
}

/** The Protection table's rows, in the order a connection meets them. */
export function protectionLayers(reads: OverviewReads): Layer[] {
  const states: Record<LayerId, LayerState> = {
    firewall: firewallLayer(reads.firewall),
    intrusion: intrusionLayer(reads),
    ssh: sshLayer(reads.sshd),
    access: accessLayer(reads.exposure, reads.boundary.data),
    "signed-in": signedInLayer(reads.sessions),
    connections: connectionsLayer(reads.connections),
  }
  return (Object.keys(states) as LayerId[]).map((id) => ({
    id,
    name: LAYER_NAME[id],
    href: LAYER_HREF[id],
    state: states[id],
  }))
}
