"use client"

import { Explain } from "@/components/explain"
import { useCallback, useMemo, useState } from "react"
import { ChartActivity, CheckCircle, ClockRewind, Cross, Warning } from "@/components/icons"
import { get } from "@/lib/api"
import { clock, duration, plural, relativeTime, timestamp } from "@/lib/format"
import {
  comebacks,
  containerActivity,
  dedupeEvents,
  failureCount,
  foldBursts,
  foldRestarts,
  isFailure,
  outcomeOf,
  settleAskedExits,
  type EventEntry,
} from "@/lib/docker-events"
import type { Container, DockerEvent, DockerEventFeed } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useSessionState } from "@/lib/view-state"
import { useHost } from "@/hooks/use-metrics"
import { usePoll } from "@/hooks/use-poll"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { useNow } from "@/hooks/use-now"
import { socketReading } from "@/components/deploy/request-marks"

import { Fact } from "@/components/fact-line"
import { Page, PageContext } from "@/components/page"
import { ListToolbar } from "@/components/toolbar"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelFooter, PanelHeader, PanelToolbar } from "@/components/panel"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { WindowPicker } from "@/components/window-picker"
import { Workspace } from "@/components/workspace/workspace"
import { DockerIdentity } from "@/components/docker/docker-identity"
import { VerdictButton } from "@/components/verdict-button"
import { useInventoryLayout } from "@/components/docker/use-table-room"
import { ActivityTable, OutcomeKey, type Span } from "@/components/docker/event-activity"
import { EventFeed } from "@/components/docker/event-feed"

const HOUR = 3_600_000

/** The four readings, each a question its chip narrows the page to. */
type EventReading = "failures" | "restarts" | "changes" | "external"

const READING_LABEL: Record<EventReading, string> = {
  failures: "Failures",
  restarts: "Restarts",
  changes: "Created or removed",
  external: "External",
}

const READING_TITLE: Record<EventReading, string> = {
  failures: "Exits that failed, out-of-memory kills and failing health checks",
  restarts: "Containers that came back after exiting",
  changes: "Containers, images, volumes and networks made or removed",
  external: "Actions nothing in this dashboard or compose explains",
}

/** The windows the page reads over; "All" is everything the dashboard has kept. */
const WINDOWS = [
  { value: "1h", label: "1h", ms: HOUR, words: "the last hour" },
  { value: "6h", label: "6h", ms: 6 * HOUR, words: "the last 6 hours" },
  { value: "24h", label: "24h", ms: 24 * HOUR, words: "the last day" },
  { value: "all", label: "All", ms: 0, words: "everything kept" },
] as const

const KINDS = [
  { id: "container", label: "Containers" },
  { id: "image", label: "Images" },
  { id: "volume", label: "Volumes" },
  { id: "network", label: "Networks" },
]

/** How many feed rows are drawn before "Show all". */
const FEED_ROWS = 150

/** Below this, the record is a restart of the dashboard rather than a quiet host. */
const RECENTLY_STARTED_MS = HOUR

function isExternal(event: DockerEvent) {
  return event.source === "docker" && !event.trigger
}

/**
 * What the Docker daemon did on this server, including while nobody was
 * looking, and who did it.
 *
 * Docker keeps no record of what it does — `docker events` shows what happens
 * from the moment it is run — so the dashboard listens and keeps the recent
 * past. The page used to be that record as one grey column of sentences:
 * nothing on it said whether anything was wrong, a database in a restart loop
 * was thirty rows pushing everything else off the screen, and no row said
 * which container it was beyond its name.
 *
 * It opens now on the line every Docker page opens on (`DockerIdentity`): the
 * page's name with Docker as its mark, the verdict beside it (a restart loop,
 * the containers that failed, or that nothing did) with the socket's state,
 * then Docker's version, the host, how long the dashboard has been listening
 * and how much it has kept.
 *
 * Then the containers the record names as a table, under a head that carries
 * the window the page reads over and what happened as four chips, each
 * counting what it narrows the page to — exits that failed, comebacks,
 * objects made or removed, and actions nothing in this dashboard or compose
 * explains. They were a band of two bar readings (Outcomes, Recent) until
 * December 2026, when `BarReading` was retired (#722); the newest of them
 * are the feed's first rows. The table is one row each, worst first:
 * the container as its product, its state now from Docker's listing, its
 * window as a lane of marks in each outcome's hue with a restart loop as a
 * red band, its failures and comebacks, and who last acted on it. A row
 * narrows the feed to that container.
 *
 * Last, the feed itself, under a title — restart loops
 * folded, every row on a hairline as the thing it happened to and who did
 * it, a new one rising as the socket delivers it.
 *
 * The buffer is read whole once, and its newest hundred again every fifteen
 * seconds: the polled copy is the one the server laid against the audit log,
 * so an action somebody here pressed reads "wayy" rather than "External" a
 * moment after the socket delivered it.
 */
