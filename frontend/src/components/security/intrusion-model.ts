import { grouped, plural } from "@/lib/format"
import type {
  BlockedEntry,
  BlocksView,
  CrowdSecView,
  Fail2banFault,
  Fail2banInstall,
  Fail2banJail,
  JailPolicy,
  SuricataView,
} from "@/lib/types"
import type { DotTone } from "@/components/status-dot"
import { ENFORCEMENT, enforcementOf } from "@/components/security/enforcement"
import { heldBy } from "@/components/security/blocks"

/**
 * What the Intrusion page says about its three engines before it draws
 * anything: which of them is there, what each is doing in a word, which views
 * the strip carries, the findings over the Overview and the one state the
 * identity line carries. Kept apart from React so it is tested in
 * `bun test src`.
 */

export type EngineId = "fail2ban" | "crowdsec" | "suricata"
export type IntrusionTab = "overview" | EngineId | "log"

export const ENGINES: readonly EngineId[] = ["fail2ban", "crowdsec", "suricata"]
export const INTRUSION_TABS: readonly IntrusionTab[] = ["overview", ...ENGINES, "log"]

export const ENGINE_NAME: Record<EngineId, string> = {
  fail2ban: "fail2ban",
  crowdsec: "CrowdSec",
  suricata: "Suricata",
}

/** What each engine reads, under its name on the Overview's engine cards. */
export const ENGINE_READS: Record<EngineId, string> = {
  fail2ban: "the logs",
  crowdsec: "logs and peers",
  suricata: "the packets",
}

export type Fail2banStatus = {
  available: boolean
  running: boolean
  jails: Fail2banJail[]
  error?: string
  /** The client's version, "1.0.2". */
  version?: string
  /** When the service last started. */
  since?: string
  /** Where fail2ban writes its own log: a path, or SYSTEMD-JOURNAL, SYSLOG. */
  logTarget?: string
  /** Why an installed fail2ban is not answering. */
  fault?: Fail2banFault
  /** How it comes onto this host, where it is missing. */
  install?: Fail2banInstall
}

/** The three reads, each absent until it has answered. */
export type EngineReads = {
  fail2ban?: Fail2banStatus
  crowdsec?: CrowdSecView
  suricata?: SuricataView
  /** Suricata's read is an administrator's: without it the engine is not asked after. */
  admin: boolean
  /** The engines whose read failed: answered, and not with what the engine holds. */
  failed?: Partial<Record<EngineId, boolean>>
}

export type EngineStanding = {
  id: EngineId
  name: string
  /**
   * `absent` is not installed, `stopped` is installed and not running,
   * `failing` runs and protects nothing, `watching` is doing its job,
   * `closed` is a read this account may not make, `unread` is a read that
   * failed, and `unknown` has not answered yet.
   */
  kind: "unknown" | "unread" | "closed" | "absent" | "stopped" | "failing" | "watching"
  tone: DotTone
  /** The state as the word a `Status` carries. */
  word: string
  /** What it holds right now: "2 banned now", "8 decisions", "214 alerts". */
  count?: string
  /**
   * The count's headline, apart: its figure and what it counts ("2", "banned
   * now"), and what else the count says ("1 jail"). An engine card draws the
   * figure at the figure's size. `atLeast` marks a figure that is only the
   * floor of a cut list, drawn with a "+".
   */
  figure?: { value: number; unit: string; more?: string; atLeast?: boolean }
}

const VERDICT_TONE = {
  ok: "running",
  notice: "notice",
  warning: "warning",
  critical: "danger",
} as const

