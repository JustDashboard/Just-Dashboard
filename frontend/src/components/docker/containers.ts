import type { DotTone } from "@/components/status-dot"
import { foldRestarts, spanWords, type EventEntry } from "@/lib/docker-events"
import type { Container, ContainerStats, DeploymentSummary, DockerEvent } from "@/lib/types"
import { DELIBERATE_EXITS as DELIBERATE } from "@/components/docker/words"
import { DASHBOARD_STACK } from "@/components/docker/stack-readings"

/**
 * The containers page's reading of each container, kept apart from the page
 * so the words and the order can be tested without a browser.
 *
 * Docker's own states are seven words, and two of the questions the page is
 * opened with cut across them: a running container failing its health check
 * is in as much trouble as one in a restart loop, and one the kernel killed
 * for memory is as stopped as one somebody stopped and in a very different
 * way. So the page counts and narrows by five buckets read from the state,
 * the health check, the exit status and the event log together.
 */
export type ContainerBucket = "failing" | "starting" | "running" | "paused" | "stopped"

/** Worst first, which is the order the table opens in. */
export const BUCKET_RANK: Record<ContainerBucket, number> = {
  failing: 0,
  starting: 1,
  running: 2,
  paused: 3,
  stopped: 4,
}

/**
 * The statuses a deliberate stop leaves behind. `docker stop` sends SIGTERM
 * (143) and, ten seconds later, SIGKILL (137); Ctrl-C on an attached
 * container is SIGINT (130). None of them says the container failed — 137
 * says so only when the kernel's OOM killer sent it, which the event log
 * knows and the listing does not.
 */

/** The status in Docker's "Exited (137) 2 hours ago", or undefined when it gave none. */
export function exitCodeOf(container: Pick<Container, "status">): number | undefined {
  const match = container.status.match(/^(?:Exited|Restarting)\s*\((-?\d+)\)/i)
  return match ? Number(match[1]) : undefined
}

/** When the listing's status puts the last exit: "2 hours ago", "About a minute ago". */
export function exitedWhen(container: Pick<Container, "status">): string | undefined {
  const match = container.status.match(/^Exited\s*\(-?\d+\)\s*(.+)$/i)
  return match?.[1]?.trim().replace(/^About an? /i, "a ") || undefined
}

export function containerBucket(container: Container, oomKilled = false): ContainerBucket {
  switch (container.state) {
    case "restarting":
    case "dead":
      return "failing"
    case "paused":
      return "paused"
    case "running":
      if (container.health === "unhealthy") return "failing"
      if (container.health === "starting") return "starting"
      return "running"
    case "exited": {
      if (oomKilled) return "failing"
      const code = exitCodeOf(container)
      return code !== undefined && !DELIBERATE.has(code) ? "failing" : "stopped"
    }
    default:
      return "stopped"
  }
}

export function bucketTone(bucket: ContainerBucket): DotTone {
  switch (bucket) {
    case "failing":
      return "danger"
    case "starting":
      return "warning"
    case "running":
      return "running"
    case "paused":
      return "notice"
    case "stopped":
      return "stopped"
  }
}

/**
 * The state as one word: Docker's own where it says what is true, a sharper
 * one where it does not. "Exited" is three different facts — a job that
 * finished, a service somebody stopped, and a crash — and only the exit
 * status tells them apart.
 */
export function containerWord(container: Container, oomKilled = false): string {
  switch (container.state) {
    case "running":
      if (container.health === "unhealthy") return "Unhealthy"
      if (container.health === "starting") return "Starting"
      return "Running"
    case "restarting":
      return "Restarting"
    case "paused":
      return "Paused"
    case "dead":
      return "Dead"
    case "created":
      return "Never started"
    case "removing":
      return "Being removed"
    case "exited": {
      if (oomKilled) return "Out of memory"
      const code = exitCodeOf(container)
      if (code === undefined || code === 0) return "Stopped"
      return DELIBERATE.has(code) ? "Stopped" : "Crashed"
    }
    default:
      return container.state
  }
}

export type SortKey = "state" | "name" | "cpu" | "memory"
export type SortDir = "asc" | "desc"
export type ContainerSort = { key: SortKey; dir: SortDir }

/** The direction a column sorts in when it is first pressed: figures heaviest first. */
export const FIRST_DIR: Record<SortKey, SortDir> = {
  state: "asc",
  name: "asc",
  cpu: "desc",
  memory: "desc",
}