export function EventsPage() {
  const { ref: timelineRef, wide } = useInventoryLayout()
  const host = useHost()
  const [range, setRange] = useSessionState<string>("docker.events.window", "24h")
  const [kinds, setKinds] = useSessionState<string[]>("docker.events.kinds", [])
  const [search, setSearch] = useSessionState("docker.events.query", "")
  const [reading, setReading] = useSessionState<EventReading | "">("docker.events.reading", "")
  const [container, setContainer] = useSessionState("docker.events.container", "")
  const [everything, setEverything] = useState(false)
  const [live, setLive] = useState<DockerEvent[]>([])
  const now = useNow(15_000)

  const buffer = usePoll(
    (signal) => get<DockerEventFeed>("/docker/events", { limit: 2000 }, signal),
    0,
  )
  const recent = usePoll(
    (signal) => get<DockerEventFeed>("/docker/events", { limit: 100 }, signal),
    15_000,
  )
  const ping = usePoll(
    (signal) => get<{ serverVersion?: string }>("/docker/ping", undefined, signal),
    0,
  )
  const listing = usePoll(
    (signal) => get<Container[]>("/docker/containers/", undefined, signal),
    15_000,
  )

  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type !== "events") return
    const batch = envelope.data as DockerEvent[]
    setLive((prev) => [...batch].concat(prev).slice(0, 2000))
  }, [])
  const socket = useSocket("/docker/events/stream", { onMessage })

  // The polled copies first: `dedupeEvents` keeps the first of each, and
  // those are the ones with the audit log laid against them. An exit that
  // answered a stop or a restart is read as the stop it was.
  const all = useMemo(
    () =>
      settleAskedExits(
        dedupeEvents([...(recent.data?.events ?? []), ...(buffer.data?.events ?? []), ...live]),
      ),
    [recent.data, buffer.data, live],
  )

  const meta = recent.data ?? buffer.data
  const since = meta?.since && Date.parse(meta.since) > 0 ? Date.parse(meta.since) : undefined
  const win = WINDOWS.find((w) => w.value === range) ?? WINDOWS[2]
  const newest = all.length ? Date.parse(all[0].time) : now
  const to = Math.max(now, newest)
  const oldest = all.length ? Date.parse(all[all.length - 1].time) : to
  const from = win.ms ? to - win.ms : Math.min(since ?? oldest, oldest)
  const span: Span = { from, to, since }

  const inWindow = useMemo(() => all.filter((e) => Date.parse(e.time) >= from), [all, from])
  const activity = useMemo(() => containerActivity(inWindow, to), [inWindow, to])
  const back = useMemo(() => comebacks(inWindow), [inWindow])

  const tally = useMemo(() => {
    const failed = activity.filter((row) => row.failures + row.unhealthy > 0)
    return {
      // The reading's count is what its filter shows, unhealthy checks with it.
      failures: failureCount(activity),
      failed,
      restarts: back.size,
      looping: activity.filter((row) => row.looping),
      changes: inWindow.filter((e) => outcomeOf(e) === "changed"),
      external: inWindow.filter(isExternal),
    }
  }, [activity, back, inWindow])

  const readingCounts: Record<EventReading, number> = {
    failures: tally.failures,
    restarts: tally.restarts,
    changes: tally.changes.length,
    external: tally.external.length,
  }

  const rows = useMemo(
    () =>
      activity.filter((row) => {
        if (reading === "failures") return row.failures + row.unhealthy > 0
        if (reading === "restarts") return row.restarts > 0
        if (reading === "changes") return row.events.some((e) => outcomeOf(e) === "changed")
        if (reading === "external") return row.outside > 0
        return true
      }),
    [activity, reading],
  )
  const chosen = activity.find((row) => row.key === container)

  const kindCounts = useMemo(() => {
    const out: Record<string, number> = {}
    for (const e of inWindow) out[e.type] = (out[e.type] ?? 0) + 1
    return out
  }, [inWindow])

  const entries = useMemo(() => {
    const wanted = new Set(kinds)
    const needle = search.trim().toLowerCase()
    const kept = inWindow.filter(
      (e) =>
        (wanted.size === 0 || wanted.has(e.type)) &&
        (!container || (e.id || e.name) === container) &&
        (!needle ||
          [e.message, e.name, e.image, e.stack, e.service, e.action, e.trigger?.actor]
            .join(" ")
            .toLowerCase()
            .includes(needle)),
    )
    return foldBursts(foldRestarts(kept).filter((entry) => matches(entry, reading, back)))
  }, [inWindow, kinds, search, container, reading, back])
  const shown = everything ? entries : entries.slice(0, FEED_ROWS)
  // The All chip counts events, so a narrowed result must count every event
  // a folded row stands for, including an OOM note folded into an exit (PGH-32).
  const eventCount = entries.reduce(
    (sum, entry) =>
      sum +
      (entry.kind === "loop"
        ? entry.events.length
        : entry.kind === "burst"
          ? entry.events.length
          : 1) +
      (entry.kind !== "loop" && entry.oom ? 1 : 0),
    0,
  )
  const filterKey = [range, kinds.join(","), search, reading, container].join("\u0000")

  const toggleReading = (next: EventReading) => setReading(reading === next ? "" : next)
  const selectContainer = (key: string) => setContainer(container === key ? "" : key)
  const refresh = () => {
    buffer.refresh()
    recent.refresh()
    listing.refresh()
  }

  const clearFilters = () => {
    setSearch("")
    setContainer("")
    setReading("")
    setKinds([])
  }

  const header = <PageContext eyebrow="Docker" title="Events" />

  // The line the page opens on is drawn while the record is read, and where
  // it could not be: the page says what it is about before it has anything
  // to report, and the readings land under a line that is already there.
  if (!buffer.data) {
    return (
      <Page>
        {header}
        <DockerIdentity
          page="Events"
          version={ping.data?.serverVersion}
          host={host ?? undefined}
          facts={
            buffer.error ? (
              <span>The record could not be read</span>
            ) : (
              <TextShimmer>Reading what Docker did…</TextShimmer>
            )
          }
        />
        {buffer.error ? (
          <ErrorState error={buffer.error} onRetry={buffer.refresh} />
        ) : (
          <LoadingPanel />
        )}
      </Page>
    )
  }

  const listening = meta?.listening ?? false
  const version = ping.data?.serverVersion

  return (
    <Workspace
      name="Events"
      refresh={refresh}
      escape={() => {
        if (search) {
          setSearch("")
          return true
        }
        if (container) {
          setContainer("")
          return true
        }
        if (reading) {
          setReading("")
          return true
        }
        if (kinds.length) {
          setKinds([])
          return true
        }
        return false
      }}
      commands={[
        {
          id: "failures",
          label: reading === "failures" ? "Show every event" : "Show only failures",
          run: () => toggleReading("failures"),
        },
      ]}
    >
      <Page rise>
        {header}

        <DockerIdentity
          page="Events"
          version={version}
          host={host ?? undefined}
          state={
            <>
              <Verdict
                listening={listening}
                looping={tally.looping.map((row) => row.name)}
                failed={tally.failed.length}
                pressed={
                  tally.looping.length === 1
                    ? container === tally.looping[0].key
                    : reading === "failures"
                }
                onPress={() => {
                  if (tally.looping.length === 1) selectContainer(tally.looping[0].key)
                  else toggleReading("failures")
                }}
              />
              <Status
                {...socketReading(socket.state)}
                className={cn("text-xs", socket.state !== "open" && "@max-3xs/identity:hidden")}
              />
            </>
          }
          facts={
            <>
              {since && listening && (
                <Fact className="numeric" title={`Listening since ${timestamp(meta?.since)}`}>
                  listening for {duration((to - since) / 1000)}
                </Fact>
              )}
              <Fact className="numeric" title="The dashboard keeps the newest 2,000 in memory">
                {plural(meta?.buffered ?? all.length, "event")} kept
              </Fact>
              <Fact className="numeric max-sm:hidden">
                {plural(activity.length, "container")} in {win.words}
              </Fact>
            </>
          }
        />

        {(recent.error || listing.error || buffer.error) && (
          <Notice tone="warning" icon={Warning} title="Some Docker data may be out of date">
            <Button size="xs" variant="outline" onClick={refresh}>
              Retry
            </Button>
          </Notice>
        )}

        {!listening && (
          <Notice tone="warning" icon={Warning} title="The Docker event stream is not connected">
            What is here was recorded before the connection dropped, and nothing new is being kept
            until it is back.
          </Notice>
        )}

        {all.length === 0 ? (
          <EmptyState {...quietReading(since, to, listening)} />
        ) : (
          <>
            {/* Framed, because it is a table: the grid owns a scroll region and
                the edge is what says so (§2). */}
            <Panel
              // Framed: a table: the frame is the edge of its scroll (§2).
              framed
              ref={timelineRef}
              aria-label="Containers"
            >
              <PanelHeader
                title="Containers"
                count={rows.length}
                link={
                  !wide && rows.length >= 4
                    ? { href: "#docker-events", label: "Jump to events" }
                    : undefined
                }
                actions={
                  <WindowPicker
                    label="Window"
                    windows={WINDOWS.map((w) => ({ value: w.value, label: w.label }))}
                    value={win.value}
                    onChange={setRange}
                  />
                }
              />
              <PanelToolbar className="gap-x-4 px-5 max-md:has-[ul:only-child]:hidden">
                <ReadingChips counts={readingCounts} reading={reading} onReading={toggleReading} />
                <OutcomeKey className="max-md:hidden" />
              </PanelToolbar>
              <PanelBody flush>
                {rows.length === 0 ? (
                  <EmptyState
                    icon={CheckCircle}
                    title={
                      reading ? "No matching containers" : `No container events in ${win.words}`
                    }
                    className="border-0 py-6"
                  />
                ) : (
                  <ActivityTable
                    wide={wide}
                    key={reading}
                    rows={rows}
                    containers={listing.data}
                    span={span}
                    now={to}
                    selected={container}
                    onSelect={selectContainer}
                  />
                )}
              </PanelBody>
            </Panel>

            {/* The feed scrolls with the page, so only its rows need dividers. */}
            <Panel
              plain
              aria-label="Events"
              id="docker-events"
              tabIndex={-1}
              className="scroll-mt-4"
            >
              <PanelHeader
                title="Events"
                count={eventCount < inWindow.length && plural(eventCount, "event")}
              />
              <ListToolbar
                className="border-b border-hairline py-2.5"
                search={
                  <SearchInput
                    role="searchbox"
                    aria-label="Search events"
                    clearable
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Container, image, stack or person"
                    containerClassName="w-full sm:w-72"
                  />
                }
                actions={
                  (reading || container) && (
                    <ChipStrip role="group" aria-label="Narrowed to" className="sm:ml-auto">
                      {reading && (
                        <FilterChip
                          selected
                          aria-label={`Stop showing only ${READING_LABEL[reading].toLowerCase()}`}
                          onClick={() => setReading("")}
                        >
                          {READING_LABEL[reading]}
                          <Cross aria-hidden className="size-3" />
                        </FilterChip>
                      )}
                      {container && (
                        <FilterChip
                          selected
                          aria-label="Show every container's events"
                          onClick={() => setContainer("")}
                        >
                          <span className="max-w-40 truncate">
                            {chosen?.name ?? container.slice(0, 12)}
                          </span>
                          <Cross aria-hidden className="size-3" />
                        </FilterChip>
                      )}
                    </ChipStrip>
                  )
                }
                chips={
                  <ChipStrip
                    role="group"
                    aria-label="Kind"
                    bleed={false}
                    className="w-full max-sm:flex-wrap max-sm:gap-y-4 max-sm:overflow-visible"
                  >
                    <FilterChip selected={kinds.length === 0} onClick={() => setKinds([])}>
                      All
                      <ChipCount>{inWindow.length}</ChipCount>
                    </FilterChip>
                    {KINDS.map((k) => (
                      <FilterChip
                        key={k.id}
                        selected={kinds.includes(k.id)}
                        onClick={() =>
                          setKinds((prev) =>
                            prev.includes(k.id) ? prev.filter((x) => x !== k.id) : [...prev, k.id],
                          )
                        }
                      >
                        {k.label}
                        <ChipCount>{kindCounts[k.id] ?? 0}</ChipCount>
                      </FilterChip>
                    ))}
                  </ChipStrip>
                }
              />
              <PanelBody flush>
                {entries.length === 0 ? (
                  <EmptyState
                    icon={ChartActivity}
                    title={
                      inWindow.length
                        ? "Nothing matches these filters"
                        : `No events in ${win.words}`
                    }
                    action={
                      inWindow.length ? (
                        <Button size="sm" variant="outline" onClick={clearFilters}>
                          Clear filters
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" onClick={() => setRange("all")}>
                          Show all time
                        </Button>
                      )
                    }
                    className="my-4"
                  />
                ) : (
                  <div className="pt-3">
                    <EventFeed key={filterKey} entries={shown} onContainer={selectContainer} />
                    {entries.length > shown.length && (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="mt-2 -ml-2 text-foreground"
                        onClick={() => setEverything(true)}
                      >
                        Show all {entries.length}
                      </Button>
                    )}
                  </div>
                )}
              </PanelBody>
              <PanelFooter className="gap-x-2 gap-y-1 text-hint text-muted-foreground">
                <Status {...socketReading(socket.state)} className="text-hint" />
                <span className="text-faint">·</span>
                <span className="numeric">{win.words}</span>
                {meta?.since && (
                  <>
                    <span className="text-faint">·</span>
                    <span className="whitespace-nowrap" title={timestamp(meta.since)}>
                      kept since <span className="numeric">{clock(meta.since)}</span>
                    </span>
                  </>
                )}
                <span className="text-faint">·</span>
                <span className="flex items-center gap-1 whitespace-nowrap">
                  in memory
                  <Explain label="How long this record is kept">
                    Docker keeps no record of what it did. The dashboard listens and keeps the
                    newest 2,000 events in its own memory, so a restart of the dashboard starts the
                    record again. Everything the dashboard itself did is also in the audit log,
                    which survives a restart.
                  </Explain>
                </span>
              </PanelFooter>
            </Panel>
          </>
        )}
      </Page>
    </Workspace>
  )
}

