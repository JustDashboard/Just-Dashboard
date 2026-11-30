"use client"

import { useCallback, useMemo, useState } from "react"
import { Box } from "@/components/icons"
import { dedupeEvents } from "@/lib/docker-events"
import { bytes, plural } from "@/lib/format"
import { hueFor, LANES } from "@/lib/hue"
import type { Container, ContainerStats, DockerEvent } from "@/lib/types"
import { useSearchParams } from "next/navigation"
import { useSessionState } from "@/lib/view-state"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { useFeedDropped } from "@/hooks/use-feed-dropped"
import { ProductLogo, containerProduct } from "@/components/product-logo"
import { ProjectMark } from "@/components/project-mark"
import { DashboardMark } from "@/components/logo"
import { StatusDot } from "@/components/status-dot"
import { cores } from "@/components/procs/shared"
import { useInspectionOrder } from "@/components/procs/inspection-order"
import { Rail, RailFigures, RailLine, RailName, RailRow } from "@/components/rail"
import {
  CONTAINER_FILTER_KEYS,
  DEFAULT_CONTAINER_SORT,
  SORT_WORDS,
  STANDALONE,
  bucketTone,
  containerBucket,
  containerWord,
  deploymentOf,
  exitCodeOf,
  matchingContainers,
  ownerKey,
  oomKilledIds,
  recentEntries,
  sortContainers,
  type ContainerBucket,
  type ContainerOwner,
  type ContainerSort,
} from "@/components/docker/containers"
import { exitWords, imageShortId, imageWords } from "@/components/docker/words"
import { useContainerOwners } from "@/components/docker/use-container-owners"

const BUCKETS = new Set<string>(["running", "failing", "starting", "paused", "stopped"])

/** How much of Docker's event log the rail holds, to tell a kill for memory from a stop. */
const EVENTS_KEPT = 200

/**
 * The Containers list, read for the rail beside one container: the search,
 * state chip, project and order the list was left on (they are its
 * session's), fed by the socket the list reads, so a container that fails
 * while its neighbour is being read moves up this list too.
 */
export function useContainerRail() {
  const [query, setQuery] = useSessionState(CONTAINER_FILTER_KEYS.query, "")
  const [remembered, setState] = useSessionState<string>(CONTAINER_FILTER_KEYS.state, "")
  const state = (BUCKETS.has(remembered) ? remembered : "") as ContainerBucket | ""
  const [stack, setStack] = useSessionState<string>(CONTAINER_FILTER_KEYS.stack, "")
  const [sort] = useSessionState<ContainerSort>(CONTAINER_FILTER_KEYS.sort, DEFAULT_CONTAINER_SORT)

  const [containers, setContainers] = useState<Container[]>()
  const [stats, setStats] = useState<Record<string, ContainerStats>>({})
  const [events, setEvents] = useState<DockerEvent[]>([])
  // Whether the feed is arriving, as the list and the overview read it: one
  // closed past its grace, or open and silent for three of its own beats (a
  // hung daemon), is said under the search, over rows that are its last frame.
  const feed = useFeedDropped({ paced: true })
  const { alive: frameArrived } = feed
  const onContainers = useCallback(
    (envelope: Envelope) => {
      if (envelope.type === "containers") {
        setContainers(envelope.data as Container[])
        frameArrived()
      } else if (envelope.type === "stats") {
        const rows = envelope.data as ContainerStats[]
        setStats(Object.fromEntries(rows.map((r) => [r.id, r])))
        frameArrived()
      }
    },
    [frameArrived],
  )
  useSocket("/docker/containers/stream", {
    onMessage: onContainers,
    onOpen: feed.opened,
    onClose: feed.closed,
  })
  const onEvents = useCallback((envelope: Envelope) => {
    if (envelope.type !== "events") return
    const batch = envelope.data as DockerEvent[]
    setEvents((previous) => dedupeEvents([...batch, ...previous]).slice(0, EVENTS_KEPT))
  }, [])
  useSocket("/docker/events/stream", { query: { kinds: "container" }, onMessage: onEvents })

  const oomKilled = useMemo(
    () => oomKilledIds(recentEntries(events), containers),
    [events, containers],
  )
  const bucketOf = useCallback(
    (c: Container) => containerBucket(c, oomKilled.has(c.id)),
    [oomKilled],
  )
  const all = useMemo(() => containers ?? [], [containers])
  // The list's own owners, so the rail narrows and names a project as it does.
  const { ownerFor } = useContainerOwners(all)
  const nameOf = useCallback((c: Container) => ownerFor(c).name, [ownerFor])
  // A project that has gone since it was chosen is no filter.
  const chosenOwner = all.find((c) => ownerKey(c) === stack)
  const stackFilter = chosenOwner ? stack : ""
  const matching = useMemo(
    () =>
      sortContainers(
        matchingContainers(all, { query, state, stack: stackFilter }, bucketOf, nameOf),
        sort,
        stats,
        bucketOf,
      ),
    [all, query, state, stackFilter, bucketOf, nameOf, sort, stats],
  )
  const inspection = useInspectionOrder(
    matching,
    (c) => c.id,
    JSON.stringify([query, state, stackFilter, sort]),
  )

  const narrowed = [
    state,
    stackFilter === STANDALONE ? "no project" : chosenOwner ? ownerFor(chosenOwner).name : "",
  ].filter(Boolean)
  const caption = !containers
    ? "Reading the containers…"
    : narrowed.length > 0 || query.trim()
      ? `${matching.length} of ${all.length}${narrowed.length > 0 ? ` · ${narrowed.join(" · ")}` : ""}`
      : `${plural(all.length, "container")} · ${SORT_WORDS[sort.key].replace(/, then by name$/, "")}`

  return {
    all,
    rows: inspection.rows,
    bindings: inspection.bindings,
    loading: containers === undefined,
    stats,
    oomKilled,
    query,
    setQuery,
    filtered: narrowed.length > 0,
    clearFilters: () => {
      setState("")
      setStack("")
    },
    caption,
    /** The feed stopped after a list came: the rows are its last frame. */
    stale: containers !== undefined && feed.dropped,
    /** Who each container belongs to, read off every container rather than the rows shown. */
    ownerOf: ownerFor,
  }
}

