import type { SuricataSignature, SuricataView } from "@/lib/types"
import { bytes, plural } from "@/lib/format"

export type SuricataAlert = SuricataView["alerts"][number]

/** Rules older than this are stale: ET Open publishes daily. */
export const STALE_RULE_DAYS = 7
/** A capture dropping more than this share of what the kernel saw is losing alerts. */
export const DROP_SHARE = 0.01
/** An eve.json past this size with nothing rotating it fills the disk. */
export const HUGE_EVE = 1 << 30

export type SuricataFix = { kind: "start" } | { kind: "update" } | { kind: "capture" }

export type SuricataFinding = {
  id: string
  level: "critical" | "warning" | "notice"
  title: string
  detail: string
  fix?: SuricataFix
}

/** Suricata's severity as a word: 1 is the most severe. */
export function severityWord(severity: number): "high" | "medium" | "low" | "info" {
  if (severity === 1) return "high"
  if (severity === 2) return "medium"
  if (severity === 3) return "low"
  return "info"
}

export type SeverityFilter = "all" | "high" | "medium" | "low"

/** How old the rules are, in whole days; undefined where no time is known. */
export function ruleAgeDays(view: SuricataView, now = Date.now()): number | undefined {
  const at = view.rules.updatedAt ? Date.parse(view.rules.updatedAt) : NaN
  if (Number.isNaN(at)) return undefined
  return Math.max(0, Math.floor((now - at) / 86_400_000))
}

/** The share of packets the kernel dropped before Suricata read them. */
export function dropShare(view: SuricataView): number | undefined {
  const c = view.capture
  if (!c || c.kernelPackets + c.kernelDrops === 0) return undefined
  return c.kernelDrops / (c.kernelPackets + c.kernelDrops)
}

/**
 * What an environment file systemd refuses means for the engine, true whether
 * it runs now or not: a file the unit names without "-" keeps it from
 * starting (a running one started before the file changed), and one named
 * with "-" is left out of the next start.
 */
export function refusedOutcome(view: SuricataView): string | undefined {
  if (!view.refused) return undefined
  if (!view.refused.stops) return "Suricata starts without any of it"
  return view.active ? "Suricata will not start again" : "Suricata does not start"
}

/** What is wrong with this Suricata and what to do about each, worst first. */
export function suricataFindings(view: SuricataView, now = Date.now()): SuricataFinding[] {
  if (!view.installed) return []
  const out: SuricataFinding[] = []
  const refused = view.refused
  if (refused) {
    out.push({
      id: "settings-refused",
      level: refused.stops ? "critical" : "warning",
      title: `systemd refuses ${refused.path}`,
      detail: `A line of it is not valid UTF-8, so ${refusedOutcome(view)}. Correct that line by hand.`,
    })
  }
  if (!view.active) {
    out.push({
      id: "stopped",
      level: "warning",
      title: "Suricata is installed and not running",
      detail: "Nothing is inspected until it starts.",
      // A start systemd refuses for its settings file would only fail.
      fix: refused?.stops ? undefined : { kind: "start" },
    })
  }
  const loaded = view.rulesLoaded ?? 0
  if (loaded === 0) {
    out.push({
      id: "no-rules",
      level: "critical",
      title: "Suricata loads no rules",
      detail: view.rules.updater
        ? "It runs and matches nothing. suricata-update fetches the ET Open rule set."
        : "It runs and matches nothing, and suricata-update is not installed to fetch a rule set.",
      fix: view.rules.updater ? { kind: "update" } : undefined,
    })
  }
  if (view.rules.unloaded) {
    out.push({
      id: "unloaded",
      level: "warning",
      title: "The fetched rules are not the ones loaded",
      detail: `suricata-update wrote ${view.rules.unloaded}, and suricata.yaml loads its rules from ${view.rules.dir ?? "another directory"}.`,
      fix: view.rules.updater ? { kind: "update" } : undefined,
    })
  }
  const age = ruleAgeDays(view, now)
  if (loaded > 0 && age !== undefined && age > STALE_RULE_DAYS) {
    out.push({
      id: "stale-rules",
      level: "warning",
      title: `The rules are ${plural(age, "day")} old`,
      detail: "Signatures for what is attacking servers this week are not in them.",
      fix: view.rules.updater ? { kind: "update" } : undefined,
    })
  }
  const missing = view.interfaces.missing ?? []
  if (missing.length > 0) {
    out.push({
      id: "iface-missing",
      level: "critical",
      title: `Suricata captures on ${missing.join(", ")}, which this server does not have`,
      detail: "It sees no traffic at all.",
      fix: view.interfaces.editable ? { kind: "capture" } : undefined,
    })
  }
  const down = view.interfaces.down ?? []
  if (down.length > 0) {
    out.push({
      id: "iface-down",
      level: "warning",
      title: `Suricata captures on ${down.join(", ")}, which is down`,
      detail: "Nothing passes through a down interface to be inspected.",
      fix: view.interfaces.editable ? { kind: "capture" } : undefined,
    })
  }
  if (view.mode === "ips" && view.inlineVia !== "af-packet" && view.inline.queues.length === 0) {
    out.push({
      id: "no-queue",
      level: "critical",
      title: "Inline mode reads a queue nothing sends packets to",
      detail:
        "No NFQUEUE rule exists in iptables or nftables, so Suricata inspects and drops nothing. The queue rules are the firewall's, written by hand.",
    })
  }
  if (view.logRefused) {
    out.push({
      id: "eve-refused",
      level: "warning",
      title: `${view.logPath} is outside the logs this dashboard may read`,
      detail: "Add its directory to JD_LOG_ROOTS to see alerts here.",
    })
  } else if (view.logError && view.active) {
    out.push({
      id: "eve-unread",
      level: "warning",
      title: "No alerts can be read",
      detail: view.logError,
    })
  }
  if (view.log && view.log.size > HUGE_EVE && !view.log.logrotate) {
    out.push({
      id: "eve-huge",
      level: "warning",
      title: `${view.log.path} is ${bytes(view.log.size)} and nothing rotates it`,
      detail: "No logrotate rule names Suricata, so it grows until the disk is full.",
    })
  }
  const drops = dropShare(view)
  if (drops !== undefined && drops > DROP_SHARE) {
    out.push({
      id: "drops",
      level: "warning",
      title: `The capture drops ${Math.round(drops * 1000) / 10}% of packets`,
      detail: "The kernel drops what Suricata cannot read in time, and attacks in it go unseen.",
    })
  }
  return out
}

