"use client"

import { Explain } from "@/components/explain"
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react"
import { Fact, FactLine } from "@/components/fact-line"
import {
  CheckCircle,
  ChevronRight,
  ClockRewind,
  ListUnordered,
  Logs,
  Warning,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import { ApiError, errorMessage, get } from "@/lib/api"
import { clock, dayAt, minuteAt, plural, relativeTime, timestamp } from "@/lib/format"
import {
  dedupeEvents,
  eventKey,
  foldRestarts,
  healthOf,
  lastLinesSearch,
  ownWords,
  settleAskedExits,
  spanWords,
  type ContainerHealth,
  type EventEntry,
} from "@/lib/docker-events"
import { dockerSource } from "@/lib/log/sources"
import { useLogView } from "@/lib/log/view"
import type { DockerEvent, DockerEventFeed, LogLine, LogSearchResult } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useArrivals } from "@/hooks/use-arrivals"
import { useSocket, type Envelope, type SocketState } from "@/hooks/use-socket"
import type { ServiceLogsView } from "@/components/logs/service-logs"
import { LogRow, eventColumnFor } from "@/components/logs/log-console"
import { laneStyle } from "@/components/logs/log-text"
import { EventMark, EventWho } from "@/components/docker/event-marks"
import { GroupRule } from "@/components/choice-row"

import { Stale } from "@/components/stale"
import { PaneFooter } from "@/components/panel"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { WrapDot, socketReading } from "@/components/deploy/request-marks"

/** Below this, "watching since" is a restart rather than a quiet afternoon. */
const RECENTLY_STARTED_MS = 60 * 60_000

/** How far either side of an event "Output around this" opens History. */
export const AROUND_MS = 60_000

/**
 * The Events view, as the pages that read a container's or a stack's logs
 * through `ServiceLogs` offer it — the stack's page and `/logs` — so the view
 * is one definition rather than one per page. The container's own page draws
 * `ContainerEvents` as a view of its workbench instead.
 */
export function containerEventsView(
  scope: { containerId: string; healthcheck?: boolean } | { stack: string },
): ServiceLogsView {
  return {
    id: "events",
    label: "Events",
    render: (ctx) => (
      <ContainerEvents
        {...scope}
        product={ctx.source.product}
        onOutput={(event) => {
          const at = Date.parse(event.time)
          ctx.openHistory({
            since: new Date(at - AROUND_MS).toISOString(),
            until: new Date(at + AROUND_MS).toISOString(),
            // A stack's lines carry the container they came from; the one
            // that exited is the one asked about.
            fields:
              "stack" in scope && event.id ? { container: [event.id.slice(0, 12)] } : undefined,
          })
        }}
      />
    ),
  }
}

/**
 * What Docker did to one container, or to every container of a stack.
 *
 * A container that prints nothing because it logs nothing and one that prints
 * nothing because the kernel killed it four minutes ago read the same in a
 * tail, so its logs carry the other record: the exits, starts, kills and
 * health verdicts the dashboard kept from Docker's event stream
 * (`/docker/events?container=` or `?stack=`, followed on its socket), with
 * the health check's last probes above them when the container has one.
 *
 * A restart loop is one row ("Restarted ×17 in 12 min · exit 1") rather than
 * thirty-four. Rows never grow: an exit's last lines and a loop's events open
 * in a popover beside the row, and "Output around this" is the output itself,
 * in History, on the minute either side.
 */
