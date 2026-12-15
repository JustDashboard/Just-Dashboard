import { dedupeEvents, foldRestarts } from "@/lib/docker-events"
import { byteParts, bytes, percent } from "@/lib/format"
import type { DockerEvent } from "@/lib/types"
import { cores, coresOf } from "@/components/procs/shared"
import { crashed } from "@/components/docker/words"

type Tone = "default" | "warning" | "danger"

/** The tone a share of a ceiling earns, 0–100: amber from three quarters, red from nine tenths. */
export function shareTone(share: number | undefined): Tone {
  if (share === undefined) return "default"
  if (share >= 90) return "danger"
  if (share >= 75) return "warning"
  return "default"
}

/**
 * A size as a reading says it: three figures at most, so "684 MB" and "2.0 GB"
 * rather than "684.3 MB", whose tenth is noise in a figure that moves every
 * second.
 */
export function size(value: number) {
  const { value: figure, unit } = byteParts(value)
  // 1000 to 1023 of a unit is four figures in it and under one of the next,
  // which says it in three ("0.98 GB"); a tenth that rounds up to 100 is the
  // whole number ("100 MB", not "100.0 MB").
  const next = NEXT_UNIT[unit]
  if (figure >= 999.5 && next) {
    const up = figure / 1024
    return up >= 0.995 ? `1.0 ${next}` : `${up.toFixed(2)} ${next}`
  }
  return bytes(value, figure >= 99.95 ? 0 : 1)
}

/** Each unit `bytes` says and the one above it. */
const NEXT_UNIT: Record<string, string | undefined> = {
  B: "KB",
  KB: "MB",
  MB: "GB",
  GB: "TB",
  TB: "PB",
}

/**
 * Memory in words, against what the container is allowed: "684 MB of 2.0 GB
 * allowed", and its share of that as the detail. Without a limit Docker
 * reports the machine as the ceiling, and the honest denominator is the
 * server, said as such.
 */
export function memoryReading(used: number, limit: number, hostPercent?: number) {
  if (limit > 0) {
    const share = (used / limit) * 100
    return {
      words: `${size(used)} of ${size(limit)} allowed`,
      hint: `${percent(share, 0)} of its limit`,
      tone: shareTone(share),
    }
  }
  return {
    words: `${size(used)} · no limit`,
    hint: hostPercent === undefined ? undefined : `${percent(hostPercent)} of this server`,
    tone: "default" as Tone,
  }
}

/**
 * The processor in words, in cores against its quota ("0.42 of 2 cores").
 * Throttling is the one detail that outranks the share: a container held at
 * its quota is slow because of the quota, not because the server is busy.
 * `cpu` is Docker's percent of one core; `throttled` the share of scheduling
 * periods that hit the quota, measured between two frames.
 */
export function processorReading(
  cpu: number,
  quota: number,
  hostCpus: number | undefined,
  throttled: number | null | undefined,
) {
  // A quota set as a period's share is any fraction (50000 of 150000 µs is
  // 0.333… cores): said to the hundredth, as the reading beside it is.
  const words =
    quota > 0 ? `${coresOf(cpu, Number(quota.toFixed(2)))} allowed` : `${cores(cpu)} · no quota`
  if (quota > 0 && throttled != null && throttled > 0) {
    return {
      words,
      hint: `throttled in ${percent(throttled, 0)} of periods`,
      tone: (throttled >= 25 ? "danger" : throttled >= 5 ? "warning" : "default") as Tone,
    }
  }
  if (quota > 0) {
    const share = cpu / quota
    return { words, hint: `${percent(share, 0)} of its quota`, tone: shareTone(share) }
  }
  return {
    words,
    hint: hostCpus ? `of ${hostCpus} on this server` : undefined,
    tone: "default" as Tone,
  }
}

export type ExitCounts = {
  /** Exits the kernel's OOM killer caused. */
  kills: number
  /** Other exits with a status that is not a deliberate stop's. */
  crashes: number
  /** When the newest of either was. */
  last?: string
}

/**
 * How often the container was killed for memory or crashed, from its events
 * (a restart loop counts each of its exits). A clean stop is neither: it is
 * somebody's decision, not the container's trouble.
 */
export function exitCounts(events: DockerEvent[], oomKilledNow = false): ExitCounts {
  const out: ExitCounts = { kills: 0, crashes: 0 }
  const note = (time: string) => {
    if (!out.last || Date.parse(time) > Date.parse(out.last)) out.last = time
  }
  for (const entry of foldRestarts(dedupeEvents(events))) {
    if (entry.kind === "loop") {
      if (entry.oom) out.kills += entry.times
      else if (crashed(Number(entry.exitCode ?? 0))) out.crashes += entry.times
      else continue
      note(entry.exit.time)
      continue
    }
    const { event, oom } = entry
    if (event.type !== "container" || event.action !== "die") continue
    if (oom) out.kills += 1
    else if (crashed(Number(event.exitCode ?? 0))) out.crashes += 1
    else continue
    note(event.time)
  }
  // Docker's flag on a stopped container whose kill fell outside the feed.
  if (oomKilledNow && out.kills === 0) out.kills = 1
  return out
}

function times(n: number) {
  return n === 1 ? "once" : n === 2 ? "twice" : `${n.toLocaleString()} times`
}

/** The exits in words: kills first, since they are the ones a limit answers. */
export function exitWords(counts: ExitCounts) {
  if (counts.kills > 0)
    return {
      words: `Killed for memory ${times(counts.kills)}`,
      extra: counts.crashes > 0 ? `crashed ${times(counts.crashes)}` : undefined,
      tone: "danger" as Tone,
    }
  if (counts.crashes > 0)
    return {
      words: `Crashed ${times(counts.crashes)}`,
      extra: undefined,
      tone: (counts.crashes >= 3 ? "danger" : "warning") as Tone,
    }
  return { words: "No crashes", extra: undefined, tone: "default" as Tone }
}

/**
 * A container with no memory limit is worth a warning only when that absence
 * has cost something or is about to: it was killed for memory (the kernel
 * then picks its victim across the whole server), or it holds a quarter of
 * the server's memory. Every other unlimited container is the expected case.
 */
export function needsMemoryLimit(limit: number, kills: number, hostPercent?: number) {
  return limit <= 0 && (kills > 0 || (hostPercent ?? 0) >= 25)
}