export function fail2banStanding(status: Fail2banStatus | undefined): EngineStanding {
  const base = { id: "fail2ban" as const, name: ENGINE_NAME.fail2ban }
  if (!status) return { ...base, kind: "unknown", tone: "unknown", word: "reading" }
  if (!status.available) return { ...base, kind: "absent", tone: "unknown", word: "not installed" }
  if (!status.running)
    return { ...base, kind: "stopped", tone: "warning", word: fail2banSilentWord(status) }
  const banned = status.jails.reduce((n, jail) => n + jail.currentlyBanned, 0)
  const jails = plural(status.jails.length, "jail")
  // Running with no jail, or with every jail reading nothing, bans nobody.
  if (status.jails.length === 0 || status.jails.every(readsNothing))
    return {
      ...base,
      kind: "failing",
      tone: "danger",
      word: status.jails.length === 0 ? "no jail" : "reads nothing",
      count: jails,
    }
  return {
    ...base,
    kind: "watching",
    tone: "running",
    word: "running",
    count: `${grouped(banned)} banned now · ${jails}`,
    figure: { value: banned, unit: "banned now", more: jails },
  }
}

/**
 * An installed fail2ban whose status could not be read, in a word: a unit
 * systemd says is up is not answering, which is not the same as not running
 * and is not mended by Start.
 */
export function fail2banSilentWord(status: Fail2banStatus): string {
  const unit = status.fault?.unit
  return unit === "active" || unit === "activating" || unit === "reloading"
    ? "not answering"
    : "not running"
}

/**
 * A jail's state on its line, from the worst thing true of it: fail2ban would
 * not report on it, it reads nothing, it holds addresses, or it is watching.
 * A jail fail2ban would not report on read "watching" with its counts at 0.
 */
export function jailState(jail: Fail2banJail): {
  tone: "danger" | "warning" | "running"
  word: string
} {
  if (jail.error) return { tone: "warning", word: "not answering" }
  if (readsNothing(jail)) return { tone: "danger", word: "reads nothing" }
  if (jail.currentlyBanned > 0)
    return { tone: "warning", word: `${grouped(jail.currentlyBanned)} banned now` }
  return { tone: "running", word: "watching" }
}

/** A jail every file of which this host does not keep: running, and banning nobody. */
export function readsNothing(jail: Fail2banJail): boolean {
  if (jail.error) return false
  const missing = jail.missing?.length ?? 0
  return missing > 0 && missing >= jail.fileList.length
}

export function crowdsecStanding(view: CrowdSecView | undefined): EngineStanding {
  const base = { id: "crowdsec" as const, name: ENGINE_NAME.crowdsec }
  if (!view) return { ...base, kind: "unknown", tone: "unknown", word: "reading" }
  if (!view.installed) return { ...base, kind: "absent", tone: "unknown", word: "not installed" }
  const state = enforcementOf(view)
  const words = ENFORCEMENT[state]
  const bouncers = view.bouncers?.length ?? 0
  const count = `${crowdsecDecisionCount(view)} · ${plural(bouncers, "bouncer")}`
  const total = crowdsecDecisionTotal(view)
  const figure = {
    value: total.value,
    atLeast: total.atLeast,
    unit: total.value === 1 && !total.atLeast ? "decision" : "decisions",
    more: plural(bouncers, "bouncer"),
  }
  if (state === "stopped")
    return { ...base, kind: "stopped", tone: "warning", word: words.label, count, figure }
  if (words.verdict === "critical")
    return { ...base, kind: "failing", tone: "danger", word: words.label, count, figure }
  return {
    ...base,
    kind: "watching",
    tone: VERDICT_TONE[words.verdict],
    word: words.label,
    count,
    figure,
  }
}

/**
 * Every decision in force, in words. The listed ones are this server's and
 * the manual ones, cut at the newest few hundred; the engine's own count by
 * origin, where it was read, holds the community blocklist and the lists as
 * well, which are most of what CrowdSec refuses on a host that has them.
 */
export function crowdsecDecisionCount(view: CrowdSecView): string {
  const total = crowdsecDecisionTotal(view)
  if (total.atLeast) return `${grouped(total.value)}+ decisions`
  return plural(total.value, "decision")
}

/**
 * The same total as a figure, and whether it is only the floor of a cut list
 * (`atLeast`, drawn "500+"), so an engine card's headline and its words agree.
 */
