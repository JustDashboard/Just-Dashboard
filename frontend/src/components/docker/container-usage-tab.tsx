"use client"

import { useMemo, useState } from "react"
import { INLINE_LINK, TextLink } from "@/components/inline-link"
import { cn } from "@/lib/utils"
import { Cpu, Gauge, ListOrdered, RefreshClockwise, Warning } from "@/components/icons"
import { minuteAt, relativeTime } from "@/lib/format"
import { containerRates } from "@/lib/container-usage"
import type { ContainerRow } from "@/lib/metrics/range"
import type { ContainerDetail, ContainerStats } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { useContainerFrame } from "@/hooks/use-container-live"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { TileTrend } from "@/components/sparkline"
import { Stale } from "@/components/stale"
import { ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { HUE } from "@/components/live-figure"
import { RuntimeUsage } from "@/components/deploy/runtime-usage"
import { newestReadings, type RecordedReading } from "@/components/deploy/runtime-model"
import { Definition } from "@/components/docker/explain"
import { usageMarkers } from "@/components/docker/usage-markers"
import {
  exitCounts,
  exitWords,
  memoryReading,
  needsMemoryLimit,
  processorReading,
  shareTone,
  type ExitCounts,
} from "@/components/docker/container-usage-model"
import { ContainerInterfaces } from "@/components/docker/container-interfaces"
import { LimitsDialog } from "@/components/docker/container-limits"
import { useContainerEvents } from "@/components/docker/use-container-events"

/**
 * What the container is using, read for what a reader opens Usage to learn:
 * is it near what it is allowed, is it held back by its quota, has it been
 * killed or crashed, and when. Four reading lines say each measure against
 * its limit in words over the project Runtime page's charts (`RuntimeUsage`),
 * which carry the container's exits, kills and restart loops as marks where
 * they fell. Limits is the head's verb; a missing memory limit is said only
 * where its absence has cost something or is about to.
 *
 * It was the Metrics page's five tiles over the charts and, under them, a
 * Breakdown of four more panels — an allocation bar, a quota grid, a limits
 * block with its own form and an interface table — each with a paragraph of
 * explanation, so the one figure that mattered was said three times a screen
 * apart.
 */
export function ContainerUsageTab({
  detail,
  onLimitsSaved,
}: {
  detail: ContainerDetail
  onLimitsSaved: () => void
}) {
  const { can } = useAuth()
  const [editing, setEditing] = useState(false)
  const running = detail.state === "running"
  const feed = useContainerEvents(detail.id)
  const events = feed.data?.events
  const markers = useMemo(() => usageMarkers(events ?? []), [events])
  const exits = useMemo(
    () => exitCounts(events ?? [], detail.oomKilled === true),
    [events, detail.oomKilled],
  )
  const control = can("service.control")
  const edit = control ? () => setEditing(true) : undefined
  // The live frame says the server's cores, the most a limit may be.
  const frame = useContainerFrame(detail.id)

  return (
    <div className="flex min-w-0 flex-col gap-8" data-testid="container-usage">
      <RuntimeUsage
        containerId={detail.id}
        name={detail.name}
        events={markers}
        running={running}
        verbs={
          edit && (
            <Button size="sm" variant="outline" onClick={edit} aria-label="Change limits">
              Limits
            </Button>
          )
        }
        readings={(rows, over, loading) => (
          <UsageReadings
            detail={detail}
            running={running}
            rows={rows}
            over={over}
            loading={loading}
            feed={feed}
            exits={feed.data || detail.oomKilled ? exits : undefined}
            onEdit={edit}
          />
        )}
      />
      <ContainerInterfaces detail={detail} running={running} />
      <LimitsDialog
        detail={detail}
        hostCpus={frame.stats?.hostCpus}
        open={editing}
        onClose={() => setEditing(false)}
        onSaved={onLimitsSaved}
      />
    </div>
  )
}

/**
 * The four readings: memory and processor against what the container may
 * use, how often it was killed or crashed, and its processes. They read the
 * frame the charts' socket already holds (`useContainerFrame`), keeping the
 * one before it, since throttling is measured between two. Not running, or
 * before the first frame, each figure is the newest recorded row's, marked
 * with its minute, so a stopped container still says where it stood.
 */
function UsageReadings({
  detail,
  running,
  rows,
  over,
  loading,
  exits,
  feed,
  onEdit,
}: {
  detail: ContainerDetail
  running: boolean
  rows: ContainerRow[]
  over: string
  loading: boolean
  exits?: ExitCounts
  feed: ReturnType<typeof useContainerEvents>
  onEdit?: () => void
}) {
  const frame = useContainerFrame(detail.id)
  const [pair, setPair] = useState<{ current?: ContainerStats; previous?: ContainerStats }>({})
  if (frame.stats !== pair.current) setPair({ current: frame.stats, previous: pair.current })
  // Not running, a frame in the store is an earlier visit's.
  const stats = running ? pair.current : undefined
  const throttled = stats ? containerRates(stats, pair.previous).throttledPercent : undefined
  const newest = useMemo(() => newestReadings(rows), [rows])
  const memLimit = detail.memoryLimit || (stats?.memLimited ? stats.memLimit : 0)
  const quota = detail.cpuLimit || stats?.cpuLimit || 0
  const pidsLimit = stats?.pidsLimit ?? 0

  const asOf = (reading: RecordedReading | undefined) =>
    reading ? `as of ${minuteAt(new Date(reading.ts))}` : undefined
  // "Not running" is the head's to say, once; a line says what it lacks.
  const absent = (
    <NoReading>
      {running ? "Waiting for Docker" : loading ? "Reading its history" : "Nothing recorded"}
    </NoReading>
  )
  const trend = (key: "cpu" | "mem" | "pids", name: string, color: string, max?: number) => {
    const values = rows.flatMap((row) => (row[key] === null ? [] : [row[key]]))
    return values.length < 2 ? undefined : (
      <TileTrend values={values} max={max} color={color} label={`${name} over ${over}`} />
    )
  }

  const mem = stats?.memUsage ?? newest.mem?.value
  const memory = mem === undefined ? undefined : memoryReading(mem, memLimit, stats?.memHostPercent)
  const liveCpu = stats?.cpuReady ? stats.cpuPercent : undefined
  const cpu = liveCpu ?? newest.cpu?.value
  const processor =
    cpu === undefined ? undefined : processorReading(cpu, quota, stats?.hostCpus, throttled)
  const pids = stats?.pids ?? newest.pids?.value
  const pidsShare = pids !== undefined && pidsLimit > 0 ? (pids / pidsLimit) * 100 : undefined
  // A known crash remains evidence even when Docker stopped reporting.
  const complete = feed.data?.listening && !feed.error
  const exit = exits && (complete || exits.kills || exits.crashes) ? exitWords(exits) : undefined
  const missing = feed.error ? "Unavailable" : feed.data ? "Not listening" : "Reading its events"
  const warn = needsMemoryLimit(memLimit, exits?.kills ?? 0, stats?.memHostPercent)

  return (
    // Two to a row only where a line has room for its words beside its trend:
    // the tab's width, not the window's, which a rail or a sheet narrows.
    <div className="@container flex min-w-0 flex-col gap-4">
      <ReadingLines data-testid="usage-readings" className="xl:grid-cols-1 @3xl:grid-cols-2">
        <ReadingLine
          mark={<ReadingMark glyph={Gauge} hue={HUE.mem} tone={memory?.tone} />}
          name={
            <>
              Memory
              <Definition name="memoryLimit" />
            </>
          }
          hint={memory && (stats ? memory.hint : asOf(newest.mem))}
          trend={trend("mem", "Memory", HUE.mem, memLimit > 0 ? memLimit : undefined)}
        >
          {memory ? <span className="numeric">{memory.words}</span> : absent}
        </ReadingLine>
        <ReadingLine
          mark={<ReadingMark glyph={Cpu} hue={HUE.cpu} tone={processor?.tone} />}
          name={
            <>
              Processor
              <Definition name="cpuShare" />
            </>
          }
          hint={processor && (liveCpu !== undefined ? processor.hint : asOf(newest.cpu))}
          trend={trend("cpu", "Processor", HUE.cpu, quota > 0 ? quota * 100 : undefined)}
        >
          {processor ? <span className="numeric">{processor.words}</span> : absent}
        </ReadingLine>
        <ReadingLine
          mark={<ReadingMark glyph={RefreshClockwise} tone={exit?.tone} />}
          name="Exits"
          hint={
            exits?.last
              ? [exit?.extra, `last ${relativeTime(exits.last)}`].filter(Boolean).join(" · ")
              : undefined
          }
        >
          {exit ? exit.words : <NoReading>{missing}</NoReading>}
        </ReadingLine>
        <ReadingLine
          mark={<ReadingMark glyph={ListOrdered} hue={HUE.load} tone={shareTone(pidsShare)} />}
          name="Processes"
          hint={
            pids !== undefined && !stats && newest.pids
              ? minuteAt(new Date(newest.pids.ts))
              : undefined
          }
          trend={trend("pids", "Processes", HUE.load)}
        >
          {pids === undefined ? (
            absent
          ) : (
            <span className="numeric">
              {!stats
                ? pids.toLocaleString() + " at last sample"
                : pidsLimit > 0
                  ? `${pids.toLocaleString()} of ${pidsLimit.toLocaleString()} allowed`
                  : `${pids.toLocaleString()} running`}
            </span>
          )}
        </ReadingLine>
      </ReadingLines>
      {feed.error ? (
        feed.data ? (
          <Stale form="strip" subject="exits" error={feed.error} onRetry={feed.refresh} />
        ) : (
          <ErrorState retryable error={feed.error} onRetry={feed.refresh} />
        )
      ) : (
        exit &&
        feed.data &&
        !feed.data.listening && (
          <span className="text-hint text-warning">Not listening to Docker events</span>
        )
      )}
      {warn && <NoLimitNotice detail={detail} onEdit={onEdit} />}
    </div>
  )
}

/**
 * The one case a missing memory limit is worth a line: it was killed for
 * memory, or it holds a quarter of the server. One warning line, as the
 * Overview says a port the firewall cannot close, rather than a titled box
 * over a sentence; the fix is where the limit lives: a compose service's
 * file, or this container's own limits.
 */
function NoLimitNotice({ detail, onEdit }: { detail: ContainerDetail; onEdit?: () => void }) {
  const { can } = useAuth()
  // The compose file is edited by an administrator (the stack's Compose tab
  // writes a file on the server); anyone else who may change limits sets one
  // here, in place, which the Limits dialog says the next deploy resets.
  const compose = detail.composeStack && can("system.admin") ? detail.composeStack : undefined
  return (
    <p
      data-testid="no-memory-limit"
      className="flex items-start gap-2 text-hint text-warning"
      title="Without a limit, a container short of memory takes it from the whole server, and the kernel then picks what to kill from everything running here."
    >
      <Warning aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>
        No memory limit: when memory runs short, the kernel can kill anything on this server.{" "}
        {/* The fix is offered only to a reader who may change limits, as the
            Limits verb is; a read-only reader is told, with nothing to press. */}
        {onEdit &&
          (compose ? (
            <TextLink
              className="font-medium text-foreground"
              href={`/docker/stacks/${encodeURIComponent(compose)}?tab=compose&remedy=nomemorylimit`}
            >
              Set one in compose
            </TextLink>
          ) : (
            <button
              type="button"
              onClick={onEdit}
              className={cn(INLINE_LINK, "font-medium text-foreground")}
            >
              Set one
            </button>
          ))}
      </span>
    </p>
  )
}
