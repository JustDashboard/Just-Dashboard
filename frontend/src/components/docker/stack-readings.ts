import type {
  ComposeService,
  ComposeStack,
  Container,
  ContainerStats,
  DockerEvent,
} from "@/lib/types"
import { hueFor, LANES } from "@/lib/hue"
import { changeWords } from "@/components/docker/words"
import { crashed } from "@/components/docker/overview"
import type { DotTone } from "@/components/status-dot"

/**
 * What the Stacks page reads off the stack list, the containers socket and
 * the daemon's events: which chip a stack is counted under, each stack's
 * services joined to their live containers and summed, and the last things
 * that happened to them.
 */

/**
 * A stack's colour: its name's lane, the same on every visit. A compose
 * project is a namespace, which is what lanes name (§15), and it is what ties
 * a stack's containers in the table to its name in Recent.
 */
export function stackLane(stack: string) {
  return hueFor(stack, LANES)
}

/** Where a stack sits for the page's state chips. Every stack is in exactly one. */
export type StackBucket = "running" | "stopped" | "undeployed"

export function stackBucket(stack: ComposeStack): StackBucket {
  if (stack.running > 0) return "running"
  if (stack.deployed) return "stopped"
  return "undeployed"
}

const BUCKET_RANK: Record<StackBucket, number> = {
  running: 1,
  stopped: 2,
  undeployed: 3,
}

/** One row under a stack: the compose service, and its container where one exists. */
export type ServiceLine = {
  /** The container's id, or the stack and service for one compose never created. */
  key: string
  service: ComposeService
  /** The socket's copy, which moves the moment Docker does; the stack list polls. */
  container?: Container
  stat?: ContainerStats
  /** Running under this project name with no service in the compose file. */
  orphan: boolean
  state: string
  health?: string
}

/**
 * The compose project the dashboard itself runs as: `name:` in the shipped
 * docker-compose.yml. A project of another name is the dashboard too when its
 * containers say so (`dashboardProjects` in `containers.ts`).
 */
export const DASHBOARD_STACK = "just-dashboard"

/** The containers a stack's services run as, where they exist. */
export function stackContainers(line: Pick<StackLine, "lines">): Container[] {
  return line.lines.flatMap((each) => (each.container ? [each.container] : []))
}

export type StackLine = {
  stack: ComposeStack
  bucket: StackBucket
  lines: ServiceLine[]
  /** Percent of one core, summed over the stack's measured containers. */
  cpu: number
  memory: number
  /** Whether any running container has a reading yet. */
  measured: boolean
}

/** Worst first: failing its check, then down, then never created, then up. */
function serviceRank(line: ServiceLine) {
  if (line.health === "unhealthy") return 0
  if (line.service.missing) return 2
  if (line.state !== "running") return 1
  return 3
}

/**
 * Every stack with its services joined to the containers socket, worst first:
 * the stacks that need attention, then those running, those stopped, and the
 * compose files never deployed — each in name order, so a stack does not move
 * because a reading did.
 */
export function stackLines(
  stacks: ComposeStack[],
  containers: Container[],
  stats: Record<string, ContainerStats>,
): StackLine[] {
  const byId = new Map(containers.map((c) => [c.id, c]))
  return stacks
    .map((stack) => {
      const orphans = new Set(stack.orphans)
      const lines = stack.services
        .map((service): ServiceLine => {
          const container = service.container ? byId.get(service.container) : undefined
          return {
            key: service.container || `${stack.name}/${service.name}`,
            service,
            container,
            stat: service.container ? stats[service.container] : undefined,
            orphan: orphans.has(service.name),
            state: container?.state ?? service.state,
            health: container ? container.health : service.health,
          }
        })
        .sort(
          (a, b) => serviceRank(a) - serviceRank(b) || a.service.name.localeCompare(b.service.name),
        )
      let cpu = 0
      let memory = 0
      let measured = false
      for (const line of lines) {
        if (line.state !== "running" || !line.stat) continue
        memory += line.stat.memUsage
        if (line.stat.cpuReady === false) continue
        cpu += line.stat.cpuPercent
        measured = true
      }
      return { stack, bucket: stackBucket(stack), lines, cpu, memory, measured }
    })
    .sort(
      (a, b) =>
        BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket] || a.stack.name.localeCompare(b.stack.name),
    )
}

/** Where the Stacks page keeps its search and its state chip, which a stack's rail reads too. */
export const STACK_FILTER_KEYS = {
  query: "docker.stacks.query",
  state: "docker.stacks.state.075",
} as const

