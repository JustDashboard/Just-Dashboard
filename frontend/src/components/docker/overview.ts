import type { Container, ContainerStats, DockerEvent, DockerEventFeed } from "@/lib/types"
import type { DotTone } from "@/components/status-dot"
import { settleOrder } from "@/lib/settle-order"
import { duration } from "@/lib/format"
import { exitCodeOf, exitedWhen, type ContainerBucket } from "@/components/docker/containers"
import { DELIBERATE_EXITS, dockerDuration } from "@/components/docker/words"

/**
 * The words the Docker overview reads the daemon's events in: the last thing
 * that happened to each container. Which containers are failing is the
 * Containers page's reading (`containers.ts`), so the overview's verdict and
 * the table it opens count the same ones.
 */

/** How many containers and changes the overview names; their pages have the rest. */
export const NAMED = 5

/**
 * The order the overview names containers in: what is failing, then what is
 * starting, then the running by the memory they hold, then the paused and the
 * stopped, which fill the list only on a host with fewer running than it
 * names. Memory rather than processor, because a processor reading jumps from
 * frame to frame and the cards would trade places with it.
 *
 * `held` is the order the running were last drawn in, and they keep it until
 * one clearly passes the one above (`settleOrder`), so a wobble moves no card.
 * A container with no reading yet is not held: when the first frame lands the
 * list is sorted by what it says, not by the names it was drawn in waiting.
 */
export function containerOrder(
  rows: { container: Container; bucket: ContainerBucket }[],
  stats: Record<string, ContainerStats>,
  held: string[],
): string[] {
  const of = (bucket: ContainerBucket) =>
    rows
      .filter((row) => row.bucket === bucket)
      .map((row) => row.container)
      .sort((a, b) => a.name.localeCompare(b.name))
  const ids = (list: Container[]) => list.map((c) => c.id)
  const running = settleOrder(
    held.filter((id) => stats[id]),
    of("running").map((c) => ({ key: c.id, value: stats[c.id]?.memUsage ?? 0 })),
  )
  return [
    ...ids(of("failing")),
    ...ids(of("starting")),
    ...running,
    ...ids(of("paused")),
    ...ids(of("stopped")),
  ]
}

/**
 * What `containerOrder` holds on the next frame: the running as they were just
 * drawn, those with a reading only. The order drawn while the readings were on
 * their way is the names', and holding it kept a container under a smaller one
 * until it passed that one by a quarter, which on a host of near neighbours is
 * never: with a hundred containers the five cards were mostly not the busiest.
 */
export function heldOrder(
  order: string[],
  buckets: ReadonlyMap<string, ContainerBucket>,
  stats: Record<string, ContainerStats>,
): string[] {
  return order.filter((id) => buckets.get(id) === "running" && stats[id] !== undefined)
}

/**
 * The line under a card's state word: how long a running container has been
 * up and whether a check vouches for it, or when a stopped one stopped and
 * with what. A health the word already says (*Unhealthy*, *Starting*) is not
 * said twice, and an exit the word explains (*Out of memory*, or *Stopped* for a
 * finish or a stop somebody asked for) keeps only when.
 */