/** The signatures a search and a severity keep. */
export function filterSignatures(
  signatures: SuricataSignature[],
  severity: SeverityFilter,
  query: string,
): SuricataSignature[] {
  const q = query.trim().toLowerCase()
  return signatures.filter((s) => {
    if (severity !== "all" && severityWord(s.severity) !== severity) return false
    if (!q) return true
    return (
      s.signature.toLowerCase().includes(q) ||
      (s.category ?? "").toLowerCase().includes(q) ||
      String(s.signatureId).includes(q)
    )
  })
}

/** The events of one signature, or every event, under a search and a severity. */
export function filterEvents(
  alerts: SuricataAlert[],
  sid: number | undefined,
  severity: SeverityFilter,
  query: string,
): SuricataAlert[] {
  const q = query.trim().toLowerCase()
  return alerts.filter((a) => {
    if (sid !== undefined && a.signatureId !== sid) return false
    if (severity !== "all" && severityWord(a.severity) !== severity) return false
    if (!q) return true
    return [a.signature, a.category, a.srcIp, a.destIp, String(a.signatureId)]
      .filter(Boolean)
      .some((field) => field!.toLowerCase().includes(q))
  })
}

/** An endpoint as Suricata names it: an address, and its port where it has one. */
export function endpoint(ip: string, port?: number): string {
  if (!port) return ip
  return ip.includes(":") ? `[${ip}]:${port}` : `${ip}:${port}`
}

/** The signatures the view lists: every one where the server sent them, else the top ten. */
export function signaturesOf(view: SuricataView): SuricataSignature[] {
  return view.signatures && view.signatures.length > 0 ? view.signatures : view.topSignatures
}

/** The engine's facts, in the order its line says them. */
export function suricataFacts(
  view: SuricataView,
  now = Date.now(),
): { key: string; text: string; mono?: boolean; tone?: "warning" }[] {
  const facts: { key: string; text: string; mono?: boolean; tone?: "warning" }[] = []
  if (view.version) facts.push({ key: "version", text: `v${view.version}`, mono: true })
  facts.push({
    key: "mode",
    text:
      view.mode === "ips"
        ? `IPS, dropping${view.inlineVia ? ` via ${view.inlineVia}` : ""}`
        : "IDS, watching",
  })
  if (view.interfaces.configured.length > 0)
    facts.push({ key: "iface", text: view.interfaces.configured.join(", "), mono: true })
  if (view.rulesLoaded !== undefined)
    facts.push({ key: "rules", text: plural(view.rulesLoaded, "rule") })
  const age = ruleAgeDays(view, now)
  if (age !== undefined)
    facts.push({
      key: "updated",
      text: age === 0 ? "rules updated today" : `rules ${plural(age, "day")} old`,
      tone: age > STALE_RULE_DAYS ? "warning" : undefined,
    })
  return facts
}
