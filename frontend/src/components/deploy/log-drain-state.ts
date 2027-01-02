import type { LogDrain, LogDrainKind } from "@/lib/types"
import { shortAge } from "@/components/deploy/short-age"

/**
 * What a drain's row and the section say about it, kept apart
 * from the page so it is tested in `bun test src`. The sentences a drain's
 * popover reads out are `drainHealth`'s and `drainReach`'s in `log-drains.ts`;
 * this is the one word beside the dot, the one figure after it, and the state
 * beside the page's name.
 */

export type DrainState = "paused" | "failing" | "waiting" | "shipping"

/** `drainHealth`'s own rule, as a state: paused first, then a failure newer than the last success. */
export function drainState(drain: Pick<LogDrain, "enabled" | "status">): DrainState {
  if (!drain.enabled) return "paused"
  const { status } = drain
  const lastSuccess = status.lastSuccessAt ? Date.parse(status.lastSuccessAt) : 0
  const lastError = status.lastErrorAt ? Date.parse(status.lastErrorAt) : 0
  if (lastError > lastSuccess && status.lastError) return "failing"
  return lastSuccess ? "shipping" : "waiting"
}

/** The dot and the word in a drain's state column. */
export function drainStateWord(
  drain: Pick<LogDrain, "enabled" | "status">,
  now = Date.now(),
): { tone: "running" | "stopped" | "warning" | "unknown"; label: string } {
  switch (drainState(drain)) {
    case "paused":
      return { tone: "stopped", label: "Paused" }
    case "failing":
      return {
        tone: "warning",
        label: `Failing ${shortAge(drain.status.lastErrorAt, now)}`.trim(),
      }
    case "waiting":
      return { tone: "unknown", label: "Nothing sent" }
    default:
      return { tone: "running", label: "Shipping" }
  }
}

/**
 * The one figure a row has room for, the most pressing first: what waits
 * while a destination refuses, what was dropped, else what was shipped.
 */
export function drainFigure(drain: Pick<LogDrain, "enabled" | "status">): {
  text: string
  warning: boolean
} {
  const { status } = drain
  if (drainState(drain) === "failing" && status.queued > 0)
    return { text: `${status.queued.toLocaleString()} waiting`, warning: true }
  // A paused drain is dropping nothing now; what it dropped is in its detail.
  if (drain.enabled && status.dropped > 0)
    return { text: `${status.dropped.toLocaleString()} dropped`, warning: true }
  return { text: `${status.shipped.toLocaleString()} shipped`, warning: false }
}

/** The page's one state, beside its name: what is failing, or how many ship. */
export function drainsState(drains: Pick<LogDrain, "enabled" | "status">[]): {
  tone: "running" | "stopped" | "warning" | "unknown"
  label: string
} {
  const count = (state: DrainState) => drains.filter((drain) => drainState(drain) === state).length
  const failing = count("failing")
  if (failing > 0) return { tone: "warning", label: `${failing} failing` }
  const shipping = count("shipping")
  if (shipping > 0)
    return {
      tone: "running",
      label: shipping === drains.length ? "All shipping" : `${shipping} shipping`,
    }
  return count("paused") === drains.length
    ? { tone: "stopped", label: "All paused" }
    : { tone: "unknown", label: "Nothing sent" }
}

/** Whether a drain carries a project's records: every project's, or the ones it names. */
export function drainTakes(drain: Pick<LogDrain, "projects">, projectId: number) {
  return drain.projects.length === 0 || drain.projects.includes(projectId)
}

/**
 * The projects no running drain copies, in the fleet's order: each row says
 * what one drain carries, and this is the other way round.
 */
export function uncopiedProjects<P extends { id: number }>(
  drains: Pick<LogDrain, "enabled" | "projects">[],
  projects: P[],
): P[] {
  const copying = drains.filter((drain) => drain.enabled)
  return projects.filter((project) => !copying.some((drain) => drainTakes(drain, project.id)))
}

/** The product each format is drawn as: the protocol's own mark for plain HTTP. */
export const DRAIN_PRODUCT: Record<LogDrainKind, string> = {
  otlp: "opentelemetry",
  loki: "grafana",
  http: "webhook",
}
