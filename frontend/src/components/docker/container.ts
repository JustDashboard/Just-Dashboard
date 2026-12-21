import { duration } from "@/lib/format"
import type {
  Container,
  ContainerDetail,
  ContainerHistoryPoint,
  PortExposure,
  PortRoute,
} from "@/lib/types"
import type { DotTone } from "@/components/status-dot"
import {
  bindingFamily,
  hostBinding,
  publishedBindingKey,
  type PublishedBinding,
} from "@/components/docker/published-binding"
import { crashed, exitWords } from "@/components/docker/words"

/**
 * The words one container's page reads its container in: the verdict at the
 * end of its identity line, its exit, its restart policy, the containers it
 * keeps company with, and its ports joined to where they are reached from.
 * Pure, so `container.test.js` can hold each answer still.
 */

export type Verdict = {
  tone: DotTone
  /** The state as the reader asks it: is it working. */
  word: string
  /** What qualifies it: the health check, the exit, the loop. */
  detail?: string
  /** Whether the dot breathes, because the state is being kept rather than remembered. */
  live: boolean
}

/**
 * Whether a container's own line reads its exit as the kernel's kill for
 * memory: by the set its event log gives (`oomKilledIds`, where the log's
 * word wins) once the page has read it, and until then by Docker's flag off
 * the page's own inspect for a 137, which is what that set says of it while
 * the log has nothing. Undefined is a log still being read: the line said
 * Stopped, grey, and turned red a moment later on every kill it opened.
 */
export function killedForMemory(
  detail: Pick<ContainerDetail, "id" | "state" | "exitCode" | "oomKilled">,
  oomKilled: ReadonlySet<string> | undefined,
): boolean {
  if (detail.state !== "exited") return false
  if (oomKilled) return oomKilled.has(detail.id)
  return detail.exitCode === 137 && detail.oomKilled === true
}

/**
 * What the container is doing, as one verdict. Docker's state alone calls a
 * container failing its health check "running" and a crash loop
 * "restarting". The verdict keeps the native state and health result.
 */
export function containerVerdict(
  detail: Pick<ContainerDetail, "state" | "health" | "hasHealthcheck" | "exitCode">,
  /** The kernel's kill for memory, as its event log reads it (`oomKilledIds`). */
  oomKilled = false,
): Verdict {
  switch (detail.state) {
    case "running":
      if (detail.health === "unhealthy")
        return { tone: "danger", word: "Failing its health check", live: true }
      if (detail.health === "starting")
        return { tone: "warning", word: "Starting", detail: "checking its health", live: true }
      return {
        tone: "running",
        word: "Running",
        detail:
          detail.health === "healthy"
            ? "healthy"
            : detail.hasHealthcheck
              ? undefined
              : "no health check",
        live: true,
      }
    case "restarting":
      return { tone: "warning", word: "Restarting", live: true }
    case "paused":
      return { tone: "warning", word: "Paused", detail: "frozen in memory", live: false }
    case "created":
      return { tone: "stopped", word: "Never started", live: false }
    case "dead":
      return { tone: "danger", word: "Dead", detail: "Docker could not remove it", live: false }
    case "removing":
      return { tone: "warning", word: "Being removed", live: false }
    case "exited":
      if (oomKilled)
        return {
          tone: "danger",
          word: "Out of memory",
          detail: exitWords(detail.exitCode, true),
          live: false,
        }
      return crashed(detail.exitCode)
        ? { tone: "danger", word: "Crashed", detail: exitWords(detail.exitCode), live: false }
        : { tone: "stopped", word: "Stopped", detail: exitWords(detail.exitCode), live: false }
    default:
      return { tone: "unknown", word: detail.state, live: false }
  }
}

/** How the container comes back, as the sentence its restart policy means. */
export function restartWords(policy: string | undefined): string {
  const [name, count] = (policy ?? "").split(":")
  switch (name) {
    case "always":
      return "always restarted"
    case "unless-stopped":
      return "restarted unless stopped"
    case "on-failure":
      return count ? `restarted on failure, up to ${count} times` : "restarted on failure"
    default:
      return "never restarted"
  }
}

/** How long a running container has been up, against a clock that ticks. */
export function upWords(startedAt: string | undefined, now: number): string | undefined {
  const since = startedAt ? Date.parse(startedAt) : NaN
  if (!Number.isFinite(since) || since <= 0) return undefined
  return `up ${duration(Math.max(0, (now - since) / 1000))}`
}

/**
 * When a container that is not running last changed, out of Docker's own
 * status sentence — "Exited (1) 3 hours ago" is "stopped 3 hours ago", and a
 * restart in progress counts from its last exit. The exit code is left out:
 * the verdict beside it already says it in words.
 */
export function sinceWords(state: string, status: string): string | undefined {
  const ago = status.replace(/^[A-Za-z]+\s*(\(\d+\))?\s*/, "").trim()
  if (!/ ago$/.test(ago)) return undefined
  const when = ago.charAt(0).toLowerCase() + ago.slice(1)
  if (state === "exited") return `stopped ${when}`
  if (state === "restarting") return `last exit ${when}`
  return undefined
}

