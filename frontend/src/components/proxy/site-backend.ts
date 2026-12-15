import type { Listener, UpstreamReport, UpstreamTarget, VHost } from "@/lib/types"
import {
  containerProduct,
  imageProduct,
  processProduct,
  unitProduct,
} from "@/components/product-logo"
import { activeOwner } from "@/components/proxy/site-details"
import { listenerProduct } from "@/components/proxy/ports"
import { isParked } from "@/components/proxy/site-order"
import { isDown, upstreamsOf } from "@/components/proxy/upstream-health"

/**
 * What answers behind a site, as the thing it is, and whether the sites
 * reach what they forward to.
 *
 * A route's far end used to be an address — `http://127.0.0.1:3001` — under
 * the engine's own logo, so a host fronting Grafana, n8n and Gitea drew nine
 * identical nginx marks. Here the address is read against the sockets this
 * host holds: a loopback port is whoever listens on it (a container as its
 * image, a program as itself), a name a container answers to is that
 * container, and a unix socket is the program its file is named for.
 * Anything none of these names keeps a glyph.
 *
 * It was the model of the overview's route picture, which went on 11 Dec
 * 2026 (*No illustrations*); a site's mark on a card and the engine line's
 * verdict are what still read it.
 */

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

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|\[?::1\]?)$/i

/** host and port from `http://127.0.0.1:3000/`, `grafana:3000`, `[::1]:9000`; nothing for a socket. */
export function upstreamAddress(upstream: string): { host: string; port?: number } | undefined {
  const bare = upstream.trim().replace(/^[a-z]+:\/\//i, "")
  if (bare.startsWith("unix:")) return undefined
  const match = /^(\[[^\]]+\]|[^/:\s]+)(?::(\d+))?/.exec(bare)
  if (!match) return undefined
  return { host: match[1], port: match[2] ? Number(match[2]) : undefined }
}

function socketPath(upstream: string): string | undefined {
  const match = /unix:([^\s:]+)/.exec(upstream)
  return match?.[1]
}

/**
 * What answers on an upstream, as the product it is and a name for it.
 * `owner` is the process the upstream check found on a local port, for a
 * host whose port list could not be read.
 */
export function backendOf(
  upstream: string,
  listeners: Listener[],
  owner?: string,
): Omit<Backend, "kind"> {
  const path = socketPath(upstream)
  if (path) {
    const file =
      path
        .split("/")
        .pop()
        ?.replace(/\.sock$/, "") ?? path
    return { product: unitProduct(file) ?? processProduct(file), name: file, address: path }
  }
  const at = upstreamAddress(upstream)
  if (!at) return { name: upstream, address: upstream }
  const address = at.port ? `${at.host}:${at.port}` : at.host
  const local = LOOPBACK.test(at.host)
  const holder = local
    ? listeners.find((l) => l.port === at.port && l.protocol.startsWith("tcp"))
    : listeners.find((l) => l.container?.name === at.host)
  if (holder?.container) {
    return {
      product: containerProduct(holder.container),
      name: holder.container.name,
      address,
      container: holder.container.id,
      projectId: holder.container.deployment?.projectId,
    }
  }
  if (holder) {
    return {
      product: listenerProduct(holder),
      name: holder.displayName || holder.process || address,
      address,
    }
  }
  if (local && owner) return { product: processProduct(owner), name: owner, address }
  // A name on Docker's network is usually the service it runs: `grafana`,
  // `n8n`. An image that names nothing is a guess, and is left out.
  if (!local && !/^[\d.[\]:]+$/.test(at.host)) {
    const named = imageProduct(at.host)
    if (named !== "docker") return { product: named, name: at.host, address }
  }
  return { name: address, address }
}

/**
 * A backend as the deployment that writes the route, where the sockets did
 * not name it. A deployment's container publishes no port and is dialled by
 * its address on the deployment's network — `10.0.0.3:3000` — which no
 * listener holds, so the route drew a bare address under a generic glyph
 * while the deployment's own card drew its website's icon.
 */
function ownedBackend<T extends Pick<Backend, "name" | "address" | "projectId">>(
  vhost: VHost,
  backend: T,
): T {
  const owner = activeOwner(vhost)
  if (!owner || backend.projectId) return backend
  return {
    ...backend,
    projectId: owner.projectId,
    name: backend.name === backend.address ? owner.project : backend.name,
  }
}

/** The address the upstream check names a target by: host:port, or a socket's path. */
function checkedAddress(upstream: string): string {
  const path = socketPath(upstream)
  if (path) return path
  const at = upstreamAddress(upstream)
  if (!at) return upstream
  return at.port ? `${at.host}:${at.port}` : at.host
}

function sameAddress(target: UpstreamTarget, address: string) {
  return target.address === address || target.address === `unix:${address}`
}

/**
 * What a site sends its visitors to, for a mark of one: its first upstream
 * as `backendOf` reads it, else the files it serves or where it redirects.
 */
export function siteBackend(
  vhost: VHost,
  listeners: Listener[],
  upstreams?: UpstreamReport,
): Backend {
  const upstream = vhost.upstreams[0]
  if (upstream) {
    const address = checkedAddress(upstream)
    const targets = upstreamsOf(upstreams, vhost.path)
    const owner = (targets.find((t) => sameAddress(t, address)) ?? targets[0])?.owner
    return { kind: "app", ...ownedBackend(vhost, backendOf(upstream, listeners, owner)) }
  }
  const root = vhost.roots?.[0]
  if (root) return { kind: "files", name: root, address: root }
  const redirect = vhost.redirects?.[0]
  if (redirect) return { kind: "redirect", name: redirect, address: redirect }
  return { kind: "config", name: "Served by configuration", address: "" }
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
