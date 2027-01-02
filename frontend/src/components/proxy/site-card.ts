import { certificateTone, certificateWords } from "@/lib/certificates"
import { compactCount } from "@/lib/format"
import type { Certificate, SiteTrafficReading, UpstreamTarget, VHost } from "@/lib/types"
import type { DotTone } from "@/components/status-dot"
import type { Backend, BackendKind } from "@/components/proxy/site-backend"
import { isLeftover, siteTitle } from "@/components/proxy/site-details"
import { sitePath } from "@/components/proxy/site-verbs"
import { errorRateTone, share } from "@/components/proxy/site-traffic"
import { isDown, upstreamLabel } from "@/components/proxy/upstream-health"

/**
 * What a site's card on the overview says in its three columns: whether it
 * is serving, how it is encrypted and what it carried this hour. Each is a
 * word over one line of evidence, so the columns stand in one line down the
 * list and a card is one height whatever it has to say.
 *
 * The card had six readings in a row (the hour, the upstream, the ports, TLS,
 * the state, an arrow), each as wide as its words, so nothing lined up from
 * one card to the next and the upstream's answer stood apart from the state
 * it explains.
 */
export type CardReading = {
  word: string
  detail?: string
  tone?: "warning" | "danger"
}

/** A card's state: the word's dot, and the evidence under it. */
export type SiteStanding = CardReading & { dot: DotTone }

/** What the far end of a route is, for a site whose upstream is not checked. */
const SERVED_AS: Record<BackendKind, string | undefined> = {
  app: undefined,
  files: "static files",
  redirect: "redirect",
  config: undefined,
}

/** How the addresses a site forwards to answered, in the words under its state. */
function answers(targets: UpstreamTarget[]): string | undefined {
  const checked = targets.filter((t) => t.state !== "dynamic")
  if (checked.length === 0) return targets.length > 0 ? "not checked" : undefined
  const down = checked.filter(isDown)
  if (checked.length === 1) {
    const only = checked[0]
    return only.state === "up" ? `answers in ${only.ms ?? 0} ms` : `upstream ${upstreamLabel(only)}`
  }
  if (down.length === 0) return `${checked.length} upstreams up`
  return `${down.length} of ${checked.length} upstreams down`
}

/**
 * Whether the site is serving, as one word. What the file and the engine say
 * about the site comes first, as on the Sites rows: a site that is off has no
 * visitors for a dead upstream to fail. For a site that is on, an upstream
 * that takes no connection is what its visitors meet, so it takes the place
 * of "Serving".
 *
 * `targets` are the site's, worst first (`upstreamsOf`); `stopped` is an
 * engine that is not running, which serves nothing whatever the file says.
 */
export function siteStanding(
  vhost: VHost,
  targets: UpstreamTarget[],
  {
    stopped,
    backend,
    upstreamState,
  }: { stopped?: boolean; backend: BackendKind; upstreamState?: "Checking" | "Unknown" },
): SiteStanding {
  if (vhost.broken === "dangling") {
    return { dot: "danger", word: "Broken link", detail: "nginx refuses to reload", tone: "danger" }
  }
  if (vhost.broken === "stale") {
    return { dot: "warning", word: "Stale link", detail: "serves another file", tone: "warning" }
  }
  if (!vhost.enabled) return { dot: "stopped", word: "Disabled" }
  if (stopped) return { dot: "stopped", word: "Not serving", detail: "the engine is stopped" }
  const answered = answers(targets)
  // Removing the route is what there is to do about a leftover, so it keeps
  // its word whether what it forwarded to still answers or went with the
  // deployment.
  if (isLeftover(vhost)) {
    return { dot: "warning", word: "Leftover", detail: answered, tone: "warning" }
  }
  if (vhost.maintenance) {
    return { dot: "warning", word: "Maintenance", detail: "visitors see the notice" }
  }
  if (upstreamState && vhost.kind === "nginx" && vhost.upstreams.length > 0) {
    return { dot: "unknown", word: upstreamState }
  }
  const checked = targets.filter((t) => t.state !== "dynamic")
  const down = checked.filter(isDown)
  if (checked.length > 0 && down.length === checked.length) {
    return { dot: "danger", word: "Not answering", detail: answered, tone: "danger" }
  }
  if (down.length > 0) {
    return { dot: "warning", word: "Partly down", detail: answered, tone: "warning" }
  }
  return { dot: "running", word: "Serving", detail: answered ?? SERVED_AS[backend] }
}

/**
 * How the site is encrypted: on TLS with what its certificate has left, or
 * in plain text. Plain HTTP is a warning only where the site is on and sends
 * its visitors to an application; a folder or a redirect on port 80 is how
 * most of them are meant to be.
 */