/** The networks Docker makes for everything; sharing one says nothing about two containers. */
const SHARED_BY_ALL = new Set(["bridge", "host", "none"])

export type Company = {
  /** What the containers have in common, which the table is titled by. */
  kind: "stack" | "network"
  name: string
  containers: Container[]
}

/**
 * The containers this one keeps company with: its compose project, which is
 * what an operator means by "the app", or else the containers on its own
 * networks, the ones it reaches by name. A container alone on Docker's
 * default bridge has no company worth a table.
 *
 * The container itself stays in the list, in its place, so the table reads as
 * the project with this row marked rather than as everything but it.
 */
export function companyOf(
  container: Pick<Container, "id" | "composeStack" | "networks">,
  all: Container[],
): Company | undefined {
  if (container.composeStack) {
    const members = all.filter((one) => one.composeStack === container.composeStack)
    if (members.length > 1)
      return { kind: "stack", name: container.composeStack, containers: byService(members) }
  }
  const networks = (container.networks ?? []).filter((name) => !SHARED_BY_ALL.has(name))
  if (networks.length === 0) return undefined
  const members = all.filter(
    (one) => one.id === container.id || one.networks.some((name) => networks.includes(name)),
  )
  if (members.length <= 1) return undefined
  return { kind: "network", name: networks[0], containers: byService(members) }
}

/** By compose service where there is one, so a project reads in the order its file names it. */
function byService(members: Container[]) {
  return [...members].sort((a, b) =>
    (a.composeService ?? a.name).localeCompare(b.composeService ?? b.name),
  )
}

export type PortRow = {
  key: string
  /** Keep the wildcard address so two bindings of the same port have distinct names. */
  published: string
  hostIp?: string
  hostPort?: number
  containerPort: number
  protocol: string
  scope: PortExposure["scope"]
  /** Docker publishes each family as its own binding; the path is asked for one. */
  ipv6?: boolean
  route?: PortRoute
  trace?: PublishedBinding
}

/**
 * The ports, each once: Docker's binding joined to the route the server traced
 * from it through the proxy and the firewall. The binding is a fact the
 * container always has; the route is a conclusion that arrives later, so a
 * port is drawn from the first and annotated by the second.
 */
export function portRows(exposure: PortExposure[], routes: PortRoute[] | undefined): PortRow[] {
  // Inspect and the route read can straddle a remap of the same host port.
  const key = (port: PortExposure | PortRoute) =>
    `${port.hostIp ?? ""}:${port.hostPort ?? ""}/${port.protocol}>${port.containerPort}`
  const traced = new Map((routes ?? []).map((route) => [key(route), route]))
  // The trace route names a family, not a particular host address. If
  // several addresses share its key, the API would return just the first.
  const bindings = new Map<string, number>()
  for (const port of exposure) {
    const binding = publishedBindingKey(port)
    bindings.set(binding, (bindings.get(binding) ?? 0) + 1)
  }
  return exposure.map((port) => {
    const id = key(port)
    return {
      key: id,
      published: port.hostPort === undefined ? "not published" : hostBinding(port),
      hostIp: port.hostIp,
      hostPort: port.hostPort,
      containerPort: port.containerPort,
      protocol: port.protocol,
      scope: port.scope,
      ipv6: port.ipv6,
      route: traced.get(id),
      trace:
        port.hostPort &&
        (port.protocol === "tcp" || port.protocol === "udp") &&
        bindings.get(publishedBindingKey(port)) === 1
          ? {
              hostPort: port.hostPort,
              protocol: port.protocol,
              family: bindingFamily(port.hostIp, port.ipv6),
            }
          : undefined,
    }
  })
}

/**
 * Where a port is reached from, in words, with the tone that deserves. A port
 * the internet reaches around the firewall is amber: it works, and it should
 * not be relied on.
 */
export function reachWords(row: Pick<PortRow, "scope" | "route">): {
  word: string
  tone: DotTone
} {
  const route = row.route
  if (route?.reach === "proxied")
    return { word: route.vhost ? `through ${route.vhost}` : "through the proxy", tone: "running" }
  if (route?.reach === "external") return { word: "from anywhere", tone: "warning" }
  if (route?.reach === "blocked") return { word: "blocked by the firewall", tone: "stopped" }
  if (route?.reach === "server-only" || row.scope === "loopback")
    return { word: "from this server only", tone: "stopped" }
  if (row.scope === "internal") return { word: "from its networks only", tone: "stopped" }
  if (row.scope === "private") return { word: "from the private network", tone: "notice" }
  if (row.scope === "all") return { word: "from every interface", tone: "warning" }
  return { word: "not worked out", tone: "unknown" }
}

/**
 * The route is a conclusion from local rules. Only an external check can
 * establish that requests actually arrive. Also, Docker calls any specific
 * address "private" here, even when it belongs to a public interface.
 */
