import type { Listener, UpstreamReport, VHost } from "@/lib/types"
import { hasProductLogo, processProduct, unitProduct } from "@/components/product-logo"
import {
  isLocalUpstream,
  listenerAt,
  listenerProduct,
  upstreamEndpoint,
} from "@/components/proxy/site-apps"
import { activeOwner, isLeftover } from "@/components/proxy/site-details"
import { redirectTargets, siteUpstreams } from "@/components/proxy/site-filters"
import { isParked } from "@/components/proxy/site-order"
import { isDown, upstreamsOf } from "@/components/proxy/upstream-health"

/** Sites, Overview, Traffic and a site's own page share one reading of its destination. */
export type BackendKind = "app" | "files" | "redirect" | "config"

/** What a site sends its visitors to. */
export type Backend = {
  kind: BackendKind
  product?: string
  /** What answers there: a container's name, a program's, or the address. */
  name: string
  /** host:port, a socket path or a directory. */
  address: string
  /** The container's id, for its page. */
  container?: string
  /** The project whose release the container is, drawn by its website's icon. */
  projectId?: number
}

/**
 * A container or docker-proxy confirms the runtime, but the project's own
 * template, image or detected framework says more. nginx has two catalogue
 * keys for one file and must never appear twice on the same tile.
 */
export function routeProduct(app?: string, project?: string): string | undefined {
  if (app !== "docker" && hasProductLogo(app)) return app === "nginx" ? "nginx-static" : app
  if (hasProductLogo(project)) return project === "nginx" ? "nginx-static" : project
  return app === "docker" ? app : undefined
}

/** Read only the socket named by this upstream, never a neighbour on the same port. */
export function backendOf(
  upstream: string,
  listeners: Listener[],
  owner?: string,
): Omit<Backend, "kind"> {
  const path = /^(?:[a-z]+:\/\/)?unix:([^\s:]+)/i.exec(upstream.trim())?.[1]
  if (path) {
    const file =
      path
        .split("/")
        .pop()
        ?.replace(/\.sock$/, "") ?? path
    return { product: unitProduct(file) ?? processProduct(file), name: file, address: path }
  }
  const at = upstreamEndpoint(upstream)
  if (!at) return { name: upstream, address: upstream }
  const address = `${at.host}:${at.port}`
  const holder = listenerAt(upstream, listeners)
  if (holder) {
    return {
      product: listenerProduct(holder),
      name: holder.container?.name || holder.displayName || holder.process || address,
      address,
      container: holder.container?.id,
      projectId: holder.container?.deployment?.projectId,
    }
  }
  if (isLocalUpstream(at.host) && owner)
    return { product: processProduct(owner), name: owner, address }
  return { name: address, address }
}

/**
 * The first configured destination is the one the card names. Resolve a pool
 * to its first member before matching the check. Targets are sorted by health,
 * so the first check may belong to another location in the same file.
 */
export function siteBackend(
  vhost: VHost,
  listeners: Listener[],
  upstreams?: UpstreamReport,
): Backend {
  // Another app may already hold the old port of a deleted or disabled site.
  const live = vhost.enabled && !vhost.broken && !isLeftover(vhost)
  const owner = live ? activeOwner(vhost) : undefined
  const projectId = owner?.projectId
  const first = vhost.upstreams[0]
  if (first) {
    const endpoint = upstreamEndpoint(first)
    const pool = vhost.pools?.find((p) => p.name.toLowerCase() === endpoint?.host)
    const url = pool?.servers[0] ?? first
    const at = upstreamEndpoint(url)
    const address = at ? `${at.host}:${at.port}` : url
    if (!live) return { kind: "app", name: address, address }
    const check = siteUpstreams(vhost, upstreams).find((t) => t.address === address)
    const backend = backendOf(url, listeners, check?.owner)
    return {
      kind: "app",
      ...backend,
      name: owner && backend.name === backend.address ? owner.project : backend.name,
      projectId: backend.projectId ?? projectId,
    }
  }
  const redirect = redirectTargets(vhost)[0]
  if (redirect) return { kind: "redirect", name: redirect, address: redirect, projectId }
  const root = vhost.roots?.[0]
  if (root) return { kind: "files", name: root, address: root, projectId }
  return { kind: "config", name: "Served by configuration", address: "", projectId }
}

/**
 * The verdict at the end of the engine's line: how many routes reach what
 * they forward to. Nothing while the upstream check has not answered, since
 * a route that was never checked is not "answering".
 */
export function routeVerdict(
  vhosts: VHost[],
  upstreams: UpstreamReport | undefined,
): { tone: "ok" | "warning" | "critical"; label: string } | undefined {
  if (!upstreams) return undefined
  const checked = vhosts
    .filter((v) => v.enabled && !isParked(v))
    .map((v) => upstreamsOf(upstreams, v.path))
    .filter((targets) => targets.some((t) => t.state !== "dynamic"))
  if (checked.length === 0) return undefined
  const routes = (n: number) => `${n} ${n === 1 ? "route" : "routes"}`
  const down = checked.filter((targets) => targets.every(isDown)).length
  if (down > 0) return { tone: "critical", label: `${routes(down)} down` }
  const partly = checked.filter((targets) => targets.some(isDown)).length
  if (partly > 0) return { tone: "warning", label: `${routes(partly)} partly down` }
  return {
    tone: "ok",
    label: checked.length === 1 ? "1 route answering" : `All ${checked.length} routes answering`,
  }
}