export function siteEncryption(
  vhost: VHost,
  cert: Certificate | undefined,
  now?: number,
): CardReading {
  if (!vhost.tls) {
    const exposed = vhost.enabled && vhost.upstreams.length > 0
    return {
      word: "Plain HTTP",
      detail: exposed ? "not encrypted" : undefined,
      tone: exposed ? "warning" : undefined,
    }
  }
  if (!cert) return { word: "TLS" }
  const verdict = certificateTone(cert)
  return {
    word: "TLS",
    detail: certificateWords(cert, { form: "long", now }),
    tone: verdict === "critical" ? "danger" : verdict === "warning" ? "warning" : undefined,
  }
}

/** If the TLS column yields its space, carry only exposure or an urgent expiry. */
export function compactExposure(encryption: CardReading): string | undefined {
  if (encryption.word === "Plain HTTP") return encryption.word
  if (encryption.tone && encryption.detail) return `TLS · ${encryption.detail}`
}

/**
 * The site's last hour: its requests, and the share that failed where any
 * did. A site whose record cannot be read has no reading, which is not a
 * quiet hour.
 */
export function siteHour(hour: SiteTrafficReading | undefined): CardReading | undefined {
  if (!hour || hour.status !== "available") return undefined
  const tone = errorRateTone(hour.errorRate)
  return {
    word: `${compactCount(hour.requests)} req/h`,
    // "100.0%" says no more than "100%".
    detail:
      hour.errorRate > 0 ? `${share(hour.errorRate).replace(/\.0%$/, "%")} failed` : undefined,
    tone: tone === "danger" ? "danger" : tone === "warning" ? "warning" : undefined,
  }
}

/**
 * Who writes the route, as the card's second line starts: the Sites rows'
 * own words (`siteKind`) without "Leftover", which the card's state already
 * says in its own column.
 */
export function cardKind(kind: string): string {
  const rest = kind.replace(/^Leftover · /, "")
  return rest === kind ? kind : rest.charAt(0).toUpperCase() + rest.slice(1)
}

/** Programs that hold a port for something else, and so name nothing that answers. */
const FORWARDERS = new Set(["docker-proxy"])

/**
 * What answers behind the site, where the listeners or the upstream check
 * name it: the container or the program that holds the port. It is said only
 * where it adds to the words beside it, so a site that forwards to
 * `grafana:3000` is not told twice that Grafana answers, nor a deployment's
 * route that its project does.
 */
export function cardAnswering(
  backend: Backend,
  { kind, destination }: { kind: string; destination: string },
): string | undefined {
  if (backend.kind !== "app") return undefined
  const name = backend.name.trim()
  if (!name || name === backend.address || FORWARDERS.has(name)) return undefined
  const said = `${kind} ${destination}`.toLowerCase()
  return said.includes(name.toLowerCase()) ? undefined : name
}

/** How many sites the overview draws; the Sites page lists every one. */
export const SITES_SHOWN = 8

/**
 * What pressing a card does: it opens the site's own page, for every site
 * and every reader. The page carries what each account may do there — the
 * form and the file for an administrator, the file read-only for anyone
 * else, and for a Docker Caddy route, which has no file on the host, its
 * requests and its TLS report.
 */
export function siteTarget(vhost: VHost): { href: string; verb: string } {
  return { href: sitePath(vhost.name), verb: `Open ${siteTitle(vhost)}` }
}

/**
 * Whether the upstream check's answer can change where a card stands, so the
 * cards are worth holding for it: some site whose state the check decides
 * (switched on, linked, neither a leftover nor in maintenance, on an engine
 * that serves) among more than one. The others keep their word whatever it
 * says, so a host of only those, a stopped engine or a single site has no
 * order for the check to change and is drawn as soon as it is read.
 */
export function checkCanMove(sites: VHost[] | undefined, stopped: boolean): boolean {
  if (!sites || sites.length < 2 || stopped) return false
  return sites.some((v) => v.enabled && !v.broken && !v.maintenance && !isLeftover(v))
}

/** Where a state stands in the overview's order: what fails, what wants a look, what serves, what is off. */
const STANDING_RANK: Record<DotTone, number> = {
  danger: 0,
  warning: 1,
  running: 2,
  notice: 2,
  unknown: 2,
  stopped: 3,
}

/**
 * The cards in the order the overview draws them: by what each card's state
 * says first, so a site whose upstream stopped answering leads the list it
 * used to sit in the middle of under a green word, and a site that is
 * switched off, which has nobody to fail, comes last. Within one state the
 * order given stands, which is the Sites page's (`byUrgency`).
 */
export function worstFirst<T extends { standing: Pick<SiteStanding, "dot"> }>(cards: T[]): T[] {
  return cards
    .map((card, at) => ({ card, at }))
    .sort(
      (a, b) =>
        STANDING_RANK[a.card.standing.dot] - STANDING_RANK[b.card.standing.dot] || a.at - b.at,
    )
    .map(({ card }) => card)
}