/**
 * The stacks a search, a state chip and a band's pick leave, in the list's
 * order. A stack found by one of its services or their images says which
 * (`matched`), since the row no longer lists them.
 */
export function visibleStacks(
  lines: StackLine[],
  { query, state, focus }: { query: string; state?: StackBucket | ""; focus?: string },
): { line: StackLine; matched?: string[] }[] {
  const needle = query.trim().toLowerCase()
  return lines.flatMap((line) => {
    if (state && line.bucket !== state) return []
    if (focus && line.stack.name !== focus) return []
    if (!needle || line.stack.name.toLowerCase().includes(needle)) return [{ line }]
    const matched = line.lines
      .filter(
        (s) =>
          s.service.name.toLowerCase().includes(needle) ||
          s.service.image.toLowerCase().includes(needle),
      )
      .map((s) => s.service.name)
    return matched.length > 0 ? [{ line, matched }] : []
  })
}

/** The exit code Docker wrote into a stopped container's status, "Exited (137) 3 minutes ago". */
export function exitCode(status: string): number | undefined {
  const match = status.match(/^Exited \((\d+)\)/i)
  return match ? Number(match[1]) : undefined
}

/** A change to one of the stacks' containers, as one line of the Recent block. */
export type StackChange = {
  key: string
  /** Milliseconds since the epoch. */
  at: number
  stack: string
  service: string
  image?: string
  verb: string
  tone: DotTone
}

/** An oom and the die it causes are one event a second apart, and are said as one. */
const FOLD_MS = 5000

/**
 * The daemon's events that changed whether a stack's service is serving,
 * newest first. A create, a kill and a network attach are the steps of
 * something else — the start or the exit that follows says what happened —
 * so they are left out, and an out-of-memory kill and the exit it causes are
 * one line rather than two.
 */
export function stackChanges(events: DockerEvent[]): StackChange[] {
  const out: StackChange[] = []
  const sorted = events
    .filter((e) => e.type === "container" && e.stack)
    .map((e) => ({ event: e, at: Date.parse(e.time) }))
    .sort((a, b) => b.at - a.at)
  for (const { event, at } of sorted) {
    const said = changeWords(event)
    if (!said) continue
    const service = event.service || event.name
    const previous = out[out.length - 1]
    if (
      previous &&
      previous.stack === event.stack &&
      previous.service === service &&
      Math.abs(previous.at - at) <= FOLD_MS &&
      (event.action === "oom" || previous.verb === "out of memory")
    ) {
      out[out.length - 1] = { ...previous, verb: "killed for memory", tone: "danger" }
      continue
    }
    out.push({
      key: `${event.time}/${event.stack}/${service}/${event.action}`,
      at,
      stack: event.stack!,
      service,
      image: event.image,
      ...said,
    })
  }
  return out
}

/** A segment of a stack's strip: what its service is doing, as the strip draws it. */
export type ServiceSegment = {
  name: string
  state: "missing" | "running" | "starting" | "failing" | "stopped"
  word: string
}

/**
 * Each service the project declares, once, in the order it declares them:
 * up, starting, failing, stopped, or not created. A service whose container
 * exited reads as the container cards and Activity read the exit
 * (`crashed`): a stop is grey, and a failure or a kill for memory red.
 * `oomKilled` is the ids the event log says the kernel killed, which the
 * listing's 137 cannot tell from `docker stop`'s.
 */
export function serviceSegments(
  stack: Pick<ComposeStack, "services" | "declared">,
  oomKilled: ReadonlySet<string> = new Set(),
): ServiceSegment[] {
  const byName = new Map(stack.services.map((s) => [s.name, s]))
  // The backend always sends the list; a stack handed over without one still draws its services.
  const names = [...new Set([...(stack.declared ?? []), ...stack.services.map((s) => s.name)])]
  return names.map((name) => {
    const service = byName.get(name)
    if (!service || service.missing) return { name, state: "missing", word: "not created" }
    if (service.state === "running") {
      return service.health === "unhealthy"
        ? { name, state: "failing", word: "unhealthy" }
        : service.health === "starting"
          ? { name, state: "starting", word: "starting" }
          : { name, state: "running", word: "running" }
    }
    if (service.state === "restarting" || service.state === "dead") {
      return { name, state: "failing", word: service.state }
    }
    if (service.state === "exited" && oomKilled.has(service.container)) {
      return { name, state: "failing", word: "killed for memory" }
    }
    return crashed(service)
      ? { name, state: "failing", word: service.status }
      : { name, state: "stopped", word: service.status || service.state }
  })
}