export function ContainerEvents({
  containerId,
  stack,
  healthcheck,
  product,
  productOf,
  onOutput,
}: {
  containerId?: string
  /** A compose project, for the stack's view: every one of its containers. */
  stack?: string
  /** Whether the container has a health check, when the page knows; unknown, it is looked for. */
  healthcheck?: boolean
  /** What the container is, for each row's mark. */
  product?: string
  /** What each service of a stack is, for its rows' marks, where the page knows. */
  productOf?: (service: string) => string | undefined
  /** The output around an exit, where the page can open it. */
  onOutput?: (event: DockerEvent) => void
}) {
  const scope = useMemo(
    () => (containerId ? { container: containerId } : { stack }),
    [containerId, stack],
  )

  // Polled as well as followed: the polled copy is the one the server laid
  // against the audit log, so "this dashboard" replaces "docker itself" once
  // the poll knows better.
  const feed = usePoll<DockerEventFeed>(
    (signal) => get<DockerEventFeed>("/docker/events", { ...scope, limit: 500 }, signal),
    10_000,
    [containerId, stack],
  )
  const [live, setLive] = useState<DockerEvent[]>([])
  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type !== "events") return
    setLive((prev) => [...(envelope.data as DockerEvent[])].concat(prev).slice(0, 500))
  }, [])
  const socket = useSocket("/docker/events/stream", { query: scope, onMessage })

  // Docker keeps a health check's last five probes on the container; they
  // move with its interval, so they are read again at about that pace — and
  // not at all for a container the page knows has no check, since the
  // document that holds them is the whole inspect.
  const inspect = usePoll<unknown>(
    (signal) =>
      get<unknown>(
        `/docker/containers/${encodeURIComponent(containerId ?? "")}/raw`,
        undefined,
        signal,
      ),
    30_000,
    [containerId],
    { enabled: Boolean(containerId) && healthcheck !== false },
  )
  const health = useMemo(() => healthOf(inspect.data), [inspect.data])

  const data = feed.data
  // An exit that answered a stop or a restart is read as the stop it was, as
  // the Events page reads it and the Logs tab's count does.
  const all = useMemo(
    () => settleAskedExits(dedupeEvents([...(data?.events ?? []), ...live])),
    [data?.events, live],
  )
  const entries = useMemo(() => foldRestarts(all), [all])
  const arrived = useArrivals(entries.map((entry) => entry.key))
  const holding = useHeldRows(entries)

  if (feed.error && !data) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <ErrorState what="Docker events" error={feed.error} onRetry={feed.refresh} />
      </div>
    )
  }

  const groups = byHour(entries)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-auto px-[var(--tool-inset,1rem)] py-3">
        <Stale error={feed.error} form="strip" subject="events" onRetry={feed.refresh} />
        {health && <HealthProbes health={health} />}
        {data && !data.listening && entries.length > 0 && (
          <Notice
            tone="warning"
            icon={Warning}
            title="The Docker event stream is not connected"
            className="mb-3"
          >
            The list stops here.
          </Notice>
        )}
        {!data ? (
          <LoadingRows rows={5} />
        ) : entries.length === 0 ? (
          !feed.error && (
            <EmptyState
              {...emptyReading({
                since: data.since ?? undefined,
                stack: Boolean(stack),
                listening: data.listening,
                connection: socket.state,
              })}
            />
          )
        ) : (
          <section
            aria-label={stack ? "Stack events" : "Container events"}
            className="@container flex flex-col gap-3"
          >
            <HeldRows.Provider value={holding}>
              {groups.map((group) => (
                <div key={group.key} className="min-w-0">
                  <GroupRule label={group.label} count={group.entries.length} />
                  <ul className="relative mt-1">
                    {/* The rail down the marks: an exit and the start a moment
                      later read as one run rather than separate rows. */}
                    <span
                      aria-hidden
                      className="absolute top-2 bottom-2 left-4 w-px -translate-x-1/2 bg-hairline"
                    />
                    {group.entries.map((entry) => (
                      <EventItem
                        key={entry.key}
                        entry={entry}
                        product={rowProduct(entry, product, productOf)}
                        named={Boolean(stack)}
                        arrived={arrived.has(entry.key)}
                        onOutput={onOutput}
                      />
                    ))}
                  </ul>
                </div>
              ))}
            </HeldRows.Provider>
          </section>
        )}
      </div>

      {/* Drawn while the feed is read too, so the list above it does not
          lose its foot when the answer lands. Taller under a finger, to hold
          the help's 44px press box. */}
      <PaneFooter className="gap-x-3 gap-y-1 px-[var(--tool-inset,0.75rem)] text-hint text-muted-foreground sm:gap-x-2 pointer-coarse:py-3.5">
        {feed.error || !data?.listening ? (
          <Status
            tone="notice"
            label={feed.error ? "Not updating" : data ? "Not listening" : "Connecting"}
            className="text-hint"
          />
        ) : (
          <Status {...socketReading(socket.state)} className="text-hint" />
        )}
        {data && (
          <>
            <WrapDot />
            <span className="numeric whitespace-nowrap">{plural(all.length, "event")}</span>
          </>
        )}
        {data?.since && (
          <>
            <WrapDot />
            <span className="flex items-center gap-1 whitespace-nowrap">
              <span title={timestamp(data.since)}>
                since <span className="numeric">{sinceWords(data.since)}</span>
              </span>
              <Explain label="How long this record is kept">
                Docker keeps no record of what it did. The dashboard listens and keeps the recent
                past in its own memory, bounded, so a restart of the dashboard starts the record
                again.
              </Explain>
            </span>
          </>
        )}
      </PaneFooter>
    </div>
  )
}