export function crowdsecDecisionTotal(view: CrowdSecView): { value: number; atLeast: boolean } {
  const c = view.counts
  if (c) {
    const total = c.local + c.manual + c.community + c.lists + c.other
    return { value: Math.max(total, view.decisions.length), atLeast: false }
  }
  return { value: view.decisions.length, atLeast: view.decisionsCapped === true }
}

export function suricataStanding(view: SuricataView | undefined, admin: boolean): EngineStanding {
  const base = { id: "suricata" as const, name: ENGINE_NAME.suricata }
  if (!admin) return { ...base, kind: "closed", tone: "unknown", word: "administrators only" }
  if (!view) return { ...base, kind: "unknown", tone: "unknown", word: "reading" }
  if (!view.installed) return { ...base, kind: "absent", tone: "unknown", word: "not installed" }
  const count = `${plural(view.scanned, "alert")} scanned`
  const figure = {
    value: view.scanned,
    unit: view.scanned === 1 ? "alert scanned" : "alerts scanned",
  }
  if (!view.active)
    return { ...base, kind: "stopped", tone: "warning", word: "not running", count, figure }
  return {
    ...base,
    kind: "watching",
    tone: "running",
    word: view.mode === "ips" ? "can drop" : "only reads",
    count,
    figure,
  }
}

/**
 * What an engine's card says where it has no figure to draw, as one short
 * phrase rather than a bare dash: that it is not on this host, that it is not
 * this reader's, what a stopped fail2ban means, where to look for why a read
 * failed or why a running fail2ban is silent, and how many jails a fail2ban
 * that protects nothing has. Nothing while it is still being read.
 */
export function engineNote(engine: EngineStanding): string | undefined {
  switch (engine.kind) {
    case "unknown":
      return undefined
    case "absent":
      return "not on this server"
    case "closed":
      return "administrators only"
    case "unread":
      return "open it to see why"
    case "stopped":
      if (engine.id === "fail2ban")
        return engine.word === "not answering" ? "open it to see why" : "bans nobody while stopped"
      break
    case "failing":
      // "no jail" beside the name and "0 jails" under it said one thing twice.
      if (engine.id === "fail2ban" && engine.word === "no jail") return "bans nobody without a jail"
  }
  return engine.count ?? "—"
}

/** An engine whose read failed: it is not known to be absent, stopped or working. */
function unread(standing: EngineStanding): EngineStanding {
  return { id: standing.id, name: standing.name, kind: "unread", tone: "warning", word: "not read" }
}

export function standings(reads: EngineReads): EngineStanding[] {
  const all = [
    fail2banStanding(reads.fail2ban),
    crowdsecStanding(reads.crowdsec),
    suricataStanding(reads.suricata, reads.admin),
  ]
  return all.map((standing) =>
    standing.kind === "unknown" && reads.failed?.[standing.id] ? unread(standing) : standing,
  )
}

/**
 * Whether an engine is on this host: yes once it answered with anything but
 * "not installed" (a read that failed is not evidence it is gone), no when
 * it is not or this account may not ask, and not yet known while it reads.
 */
export function installed(engine: EngineStanding): boolean | undefined {
  if (engine.kind === "unknown") return undefined
  return engine.kind !== "absent" && engine.kind !== "closed"
}

/**
 * An old address's view where it now lives: `?tab=blocked` was the merged
 * list's own view, which is the Overview's main table now, and `?tab=jails`
 * fail2ban's jails. Anything else that is not a view opens the Overview.
 */
export function tabFor(requested: string | null | undefined): IntrusionTab {
  if (requested === "blocked") return "overview"
  if (requested === "jails") return "fail2ban"
  if (requested && (INTRUSION_TABS as readonly string[]).includes(requested))
    return requested as IntrusionTab
  return "overview"
}

/**
 * The views the strip carries. The Overview always; an engine's view when it
 * is installed (an engine that is not is one of the Overview's engine cards,
 * with its way to install it, not a tab with an empty page); the log
 * when any engine is; and whatever the address asks for, so a link to an
 * engine that is not installed opens its install step.
 *
 * While an engine's read is out the strip carries what it carried the last
 * time the page knew (`remembered`), so it holds still as the reads land on
 * the host it was opened on before (D11).
 */
