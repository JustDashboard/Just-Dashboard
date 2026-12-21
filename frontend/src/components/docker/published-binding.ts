import type { PortExposure } from "@/lib/types"

/**
 * A published port as the inbound path is asked for it, and the address of
 * the page that reads that path, kept apart from React so it is tested in
 * `bun test src`.
 */

/** One published binding, as the inbound path is asked for it. */
export type PublishedBinding = {
  hostPort: number
  protocol: string
  family: "inet" | "inet6"
}

/** The family a binding was published in: Docker publishes each family as its own binding. */
export function bindingFamily(hostIp: string | undefined, ipv6?: boolean): "inet" | "inet6" {
  return ipv6 || (hostIp ?? "").includes(":") ? "inet6" : "inet"
}

/**
 * The page of the path to one published port of a container:
 * `/docker/containers/<id>/published/tcp-8080`, with `-ipv6` after the port
 * for the binding Docker publishes in the other family.
 */
export function publishedPathHref(container: string, binding: PublishedBinding) {
  const segment = `${binding.protocol}-${binding.hostPort}${binding.family === "inet6" ? "-ipv6" : ""}`
  return `/docker/containers/${encodeURIComponent(container)}/published/${segment}`
}

const SEGMENT = /^(tcp|udp)-(\d{1,5})(-ipv6)?$/

/** The binding a page's segment names, or nothing for one no port could be. */
export function parseBinding(segment: string): PublishedBinding | undefined {
  const match = SEGMENT.exec(segment)
  if (!match) return undefined
  const hostPort = Number(match[2])
  if (hostPort < 1 || hostPort > 65535) return undefined
  return { protocol: match[1], hostPort, family: match[3] ? "inet6" : "inet" }
}

/** The path endpoint can distinguish families, but not two addresses in one family. */
export function publishedBindingKey(port: {
  hostIp?: string
  ipv6?: boolean
  hostPort?: number
  protocol: string
}) {
  return `${bindingFamily(port.hostIp, port.ipv6)}/${port.hostPort}/${port.protocol}`
}

export function matchingPublications(
  exposure: readonly PortExposure[] | undefined,
  binding: PublishedBinding,
) {
  const key = `${binding.family}/${binding.hostPort}/${binding.protocol}`
  return (exposure ?? []).filter((port) => publishedBindingKey(port) === key)
}

export function hostBinding(port: PortExposure) {
  const ip = port.hostIp || (port.ipv6 ? "::" : "0.0.0.0")
  return `${ip.includes(":") ? `[${ip}]` : ip}:${port.hostPort}`
}