/**
 * The health check's last probes, which Docker keeps on the container and
 * nowhere else: what the check ran, whether each run passed, how long it
 * took and what it printed — the one place "unhealthy" says why.
 */
function HealthProbes({ health }: { health: ContainerHealth }) {
  const verdict =
    health.status === "healthy" ? "ok" : health.status === "unhealthy" ? "critical" : "notice"
  return (
    <section aria-label="Health check" className="mb-4 min-w-0">
      <GroupRule label="Health check" detail={health.test} />
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <Status
          verdict={verdict}
          label={health.status.charAt(0).toUpperCase() + health.status.slice(1)}
        />
        {health.failingStreak > 0 && (
          <span className="numeric text-muted-foreground">
            {health.failingStreak === 1
              ? "the last probe failed"
              : `the last ${health.failingStreak} probes failed`}
          </span>
        )}
      </div>
      {health.probes.length > 0 ? (
        <ul className="mt-2 divide-y divide-hairline">
          {health.probes.map((probe) => {
            const passed = probe.exitCode === 0
            const took =
              probe.end !== undefined ? Date.parse(probe.end) - Date.parse(probe.start) : undefined
            return (
              <li
                key={probe.start}
                className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 py-1.5 text-xs sm:grid-cols-[4.5rem_4.5rem_3.5rem_minmax(0,1fr)]"
              >
                <span className={cn("font-medium", passed ? "text-success" : "text-destructive")}>
                  {passed
                    ? "passed"
                    : probe.exitCode < 0
                      ? /timeout/i.test(probe.output)
                        ? "timed out"
                        : "did not run"
                      : `exit ${probe.exitCode}`}
                </span>
                <span className="numeric text-muted-foreground" title={timestamp(probe.start)}>
                  {clock(probe.start)}
                </span>
                <span className="numeric text-muted-foreground max-sm:hidden">
                  {took === undefined
                    ? "running"
                    : took < 1000
                      ? `${took} ms`
                      : `${(took / 1000).toFixed(1)} s`}
                </span>
                <span
                  className={cn(
                    "col-span-2 truncate font-mono sm:col-span-1",
                    probe.output ? "text-foreground" : "text-muted-foreground",
                  )}
                  title={probe.output || undefined}
                >
                  {probe.output || "no output"}
                </span>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="mt-2 text-hint text-muted-foreground">No probe yet</p>
      )}
    </section>
  )
}

/**
 * One row: an event, or a restart loop folded into one. A row is one height
 * in every state: what used to unfold under it — the exit's last lines, the
 * loop's events — opens in a popover beside it. In a narrow pane what sits at
 * the row's edge goes to a line under the sentence, so the sentence keeps its width.
 */
function EventItem({
  entry,
  product,
  named,
  arrived,
  onOutput,
}: {
  entry: EventEntry
  product?: string
  /** Name the container on each row: a stack's feed is several. */
  named: boolean
  arrived: boolean
  onOutput?: (event: DockerEvent) => void
}) {
  const loop = entry.kind === "loop" ? entry : undefined
  const event = entry.kind === "loop" ? entry.exit : entry.event
  // The kernel's note on an exit it caused; its own row only when the
  // container lived on — a child the kernel chose.
  const oom = entry.kind === "event" ? entry.oom : undefined
  const exited = event.action === "die" || event.action === "oom"
  // A stack's log names a container by its service, so its events do too:
  // one name, and one lane colour, for `db` on the whole page.
  const name = event.service || event.name
  const time = loop ? `${clock(loop.since)}–${clock(loop.until)}` : clock(event.time)
  // A loop's three actions left too little room for even "worker" beside
  // two timestamps. In a narrow stack pane the time belongs with the age.
  const separateTime = named && loop

  const title = loop
    ? `Restarted ×${loop.times} in ${spanWords(Date.parse(loop.until) - Date.parse(loop.since))}${
        loop.exitCode ? ` · exit ${loop.exitCode}` : ""
      }${loop.oom ? " · out of memory" : ""}`
    : named
      ? (oom ?? event).message
      : // One container's feed: its name in front of every sentence says
        // nothing the pane does not.
        ownWords((oom ?? event).message, event.name)
  // The row's verbs sit on its facts line, so the sentence keeps its width
  // whatever the pane's: at the edge they squeezed it to nothing.
  const verbs = (
    <>
      {loop && <FoldedEvents row={entry.key} events={loop.events} />}
      {exited && event.id && <LastLines row={entry.key} event={event} loop={Boolean(loop)} />}
      {exited && onOutput && (
        <Button
          size="xs"
          variant="ghost"
          aria-label="Output around this"
          title="The output a minute either side, in History"
          className="h-6 shrink-0 px-1.5 text-hint text-muted-foreground pointer-coarse:min-w-11"
          onClick={() => onOutput(event)}
        >
          <ClockRewind aria-hidden className="size-3" />
          <span className={VERB_WORD}>Output</span>
        </Button>
      )}
    </>
  )

  return (
    <li className={cn("relative min-w-0 py-2", arrived && "animate-rise")}>
      <div className="flex min-w-0 items-start gap-3">
        <EventMark event={event} product={product} loop={Boolean(loop)} />
        {/* Side by side where the pane is wide, the edge under the sentence
            where it is not — by the pane's width, not the window's. Each line
            is one height and none wraps, so every row is as tall as the next
            whatever it holds: a loop's verbs wrapped Output to a line of its
            own at 390px. Where the pane is narrow the verbs are their marks,
            their words on their labels and titles. */}
        <div className="flex min-w-0 flex-1 flex-col gap-x-3 gap-y-1 @xl:flex-row @xl:items-center">
          <div className="min-w-0 flex-1">
            <p className="truncate text-body leading-5 font-medium">{title}</p>
            <div className="flex h-6 min-w-0 items-center gap-x-2" data-slot="event-facts">
              <FactLine nowrap className="text-hint text-muted-foreground">
                {named && name && (
                  <Fact className="font-id" style={laneStyle(name)} title={name}>
                    {name}
                  </Fact>
                )}
                <Fact
                  className={cn("numeric shrink-0!", separateTime && "@max-xl:hidden")}
                  title={timestamp(loop ? loop.since : event.time)}
                >
                  {time}
                </Fact>
              </FactLine>
              {verbs}
            </div>
          </div>
          <div className="flex h-5 shrink-0 items-center gap-2 overflow-hidden">
            {separateTime && (
              <span
                className="numeric shrink-0 text-hint text-muted-foreground @xl:hidden"
                title={timestamp(loop.since)}
              >
                {time}
              </span>
            )}
            {/* An exit code is the one fact that changes what you do next, so
                it stays on the row at every width rather than in the sentence. */}
            {!loop && event.exitCode && event.exitCode !== "0" && (
              // Red only for an exit nobody asked for: a stop's 143 is its answer.
              <Tag tone={event.level === "error" ? "danger" : "default"} mono>
                exit {event.exitCode}
              </Tag>
            )}
            <EventWho event={event} />
            <span className="numeric text-hint whitespace-nowrap text-muted-foreground">
              {relativeTime(loop ? loop.until : event.time)}
            </span>
          </div>
        </div>
      </div>
    </li>
  )
}

/**
 * A row's verb in a narrow pane: its mark alone, its word left to its label
 * and title, so the facts line holds the time, the service and every verb.
 */
const VERB_WORD = "@max-xl:hidden"
const WIDE_MARK = "size-3 @max-xl:hidden"
const NARROW_MARK = "size-3.5 @xl:hidden"

/** A row's mark: its service's product in a stack where the page knows it, else the page's. */
function rowProduct(
  entry: EventEntry,
  product: string | undefined,
  productOf: ((service: string) => string | undefined) | undefined,
) {
  const service = (entry.kind === "loop" ? entry.exit : entry.event).service
  return (service && productOf?.(service)) || product
}

type LastOutput = {
  lines?: LogLine[]
  /** The lens the server read them through, for their event words. */
  lens?: string
  error?: string
  gone?: boolean
}

/** Keep the open popover above the hour groups so it follows a row that changes groups. */
type Held = {
  row: string
  what: "lines" | "events"
  event?: DockerEvent
  output?: LastOutput
} | null

const HeldRows = createContext<{
  held: Held
  hold: (next: Held | ((current: Held) => Held)) => void
}>({ held: null, hold: () => {} })

function useHeldRows(entries: EventEntry[]) {
  const [held, hold] = useState<Held>(null)
  // Let go with its row: a key the record no longer holds may come back on
  // another row, which must not open by itself.
  if (held !== null && !entries.some((entry) => entry.key === held.row)) hold(null)

  // Keep the request and its result with the open exit. Moving to another
  // hour remounts the row and must not ask Docker for those lines again.
  const event = held?.event
  useEffect(() => {
    if (!event) return
    const controller = new AbortController()
    const finish = (output: LastOutput) => {
      if (controller.signal.aborted) return
      hold((current) => (current?.event === event ? { ...current, output } : current))
    }
    get<LogSearchResult>(
      "/logs/search",
      { source: dockerSource(event.id ?? event.name), ...lastLinesSearch(event.time) },
      controller.signal,
    ).then(
      (result) => finish({ lines: result.lines ?? [], lens: result.lens }),
      (err) =>
        finish({ error: errorMessage(err), gone: err instanceof ApiError && err.status === 404 }),
    )
    return () => controller.abort()
  }, [event])
  return useMemo(() => ({ held, hold }), [held])
}

/** One row's popover, open while it is the one held. */
function useHeldOpen(row: string, what: "lines" | "events") {
  const { held, hold } = useContext(HeldRows)
  const mine = held !== null && held.row === row && held.what === what ? held : null
  const setOpen = useCallback(
    (open: boolean, event?: DockerEvent) =>
      hold((current) =>
        open
          ? { row, what, event }
          : current?.row === row && current.what === what
            ? null
            : current,
      ),
    [hold, row, what],
  )
  return [mine, setOpen] as const
}

/**
 * A loop's events, in a popover anchored to its button, as the Events page's
 * folded rows. A loop is one container's, named on its row or by the pane, so
 * each is said in its own words.
 */
function FoldedEvents({ row, events }: { row: string; events: DockerEvent[] }) {
  const [open, setOpen] = useHeldOpen(row, "events")
  return (
    <Popover
      phoneTitle={`The ${events.length} events`}
      open={open !== null}
      onOpenChange={(next) => setOpen(next)}
    >
      <PopoverTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Show the ${events.length} events`}
          title={plural(events.length, "event")}
          className="h-6 shrink-0 px-1.5 text-hint text-muted-foreground pointer-coarse:min-w-11"
        >
          <ChevronRight aria-hidden className={WIDE_MARK} />
          <ListUnordered aria-hidden className={NARROW_MARK} />
          <span className={VERB_WORD}>{plural(events.length, "event")}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={`The ${events.length} events`}
        className="w-[min(24rem,calc(100vw-2rem))] p-0"
      >
        <ul className="max-h-80 overflow-y-auto px-3 py-2 in-[[data-screen-content]]:max-h-none">
          {events.map((folded) => (
            <li
              key={eventKey(folded)}
              className="flex min-w-0 items-baseline gap-2 py-0.5 text-xs text-muted-foreground"
            >
              <span className="numeric shrink-0" title={timestamp(folded.time)}>
                {clock(folded.time)}
              </span>
              <span className="min-w-0 truncate text-foreground in-[[data-screen-content]]:wrap-anywhere in-[[data-screen-content]]:whitespace-normal">
                {ownWords(folded.message, folded.name)}
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The minute of output before an exit, in a popover beside its row, drawn by
 * the log console's own row so it reads exactly as the pane does. Asked for
 * only when it is opened; a container that has since been removed took its
 * output with it, and says so.
 */
function LastLines({ row, event, loop }: { row: string; event: DockerEvent; loop: boolean }) {
  // The exit it was opened on: a loop's last exit moves on each time the
  // container restarts, and the lines being read should not change under
  // the reader to the next attempt's.
  const [held, setOpen] = useHeldOpen(row, "lines")
  const opened = held?.event ?? null
  const shown = opened ?? event
  // Once the loop has gone round again, the exit being read is no longer
  // its last, and says when it was.
  const movedOn = opened !== null && eventKey(opened) !== eventKey(event)
  const before = loop
    ? movedOn
      ? `the minute before its exit at ${clock(shown.time)}`
      : "the minute before its last exit"
    : shown.action === "oom"
      ? "the minute before the kill"
      : "the minute before it exited"
  return (
    <Popover
      phoneTitle={`Last lines, ${before}`}
      open={opened !== null}
      onOpenChange={(open) => setOpen(open, event)}
    >
      <PopoverTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          aria-label="Last lines"
          title={`What it wrote in ${before}`}
          className="h-6 shrink-0 px-1.5 text-hint text-muted-foreground pointer-coarse:min-w-11"
        >
          <ChevronRight aria-hidden className={WIDE_MARK} />
          <Logs aria-hidden className={NARROW_MARK} />
          <span className={VERB_WORD}>Last lines</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={`Last lines, ${before}`}
        className="w-[min(44rem,calc(100vw-2rem))] p-0"
      >
        <p className="px-3 pt-2 text-hint text-muted-foreground">
          {before.charAt(0).toUpperCase() + before.slice(1)}
        </p>
        {opened && <LastLinesBody state={held?.output} before={before} />}
      </PopoverContent>
    </Popover>
  )
}

function LastLinesBody({ state = {}, before }: { state?: LastOutput; before: string }) {
  const { wrap, highlight, time } = useLogView()
  const lines = state.lines
  const eventColumn = lines ? eventColumnFor(lines, state.lens) : false
  if (state.gone) {
    return <p className="px-3 py-2 text-hint text-muted-foreground">Removed, with its output.</p>
  }
  if (state.error) return <ErrorState error={new Error(state.error)} className="m-3" />
  if (!lines) return <LoadingRows rows={3} className="p-3" />
  if (lines.length === 0) {
    return <p className="px-3 py-2 text-hint text-muted-foreground">Nothing in {before}.</p>
  }
  return (
    <div className="max-h-72 overflow-auto bg-surface-sunken py-1 font-mono text-xs leading-relaxed in-[[data-screen-content]]:max-h-none">
      {lines.map((line, i) => (
        <LogRow
          key={i}
          line={line}
          time={time}
          prev={lines[i - 1]?.timestamp}
          wrap={wrap}
          highlight={highlight}
          lens={state.lens}
          eventColumn={eventColumn}
          cont={Boolean(line.cont) && i > 0}
        />
      ))}
    </div>
  )
}

/**
 * The entries under the hour they happened in, newest first. A day is named
 * only when the record spans more than one.
 */
function byHour(entries: EventEntry[]) {
  const timeOf = (entry: EventEntry) => (entry.kind === "loop" ? entry.until : entry.event.time)
  const hourOf = (entry: EventEntry) => {
    const date = new Date(timeOf(entry))
    date.setMinutes(0, 0, 0)
    return date
  }
  const days = new Set(entries.map((entry) => hourOf(entry).toDateString()))
  const groups: { key: string; label: string; entries: EventEntry[] }[] = []
  for (const entry of entries) {
    const hour = hourOf(entry)
    const key = hour.toISOString()
    const group = groups[groups.length - 1]
    if (group?.key === key) {
      group.entries.push(entry)
      continue
    }
    const time = minuteAt(hour)
    groups.push({
      key,
      label: days.size > 1 ? `${dayAt(hour)} · ${time}` : time,
      entries: [entry],
    })
  }
  return groups
}

/**
 * Why there is nothing to show. The record is this process's memory, so one
 * that starts a few minutes ago — the dashboard restarted, or a busy host's
 * events pushed the older ones out — has not yet seen enough to stand for
 * the steadiness "nothing happened" would claim, and a stream that is not
 * being followed has seen nothing at all.
 */
function emptyReading({
  since,
  stack,
  listening,
  connection,
}: {
  since?: string
  stack: boolean
  listening: boolean
  connection: SocketState
}) {
  if (!listening) {
    return { icon: Warning, title: "The Docker event stream is not connected" }
  }
  if (connection !== "open") {
    return connection === "connecting"
      ? { icon: ClockRewind, title: "Connecting to Docker events" }
      : { icon: Warning, title: "Disconnected from Docker events" }
  }
  const subject = stack ? "these containers" : "this container"
  const startedAt = since ? Date.parse(since) : NaN
  if (Number.isFinite(startedAt) && Date.now() - startedAt < RECENTLY_STARTED_MS) {
    return {
      icon: ClockRewind,
      title: "Nothing recorded yet",
      description: `The record starts ${relativeTime(since!)}.`,
    }
  }
  return {
    icon: CheckCircle,
    title: `Nothing has happened to ${subject}`,
    description: since ? `The record starts ${timestamp(since)}.` : undefined,
  }
}

/** When the record starts: the time on the day it is read, else the day. */
function sinceWords(since: string) {
  const start = new Date(since)
  return start.toDateString() === new Date().toDateString() ? clock(since) : dayAt(start)
}