export function visibleTabs(
  all: EngineStanding[],
  shown: IntrusionTab,
  remembered: readonly EngineId[],
): IntrusionTab[] {
  const present = all.map((engine) => installed(engine) ?? remembered.includes(engine.id))
  const tabs: IntrusionTab[] = ["overview"]
  all.forEach((engine, i) => {
    if (present[i] || shown === engine.id) tabs.push(engine.id)
  })
  if (present.some(Boolean) || shown === "log") tabs.push("log")
  return tabs
}

/** The engines this host has, once every read has answered; nothing until then. */
export function presentEngines(all: EngineStanding[]): EngineId[] | undefined {
  if (all.some((engine) => installed(engine) === undefined)) return undefined
  return all.filter((engine) => installed(engine)).map((engine) => engine.id)
}

/**
 * The page's one state, the worst thing true of its engines: one that runs
 * and protects nothing, then one that is stopped, then none at all, and
 * otherwise how many are watching. Nothing until every engine has answered.
 */
export function posture(all: EngineStanding[]): { tone: DotTone; label: string } | undefined {
  if (all.some((engine) => engine.kind === "unknown")) return undefined
  const failing = all.filter((engine) => engine.kind === "failing")
  if (failing.length > 0) return { tone: "danger", label: `${failing[0].name} ${failing[0].word}` }
  const unreadable = all.filter((engine) => engine.kind === "unread")
  if (unreadable.length > 0)
    return {
      tone: "warning",
      label:
        unreadable.length === 1
          ? `${unreadable[0].name} not read`
          : `${unreadable.length} engines not read`,
    }
  const stopped = all.filter((engine) => engine.kind === "stopped")
  // One engine says its own word: a fail2ban whose unit is up is "not answering".
  if (stopped.length === 1)
    return { tone: "warning", label: `${stopped[0].name} ${stopped[0].word}` }
  if (stopped.length > 1) return { tone: "warning", label: `${stopped.length} engines not running` }
  const watching = all.filter((engine) => engine.kind === "watching")
  if (watching.length === 0) return { tone: "stopped", label: "No engine installed" }
  return { tone: "running", label: `${plural(watching.length, "engine")} watching` }
}

/** What fail2ban's fault lets the page offer: Start, point a jail at the journal, or neither. */
export type Fail2banRemedy =
  { kind: "start" } | { kind: "journal"; jail: string } | { kind: "none" }

/**
 * Why an installed fail2ban is silent, from the server's reading of its unit
 * and its journal (`Fail2banStatus.fault`): a jail on a log this host does
 * not keep (Debian 12 and Ubuntu 22.04 as shipped, on a host with no
 * rsyslog), a configuration that does not load, a stopped service, or a
 * running one whose socket would not answer. The client's own words are
 * evidence, never the headline.
 */
export function fail2banFault(fault: Fail2banFault | undefined): {
  title: string
  detail: string
  remedy: Fail2banRemedy
} {
  const unit = fault?.unit
  const stopped = unit === "inactive" || unit === "failed" || unit === "deactivating"
  if (fault?.reason === "missing-log" && fault.jail)
    return {
      title: `fail2ban will not start: the ${fault.jail} jail's log is missing`,
      detail: fault.journal
        ? "This host logs to the journal only. Reading the journal fixes it."
        : "Point the jail at a log this host keeps.",
      remedy: fault.journal ? { kind: "journal", jail: fault.jail } : { kind: "none" },
    }
  if (fault?.reason === "config")
    return {
      title: "fail2ban's configuration does not load",
      detail: fault.said ?? "Its service journal says where.",
      remedy: { kind: "none" },
    }
  if (fault?.reason === "permission")
    return {
      title: "fail2ban refused the dashboard's client",
      detail: "Its socket would not let the client in.",
      remedy: { kind: "none" },
    }
  if (stopped)
    return {
      title: unit === "failed" ? "fail2ban stopped on an error" : "fail2ban is stopped",
      detail: "Nothing bans repeated failures while it is.",
      remedy: { kind: "start" },
    }
  if (unit === "active" || unit === "activating")
    return {
      title: "fail2ban is running and not answering",
      detail: "Its service is up and its socket gave no answer.",
      remedy: { kind: "none" },
    }
  return {
    title: "fail2ban is not answering",
    detail: "Nothing bans repeated failures until it does.",
    remedy: { kind: "none" },
  }
}

