"use client"

import { useEffect, useMemo, useState } from "react"
import { Bone } from "@/components/bone"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { DashboardMark } from "@/components/logo"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogos, containerProduct } from "@/components/product-logo"
import { Status } from "@/components/status-dot"
import { EmptyNote } from "@/components/state"
import { TEXT_TONE } from "@/components/tone"
import { sameOrder } from "@/lib/settle-order"
import { bytes, percent } from "@/lib/format"
import type { Container, ContainerStats } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useViewState } from "@/lib/view-state"
import { ago } from "@/components/procs/units"
import { cores, coresOf } from "@/components/procs/shared"
import {
  bucketTone,
  containerWord,
  dashboardProjects,
  isDashboards,
  type ContainerBucket,
} from "@/components/docker/containers"
import { Definition } from "@/components/docker/explain"
import {
  NAMED,
  cardDetail,
  containerOrder,
  containerTotals,
  heldOrder,
} from "@/components/docker/overview"

/** A container this close to its memory limit is said to be, in words beside the figure. */
const NEAR_LIMIT = 85

/**
 * The containers worth naming, as cards you open — the compose projects'
 * shape under them, so the overview reads as one list of things over another.
 *
 * What is failing comes first, in its tone with the word for how it fell over
 * (*Out of memory*, *Unhealthy*, *Crashed*), then the running by the memory
 * they hold, each with its state, how long it has been up, and what it is
 * using this second. The head says what all of them take together against
 * the machine, and leads to the table of every container.
 *
 * It waits as the number of cards it drew last time (`useViewState`), as the
 * engine picture it replaced did, so a host with two containers does not wait
 * as five and move everything under it up when they land.
 *
 * It took the place of a band of bars and the engine drawn as a picture: the
 * operator found the two "a bit too much" for a page that is opened to see
 * which containers are there and whether any are in trouble (30 Nov 2026).
 */
export function ContainerCards({
  containers,
  buckets,
  oomKilled,
  stats,
  read,
  updating,
  stale,
  hostCores,
  hostMemory,
  exits,
  now,
}: {
  containers: Container[]
  /** Each container's reading, by id: the Containers page's, so the two agree. */
  buckets: Map<string, ContainerBucket>
  oomKilled: Set<string>
  stats: Record<string, ContainerStats>
  /** The cards can be drawn: until then they wait at their own size. */
  read: boolean
  /** The containers' socket is open, so a running card's dot may breathe. */
  updating: boolean
  /** The socket dropped after the first read: the figures are its last frame. */
  stale: boolean
  hostCores: number
  hostMemory: number
  /** When each container last exited, by id, from the event log. */
  exits: Map<string, number>
  now: number
}) {
  const rows = useMemo(
    () =>
      containers.map((container) => ({
        container,
        bucket: buckets.get(container.id) ?? "stopped",
      })),
    [containers, buckets],
  )
  const [held, setHeld] = useState<string[]>([])
  const order = containerOrder(rows, stats, held)
  const drawn = heldOrder(order, buckets, stats)
  if (!sameOrder(drawn, held)) setHeld(drawn)

  const byId = new Map(containers.map((c) => [c.id, c]))
  const shown = order.slice(0, NAMED).map((id) => byId.get(id)!)

  // The note for no containers stands in one card's box, so it is remembered as one.
  const [waiting, rememberWaiting] = useViewState("docker.overview.containers.rows", NAMED)
  const landed = Math.max(1, shown.length)
  useEffect(() => {
    if (read && waiting !== landed) rememberWaiting(landed)
  }, [read, waiting, landed, rememberWaiting])

  const running = containers.some((c) => c.state === "running")
  const totals = containerTotals(containers, stats)
  // The Containers page's reading of what is the dashboard's own.
  const own = useMemo(() => dashboardProjects(containers), [containers])
  return (
    // A container of its own, so the head's figures are said as far as the
    // column it stands in has room for (`HeadFigures`).
    <Panel aria-label="Containers" className="@container">
      <PanelHeader
        // Where the head has no room for the figures, their place goes with them:
        // empty, it pushed the link off the edge once it had a line of its own.
        className="@max-xs:[&_[data-slot=panel-count]]:contents"
        title={
          <span className="inline-flex items-center gap-1.5">
            Containers
            <Definition name="container" />
          </span>
        }
        count={
          stale ? (
            <Status
              tone="warning"
              label="Not updating"
              title="The containers' live feed has stopped: its connection dropped, or Docker stopped answering. The figures are the last it sent."
            />
          ) : !read || (running && Object.keys(stats).length === 0) ? (
            // Its place from the first paint, so the head is one line before
            // the readings land as after.
            <Bone className="w-24 @max-xs:hidden" />
          ) : totals.measured > 0 || totals.memory > 0 ? (
            <HeadFigures totals={totals} hostCores={hostCores} hostMemory={hostMemory} />
          ) : undefined
        }
        link={{ href: "/docker/containers", label: "All containers" }}
      />
      <PanelBody flush>
        {!read ? (
          <ChoiceListSkeleton
            rows={waiting}
            lines={2}
            className="@max-3xs:[&>li>div]:flex-col @max-3xs:[&>li>div]:items-stretch @max-3xs:[&>li>div]:gap-1"
          />
        ) : shown.length === 0 ? (
          // One card's box, which is what it waits as next time.
          <EmptyNote as="div" className="flex min-h-14.5 items-center justify-center py-0">
            No containers are on this server yet.
          </EmptyNote>
        ) : (
          <ChoiceList aria-label="Containers" className="animate-rise">
            {shown.map((container) => (
              <ContainerCard
                key={container.id}
                container={container}
                dashboards={isDashboards(container, own)}
                bucket={buckets.get(container.id) ?? "stopped"}
                oomKilled={oomKilled.has(container.id)}
                stat={stats[container.id]}
                live={updating}
                exited={exits.get(container.id)}
                now={now}
              />
            ))}
          </ChoiceList>
        )}
      </PanelBody>
    </Panel>
  )
}