/**
 * The table's order. By state is the default and puts what is failing first,
 * then by name within a state; by a figure, a container with no reading — not
 * running — goes last in either direction, because "nothing" is neither the
 * heaviest nor the lightest.
 */
export function sortContainers(
  containers: Container[],
  sort: ContainerSort,
  stats: Record<string, ContainerStats>,
  bucketOf: (container: Container) => ContainerBucket,
): Container[] {
  const flip = sort.dir === "asc" ? 1 : -1
  const byName = (a: Container, b: Container) => a.name.localeCompare(b.name)
  const figure = (c: Container) => {
    const stat = stats[c.id]
    if (!stat) return undefined
    if (sort.key === "cpu") return stat.cpuReady === false ? undefined : stat.cpuPercent
    return stat.memUsage
  }
  return [...containers].sort((a, b) => {
    switch (sort.key) {
      case "name":
        return flip * byName(a, b)
      case "state": {
        const rank = BUCKET_RANK[bucketOf(a)] - BUCKET_RANK[bucketOf(b)]
        return rank !== 0 ? flip * rank : byName(a, b)
      }
      default: {
        const x = figure(a)
        const y = figure(b)
        if (x === undefined || y === undefined) {
          if (x === y) return byName(a, b)
          return x === undefined ? 1 : -1
        }
        return x !== y ? flip * (x - y) : byName(a, b)
      }
    }
  })
}

/** Where the Containers page keeps its search, its chips and its order, which a container's rail reads too. */
export const CONTAINER_FILTER_KEYS = {
  query: "docker.containers.query",
  state: "docker.containers.state.075",
  stack: "docker.containers.stack",
  sort: "docker.containers.sort",
  /** The list as one, or cut into the projects its containers belong to. */
  view: "docker.containers.view",
} as const

export const DEFAULT_CONTAINER_SORT: ContainerSort = { key: "state", dir: "asc" }

/** The stack chip for the containers no compose project owns; brackets are not a project name. */
export const STANDALONE = "(standalone)"

/** The table's words for its order, which the rail's caption says too. */
export const SORT_WORDS: Record<SortKey, string> = {
  state: "failing first, then by name",
  name: "by name",
  cpu: "by processor",
  memory: "by memory",
}

/**
 * The containers a search, a state chip and a project leave, unordered: the
 * Containers list's own filter, which the rail beside a container's page
 * applies to the same remembered values. `stack` is an owner's key
 * (`ownerKey`): a compose project's name, a deployment's, or `STANDALONE`.
 * `nameOf` is what the list calls the owner, so a deployment is found by the
 * project's name as well as by the `jd-e…` its containers are called.
 */
export function matchingContainers(
  containers: Container[],
  { query, state, stack }: { query: string; state: ContainerBucket | ""; stack: string },
  bucketOf: (container: Container) => ContainerBucket,
  nameOf?: (container: Container) => string,
): Container[] {
  const needle = query.trim().toLowerCase()
  return containers.filter((c) => {
    if (state && bucketOf(c) !== state) return false
    if (stack && ownerKey(c) !== stack) return false
    if (!needle) return true
    return (
      c.name.toLowerCase().includes(needle) ||
      c.image.toLowerCase().includes(needle) ||
      c.composeStack?.toLowerCase().includes(needle) === true ||
      nameOf?.(c).toLowerCase().includes(needle) === true
    )
  })
}

/**
 * The release a deployment stamped on a container: its environment, and the
 * release number it ran. Undefined for a container the dashboard did not
 * deploy, and for one whose labels were written by hand to look like it.
 */
export function deploymentOf(
  container: Pick<Container, "labels">,
): { environment: number; release?: number } | undefined {
  const labels = container.labels ?? {}
  if (labels["io.just-dashboard.managed"] !== "true") return undefined
  const environment = Number(labels["io.just-dashboard.environment-id"])
  if (!Number.isInteger(environment) || environment <= 0) return undefined
  const release = Number(labels["io.just-dashboard.release-number"])
  return { environment, release: Number.isInteger(release) && release > 0 ? release : undefined }
}

/**
 * Who a container belongs to, which is what the list is filtered and grouped
 * by: a deployment (by its environment, so a compose deployment's services
 * and a single container's replicas are one), else its compose project, else
 * nobody — started by hand.
 */