/** A span of seconds in words: "10 min", "2 h", "1 day", "forever" for a negative one. */
export function spanWords(seconds: number | undefined): string | undefined {
  if (seconds === undefined || seconds === 0) return undefined
  if (seconds < 0) return "forever"
  if (seconds < 60) return `${seconds} s`
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`
  if (seconds < 86_400) {
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.round((seconds % 3600) / 60)
    return minutes ? `${hours} h ${minutes} min` : `${hours} h`
  }
  const days = Math.round(seconds / 86_400)
  return days === 1 ? "1 day" : `${days} days`
}

/** A jail's policy in words: "5 in 10 min, 2 h ban"; nothing where it was not read. */
export function policyWords(jail: Pick<Fail2banJail, "maxRetry" | "findTime" | "banTime">) {
  const within = spanWords(jail.findTime)
  const ban = spanWords(jail.banTime)
  if (!jail.maxRetry || !within || !ban) return undefined
  return `${jail.maxRetry} in ${within}, ${ban === "forever" ? "banned for good" : `${ban} ban`}`
}

/** A policy can have several warnings. Only the one naming maxretry gets its limits. */
export function policyFindingTitle(
  finding: JailPolicy["findings"][number],
  values: JailPolicy["values"] | undefined,
) {
  if (finding.level === "critical") return "Its bans do not stop the traffic"
  if (!Array.isArray(values)) return "Jail policy"
  const retry = values.find((value) => value.key === "maxretry" && value.drift)
  if (
    /\bmaxretry\b/i.test(finding.text) &&
    retry?.dropIn &&
    /^\d+$/.test(retry.running) &&
    /^\d+$/.test(retry.dropIn)
  ) {
    return `${plural(Number(retry.running), "attempt")} now, ${grouped(Number(retry.dropIn))} after restart`
  }
  return "Jail policy"
}

/** What a jail reads: its files, or "journal" and the match. */
export function watchWords(jail: Fail2banJail): { text: string; journal: boolean } {
  if (jail.journalMatch) return { text: jail.journalMatch, journal: true }
  if (jail.fileList.length === 0) return { text: "nothing named", journal: false }
  return { text: jail.fileList.join(", "), journal: false }
}

/** Whether a jail watches sshd: by its name, its journal match or the file it reads. */
function watchesSSH(jail: Fail2banJail): boolean {
  return (
    /ssh/i.test(jail.name) ||
    /sshd|ssh\.service/.test(jail.journalMatch ?? "") ||
    jail.fileList.some((file) => /auth\.log|\/secure$/.test(file))
  )
}

/** What the Overview's findings are read from. */
export type IntrusionFacts = {
  engines: EngineStanding[]
  fail2ban?: Fail2banStatus
  blocks?: BlocksView
  /** The address this browser reaches the dashboard from. */
  client?: string
  /** sshd's PasswordAuthentication is on, where the account may read it. */
  sshPasswords?: boolean
}

export type IntrusionRemedy =
  | Fail2banRemedy
  | { kind: "tab"; tab: IntrusionTab }
  | { kind: "href"; href: string }
  | { kind: "release"; entry: BlockedEntry }

export type IntrusionFinding = {
  id: string
  level: "critical" | "warning" | "notice"
  title: string
  detail: string
  label: string
  remedy: IntrusionRemedy
}

/**
 * The Overview's findings, each one somebody can act on and each with the
 * control that fixes it. None is drawn for the expected state, and none
 * until the reads it rests on have answered.
 */
export function intrusionFindings(facts: IntrusionFacts): IntrusionFinding[] {
  const found: IntrusionFinding[] = []
  const { engines, fail2ban, blocks, client } = facts
  const by = Object.fromEntries(engines.map((engine) => [engine.id, engine])) as Record<
    EngineId,
    EngineStanding
  >

  // The reader's own address held: the one finding about the reader, and
  // the most urgent, since the next ban may be the session.
  if (client && blocks) {
    const { same, inside } = heldBy(client, blocks)
    const holding = same ?? inside[0]
    if (holding)
      found.push({
        id: "own-address",
        level: "critical",
        title: "Your address is blocked",
        detail: `${client} is held by ${holding.sources.map(holderWords).join(", ")}.`,
        label: "Release",
        remedy: { kind: "release", entry: holding },
      })
  }

  if (engines.every((engine) => installed(engine) === false))
    found.push({
      id: "no-engine",
      level: "warning",
      title: "No intrusion prevention is installed",
      detail: "Nothing bans an address that keeps failing at SSH.",
      label: "Install fail2ban",
      remedy: { kind: "tab", tab: "fail2ban" },
    })

  if (by.fail2ban.kind === "stopped" && fail2ban) {
    const fault = fail2banFault(fail2ban.fault)
    found.push({
      id: "fail2ban-stopped",
      level: "warning",
      title: fault.title,
      detail: fault.detail,
      label:
        fault.remedy.kind === "start"
          ? "Start"
          : fault.remedy.kind === "journal"
            ? "Read the journal"
            : "Open",
      remedy: fault.remedy.kind === "none" ? { kind: "tab", tab: "fail2ban" } : fault.remedy,
    })
  }

  if (fail2ban?.running) {
    for (const jail of fail2ban.jails) {
      const page = `/security/intrusion/jails/${encodeURIComponent(jail.name)}`
      if (readsNothing(jail))
        found.push({
          id: `jail-missing-${jail.name}`,
          level: "critical",
          title: `The ${jail.name} jail reads nothing`,
          detail: `${jail.missing!.join(", ")} is not on this host, so it bans nobody.`,
          label: "Read the journal",
          remedy: { kind: "journal", jail: jail.name },
        })
      else if (jail.missesSessions)
        found.push({
          id: `jail-sessions-${jail.name}`,
          level: "warning",
          title: `The ${jail.name} jail misses sshd-session`,
          detail: "This OpenSSH logs failed logins as sshd-session, which its match leaves out.",
          label: "Open",
          remedy: { kind: "href", href: page },
        })
      else if (jail.error)
        found.push({
          id: `jail-error-${jail.name}`,
          level: "warning",
          title: `fail2ban would not report on ${jail.name}`,
          detail: jail.error,
          label: "Open",
          remedy: { kind: "href", href: page },
        })
    }
  }

  if (by.crowdsec.kind === "failing")
    found.push({
      id: "crowdsec-unenforced",
      level: "critical",
      title: "CrowdSec decides and nothing enforces it",
      detail: "Its decisions block no one until a bouncer drops them.",
      label: "Open",
      remedy: { kind: "tab", tab: "crowdsec" },
    })

  const sshJail = fail2ban?.running && fail2ban.jails.some(watchesSSH)
  const crowdsecWatching = by.crowdsec.kind === "watching"
  if (facts.sshPasswords && fail2ban && !sshJail && !crowdsecWatching)
    found.push({
      id: "ssh-passwords",
      level: "warning",
      title: "SSH takes passwords and no jail watches it",
      detail: "Guessing goes on for as long as anybody likes.",
      label: "Turn off passwords",
      remedy: { kind: "href", href: "/security/ssh?setting=passwordauthentication" },
    })

  return found
}

/** One hold as words: "the sshd jail", "CrowdSec", "firewall rule 3". */
export function holderWords(source: BlockedEntry["sources"][number]): string {
  switch (source.engine) {
    case "fail2ban":
      return `the ${source.ref} jail`
    case "crowdsec":
      return source.community ? "CrowdSec's community list" : "CrowdSec"
    case "firewall":
      return `firewall rule ${source.ref}`
  }
}