export function portAccess(row: Pick<PortRow, "scope" | "route">): {
  word: string
  tone: DotTone
} {
  const reach = row.route?.reach
  if (reach === "external") return { word: "External access possible", tone: "warning" }
  if (!reach || reach === "unknown") {
    if (row.scope === "private") return { word: "One host address", tone: "notice" }
    if (row.scope === "all")
      return { word: reach ? "External access unknown" : "All interfaces", tone: "warning" }
  }
  return reachWords(row)
}

/** Docker iterates a map of networks on each inspect. Keep rows in place across polls. */
export function networkRows({
  id,
  networkDetails,
}: Pick<ContainerDetail, "id" | "networkDetails">) {
  const short = id.slice(0, 12)
  return networkDetails
    .map((network) => ({
      ...network,
      aliases: [
        ...new Set(network.aliases.filter((name) => name && name !== short && name !== id)),
      ],
      addresses: [network.ipAddress, network.ipv6Address].filter((ip): ip is string => !!ip),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * One measurement out of a container's recorded buckets, as the line a tile
 * draws. A bucket with no reading (the first after a start) is left out
 * rather than drawn as a fall to zero.
 */
export function trendOf(
  points: ContainerHistoryPoint[] | undefined,
  read: (point: ContainerHistoryPoint) => number | null | undefined,
): number[] {
  const values: number[] = []
  for (const point of points ?? []) {
    const value = read(point)
    if (typeof value === "number" && Number.isFinite(value)) values.push(value)
  }
  return values
}

/** The busiest of a recorded series, for "peaked at" under a reading that has stopped. */
export function peak(values: number[]): number | undefined {
  return values.length > 0 ? Math.max(...values) : undefined
}

/**
 * An image reference as its repository and its tag. The registry's port is a
 * colon too, so the tag is what follows the last colon after the last slash.
 */
export function splitImage(image: string): [string, string | undefined] {
  const at = image.indexOf("@")
  const reference = at === -1 ? image : image.slice(0, at)
  const slash = reference.lastIndexOf("/")
  const colon = reference.lastIndexOf(":")
  if (colon > slash) return [reference.slice(0, colon), reference.slice(colon + 1)]
  return [reference, at === -1 ? undefined : image.slice(at + 1, at + 20)]
}

/**
 * An image as a person quotes it: without the registry's host, which is the
 * long and least telling part (`docker.n8n.io/n8nio/n8n` is `n8nio/n8n`).
 * Docker Hub's own `library/` goes too.
 */
export function shortImage(repository: string) {
  const parts = repository.split("/")
  const host = parts.length > 1 && /[.:]|^localhost$/.test(parts[0])
  const rest = host ? parts.slice(1) : parts
  return (rest[0] === "library" && rest.length > 1 ? rest.slice(1) : rest).join("/")
}

/**
 * What a container's line says of its image: the name as a person quotes it
 * and what follows it, a tag (`:1.98.2`) or, for an image pinned only by its
 * digest, the digest's first twelve (`@sha256:0123456789ab`), with its own
 * separator. A container created from an image id names no repository at
 * all, and is said as the short id, as `docker ps` says it.
 */
export function imageWords(image: string): { name: string; tag?: string } {
  const id = /^(?:sha256:)?([0-9a-f]{12,64})$/.exec(image)
  if (id) return { name: id[1].slice(0, 12) }
  const [repository, tag] = splitImage(image)
  const at = image.indexOf("@")
  const pinned = at !== -1 && tag === image.slice(at + 1, at + 20)
  return {
    name: shortImage(repository),
    tag: tag === undefined ? undefined : pinned ? `@${tag}` : `:${tag}`,
  }
}

/**
 * Whether the image's name says nothing the project and service beside it do
 * not: compose names an image it built `<project>-<service>` (or with `_`
 * before v2), so "shop-api · shop · api" said one thing three times.
 */
export function builtByProject(image: string, stack?: string, service?: string) {
  if (!stack || !service) return false
  const [repository, tag] = splitImage(image)
  const name = repository.slice(repository.lastIndexOf("/") + 1)
  return (
    (tag === undefined || tag === "latest") &&
    (name === `${stack}-${service}` || name === `${stack}_${service}`)
  )
}

export type EnvKind = "credential" | "address" | "path" | "flag" | "number" | "text"

/**
 * What an environment value is, read from the value rather than the name —
 * except for a credential, which is decided by its name (`isSecretEnvKey`)
 * because a hidden value cannot be read. An address is somewhere the
 * application connects to: a URL, or a host with or without its port.
 */
export function envKind(value: string, secret: boolean): EnvKind {
  if (secret) return "credential"
  const v = value.trim()
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return "address"
  if (/^(true|false|yes|no|on|off)$/i.test(v)) return "flag"
  if (/^-?\d+(\.\d+)?$/.test(v)) return "number"
  if (v.startsWith("/") || v.startsWith("./")) return "path"
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/i.test(v) || /^[a-z0-9-]+:\d+$/i.test(v)) return "address"
  return "text"
}