/** Whether a feed entry is one the pressed reading counts. */
function matches(entry: EventEntry, reading: EventReading | "", back: Set<DockerEvent>) {
  if (!reading) return true
  if (entry.kind === "loop") return reading === "failures" || reading === "restarts"
  const event = entry.event
  if (reading === "failures") return isFailure(event) || Boolean(entry.oom)
  if (reading === "restarts") return event.action === "restart" || back.has(event)
  if (reading === "changes") return outcomeOf(event) === "changed"
  return isExternal(event)
}

/**
 * The verdict at the identity line's end: a loop is named, since it is the
 * one thing on the page still happening; then the containers that failed;
 * then that nothing did. A press narrows the page to it.
 */
function Verdict({
  listening,
  looping,
  failed,
  pressed,
  onPress,
}: {
  listening: boolean
  looping: string[]
  failed: number
  pressed: boolean
  onPress: () => void
}) {
  if (looping.length === 0 && failed === 0) {
    return listening ? (
      <Status tone="running" label="Nothing failed" />
    ) : (
      <Status tone="warning" label="Not listening" />
    )
  }
  const verdict =
    looping.length === 1
      ? `${looping[0]} is in a restart loop`
      : looping.length > 1
        ? `${plural(looping.length, "container")} in a restart loop`
        : `${plural(failed, "container")} failed`
  return (
    <VerdictButton pressed={pressed} onPress={onPress}>
      <Status
        tone="danger"
        live={looping.length > 0}
        label={
          <>
            <span className="hidden @max-3xs/identity:inline">
              {looping.length === 1 ? (
                <>
                  Restart loop<span className="sr-only"> for {looping[0]}</span>
                </>
              ) : looping.length > 1 ? (
                plural(looping.length, "loop")
              ) : (
                `${failed} failed`
              )}
            </span>
            {looping.length === 1 ? (
              <span className="inline-flex max-w-full items-baseline gap-1 @max-3xs/identity:hidden">
                <span className="max-w-24 truncate sm:max-w-64" title={looping[0]}>
                  {looping[0]}
                </span>{" "}
                is in a restart loop
              </span>
            ) : (
              <span className="@max-3xs/identity:hidden">{verdict}</span>
            )}
          </>
        }
      />
    </VerdictButton>
  )
}

