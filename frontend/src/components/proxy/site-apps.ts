import { containerProduct, processProduct, unitProduct } from "@/components/product-logo"
import type {
  Listener,
  SiteTrafficReading,
  SiteUpstreamHealth,
  SitesTraffic,
  VHost,
} from "@/lib/types"
import type { SiteChip } from "./site-filters"

/**
 * The Sites page's readings of the whole host, as pure functions of the
 * listing and the reads other parts of the proxy own: what each site hands
 * its requests to, drawn as the product it is; what each carried in the last
 * hour; and the one verdict the identity line ends on. Each read may be missing — its endpoint belongs to
 * another part of the proxy — and a missing read draws nothing rather than
 * a reading of zero.
 */

/** Where nginx connects for an upstream URL, the port filled in from its scheme. */
export function upstreamEndpoint(url: string): { host: string; port: number } | undefined {
  const match = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\[[^\]]+\]|[^/:?#\s]+)(?::(\d+))?/i.exec(url.trim())
  if (!match || match[1]?.toLowerCase() === "unix" || match[2].toLowerCase() === "unix") {
    return undefined
  }
  const port = match[3] ? Number(match[3]) : match[1]?.toLowerCase() === "https" ? 443 : 80
  return { host: match[2].toLowerCase(), port }
}

/** A host nginx dials on this machine: loopback, or every interface. */
function isLocal(host: string) {
  return (
    host === "localhost" ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    host === "[::]" ||
    /^127\.\d+\.\d+\.\d+$/.test(host)
  )
}

/** A socket that answers a connection to loopback on its port. */
function answersLoopback(address: string) {
  return (
    address === "" ||
    address === "*" ||
    address === "0.0.0.0" ||
    address === "::" ||
    address === "::1" ||
    /^127\.\d+\.\d+\.\d+$/.test(address)
  )
}

/**
 * The socket a local upstream reaches, from the Ports page's list: the same
 * port, bound where loopback gets to it. A container's published port is
 * preferred over the bare docker-proxy, which says less about what answers.
 */
export function listenerAt(url: string, listeners: Listener[] | undefined): Listener | undefined {
  const endpoint = upstreamEndpoint(url)
  if (!endpoint || !listeners || !isLocal(endpoint.host)) return undefined
  const found = listeners.filter(
    (l) => l.protocol === "tcp" && l.port === endpoint.port && answersLoopback(l.address),
  )
  return found.find((l) => l.container) ?? found.find((l) => l.pid > 0) ?? found[0]
}

/**
 * The owner of a socket as the product it is: the container's image first,
 * then the program, then the unit that runs it. Never the port alone — a
 * site's upstream on 8080 is whatever listens there, and a guessed logo
 * would be the card lying about it.
 */
export function listenerProduct(listener: Listener): string | undefined {
  if (listener.container) {
    const product = containerProduct({ image: listener.container.image })
    return product === "docker" ? undefined : product
  }
  const unit = listener.activates || (listener.manager === "systemd" ? listener.managerName : "")
  const product =
    processProduct(listener.displayName || listener.process || "") ??
    (unit ? unitProduct(unit) : undefined)
  // docker-proxy with no container on the listing names Docker, not the app.
  return product === "docker" ? undefined : product
}

/** What a site hands its requests to, as far as this host can say. */
export type SiteApp = {
  /** host:port, as nginx dials it. */
  address: string
  /** A product-logo id, only where the socket's owner names one. */
  product?: string
  /** The container or program that answers there. */
  name?: string
}

/**
 * The application behind a site: its first upstream, resolved through the
 * upstream block it names, then to the socket that answers there. A site
 * that proxies nothing has none; an upstream on another machine is its
 * address alone.
 */
export function siteApp(
  v: VHost,
  listeners: Listener[] | undefined,
  health: SiteUpstreamHealth[],
): SiteApp | undefined {
  const first = v.upstreams[0]
  if (!first) return undefined
  const endpoint = upstreamEndpoint(first)
  const pool = endpoint && v.pools?.find((p) => p.name.toLowerCase() === endpoint.host)
  const url = pool?.servers[0] ?? first
  const at = upstreamEndpoint(url)
  if (!at) return { address: url }
  const address = `${at.host}:${at.port}`
  const listener = listenerAt(url, listeners)
  if (listener) {
    return {
      address,
      product: listenerProduct(listener),
      name: listener.container?.name ?? (listener.displayName || listener.process || undefined),
    }
  }
  // The health check names the process on a local port where /ports did not.
  const owner = health.find((t) => t.address === address)?.owner
  const product = owner ? processProduct(owner) : undefined
  return { address, product: product === "docker" ? undefined : product, name: owner }
}

/** A site's last hour, when the traffic summary could read its log. */
export function siteTraffic(
  v: VHost,
  traffic: SitesTraffic | undefined,
): SiteTrafficReading | undefined {
  if (!Array.isArray(traffic?.sites)) return undefined
  const reading = traffic.sites.find((s) => s.site === v.name)
  return reading?.status === "available" ? reading : undefined
}

export type SitesVerdict = {
  tone: "danger" | "warning" | "running" | "stopped"
  label: string
  /** What the count is made of, one phrase per cause. */
  detail?: string
  /** The chip a press narrows the list to, which holds exactly what is counted. */
  chip?: SiteChip
}

/**
 * The identity line's verdict: the sites in the attention group, said by what
 * is wrong with them — a link to nothing and an application that refuses
 * connections, whose visitors get a 502, are red — then an engine that does
 * not run, and only then that nothing needs anyone.
 */
export function sitesVerdict({
  stopped,
  engine,
  total,
}: {
  stopped: boolean
  engine: string
  total: number
}): SitesVerdict {
  if (stopped) return { tone: "stopped", label: `No ${engine} site is served` }
  if (total === 0) return { tone: "stopped", label: "No sites yet" }
  return { tone: "running", label: `${total} sites` }
}