export function ownerKey(container: Pick<Container, "labels" | "composeStack">): string {
  const deployment = deploymentOf(container)
  if (deployment) return `deployment:${deployment.environment}`
  return container.composeStack || STANDALONE
}

export type OwnerKind = "deployment" | "dashboard" | "stack" | "standalone"

export type ContainerOwner = {
  key: string
  kind: OwnerKind
  /** What the list calls it: the project's name, the compose project's, or Standalone. */
  name: string
  /** The deployment's summary, once the fleet has answered. */
  project?: DeploymentSummary
  stack?: string
  environment?: number
}

/** Owners in the order the filter lists them and the groups stand. */
export const OWNER_RANK: Record<OwnerKind, number> = {
  deployment: 0,
  stack: 1,
  dashboard: 2,
  standalone: 3,
}

/**
 * The owner as the list draws it. A deployment the fleet does not list (a
 * staging environment, or a reader Deploy refuses) keeps its compose
 * project's name, or says which environment it is.
 */
export function ownerOf(
  container: Pick<Container, "labels" | "composeStack">,
  environments: ReadonlyMap<number, DeploymentSummary>,
): ContainerOwner {
  const key = ownerKey(container)
  const deployment = deploymentOf(container)
  if (deployment) {
    const project = environments.get(deployment.environment)
    return {
      key,
      kind: "deployment",
      name: project?.name ?? container.composeStack ?? `Environment ${deployment.environment}`,
      project,
      stack: container.composeStack,
      environment: deployment.environment,
    }
  }
  if (container.composeStack === DASHBOARD_STACK) {
    return { key, kind: "dashboard", name: "Just Dashboard", stack: container.composeStack }
  }
  if (container.composeStack) {
    return { key, kind: "stack", name: container.composeStack, stack: container.composeStack }
  }
  return { key, kind: "standalone", name: "Standalone" }
}

/** The fleet's deployments by the environment their containers are labelled with. */
export function byEnvironment(
  fleet: ReadonlyMap<number, DeploymentSummary>,
): Map<number, DeploymentSummary> {
  return new Map([...fleet.values()].map((project) => [project.environmentId, project]))
}

/** Owners by kind, then by name, each with how many containers it has. */
export function ownersOf(
  containers: Container[],
  owner: (container: Container) => ContainerOwner,
): { owner: ContainerOwner; count: number }[] {
  const found = new Map<string, { owner: ContainerOwner; count: number }>()
  for (const c of containers) {
    const each = owner(c)
    const entry = found.get(each.key)
    if (entry) entry.count++
    else found.set(each.key, { owner: each, count: 1 })
  }
  return [...found.values()].sort(
    (a, b) =>
      OWNER_RANK[a.owner.kind] - OWNER_RANK[b.owner.kind] ||
      a.owner.name.localeCompare(b.owner.name),
  )
}

/**
 * The list cut into its owners, in `ownersOf`'s order, each keeping the order
 * the rows were given in, so a sort still sorts within a group.
 */
export function groupByOwner(
  rows: Container[],
  owner: (container: Container) => ContainerOwner,
): { owner: ContainerOwner; rows: Container[] }[] {
  const groups = new Map<string, { owner: ContainerOwner; rows: Container[] }>()
  for (const c of rows) {
    const each = owner(c)
    const group = groups.get(each.key)
    if (group) group.rows.push(c)
    else groups.set(each.key, { owner: each, rows: [c] })
  }
  return [...groups.values()].sort(
    (a, b) =>
      OWNER_RANK[a.owner.kind] - OWNER_RANK[b.owner.kind] ||
      a.owner.name.localeCompare(b.owner.name),
  )
}

export type BulkAction = "start" | "stop" | "restart" | "remove"

/**
 * Which of the chosen containers an action applies to, and which it leaves
 * out and why: Start only what is not running, Stop and Restart only what is,
 * Remove anything. The dashboard's own containers are never in a bulk Stop,
 * Restart or Remove — a select-all would otherwise take down the page that
 * is doing the stopping — and keep their verbs on their own rows.
 */
export function bulkPlan(
  chosen: Container[],
  action: BulkAction,
): { apply: Container[]; own: Container[] } {
  const own: Container[] = []
  const apply: Container[] = []
  for (const c of chosen) {
    const dashboard = c.composeStack === DASHBOARD_STACK
    const running = c.state === "running" || c.state === "restarting"
    if (action === "start") {
      if (!running && c.state !== "paused") apply.push(c)
      continue
    }
    if (dashboard) {
      if (action === "remove" || running) own.push(c)
      continue
    }
    if (action === "remove" || running) apply.push(c)
  }
  return { apply, own }
}

