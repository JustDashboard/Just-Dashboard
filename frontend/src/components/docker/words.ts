import type { DotTone } from "@/components/status-dot"
import type { DockerEvent } from "@/lib/types"
import { duration } from "@/lib/format"

/**
 * Docker's events and exits in words, written once.
 *
 * The same exit was spelled in three files and the same event in two, and
 * the copies had drifted: a health event was "unhealthy" on the stack list
 * and "failing its check" on the stack's own services, and a die killed for
 * memory read "out of memory" in one and "killed for memory" in the other.
 * Every Docker page that says what happened says it from here.
 *
 * A state and an event keep their own words: a container the kernel killed
 * is *Out of memory* (its state, on its card and in the tables), and what
 * happened to it is "killed for memory" (the event, in Activity and on a
 * stack's strip). Both stand on the overview side by side, on purpose.
 */

/**
 * The exits a stop sends, which read as a stop rather than a failure: a clean
 * exit, an interrupt (SIGINT), a kill (SIGKILL) and a terminate (SIGTERM).
 */
export const DELIBERATE_EXITS: ReadonlySet<number> = new Set([0, 130, 137, 143])

/**
 * Docker's human duration as it reads inside a line: "About an hour" is "an
 * hour", "Less than a second" is "less than a second". Its words open a
 * status sentence, so they carry a capital that is wrong after "exit 1 ·" or
 * "for".
 */
export function dockerDuration(text: string): string {
  return text
    .trim()
    .replace(/^About (an?) /i, "$1 ")
    .replace(/^Less than/, "less than")
}

/**
 * How long ago the dashboard began listening to Docker, for "since the
 * dashboard began listening, 12m ago": "a moment ago" in its first seconds,
 * where "just now" after the comma read as a slip. `since` and `now` are Unix
 * milliseconds; a `since` a little ahead of `now` (two clocks) is a moment.
 */
export function listeningAgo(since: number, now: number): string {
  const seconds = (now - since) / 1000
  if (seconds < 45) return "a moment ago"
  return `${duration(Math.max(60, Math.floor(seconds / 60) * 60))} ago`
}

/** Whether an exit was the program failing rather than being stopped. */
export function crashed(code: number) {
  return !DELIBERATE_EXITS.has(code)
}

/** An exit status in words, for somebody who has not memorised the signals. */
export function exitWords(code: number, oomKilled?: boolean): string
export function exitWords(code: number | undefined, oomKilled?: boolean): string | undefined
export function exitWords(code: number | undefined, oomKilled = false): string | undefined {
  if (oomKilled) return "killed for memory"
  if (code === undefined) return undefined
  switch (code) {
    case 0:
      return "exited cleanly"
    case 130:
      return "interrupted"
    case 137:
      return "killed"
    case 143:
      return "stopped"
    default:
      return `exit ${code}`
  }
}

/**
 * A container event as the verb after its name ("web failing its check",
 * "db exited 1") with the dot it takes, or nothing for an event a reader does
 * not need (an exec, a kill or a stop, which only lead to the die that says
 * how it ended). `oomKilled` is for a die the kernel caused,
 * when the caller has paired it with its oom.
 */
export function changeWords(
  event: Pick<DockerEvent, "action" | "exitCode" | "level">,
  oomKilled = false,
): { verb: string; tone: DotTone } | undefined {
  const action = event.action
  if (action.startsWith("health_status")) {
    return action.endsWith("unhealthy")
      ? { verb: "failing its check", tone: "danger" }
      : { verb: "passing its check again", tone: "running" }
  }
  switch (action) {
    case "start":
      return { verb: "started", tone: "running" }
    case "unpause":
      return { verb: "resumed", tone: "running" }
    case "restart":
      return { verb: "restarted", tone: "warning" }
    case "oom":
      return { verb: "out of memory", tone: "danger" }
    case "die": {
      if (oomKilled) return { verb: "killed for memory", tone: "danger" }
      const code = event.exitCode ? Number(event.exitCode) : undefined
      if (event.level === "error" && code !== undefined && crashed(code))
        return { verb: `exited ${code}`, tone: "danger" }
      return { verb: exitWords(code) ?? "exited", tone: "stopped" }
    }
    case "pause":
      return { verb: "paused", tone: "stopped" }
    case "destroy":
      return { verb: "removed", tone: "stopped" }
    default:
      return undefined
  }
}

/** An image reference as words: the digest Docker pins a release to says nothing. */
export function imageWords(image: string): string | undefined {
  if (/^sha256:/.test(image)) return undefined
  return image.replace(/@sha256:[0-9a-f]+$/, "") || undefined
}

/**
 * The id Docker prints for an image known only by its digest, the twelve
 * characters `docker ps` shows. A container started by hand reports one once
 * its tag has moved on (`docker run nginx`, then a later `docker pull nginx`),
 * and with no project to name either it is the one thing that says what the
 * container runs.
 */
export function imageShortId(image: string): string | undefined {
  return /^sha256:([0-9a-f]{12})/.exec(image)?.[1]
}

/**
 * A count of cores as a limit is said, at the precision `cores()` gives a
 * figure, with no zero after the point: "2", "1.5", "0.33". `--cpus 0.333`
 * is a real limit, and "0.333" beside a figure of "0.12" read as two
 * different measures.
 */
export function coreCount(n: number): string {
  const fixed = n >= 10 ? n.toFixed(0) : n >= 0.995 ? n.toFixed(1) : n.toFixed(2)
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed
}

/** A limit of cores in words: "2 cores", "1 core". */
export function coresWords(limit: number): string {
  const count = coreCount(limit)
  return `${count} ${count === "1" ? "core" : "cores"}`
}

/**
 * The processor in a line of words against its limit, "1.9 of 2 cores", as
 * memory says "412 MB of 512 MB"; `used` is what `cores()` says of the
 * figure. Without a limit, or idle, it is the figure alone: an idle
 * container is near nothing.
 */
export function coresAgainst(used: string, limit: number): string {
  if (limit <= 0 || used === "idle") return used
  const figure = used.replace(/ cores?$/, "").replace(/\.0$/, "")
  return `${figure} of ${coresWords(limit)}`
}
