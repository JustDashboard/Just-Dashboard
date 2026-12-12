import type { RequestEntry, RequestSite, RequestSummary } from "@/lib/types"
import { plural } from "@/lib/format"
import { requestURI } from "@/lib/requests"

/**
 * What the inspector says about a request beyond its row, read from the row,
 * the window it was in and the agent string — kept apart from the drawing so
 * `bun test` holds it.
 */

/** The address the request asked for, or nothing where no host was recorded. */
export function urlOf(entry: RequestEntry): string | undefined {
  if (!entry.host) return undefined
  return `${entry.tls ? "https" : "http"}://${entry.host}${requestURI(entry)}`
}

/**
 * A query as its parameters, decoded. A value that does not decode — a lone
 * `%`, a scanner's broken bytes — is shown as it was sent.
 */
export function queryParams(query: string | undefined): [string, string][] {
  if (!query) return []
  const decode = (text: string) => {
    try {
      return decodeURIComponent(text.replace(/\+/g, " "))
    } catch {
      return text
    }
  }
  return query
    .split("&")
    .filter(Boolean)
    .map((part) => {
      const at = part.indexOf("=")
      return at < 0 ? [decode(part), ""] : [decode(part.slice(0, at)), decode(part.slice(at + 1))]
    })
}

const BROWSER_VERSIONS: RegExp[] = [
  /(?:EdgA?|EdgiOS|Edge)\/([\d.]+)/,
  /(?:OPR|OPiOS)\/([\d.]+)/,
  /Vivaldi\/([\d.]+)/,
  /SamsungBrowser\/([\d.]+)/,
  /(?:Firefox|FxiOS)\/([\d.]+)/,
  /(?:Chrome|CriOS)\/([\d.]+)/,
  /Version\/([\d.]+).*Safari\//,
]

/**
 * The browser's and the system's versions, where the agent says them. A
 * program is versioned by its first token (`curl/8.5.0`). Windows and macOS
 * freeze the number they send, so neither is given as a version.
 */
export function agentVersions(ua: string): { client?: string; system?: string } {
  if (!/^Mozilla\//.test(ua)) {
    return { client: /^[^\s/]+\/([\d][\w.-]*)/.exec(ua)?.[1] }
  }
  const client = BROWSER_VERSIONS.map((pattern) => pattern.exec(ua)?.[1]).find(Boolean)
  const ios = /(?:iPhone OS|CPU OS) ([\d_]+)/.exec(ua)?.[1]
  const system = ios ? ios.replace(/_/g, ".") : /Android ([\d.]+)/.exec(ua)?.[1]
  // Chrome on Android sends "Android 10; K" for every phone.
  return { client, system: system === "10" && /; K\)/.test(ua) ? undefined : system }
}

/**
 * A record's instant as a string that sorts: RFC 3339 trims a fraction's
 * trailing zeros, so the strings as sent do not, and a `Date` drops the
 * nanoseconds two requests can differ by.
 */
export function instantKey(time: string): string {
  return time.replace(/(?:\.(\d+))?Z$/, (_, fraction = "") => `.${fraction.padEnd(9, "0")}`)
}

/** What a page of older rows is asked from: the oldest instant held, and how many rows share it. */
export function olderThan(held: RequestEntry[]): { before: string; skip: number } | undefined {
  if (held.length === 0) return undefined
  let oldest = held[0]
  let key = instantKey(oldest.time)
  let skip = 0
  for (const entry of held) {
    const next = instantKey(entry.time)
    if (next < key) {
      oldest = entry
      key = next
      skip = 1
    } else if (next === key) {
      skip += 1
    }
  }
  return { before: oldest.time, skip }
}

/** The instant in UTC to the millisecond, as a log elsewhere would write it. */
export function utcWords(time: string): string {
  const at = new Date(time)
  if (Number.isNaN(at.getTime())) return "—"
  return at.toISOString().replace("T", " ").replace("Z", " UTC")
}

/**
 * Where this request's client and path stand in the window it was read in:
 * only what the window's ranked lists hold, so a client outside the busiest
 * says nothing rather than zero.
 */
export function standingOf(entry: RequestEntry, summary: RequestSummary) {
  const client = summary.clients.find((facet) => facet.value === entry.remoteIp)
  const visitor = summary.audience?.top?.find(
    (v) => v.client === entry.remoteIp && v.agent === entry.userAgent,
  )
  const path = summary.paths.find((facet) => facet.value === entry.path)
  return { client, visitor, path }
}

/**
 * The sites a record merged across sites did not read, as its foot says it:
 * how many of how many, and each with its reason on a pointer, named as the
 * rest of the page names it (the name its visitors type, not its file's).
 * Nothing where every site was read, or for one route's own record.
 */
export function unreadSites(
  sites: RequestSite[] | undefined,
  labelOf: (site: string) => string = (site) => site,
): { text: string; title: string } | undefined {
  const unread = (sites ?? []).filter((site) => site.status !== "available")
  if (!sites || unread.length === 0) return undefined
  return {
    text: `${unread.length} of ${plural(sites.length, "site")} not in this record`,
    title: unread.map((site) => `${labelOf(site.site)}: ${site.reason ?? "no record"}`).join("\n"),
  }
}
