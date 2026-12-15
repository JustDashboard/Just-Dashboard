import type { CrowdSecView } from "@/lib/types"
import { plural, relativeTime } from "@/lib/format"

export type Decision = CrowdSecView["decisions"][number]
export type CrowdSecAlert = CrowdSecView["alerts"][number]

/**
 * What a finding's button does. The view maps each to its request, so the
 * findings are a pure function of the reading and can be tested here.
 */
export type CrowdSecFix =
  | { kind: "start" }
  | { kind: "restart"; unit: string }
  | { kind: "read-log"; service: string; label: "Read" | "Install" }
  | { kind: "hub-upgrade" }
  | { kind: "install"; pkg: string }
  | { kind: "release"; ids: number[] }

export type CrowdSecFinding = {
  id: string
  level: "critical" | "warning" | "notice"
  title: string
  detail: string
  fix?: CrowdSecFix
}

/**
 * "in 3h", "in 40m", "in 364d": when a decision ends, in its largest unit, as
 * an age is read (`ago`); the cell's title holds the instant. A second unit
 * ticked under the reading and made the column as wide as its widest end
 * ("in 39m 58s", "in 364d 23h"), which a phone's table took from the address
 * beside it until 255.255.255.255 was cut to an ellipsis.
 */
export function untilWords(until?: string): string {
  if (!until) return "—"
  const words = relativeTime(until)
  const amount = words.split(" ")[0]
  if (words.endsWith(" from now")) return `in ${amount}`
  if (words.endsWith(" ago")) return `${amount} ago`
  return words
}

/** Who a decision came from, in words. */
export function originWords(origin: string): string {
  const o = origin.toLowerCase()
  if (o === "crowdsec") return "this server"
  if (o === "cscli" || o === "cscli-import") return "by hand"
  if (o === "console") return "the console"
  if (o === "capi") return "community"
  if (o.startsWith("lists:")) return `list ${origin.slice("lists:".length)}`
  if (o === "lists") return "a list"
  if (o === "appsec") return "AppSec"
  return origin
}

/** The origin a decision filters under. */
export type OriginFilter = "all" | "here" | "manual" | "lists"

export function originGroup(origin: string): Exclude<OriginFilter, "all"> {
  const o = origin.toLowerCase()
  if (o === "cscli" || o === "cscli-import" || o === "console") return "manual"
  if (o === "capi" || o.startsWith("lists")) return "lists"
  return "here"
}

/** What a decision names: an address, a range, a country, a network. */
export function scopeWord(scope: string): string | undefined {
  switch (scope.toLowerCase()) {
    case "ip":
      return undefined
    case "range":
      return "range"
    case "country":
      return "country"
    case "as":
      return "network"
    default:
      return scope.toLowerCase()
  }
}

/** The decisions a search and an origin keep, in the order they came. */
export function filterDecisions(
  decisions: Decision[],
  origin: OriginFilter,
  query: string,
): Decision[] {
  const q = query.trim().toLowerCase()
  return decisions.filter((d) => {
    if (origin !== "all" && originGroup(d.origin) !== origin) return false
    if (!q) return true
    return [d.value, d.scenario, d.country, d.as, d.type]
      .filter(Boolean)
      .some((field) => field!.toLowerCase().includes(q))
  })
}

/**
 * A release the server answered with 409 `decision_gone`: the decision expired
 * or was released by somebody else meanwhile. The address is not banned by
 * it, which is what the reader asked for, so it is said rather than failed.
 */
export function decisionGone(err: unknown): boolean {
  return (
    typeof err === "object" && err !== null && (err as { code?: unknown }).code === "decision_gone"
  )
}

/**
 * Releases each decision in turn and counts what came of it: released, gone
 * already, or the first refusal. It goes on past a refusal, so one decision
 * the server would not release does not leave the rest in force, and the
 * reader is told what was released as well as what was not.
 */
export async function releaseEach(
  ids: readonly (number | string)[],
  release: (id: number | string) => Promise<unknown>,
): Promise<{ released: number; gone: number; error?: unknown }> {
  let released = 0
  let gone = 0
  let error: unknown
  for (const id of ids) {
    try {
      await release(id)
      released++
    } catch (err) {
      if (decisionGone(err)) gone++
      else if (error === undefined) error = err
    }
  }
  return { released, gone, error }
}

/** What a release of an address's decisions says once each has answered. */
export function releaseWords(value: string, released: number, gone: number): string {
  if (released === 0) return `${value} was no longer banned`
  if (gone > 0)
    return `${value} released; ${plural(gone, "decision was", "decisions were")} already gone`
  return `${value} released`
}

/** The alerts this server's own scenarios raised: a ban by hand is not one. */
export function detections(alerts: CrowdSecAlert[]): CrowdSecAlert[] {
  return alerts.filter((a) => !a.manual && !a.scenario.startsWith("manual "))
}

/** The community and the lists, as the one line the decisions table opens on. */
export function blocklistLine(view: CrowdSecView): string | undefined {
  const c = view.counts
  if (!c || c.community + c.lists === 0) return undefined
  const parts: string[] = []
  if (c.community > 0)
    parts.push(`${c.community.toLocaleString("en")} from the community blocklist`)
  if (c.lists > 0) {
    const from = c.listNames.length > 0 ? c.listNames.join(", ") : "subscribed lists"
    parts.push(`${c.lists.toLocaleString("en")} from ${from}`)
  }
  return `Also in force and not listed: ${parts.join(" and ")}.`
}