/**
 * The Containers list, folded into a column beside the container it opened:
 * its search, its filters and its order, so the next container to check is
 * one press away. Each row is the container as the product it runs with its
 * state as a dot in the logo's corner, its name, who it belongs to (as the
 * list names it) or how it stopped, and, while it runs, its processor in
 * cores over its memory; the one on screen is filled.
 *
 * The column itself is the one every Docker item's page has (`item-rail.tsx`);
 * this file is where the list comes from, and the container's row. The rows
 * hold their order while the pointer or focus is in the column
 * (`useInspectionOrder`), so a container that fails under the pointer does not
 * move the row about to be pressed.
 */
export function ContainerRail({
  rows,
  current,
  currentRow,
  loading,
  stats,
  oomKilled,
  query,
  onQuery,
  filtered,
  onClearFilters,
  caption,
  stale,
  onOpen,
  bindings,
  ownerOf,
  className,
}: {
  rows: Container[]
  /** The id or name in the address: a link may name a container either way. */
  current: string
  /** The container on screen, drawn first when the list does not hold it. */
  currentRow?: Container
  loading: boolean
  stats: Record<string, ContainerStats>
  oomKilled: Set<string>
  query: string
  onQuery: (value: string) => void
  filtered: boolean
  onClearFilters: () => void
  caption: string
  /** The feed stopped: the caption says the rows are not updating. */
  stale?: boolean
  onOpen: (id: string) => void
  bindings: React.HTMLAttributes<HTMLElement>
  /**
   * Who a container belongs to, from `useContainerRail`: read off every
   * container, so a search that hides the dashboard's backend still knows its
   * project, and the lookups of staging and preview names are made once.
   */
  ownerOf: (container: Container) => ContainerOwner
  className?: string
}) {
  const tab = useSearchParams().get("tab")
  return (
    <Rail
      slot="container-rail"
      label="Containers"
      search={{ placeholder: "Name, image or project", query, onQuery }}
      rows={rows}
      keyOf={(row) => row.id}
      current={(row) => row.id === current || row.name === current}
      pinned={currentRow}
      row={(row, on) => (
        <ContainerRow
          row={row}
          owner={ownerOf(row)}
          current={on}
          stat={stats[row.id]}
          oom={oomKilled.has(row.id)}
          href={containerHref(row.id, tab)}
          onOpen={onOpen}
        />
      )}
      loading={loading}
      loadingRows={8}
      empty="No container matches."
      filtered={filtered}
      onClearFilters={onClearFilters}
      caption={
        stale ? (
          <>
            {caption} · <span className="text-warning">not updating</span>
          </>
        ) : (
          caption
        )
      }
      bindings={bindings}
      className={className}
    />
  )
}

