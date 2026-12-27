import { containerProduct, processProduct, unitProduct } from "@/components/product-logo"
import type { Listener, SiteTrafficReading, SitesTraffic, VHost } from "@/lib/types"
import { plural } from "@/lib/format"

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
export function isLocalUpstream(host: string) {
  return (
    host === "localhost" ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    host === "[::]" ||
    /^127\.\d+\.\d+\.\d+$/.test(host)
  )
}

/** Match the actual bind. Two services may listen on different loopback IPs at one port. */
function answersLoopback(host: string, address: string) {
  if (address === "" || address === "*") return true
  if (host === "localhost") {
    return ["127.0.0.1", "0.0.0.0", "::1", "::"].includes(address)
  }
  return host.startsWith("[")
    ? address === "::" || address === host.slice(1, -1)
    : address === "0.0.0.0" || address === host
}

/**
 * The socket a local upstream reaches, from the Ports page's list: the same
 * port, bound where loopback gets to it. A container's published port is
 * preferred over the bare docker-proxy, which says less about what answers.
 */
export function listenerAt(url: string, listeners: Listener[] | undefined): Listener | undefined {
  const endpoint = upstreamEndpoint(url)
  if (!endpoint || !listeners) return undefined
  if (!isLocalUpstream(endpoint.host)) {
    // A container name supplied by Docker is evidence. A domain, a pool's
    // name or a port that happens to match on this machine is not.
    const host = endpoint.host.replace(/^\[|\]$/g, "")
    return listeners.find(
      (l) =>
        l.protocol.startsWith("tcp") &&
        ((l.address === host && l.port === endpoint.port) ||
          (!host.includes(".") && l.container?.name === host)),
    )
  }
  const found = listeners.filter(
    (l) =>
      l.protocol.startsWith("tcp") &&
      l.port === endpoint.port &&
      answersLoopback(endpoint.host, l.address),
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
  if (listener.container) return containerProduct(listener.container)
  const unit = listener.activates || (listener.manager === "systemd" ? listener.managerName : "")
  return (
    processProduct(listener.displayName || "") ??
    processProduct(listener.process || "") ??
    (unit ? unitProduct(unit) : undefined)
  )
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

/** The host total stays put when the search changes. */
export function sitesVerdict({
  stopped,
  engine,
  total,
}: {
  stopped: boolean
  engine: string
  total: number
}): { tone: "running" | "stopped"; label: string } {
  if (stopped) return { tone: "stopped", label: `No ${engine} site is served` }
  if (total === 0) return { tone: "stopped", label: "No sites yet" }
  return { tone: "running", label: plural(total, "site") }
}