const RESTARTABLE = new Set(["stale", "degraded"])

/**
 * What is wrong with this CrowdSec and what to do about each, worst first.
 * Only what somebody can act on: the expected state says nothing.
 */
export function crowdsecFindings(view: CrowdSecView): CrowdSecFinding[] {
  if (!view.installed) return []
  const out: CrowdSecFinding[] = []
  const yours = view.yours ?? []
  if (yours.length > 0) {
    const decision = view.decisions.find((d) => d.id === yours[0])
    out.push({
      id: "yours",
      level: "critical",
      title: `A decision bans the address you are using`,
      detail: decision
        ? `${decision.value} is banned by ${originWords(decision.origin)} (${decision.scenario}); where a bouncer enforces it, your next request is dropped.`
        : "Where a bouncer enforces it, your next request is dropped.",
      fix: { kind: "release", ids: yours },
    })
  }
  if (!view.active) {
    out.push({
      id: "stopped",
      level: "warning",
      title: "CrowdSec is installed and not running",
      detail: "Nothing new is decided and no bouncer can pull while it is stopped.",
      fix: { kind: "start" },
    })
    return out
  }
  if (view.lapi && !view.lapi.reachable) {
    out.push({
      id: "lapi",
      level: "critical",
      title: "CrowdSec's local API does not answer",
      detail: view.lapi.error
        ? `cscli could not reach it${view.lapi.url ? ` at ${view.lapi.url}` : ""}: ${view.lapi.error}`
        : "cscli could not reach it, so bouncers cannot pull decisions.",
      fix: { kind: "restart", unit: "crowdsec" },
    })
  }
  const e = view.enforcement
  if (e) {
    const firewall = e.bouncers.find((b) => b.kind === "firewall")
    if (e.state === "unenforced") {
      out.push({
        id: "enforcement",
        level: "critical",
        title: "No bouncer enforces the decisions",
        detail:
          "Every decision is recorded and nothing drops its traffic. The firewall bouncer, crowdsec-firewall-bouncer, drops it for every port.",
        fix: { kind: "install", pkg: "crowdsec-firewall-bouncer" },
      })
    } else if (RESTARTABLE.has(e.state)) {
      out.push({
        id: "enforcement",
        level: "critical",
        title:
          e.state === "stale"
            ? "No bouncer is pulling decisions"
            : "The firewall bouncer is pulling and nothing is dropped",
        detail: e.summary,
        fix: firewall?.unit ? { kind: "restart", unit: firewall.unit } : undefined,
      })
    } else if (e.state === "partial") {
      out.push({
        id: "enforcement",
        level: "warning",
        title: "Only HTTP through the proxy is protected",
        detail:
          "The proxy bouncers drop what passes through them; SSH and every other port are not covered. The firewall bouncer covers them.",
        fix: { kind: "install", pkg: "crowdsec-firewall-bouncer" },
      })
    }
  }
  const mode = view.firewallMode
  if (mode?.missing) {
    out.push({
      id: "firewall-mode",
      level: "critical",
      title: `The firewall bouncer drives ${mode.mode} and ${mode.missing} is not installed`,
      detail: `${mode.config} sets mode: ${mode.mode}; without ${mode.missing} the bouncer installs nothing.`,
      fix: { kind: "install", pkg: mode.missing === "nft" ? "nftables" : mode.missing },
    })
  }
  for (const gap of view.logGaps ?? []) {
    out.push(
      gap.problem === "unread"
        ? {
            id: `log-${gap.service}`,
            level: "warning",
            title: `CrowdSec does not read the ${gap.service} log`,
            detail: `${gap.log} is on this server and no acquisition names it, so nothing in it is detected.`,
            fix: { kind: "read-log", service: gap.service, label: "Read" },
          }
        : {
            id: `log-${gap.service}`,
            level: "warning",
            title: `The ${gap.service} log is read without its parser`,
            detail: `${gap.collection} is not installed, so the lines CrowdSec reads from ${gap.log} match nothing.`,
            fix: { kind: "read-log", service: gap.service, label: "Install" },
          },
    )
  }
  const outdated = (view.hub?.attention ?? []).filter((item) => item.status === "outdated")
  if (outdated.length > 0) {
    out.push({
      id: "hub",
      level: "notice",
      title: `${plural(outdated.length, "hub item is", "hub items are")} out of date`,
      detail: `${outdated.map((item) => item.name).join(", ")}: newer parsers and scenarios are on the hub.`,
      fix: { kind: "hub-upgrade" },
    })
  }
  return out
}

/** The engine's facts, in the order its line says them. */
export function crowdsecFacts(view: CrowdSecView): { key: string; text: string; mono?: boolean }[] {
  const facts: { key: string; text: string; mono?: boolean }[] = []
  if (view.version) facts.push({ key: "version", text: `v${view.version}`, mono: true })
  if (view.lapi?.url)
    facts.push({ key: "lapi", text: view.lapi.url.replace(/^https?:\/\//, ""), mono: true })
  if (view.console) {
    facts.push({
      key: "console",
      text: !view.console.registered
        ? "offline: no community blocklist"
        : view.console.enrolledKnown
          ? view.console.enrolled
            ? "enrolled in the console"
            : "not enrolled in the console"
          : "shares with the community",
    })
  }
  return facts
}
