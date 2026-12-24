"use client"

import { useMemo } from "react"
import { Cpu, Layers, Play, Warning } from "@/components/icons"
import { get } from "@/lib/api"
import { bytes, percent } from "@/lib/format"
import type { DockerEventFeed, DockerNetwork, PortRoute, StackDetail } from "@/lib/types"
import { useColumnWidth } from "@/hooks/use-column-width"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { useSettled } from "@/hooks/use-settled"
import { HUE, LiveBytes } from "@/components/live-figure"
import { ProductLogo, ProductLogos, imageProducts } from "@/components/product-logo"
import {
  ReadingLevel,
  NoReading,
  ReadingLine,
  ReadingLines,
  ReadingMark,
} from "@/components/reading-line"
import { Section } from "@/components/section"
import { TileTrend } from "@/components/sparkline"
import { Status } from "@/components/status-dot"
import { Stale } from "@/components/stale"
import { EmptyState, ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { coresOf } from "@/components/procs/shared"
import { StackReach } from "@/components/docker/stack-reach"
import { StackRecent } from "@/components/docker/stack-recent"
import { ServicesPanel, TABLE_WIDTH } from "@/components/docker/stack-services-table"
import {
  chipCounts,
  chipOf,
  hostNetworked,
  stackNetworkRows,
  stackPorts,
  stackUsage,
  type ServiceChip,
  type ServiceChange,
  type ServiceReading,
  type StackNetworkRow,
} from "@/components/docker/stack-service-readings"
import type { Verb } from "@/components/verbs"

/** A memory share past which the heaviest service's reading is amber: the table's line. */
const NEAR_LIMIT = 85

export type StackOverviewProps = {
  stack: StackDetail
  readings: ServiceReading[]
  /** `serviceChanges(events)`, newest first, each named by its row (`rowChanges`). */
  changes: ServiceChange[]
  productOf: (service: string) => string | undefined
  /** Opens a service's container. */
  onOpen: (service: string | ServiceReading) => void
  /** From `useServiceVerbs`. */
  verbsFor: (reading: ServiceReading) => Verb[]
  onCreate?: (reading: ServiceReading) => void
  /** The compose verb in flight, and the service it is for. */
  pending?: { service?: string; label: string }
  busy: boolean
  /** The table's state filter, which the identity line's verdict and a Workspace command set. */
  state: ServiceChip | ""
  setState: (next: ServiceChip | "") => void
  /** Deploys the stack, for the not-deployed state; undefined where the reader may not. */
  onDeploy?: () => void
  /** Opens the compose file, for a stack whose file does not parse. */
  onCompose?: () => void
  /** Opens the Logs view on its Events. */
  onEvents?: () => void
  /**
   * Whether the containers' socket has answered, or closed without a frame:
   * the Networks table is read off it, and lands above Recent.
   */
  live: boolean
  disconnected: boolean
  feed: PollState<DockerEventFeed>
}

/**
 * How long the Networks table and Recent wait for the containers' socket and
 * the ports' routes before they are drawn anyway.
 */
const LIVE_WAIT_MS = 5_000

/**
 * A stack's Overview, the reading view its page opens on, read top down in
 * the order it is asked about: which service is in trouble (the services),
 * what the stack takes of the server, how it is reached, and what just
 * happened to it. A container's Overview reads in the same family since
 * #696 (`container-overview.tsx`).
 *
 * It replaced the Services view (0.9.22): the `StackUsageBand` of
 * `BarReading`s, retired with them, is two reading lines; the wiring picture
 * of ports, services and networks (`StackMap`) is the Ports and Networks
 * tables, no illustrations being wanted; the framed table lost its footer.
 * Recent stands last, after the tables, since it is read from its own feed
 * and drawn only when there is something: at the foot its arrival moves
 * nothing under it. The Networks table, the host-network line and Recent
 * wait for the containers' socket (`live`) and the ports' routes: the
 * networks are read off the socket, and the routes add the Ports table's
 * firewall and proxy lines under it, so each landing pushed what was drawn
 * below it down. Drawn together once both have answered, they land under
 * nothing that moves.
 *
 * The page draws the view inside its reading scroller; this draws sections,
 * not a frame round them.
 */
export function StackOverview(props: StackOverviewProps) {
  const created = props.readings.some((r) => r.bucket !== "missing")
  if (!created) return <NothingCreated {...props} />
  return <Created {...props} />
}

function Created({
  stack,
  readings,
  changes,
  productOf,
  onOpen,
  verbsFor,
  onCreate,
  pending,
  busy,
  state,
  setState,
  onEvents,
  live,
  disconnected,
  feed,
}: StackOverviewProps) {
  // The services are a table when their column holds its fixed columns and a
  // name beside them; narrower, each is drawn down its row. The column, not
  // the window: a phone, a tablet and a narrowed window all read as narrow.
  const [column, columnWidth] = useColumnWidth()
  const wide = columnWidth >= TABLE_WIDTH
  const counts = useMemo(() => chipCounts(readings), [readings])
  const visible = state ? readings.filter((r) => chipOf(r) === state) : readings
  const published = readings.some((r) => r.service.ports.some((p) => p.publicPort))
  // The proxy and the firewall's word on each port, read for the whole stack
  // at once, and only for a stack that publishes one.
  const routes = usePoll<(PortRoute & { service: string })[]>(
    (signal) =>
      get<(PortRoute & { service: string })[]>(
        `/docker/stacks/${encodeURIComponent(stack.name)}/routes`,
        undefined,
        signal,
      ),
    30_000,
    [stack.name],
    { enabled: published },
  )
  const joined = readings.some((r) => (r.container?.networks.length ?? 0) > 0)
  const networkList = usePoll<DockerNetwork[]>(
    (signal) => get<DockerNetwork[]>("/docker/networks/", undefined, signal),
    60_000,
    [],
    { enabled: joined },
  )
  const ports = useMemo(() => stackPorts(readings, routes.data), [readings, routes.data])
  const networks = useMemo(
    () => stackNetworkRows(readings, stack.name, networkList.data),
    [readings, stack.name, networkList.data],
  )
  const host = useMemo(() => hostNetworked(readings), [readings])
  const open = (service: string) => onOpen(service)
  const traced = !published || routes.data !== undefined || routes.error !== undefined
  const settled = useSettled(live && traced, LIVE_WAIT_MS)

  return (
    <div ref={column} className="flex min-w-0 flex-col gap-10">
      <ServicesPanel
        readings={visible}
        all={readings.length}
        counts={counts}
        state={state}
        setState={setState}
        pending={pending}
        busy={busy}
        verbsFor={verbsFor}
        onCreate={onCreate}
        onOpen={onOpen}
        wide={wide}
      />
      <StackReadings readings={readings} disconnected={disconnected} />
      <div className="flex min-w-0 flex-col gap-3 empty:hidden">
        {published && <ReadFailure poll={routes} subject="port routes" />}
        {joined && <ReadFailure poll={networkList} subject="networks" />}
        <StackReach
          ports={ports}
          networks={settled ? networks : NO_NETWORKS}
          hostNetworked={settled ? host : NO_SERVICES}
          productOf={productOf}
          onOpen={open}
        />
      </div>
      {settled && (
        <div className="flex min-w-0 flex-col gap-3 empty:hidden">
          <ReadFailure poll={feed} subject="recent events" />
          {feed.data && !feed.data.listening && (
            <p role="status" className="text-hint text-warning">
              Not listening to Docker events
            </p>
          )}
          <StackRecent
            changes={changes}
            readings={readings}
            productOf={productOf}
            onOpen={open}
            onEvents={onEvents}
          />
        </div>
      )}
    </div>
  )
}

function ReadFailure({ poll, subject }: { poll: PollState<unknown>; subject: string }) {
  if (!poll.error) return null
  return poll.data === undefined ? (
    <ErrorState what={subject} error={poll.error} onRetry={poll.refresh} />
  ) : (
    <Stale form="strip" subject={subject} error={poll.error} onRetry={poll.refresh} />
  )
}

const NO_NETWORKS: StackNetworkRow[] = []
const NO_SERVICES: string[] = []

/**
 * What the stack takes of the server, in words: its processor against the
 * server's cores and its memory against the server's, each with the service
 * that takes the most. The band of bars that said this went with
 * `BarReading`; the figures are the same and nothing is drawn as a tile.
 * A stack with nothing running takes nothing, and the section is left out
 * rather than saying "Nothing running" twice: the services above say it.
 */
function StackReadings({
  readings,
  disconnected,
}: Pick<StackOverviewProps, "readings" | "disconnected">) {
  const usage = useMemo(() => stackUsage(readings), [readings])
  const frames = readings.map((r) => r.stat).filter((s) => s !== undefined)
  const hostCores = Math.max(0, ...frames.map((s) => s.hostCpus ?? 0))
  const share = frames.reduce((total, s) => total + (s.memHostPercent ?? 0), 0)
  const near = (usage.heaviest?.share ?? 0) >= NEAR_LIMIT
  if (!usage.running) return null
  const waiting = <NoReading>{disconnected ? "Unavailable" : "Waiting for Docker"}</NoReading>
  return (
    <Section
      title="Resources"
      actions={
        disconnected ? (
          <Status tone="warning" label="Reconnecting…" />
        ) : (
          usage.measured && <Status tone="running" live label="Live" />
        )
      }
    >
      <ReadingLines
        data-testid="stack-readings"
        className="xl:grid-cols-1 @4xl/reading:grid-cols-2"
      >
        <ReadingLine
          mark={<ReadingMark hue={HUE.cpu} glyph={Cpu} />}
          name="Processor"
          hint={
            usage.busiest
              ? `${usage.busiest.key} the busiest, ${percent(usage.busiest.cpu)} of a core`
              : undefined
          }
          trend={
            usage.trend.length < 2 && usage.cpuReady && hostCores > 0 ? (
              <ReadingLevel value={usage.cpu / hostCores} label="Share of server processor" />
            ) : (
              <TileTrend
                values={usage.trend}
                color={HUE.cpu}
                label="The stack's processor over the last hour"
              />
            )
          }
        >
          {!usage.cpuReady ? (
            waiting
          ) : (
            <span className="numeric">
              {hostCores > 0 ? coresOf(usage.cpu, hostCores) : `${percent(usage.cpu)} of a core`}
            </span>
          )}
        </ReadingLine>
        <ReadingLine
          mark={<ReadingMark tone={near ? "warning" : "default"} hue={HUE.mem} glyph={Layers} />}
          name="Memory"
          trend={
            usage.memoryTrend.length < 2 && share > 0 ? (
              <ReadingLevel value={share} label="Share of server memory" />
            ) : (
              <TileTrend
                values={usage.memoryTrend}
                color={HUE.mem}
                label="The stack's memory over the last hour"
              />
            )
          }
          hint={
            usage.heaviest ? (
              <span className={near ? "text-warning" : undefined}>
                {usage.heaviest.key} the heaviest
                {usage.heaviest.limit
                  ? `, ${percent(usage.heaviest.share ?? 0, 0)} of its ${bytes(usage.heaviest.limit, 0)} limit`
                  : `, ${bytes(usage.heaviest.memory)}`}
              </span>
            ) : undefined
          }
        >
          {!usage.measured ? (
            waiting
          ) : (
            <span className="numeric">
              <LiveBytes value={usage.memory} />
              {share > 0 && (
                <span className="text-muted-foreground"> · {percent(share)} of the server</span>
              )}
            </span>
          )}
        </ReadingLine>
      </ReadingLines>
    </Section>
  )
}

/**
 * Nothing created yet, or nothing that can be: the services the file
 * declares as their products, one sentence, and the step that changes it.
 * A file that does not parse says so and opens the file (the page's notice
 * carries compose's words); a stack the dashboard has no file for says only
 * that nothing runs.
 */
function NothingCreated({ stack, readings, onDeploy, onCompose }: StackOverviewProps) {
  const products = [
    ...new Set(imageProducts(readings.map((r) => r.service.image).filter(Boolean))),
  ].filter((id) => id !== "docker")
  const mark =
    products.length > 1 ? (
      <ProductLogos ids={products} size="md" />
    ) : (
      <ProductLogo id={products[0] ?? "docker-compose"} />
    )
  if (stack.declaredError) {
    return (
      <EmptyState
        icon={Warning}
        title="No services could be read."
        action={
          onCompose && (
            <Button size="sm" variant="outline" onClick={onCompose}>
              Open Compose
            </Button>
          )
        }
      />
    )
  }
  if (readings.length === 0) {
    return <EmptyState mark={mark} title="Nothing in this stack runs." />
  }
  return (
    <EmptyState
      mark={mark}
      title={`${readings.length === 1 ? "Its service is" : `Its ${readings.length} services are`} not created yet.`}
      action={
        onDeploy && (
          <Button size="sm" variant="outline" onClick={onDeploy}>
            <Play className="size-3.5" />
            Deploy
          </Button>
        )
      }
    />
  )
}