/**
 * The four readings as chips in the containers' head, each counting what it
 * narrows the page to. A kind with nothing in the window has no chip, unless
 * it is the one chosen, so the reader can let it go.
 */
function ReadingChips({
  counts,
  reading,
  onReading,
}: {
  counts: Record<EventReading, number>
  reading: EventReading | ""
  onReading: (reading: EventReading) => void
}) {
  const kinds = (Object.keys(READING_LABEL) as EventReading[]).filter(
    (kind) => counts[kind] > 0 || reading === kind,
  )
  if (kinds.length === 0) return null
  return (
    // Wrapped on a phone rather than scrolled sideways, as the Networks
    // page's owner chips are: four chips are two short lines, and a scrolled
    // strip cut the last one off at the panel's edge. Not out of the gutter
    // (`bleed={false}`: the panel's head has none to reach into), so no
    // chip's press box reaches into one either; the lines 16px apart, so the
    // 44px press boxes a finger gets meet rather than overlap, and the
    // strip's own vertical room is left to it, where its press boxes live.
    <ChipStrip
      role="group"
      aria-label="Outcome"
      bleed={false}
      className="mr-auto max-sm:flex-wrap max-sm:gap-y-4 max-sm:overflow-visible"
    >
      {kinds.map((kind) => (
        <FilterChip
          key={kind}
          selected={reading === kind}
          title={READING_TITLE[kind]}
          className="max-sm:h-auto max-sm:min-h-7 max-sm:max-w-full max-sm:whitespace-normal"
          onClick={() => onReading(kind)}
        >
          {READING_LABEL[kind]}
          <ChipCount className={cn(kind === "failures" && counts[kind] > 0 && "text-destructive")}>
            {counts[kind]}
          </ChipCount>
        </FilterChip>
      ))}
    </ChipStrip>
  )
}

/**
 * Why the record is empty. It is this process's, so a dashboard that started
 * a few minutes ago has not seen anything yet — which is not the steadiness
 * "nothing happened" would claim.
 */
function quietReading(since: number | undefined, now: number, listening: boolean) {
  if (!listening) {
    return {
      icon: Warning,
      title: "Nothing is being recorded",
      description:
        "The dashboard is not connected to Docker's event stream, so nothing Docker does is kept until it is.",
    }
  }
  if (since !== undefined && now - since < RECENTLY_STARTED_MS) {
    return {
      icon: ClockRewind,
      title: "Nothing has happened since the dashboard started",
      description: `The record lives in the dashboard's own memory and begins when it starts — ${relativeTime(
        new Date(since).toISOString(),
      )}. Events appear here as Docker emits them.`,
    }
  }
  return {
    icon: CheckCircle,
    title: "Docker has been quiet",
    description: since
      ? `Listening since ${timestamp(new Date(since).toISOString())}. Nothing was started, stopped, created or removed since then.`
      : "Nothing was started, stopped, created or removed.",
  }
}