export function cardDetail(
  container: Pick<Container, "state" | "status" | "uptimeSeconds" | "health" | "inspected">,
  oomKilled = false,
  /**
   * When it exited, in the words the page's Activity says it in (`ago`), where
   * the event log has the exit: Docker's own "12 minutes ago" beside
   * Activity's "12m ago" was one exit worded twice on one page.
   */
  exited?: string,
): string {
  if (container.state === "running") {
    const parts: string[] = []
    if (container.uptimeSeconds > 0) parts.push(`for ${duration(container.uptimeSeconds)}`)
    if (container.health === "healthy") parts.push("healthy")
    else if (!container.health && container.inspected) parts.push("no health check")
    return parts.join(" · ")
  }
  if (container.state === "exited") {
    const when = exited ?? exitedWhen(container) ?? ""
    const code = exitCodeOf(container)
    if (oomKilled || code === undefined || DELIBERATE_EXITS.has(code)) return when
    return [`exit ${code}`, when].filter(Boolean).join(" · ")
  }
  // Docker's "Restarting (1) 5 seconds ago": the word is Restarting, so the
  // line is the exit it is restarting from and when.
  const restarting = container.status.match(/^Restarting\s*\((-?\d+)\)\s*(.*?)\s*$/i)
  if (restarting) {
    const when = dockerDuration(restarting[2])
    return [`exit ${restarting[1]}`, when].filter(Boolean).join(" · ")
  }
  // "Up 3 hours (Paused)": the word is Paused already. "Removal In Progress"
  // is what Being removed says.
  if (container.state === "removing") return ""
  const paused = container.status.match(/^Up\s+(.+?)\s*\(Paused\)\s*$/i)
  if (paused) return `for ${dockerDuration(paused[1])}`
  return container.status.replace(/^(Up|Created|Restarting|Paused|Dead)\s*/i, "").trim()
}

/**
 * What the containers hold together, over the running ones with a reading: a
 * processor figure only from those that have measured an interval, so the
 * first frame after a start does not count as idle.
 */
export function containerTotals(containers: Container[], stats: Record<string, ContainerStats>) {
  let cpu = 0
  let memory = 0
  let measured = 0
  for (const c of containers) {
    const stat = stats[c.id]
    if (c.state !== "running" || !stat) continue
    memory += stat.memUsage
    if (stat.cpuReady === false) continue
    cpu += stat.cpuPercent
    measured += 1
  }
  return { cpu, memory, measured }
}

/** Docker's "Exited (137) 12 minutes ago", as its code and how long ago. */
export function exitOf(container: Pick<Container, "state" | "status">) {
  if (container.state !== "exited") return undefined
  const match = container.status.match(/^Exited \((-?\d+)\)\s*(.*)$/i)
  if (!match) return undefined
  return { code: Number(match[1]), ago: match[2].trim() }
}

/**
 * Whether a container that is not running stopped because something went
 * wrong, as the cards, Activity and the Containers page read an exit: a
 * status a stop leaves (`DELIBERATE_EXITS`: a finish, an interrupt, and
 * `docker stop`'s SIGTERM or the SIGKILL after its timeout) is a stop, any
 * other the program failing. The listing cannot tell the kernel's OOM kill
 * from that SIGKILL, so a caller that knows of one (`oomKilledIds`) says so
 * beside this; with 0 and 143 alone as stops, a 137 stop drew a compose
 * card's service red beside a container card that said Stopped.
 */
export function crashed(container: Pick<Container, "state" | "status">) {
  const exit = exitOf(container)
  return exit !== undefined && !DELIBERATE_EXITS.has(exit.code)
}

/** The actions an event is worth a line for. The rest — exec, attach, kill before a die — are the daemon working. */
const WORDS: Record<string, [string, DotTone]> = {
  start: ["started", "running"],
  restart: ["restarted", "warning"],
  // An oom with no exit beside it: a process inside ran out, and the container
  // may have lived on (`changeWords`' word).
  oom: ["out of memory", "danger"],
  "health_status: unhealthy": ["failing its health check", "danger"],
  "health_status: healthy": ["healthy again", "running"],
  destroy: ["removed", "stopped"],
  create: ["created", "notice"],
  pause: ["paused", "warning"],
  unpause: ["resumed", "running"],
}

/** How close an OOM kill and the exit it causes are, for the two to be read as one. */
const OOM_WINDOW = 10_000

const DAY = 86_400_000
const HOUR = 3_600_000

export type ContainerChange = {
  /** The container's name, which survives a compose redeploy where its id does not. */
  name: string
  id?: string
  image?: string
  stack?: string
  action: string
  verb: string
  tone: DotTone
  /** Unix milliseconds. */
  at: number
  /** Exits with an error in the hour before this change: a container that keeps coming back is still a problem. */
  crashes: number
}