/** A container's page, on the view the one on screen is showing. */
function containerHref(id: string, tab: string | null) {
  const path = `/docker/containers/${encodeURIComponent(id)}`
  return tab ? `${path}?tab=${encodeURIComponent(tab)}` : path
}

/**
 * How a container is doing, in the rail's few words: whose it is while it
 * runs, named as the list names it (a deployment by its project and the
 * service or release, a compose project in its lane hue with its service, a
 * container of nobody's by its image), and why it is not when it does not.
 */
function railLine(
  row: Container,
  owner: ContainerOwner,
  oom: boolean,
): { text: string; color?: string; tone?: string } {
  const bucket = containerBucket(row, oom)
  if (bucket === "running") return { text: ownerWords(row, owner), ...ownerInk(owner) }
  const word = containerWord(row, oom).toLowerCase()
  const exit = row.state === "exited" ? exitWords(exitCodeOf(row), oom) : undefined
  return {
    text: exit && bucket === "failing" && !oom ? `${word} · ${exit}` : word,
    tone: bucket === "failing" ? "text-destructive" : bucket === "starting" ? "text-warning" : "",
  }
}

function ownerWords(row: Container, owner: ContainerOwner): string {
  const service = row.composeService
  if (owner.kind === "deployment") {
    const release = deploymentOf(row)?.release
    const after = service ?? (release ? `release ${release}` : undefined)
    return after ? `${owner.name} · ${after}` : owner.name
  }
  if (owner.kind === "standalone") {
    return imageWords(row.image) ?? imageShortId(row.image) ?? row.image
  }
  return service ? `${owner.name}/${service}` : owner.name
}

function ownerInk(owner: ContainerOwner): { color?: string } {
  return owner.kind === "stack" ? { color: hueFor(owner.name, LANES) } : {}
}

/**
 * The row's mark as the list draws it (`OwnerMark` there): a deployment's
 * container as its project's own mark, the dashboard's as the dashboard, and
 * the rest as their image's product, on the rail's smaller tile.
 */
function RowMark({ row, owner }: { row: Container; owner: ContainerOwner }) {
  if (owner.project) {
    return (
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-hairline bg-background">
        <ProjectMark deployment={owner.project} size="xs" />
      </span>
    )
  }
  if (owner.kind === "dashboard") return <DashboardMark className="size-7 rounded-md" />
  return (
    <ProductLogo
      id={containerProduct(row)}
      size="sm"
      fallback={Box}
      className="size-7 rounded-md [&_img]:size-4"
    />
  )
}

function ContainerRow({
  row,
  owner,
  current,
  stat,
  oom,
  href,
  onOpen,
}: {
  row: Container
  owner: ContainerOwner
  current: boolean
  stat?: ContainerStats
  oom: boolean
  href: string
  onOpen?: (id: string) => void
}) {
  const line = railLine(row, owner, oom)
  const running = row.state === "running" && stat
  return (
    <RailRow
      item={row.id}
      name={row.name}
      title={row.image}
      current={current}
      href={href}
      onOpen={onOpen && (() => onOpen(row.id))}
      mark={<RowMark row={row} owner={owner} />}
      dot={<StatusDot tone={bucketTone(containerBucket(row, oom))} className="size-1.5" />}
      end={
        // Plain, and in cores as the list says it: a share of one core is not
        // an alarm for a container, which may be given several. The list
        // tones it against its limit. The figure goes without its word, which
        // is in its title: "0.12 cores" is twice as wide as "12.0%" was, and
        // in the rail's 288px every name gave up the difference.
        running && (
          <RailFigures
            top={stat.cpuReady === false ? "—" : <CoresFigure used={cores(stat.cpuPercent)} />}
            bottom={stat.memUsage ? bytes(stat.memUsage) : "—"}
          />
        )
      }
    >
      <RailName current={current}>{row.name}</RailName>
      <RailLine ink={line.tone} style={line.color ? { color: line.color } : undefined}>
        {line.text}
      </RailLine>
    </RailRow>
  )
}

/** A figure in cores without its word ("0.12"), which its title says; "idle" as it is. */
function CoresFigure({ used }: { used: string }) {
  if (used === "idle") return <span title="Processor idle">idle</span>
  return <span title={`${used} of processor`}>{used.replace(/ cores?$/, "")}</span>
}