/**
 * What the running containers take together, as far as the column has room
 * for it on the head's one line: "0.93 of 8 cores · 2.6 GB of 16 GB" from a
 * column of 28rem (the half of a 1280px screen, where even "128 of 128 cores
 * · 999.9 GB of 1 TB" leaves the title and the link their room), "0.93 cores
 * · 2.6 GB" from 24rem, the memory alone under that, on a phone, and under
 * 20rem none, or the link would stand on the title's help mark. Wrapped, the
 * head grew a line under the title a moment after the page drew, and every
 * card under it moved down.
 *
 * The processor is said only once a container has measured an interval: the
 * first frame of a fresh feed has none, and "0.00 of 8 cores" said idle.
 */
function HeadFigures({
  totals,
  hostCores,
  hostMemory,
}: {
  totals: { cpu: number; memory: number; measured: number }
  hostCores: number
  hostMemory: number
}) {
  const processor = totals.measured > 0
  const memory = totals.memory > 0
  const cpu = cores(totals.cpu)
  const whole = [
    processor && (hostCores > 0 ? coresOf(totals.cpu, hostCores) : cpu),
    memory && (hostMemory > 0 ? `${bytes(totals.memory)} of ${bytes(hostMemory, 0)}` : null),
  ]
    .filter(Boolean)
    .join(" and ")
  const sentence = `${whole}, summed over the running containers with a reading`
  // The tiers hide parts with `display: none`, which a screen reader skips
  // too: on a phone it heard the memory alone. The drawn parts are hidden from
  // it, and the whole sentence is said once instead.
  return (
    <>
      <span aria-hidden title={sentence} data-head-figures className="@max-xs:hidden">
        {processor && (
          <span className={cn(memory && "@max-sm:hidden")}>
            {hostCores > 0 ? (
              <>
                <span className="@max-md:hidden">{coresOf(totals.cpu, hostCores)}</span>
                <span className="@md:hidden">{cpu}</span>
              </>
            ) : (
              cpu
            )}
            {memory && " · "}
          </span>
        )}
        {memory && (
          <>
            {bytes(totals.memory)}
            {hostMemory > 0 && <span className="@max-md:hidden"> of {bytes(hostMemory, 0)}</span>}
          </>
        )}
      </span>
      <span className="sr-only">{sentence}</span>
    </>
  )
}