/** A die's status as a number, or undefined where the event gave none. */
function exitCodeOfEvent(event: DockerEvent): number | undefined {
  const code = event.exitCode?.trim()
  if (!code) return undefined
  const n = Number(code)
  return Number.isInteger(n) ? n : undefined
}

/**
 * Whether a die was a failure, as the Containers page reads an exit: a status
 * a stop leaves (`DELIBERATE_EXITS`: a finish, an interrupt, `docker stop`'s
 * SIGTERM and the SIGKILL after its timeout) is a stop, unless the kernel's
 * OOM killer sent the kill. A 137 read as a crash put "exited 137" in red
 * beside a card that said Stopped, for the commonest stop there is: an app
 * that ignores SIGTERM.
 */
function dieFailed(code: number | undefined, oom: boolean) {
  if (oom) return true
  return code !== undefined && !DELIBERATE_EXITS.has(code)
}

/**
 * An exit the kernel caused, in `words.ts`' word for it (`exitWords`), which
 * the compose strip and the stack pages say too: "ran out of memory" here
 * beside "killed for memory" there was one kill worded twice. The card's
 * *Out of memory* is a state, not this event, and keeps its word.
 */
const KILLED_FOR_MEMORY: [string, DotTone] = ["killed for memory", "danger"]

function eventWords(event: DockerEvent, oom: boolean): [string, DotTone] | undefined {
  if (event.action === "die") {
    if (oom) return KILLED_FOR_MEMORY
    const code = exitCodeOfEvent(event)
    if (!dieFailed(code, false)) return ["stopped", "stopped"]
    return [`exited ${code}`, "danger"]
  }
  return WORDS[event.action]
}

/**
 * The name compose gives a container it is about to put in another's place:
 * the old one's id cut to twelve, an underscore, and the service's name. It
 * is renamed to the real name a moment later, so its create is not a change
 * of its own: drawn, it was a line nobody could open.
 */
const TEMPORARY_NAME = /^[0-9a-f]{12}_/

/**
 * The last thing that happened to each container in the last day, newest
 * first — one line per container, as Services' Recent block has one per unit.
 *
 * A stop is a kill, a die and a stop in that order, a restart is a die and a
 * start, and an OOM kill is an oom and a die a moment apart; each is read as
 * the one thing it was. A container that started after crashing says how
 * many times it crashed in the hour, because "started" over a restart loop is
 * the loop hiding behind its last good moment.
 */
export function recentChanges(events: DockerEvent[], now: number): ContainerChange[] {
  // When each container was last renamed, by id: a temporary name with a
  // rename after it was compose's, and goes.
  const renamed = new Map<string, number>()
  for (const e of events) {
    if (e.type !== "container" || e.action !== "rename" || !e.id) continue
    const at = Date.parse(e.time)
    if (Number.isFinite(at)) renamed.set(e.id, Math.max(at, renamed.get(e.id) ?? at))
  }
  const ofContainers = events
    .filter((e) => e.type === "container" && e.name)
    .map((e) => ({ event: e, at: Date.parse(e.time) }))
    .filter(({ at }) => Number.isFinite(at) && now - at <= DAY && at <= now + 60_000)
    .filter(
      ({ event, at }) =>
        !TEMPORARY_NAME.test(event.name) || !event.id || (renamed.get(event.id) ?? -1) < at,
    )
    .sort((a, b) => b.at - a.at)

  const seen = new Set<string>()
  const changes: ContainerChange[] = []
  for (const { event, at } of ofContainers) {
    if (seen.has(event.name)) continue
    const mine = ofContainers.filter((e) => e.event.name === event.name)
    const oomBeside = (dieAt: number) =>
      mine.some((e) => e.event.action === "oom" && Math.abs(e.at - dieAt) <= OOM_WINDOW)
    const oom = event.action === "die" && oomBeside(at)
    const words = eventWords(event, oom)
    if (!words) continue
    // An oom with its exit beside it is drawn once, by the exit.
    if (event.action === "oom" && mine.some((e) => e.event.action === "die" && e.at >= at)) {
      continue
    }
    seen.add(event.name)
    const crashes = mine.filter(
      (e) =>
        e.event.action === "die" &&
        e.at <= at &&
        at - e.at <= HOUR &&
        dieFailed(exitCodeOfEvent(e.event), oomBeside(e.at)),
    ).length
    changes.push({
      name: event.name,
      id: event.id,
      image: event.image,
      stack: event.stack,
      action: event.action,
      verb: words[0],
      tone: words[1],
      at,
      crashes,
    })
  }
  return changes
}

