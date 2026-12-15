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

const SEGMENT = /^(tcp|udp|sctp)-(\d{1,5})(-ipv6)?$/

/** The binding a page's segment names, or nothing for one no port could be. */
export function parseBinding(segment: string): PublishedBinding | undefined {
  const match = SEGMENT.exec(segment)
  if (!match) return undefined
  const hostPort = Number(match[2])
  if (hostPort < 1 || hostPort > 65535) return undefined
  return { protocol: match[1], hostPort, family: match[3] ? "inet6" : "inet" }
}

/**
 * Whether a container publishes the binding a path page names, read from the
 * same exposure its Ports table draws its Trace rows from. Its family is left
 * out: Docker lists a port bound in both families once on some versions, and
 * the path read says which family answered.
 */
export function publishes(
  exposure: readonly { hostPort?: number; protocol: string }[] | undefined,
  binding: Pick<PublishedBinding, "hostPort" | "protocol">,
) {
  return (exposure ?? []).some(
    (port) => port.hostPort === binding.hostPort && port.protocol === binding.protocol,
  )
}