export type NetRate = { rx: number; tx: number }

/**
 * Bytes a second in and out, from two frames of Docker's cumulative
 * counters. A counter that went backwards is a container that restarted
 * between the frames, and a frame too close to the last says nothing, so
 * neither has a rate; nor does a container on the host's network, whose
 * traffic Docker cannot attribute.
 */
export function networkRates(
  previous: Record<string, ContainerStats>,
  next: ContainerStats[],
): Record<string, NetRate> {
  const rates: Record<string, NetRate> = {}
  for (const stat of next) {
    const before = previous[stat.id]
    if (!before || stat.networkAvailable === false) continue
    const seconds = (Date.parse(stat.ts) - Date.parse(before.ts)) / 1000
    if (!(seconds >= 0.5)) continue
    const rx = stat.netRx - before.netRx
    const tx = stat.netTx - before.netTx
    if (rx < 0 || tx < 0) continue
    rates[stat.id] = { rx: rx / seconds, tx: tx / seconds }
  }
  return rates
}

/**
 * The container actions worth a line in Recent. The rest of what Docker
 * reports — `exec_start`, `attach`, `top` — is the daemon answering
 * questions, and a feed of those is a feed of this page's own polling.
 */
const RECENT_ACTIONS = new Set([
  "start",
  "die",
  "oom",
  "kill",
  "restart",
  "pause",
  "unpause",
  "destroy",
  "create",
  "health_status: unhealthy",
  "health_status: healthy",
])

/**
 * What happened to the containers lately, newest first, with each restart
 * loop one entry and each OOM kill on the exit it caused. A `stop` and a
 * `kill` say only that an exit is coming, and the exit says it better; a
 * health check passing is news only after it had failed, so a healthy
 * verdict is kept only when the same container's previous one was not.
 */
export function recentEntries(events: DockerEvent[]): EventEntry[] {
  const containers = events.filter((e) => e.type === "container" && RECENT_ACTIONS.has(e.action))
  const ordered = [...containers].sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
  const lastHealth = new Map<string, string>()
  const kept: DockerEvent[] = []
  for (const event of ordered) {
    const owner = event.id ?? event.name
    if (event.action.startsWith("health_status")) {
      const previous = lastHealth.get(owner)
      lastHealth.set(owner, event.action)
      if (event.action === "health_status: healthy" && previous !== "health_status: unhealthy")
        continue
    }
    kept.push(event)
  }
  return foldRestarts(kept).filter(
    (entry) => entry.kind === "loop" || entry.event.action !== "kill",
  )
}

/**
 * The containers whose last exit the kernel's OOM killer caused, read from
 * the event log: the listing says 137, which `docker stop` also leaves.
 */
export function oomKilledIds(entries: EventEntry[]): Set<string> {
  const ids = new Set<string>()
  const settled = new Set<string>()
  for (const entry of entries) {
    const event = entry.kind === "loop" ? entry.exit : entry.event
    const id = event.id
    if (!id || settled.has(id)) continue
    if (entry.kind === "event" && event.action !== "die") {
      // A start after the exit means the exit is no longer the latest word.
      if (event.action === "start") settled.add(id)
      continue
    }
    settled.add(id)
    if (entry.kind === "loop" ? entry.oom : Boolean(entry.oom)) ids.add(id)
  }
  return ids
}

/**
 * The containers that keep coming back, by id: each one's latest restart loop
 * in the event log as words, "restarted ×4 in 3 min · exit 1". A container
 * that is running again reads as up and fine on its state alone, which is the
 * loop hiding behind its last good moment, so its row says this instead.
 */
export function restartLoops(entries: EventEntry[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const entry of entries) {
    if (entry.kind !== "loop") continue
    const id = entry.exit.id
    if (!id || out.has(id)) continue
    const why = entry.oom
      ? "killed for memory"
      : entry.exitCode && entry.exitCode !== "0"
        ? `exit ${entry.exitCode}`
        : undefined
    const span = spanWords(Date.parse(entry.until) - Date.parse(entry.since))
    out.set(id, [`restarted ×${entry.times} in ${span}`, why].filter(Boolean).join(" · "))
  }
  return out
}