/**
 * When each container last exited, by id, in Unix milliseconds: what a stopped
 * card says its exit in, so it reads as Activity reads the same exit.
 *
 * Only an exit nothing started after: the log follows Docker's stream without
 * asking for what it missed, so across a daemon restart the exit at its
 * shutdown can be missing, and the newest die in the log is then an older run
 * that the start after it ended. That one is not the exit the card is about,
 * and the card keeps Docker's own words.
 */
export function lastExits(events: DockerEvent[]): Map<string, number> {
  const dies = new Map<string, number>()
  const starts = new Map<string, number>()
  for (const e of events) {
    if (e.type !== "container" || !e.id || (e.action !== "die" && e.action !== "start")) continue
    const at = Date.parse(e.time)
    if (!Number.isFinite(at)) continue
    const latest = e.action === "die" ? dies : starts
    if (at > (latest.get(e.id) ?? -Infinity)) latest.set(e.id, at)
  }
  const exits = new Map<string, number>()
  for (const [id, at] of dies) if (at >= (starts.get(id) ?? -Infinity)) exits.set(id, at)
  return exits
}

/**
 * How far back Activity's read reaches.
 *
 * `span` is its words: "in the last day", or "lately" where the read did not
 * cover the day. A read of the newest `limit` that came back full, with its
 * oldest event younger than a day, did not: a restart loop fills two hundred
 * events in an hour. Nor did a log younger than a day: the backend's ring
 * starts when it first reads Docker (`since`), and every restart of the
 * dashboard, a self-update overnight among them, starts it again, so "nothing
 * in the last day" over ten minutes of log hid the crash loop before it.
 * `since` is that start, given only when it is younger than a day and the
 * read reaches back to it: a full read whose oldest event came after it
 * covers its own hours, not the log's.
 */
export function activityWindow(
  read: Pick<DockerEventFeed, "events" | "since"> | undefined,
  limit: number,
  now: number,
): { span: "in the last day" | "lately"; since?: number } {
  // Read defensively: a proxy's or an older backend's answer without a field
  // is a read that says less, not a page that throws.
  const began = read?.since ? Date.parse(read.since) : NaN
  const events = Array.isArray(read?.events) ? read.events : []
  // Where the read reaches back to: all the log, unless it came back full.
  const oldest =
    events.length < limit
      ? -Infinity
      : Math.min(...events.map((e) => Date.parse(e.time)).filter(Number.isFinite))
  const reached = Number.isFinite(oldest) ? oldest : -Infinity
  if (Number.isFinite(began) && now - began < DAY) {
    return reached > began ? { span: "lately" } : { span: "lately", since: began }
  }
  return { span: now - reached < DAY ? "lately" : "in the last day" }
}

/** Every event the feeds have sent, once: the socket replays its buffer on every reconnect. */
export function mergeEvents(previous: DockerEvent[], batch: DockerEvent[], limit = 300) {
  const key = (e: DockerEvent) => `${e.time}\u0000${e.type}\u0000${e.action}\u0000${e.id ?? e.name}`
  const seen = new Set<string>()
  const out: DockerEvent[] = []
  for (const event of [...batch, ...previous]) {
    const k = key(event)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(event)
  }
  return out.sort((a, b) => Date.parse(b.time) - Date.parse(a.time)).slice(0, limit)
}