/**
 * One container: its product, its name over its image, its state over how
 * long, and its memory over its processor. On a phone the memory ends the
 * name's line and the state is the line under it, as a project's card does.
 * With enlarged text the figure would take the whole name's line. Put it
 * beside the mark and give both the name and state the card's full width.
 *
 * Near its memory limit the figure turns amber and the line under the state
 * says how near, in words, where the colour alone and a title on the figure
 * told nobody on a phone or a screen reader.
 */
function ContainerCard({
  container,
  dashboards,
  bucket,
  oomKilled,
  stat,
  live,
  exited,
  now,
}: {
  container: Container
  /** One of the dashboard's own, drawn as the dashboard. */
  dashboards: boolean
  bucket: ContainerBucket
  oomKilled: boolean
  stat?: ContainerStats
  live: boolean
  exited?: number
  now: number
}) {
  const tone = bucketTone(bucket)
  const word = containerWord(container, oomKilled)
  const running = container.state === "running"
  const limited = stat && (stat.memLimited || (container.memoryLimit ?? 0) > 0)
  const near = running && limited && stat.memPercent >= NEAR_LIMIT
  const detail = near
    ? `${percent(stat.memPercent, 0)} of its limit`
    : cardDetail(
        container,
        oomKilled,
        exited !== undefined ? ago(exited / 1000, Math.max(now, exited)) : undefined,
      )
  const memory = running && stat ? bytes(stat.memUsage) : undefined
  const cpu =
    running && stat && stat.cpuReady !== false ? cores(stat.cpuPercent) : running ? "—" : undefined

  return (
    <ChoiceRow
      href={`/docker/containers/${encodeURIComponent(container.id)}`}
      verb={`Open ${container.name}`}
      workspaceItem={{ id: `container:${container.id}`, name: container.name }}
      wrapTitle
      // When the trailing column is hidden, its gap supplies the right gutter.
      className="@3xs/choice:max-md:pr-0"
      leading={
        <span className="flex w-9 items-center">
          <ProductLogos
            ids={dashboards ? [] : [containerProduct(container)]}
            lead={dashboards ? <DashboardMark /> : undefined}
            ring="ring-card"
          />
        </span>
      }
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate @max-3xs/choice:whitespace-normal" title={container.name}>
            {container.name}
          </span>
          {memory && (
            <span
              className={cn(
                "numeric ml-auto shrink-0 pl-1 font-id text-hint font-normal md:hidden @max-3xs/choice:hidden",
                near ? "text-warning" : "text-muted-foreground",
              )}
            >
              {memory}
            </span>
          )}
        </span>
      }
      description={
        <>
          <span className="numeric @3xs/choice:md:hidden">
            <span className={TEXT_TONE[tone]}>{word}</span>
            {detail && " · "}
            {detail && <span className={cn(near && "text-warning")}>{detail}</span>}
          </span>
          <span className="font-id max-md:hidden @max-3xs/choice:hidden" title={container.image}>
            {container.image}
          </span>
        </>
      }
      trailing={
        <span className="flex items-center gap-4 @3xs/choice:max-md:hidden">
          <span className="w-40 min-w-0 @max-3xs/choice:hidden" data-container-state>
            {/* The word on a row of 20px and the line under it at 16, so the
                column is as tall as the name over its image and the card
                stands at its ghost's height. Inline, the word's line box
                took the strut's 24px and the card grew by four. */}
            <span className="flex h-5 items-center">
              <Status tone={tone} live={live && bucket === "running"} label={word} />
            </span>
            <span
              className={cn(
                "numeric block truncate text-hint leading-4",
                near ? "text-warning" : "text-muted-foreground",
              )}
            >
              {detail || " "}
            </span>
          </span>
          <span className="w-[4.5rem] text-right @max-3xs/choice:w-auto" data-container-usage>
            <span
              className={cn(
                "numeric block font-id text-body @max-3xs/choice:text-hint",
                near ? "text-warning" : "@max-3xs/choice:text-muted-foreground",
              )}
              title={
                memory &&
                (limited
                  ? `${memory}, ${percent(stat.memPercent)} of its limit`
                  : `${memory}, no limit`)
              }
            >
              {memory ?? " "}
            </span>
            <span className="numeric block text-hint text-muted-foreground @max-3xs/choice:hidden">
              {cpu ?? " "}
            </span>
          </span>
        </span>
      }
    />
  )
}
