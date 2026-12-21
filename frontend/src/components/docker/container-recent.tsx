"use client"

import { useCallback, useMemo, useState } from "react"
import { ArrowRight } from "@/components/icons"
import { clock, relativeTime, timestamp } from "@/lib/format"
import {
  dedupeEvents,
  foldRestarts,
  ownWords,
  settleAskedExits,
  spanWords,
  type EventEntry,
} from "@/lib/docker-events"
import type { ContainerDetail, DockerEvent } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useArrivals } from "@/hooks/use-arrivals"
import { useNow } from "@/hooks/use-now"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { Panel, PanelHeader } from "@/components/panel"
import { Bone } from "@/components/bone"
import { Stale } from "@/components/stale"
import { EmptyNote, ErrorState } from "@/components/state"
import { Tag } from "@/components/tag"
import { EventMark, EventWho } from "@/components/docker/event-marks"
import { containerProduct } from "@/components/product-logo"
import { listeningAgo } from "@/components/docker/words"
import { useContainerEvents } from "@/components/docker/use-container-events"

/** As many as the block shows; the Events view beside the logs has the rest. */
const SHOWN = 6

/**
 * What just happened to the container: Docker's event log for it, newest
 * first, a restart loop folded to one line ("restarted ×23 in 19 min · exit
 * 1"), each with who did it where the audit log can say — this dashboard, or
 * Docker on its own.
 *
 * The page said how the container *is* and never what had *happened* to it,
 * so an exit an hour ago or a restart somebody pressed this morning took the
 * Logs tab and its Events view to find. The same feed, polled and followed
 * live, so an exit while the page is open rises into the list.
 */
export function ContainerRecent({
  detail,
  onEvents,
}: {
  detail: Pick<ContainerDetail, "id" | "name" | "image" | "labels">
  /** Opens the logs on their Events view, where every event is. */
  onEvents: () => void
}) {
  const scope = useMemo(() => ({ container: detail.id }), [detail.id])
  const feed = useContainerEvents(detail.id)
  const [live, setLive] = useState<DockerEvent[]>([])
  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type !== "events") return
    setLive((prev) => [...(envelope.data as DockerEvent[])].concat(prev).slice(0, 200))
  }, [])
  const socket = useSocket("/docker/events/stream", { query: scope, onMessage })

  const entries = useMemo(
    () =>
      // An exit that answered a stop or a restart is the stop it was, as the
      // Logs tab's Events reads it (`settleAskedExits`).
      foldRestarts(settleAskedExits(dedupeEvents([...(feed.data?.events ?? []), ...live])))
        // An exec is a health probe or somebody's shell: not something that happened to it.
        .filter((entry) => entry.kind === "loop" || !entry.event.action.startsWith("exec_"))
        .slice(0, SHOWN),
    [feed.data?.events, live],
  )
  const arrived = useArrivals(entries.map((entry) => entry.key))
  // How long the dashboard has been listening, kept true while it is read.
  const now = useNow(30_000)
  const product = containerProduct(detail)

  return (
    <Panel plain className="animate-rise">
      <PanelHeader
        title="Recent"
        actions={
          <button
            type="button"
            onClick={onEvents}
            className="hit-area flex items-center gap-1 rounded-md text-hint font-medium text-muted-foreground focus-ring hover:text-foreground"
          >
            All events <ArrowRight className="size-3" />
          </button>
        }
      />
      {feed.error ? (
        feed.data ? (
          <Stale form="strip" subject="events" error={feed.error} onRetry={feed.refresh} />
        ) : (
          <ErrorState what="recent events" error={feed.error} onRetry={feed.refresh} />
        )
      ) : feed.data && !feed.data.listening ? (
        <p role="status" className="pt-3 text-hint text-warning">
          Not listening to Docker events
        </p>
      ) : feed.data && socket.state !== "open" ? (
        <p role="status" className="pt-3 text-hint text-muted-foreground">
          {socket.state === "connecting"
            ? "Connecting to events…"
            : "Disconnected from Docker events"}
        </p>
      ) : null}
      {!feed.data && !feed.error ? (
        <div
          aria-label="Reading recent events"
          aria-busy="true"
          className="divide-y divide-hairline"
        >
          {Array.from({ length: SHOWN }, (_, i) => (
            <div key={i} className="flex items-center gap-3 py-2.5">
              <Bone className="size-8" />
              <div className="flex h-9 flex-col justify-around">
                <Bone className="h-3 w-36" />
                <Bone className="h-2 w-24" />
              </div>
            </div>
          ))}
        </div>
      ) : entries.length === 0 ? (
        feed.data?.listening &&
        !feed.error &&
        socket.state === "open" && (
          <EmptyNote className="pt-3">
            Nothing has happened to it since the dashboard began listening
            {/* As the Events page reads it: Go's zero time, a log that never
              began, parses to a date long past and is no start. */}
            {feed.data.since && Date.parse(feed.data.since) > 0
              ? `, ${listeningAgo(Date.parse(feed.data.since), now)}`
              : ""}
            .
          </EmptyNote>
        )
      ) : (
        <ul className="divide-y divide-hairline" aria-label="Recent events">
          {entries.map((entry) => (
            <RecentRow
              key={entry.key}
              entry={entry}
              product={product}
              name={detail.name}
              arrived={arrived.has(entry.key)}
            />
          ))}
        </ul>
      )}
    </Panel>
  )
}

function RecentRow({
  entry,
  product,
  name,
  arrived,
}: {
  entry: EventEntry
  product: string
  /** The container's name, left off the front of each sentence. */
  name: string
  arrived: boolean
}) {
  const loop = entry.kind === "loop" ? entry : undefined
  const event = loop ? loop.exit : entry.kind === "event" ? entry.event : undefined
  if (!event) return null
  const oom = entry.kind === "event" ? entry.oom : undefined
  const title = loop
    ? `Restarted ×${loop.times} in ${spanWords(Date.parse(loop.until) - Date.parse(loop.since))}`
    : ownWords((oom ?? event).message, name)
  const at = loop ? loop.until : event.time
  const exit = loop ? loop.exitCode : event.exitCode
  return (
    <li className={cn("flex min-w-0 items-center gap-3 py-2.5", arrived && "animate-rise")}>
      <EventMark event={event} product={product} loop={Boolean(loop)} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-body leading-5 font-medium">{title}</p>
        <p className="flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
          <span className="numeric" title={timestamp(at)}>
            {loop ? `${clock(loop.since)}–${clock(loop.until)}` : clock(event.time)}
          </span>
          <span className="text-faint">·</span>
          <span className="truncate">{relativeTime(at)}</span>
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {(oom || loop?.oom) && <Tag tone="danger">out of memory</Tag>}
        {exit && exit !== "0" && (
          // Red only for an exit nobody asked for: a stop's 143 is its answer.
          <Tag tone={event.level === "error" ? "danger" : "default"} mono>
            exit {exit}
          </Tag>
        )}
        {/* Who did it only when somebody did: Docker acting on its own
            (a restart policy, a health check) is every other row. */}
        {event.trigger && (
          <span className="max-sm:hidden">
            <EventWho event={event} />
          </span>
        )}
      </div>
    </li>
  )
}
