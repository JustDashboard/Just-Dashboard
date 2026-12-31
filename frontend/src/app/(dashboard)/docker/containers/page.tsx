"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSessionState, useViewState } from "@/lib/view-state"
import { Workspace } from "@/components/workspace/workspace"
import Link from "@/components/link"
import { useRouter, useSearchParams } from "next/navigation"
import { Box, Warning } from "@/components/icons"
import { get } from "@/lib/api"
import { dedupeEvents } from "@/lib/docker-events"
import { plural } from "@/lib/format"
import type { Container, ContainerStats, DockerEngineInfo, DockerEvent } from "@/lib/types"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { useFeedDropped } from "@/hooks/use-feed-dropped"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useNow } from "@/hooks/use-now"
import { useBreakpoint } from "@/lib/breakpoints"
import { useHost } from "@/hooks/use-metrics"
import { useConfirm } from "@/components/confirm-dialog"
import { platformName } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { Page, PageContext } from "@/components/page"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Status } from "@/components/status-dot"
import { EmptyState, ErrorState } from "@/components/state"
import { useInspectionOrder } from "@/components/procs/inspection-order"
import { DockerIdentity } from "@/components/docker/docker-identity"
import { VerdictButton } from "@/components/verdict-button"
import { useContainerControl } from "@/components/docker/container-actions"
import { InventorySort } from "@/components/docker/inventory-toolbar"
import { useInventoryLayout } from "@/components/docker/use-table-room"
import { useContainerChoice } from "@/components/docker/container-bulk"
import { ContainerList } from "@/components/docker/container-list"
import { ContainerToolbar, type ListView } from "@/components/docker/container-toolbar"
import { useContainerOwners } from "@/components/docker/use-container-owners"
import {
  BUCKET_RANK,
  CONTAINER_FILTER_KEYS,
  containerBucket,
  DEFAULT_CONTAINER_SORT,
  FIRST_DIR,
  groupByOwner,
  matchingContainers,
  networkRates,
  oomKilledIds,
  ownersOf,
  recentEntries,
  restartLoops,
  sortContainers,
  type ContainerBucket,
  type ContainerSort,
  type NetRate,
  type SortKey,
} from "@/components/docker/containers"
import { Button } from "@/components/ui/button"

/**
 * Every container on this server: what it is, who it belongs to, how it is,
 * what it is using, and what can be done to it.
 *
 * The engine first, as the line every Docker page opens on (`DockerIdentity`):
 * Docker as its mark and version, the verdict beside its name (how many are
 * failing, which narrows the list to them, or that nothing is), the host it
 * runs on, how many containers are running, the projects and images, how
 * many of the running a health check vouches for, and the storage driver:
 * one line, in that order, which a narrow window leaves off from the end.
 *
 * Then the list, which is the page: no band over it and no frame round it
 * (30 Nov 2026, at the operator's request: the band of bars went, and the
 * table framed inside the sheet was a frame in a frame). Over it, what
 * narrows it — a search, the state chips that count and narrow, the project a
 * container belongs to, and the list cut into those projects or not. In it,
 * each container as its project's mark or its image's product, its name, who
 * it belongs to (a deployment by the project's name, not the `jd-e…` its
 * containers are called; a compose project in its lane hue), its state with
 * how long it has been in it, its processor with its last hour, its memory
 * against its limit, its network, the first port it publishes and its verbs,
 * fed by the containers socket every two seconds. The heading row holds to
 * the top of the sheet as the page scrolls. It sorts by any heading, failing
 * first by default, and holds its order under the pointer. A row opens the
 * container's own page.
 *
 * From `xl` containers can be chosen and acted on together, from a bar at the
 * foot of the page (`useContainerChoice`), which leaves the dashboard's own
 * containers out of Stop, Restart and Remove.
 *
 * The socket sends the first list a moment after it opens. Where it fails
 * before it has (a proxy that refuses the upgrade, a listing the daemon did
 * not answer), the list is read once over HTTP instead, and where that fails
 * too the page says so in the list's place with Try again, rather than
 * drawing rows that wait for an answer that is not coming.
 */

type StateFilter = ContainerBucket

function statusFilter(value: string | null) {
  return value && Object.hasOwn(BUCKET_RANK, value) ? (value as StateFilter) : ""
}

// A shared status wins over this tab's last chip. Remember it for the
// detail page's bare Back link and don't let a reload undo an edit to it.
function useContainerFilter(status: string | null) {
  const linked = statusFilter(status)
  const [remembered, remember] = useSessionState<string>(CONTAINER_FILTER_KEYS.state, "")
  useEffect(() => {
    if (linked) remember(linked)
  }, [linked, remember])
  const change = (next: StateFilter | "") => {
    remember(next)
    if (!linked) return
    const url = new URL(window.location.href)
    if (next) url.searchParams.set("status", next)
    else url.searchParams.delete("status")
    window.history.replaceState(null, "", url)
  }
  return [linked || statusFilter(remembered), change] as const
}

const VIEWS = new Set<string>(["list", "projects"])

/** Whether the keyboard is in the page's search, where Escape clears what was typed. */
function searchHasFocus() {
  return document.activeElement?.matches("[data-page-search], [data-workspace-search]") === true
}

/** How much of Docker's event log the page holds for Recent. */
const EVENTS_KEPT = 200

export default function ContainersPage() {
  const router = useRouter()
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const host = useHost()
  const [containers, setContainers] = useState<Container[]>([])
  // Whether a list has arrived at all. The socket opens a moment before it
  // sends one, and "open" alone drew "Nothing running yet" over a full host.
  const [received, setReceived] = useState(false)
  const [stats, setStats] = useState<Record<string, ContainerStats>>({})
  const [rates, setRates] = useState<Record<string, NetRate>>({})
  const [events, setEvents] = useState<DockerEvent[]>([])
  const [socketError, setSocketError] = useState<string>()
  // The first list could not be had, from the socket or over HTTP.
  const [listError, setListError] = useState<Error>()
  const params = useSearchParams()
  const [query, setQuery] = useSessionState(CONTAINER_FILTER_KEYS.query, "")
  const [filter, setFilter] = useContainerFilter(params.get("status"))
  const [stack, setStack] = useSessionState<string>(CONTAINER_FILTER_KEYS.stack, "")
  const [rememberedView, setView] = useSessionState<string>(CONTAINER_FILTER_KEYS.view, "list")
  // Below `md` there is no control for it, so a By project remembered from a
  // wider window is not a list cut into groups with no way back.
  const { ref: inventoryRef, wide, maxPorts, rem } = useInventoryLayout()
  const roomy = useBreakpoint("md") && rem >= 36
  const view = (roomy && VIEWS.has(rememberedView) ? rememberedView : "list") as ListView
  const [sort, setSort] = useSessionState<ContainerSort>(
    CONTAINER_FILTER_KEYS.sort,
    DEFAULT_CONTAINER_SORT,
  )

  // The engine's name and its storage are facts, not readings: read once a
  // few minutes, and a host that refuses the call still lists its containers.
  const info = usePoll<DockerEngineInfo>(
    (signal) => get<DockerEngineInfo>("/docker/info", undefined, signal),
    300_000,
  )

  // `received`, for the socket's handlers, which outlive the render they were made in. A list
  // this tab remembered is drawn, and is no list the server has given this page.
  const hasList = useRef(false)
  const [read, setRead] = useState(false)
  // A list read over HTTP: by Refresh, or once when the socket fails first.
  const readList = useCallback(() => {
    void get<Container[]>("/docker/containers/")
      .then((list) => {
        hasList.current = true
        setRead(true)
        setContainers(list)
        setReceived(true)
        setSocketError(undefined)
        setListError(undefined)
      })
      .catch((error: unknown) => {
        if (hasList.current) setSocketError("Could not refresh containers")
        else setListError(error instanceof Error ? error : new Error(String(error)))
      })
  }, [])
  // Whether the socket's failure has been answered by a read already.
  const fellBack = useRef(false)
  const fallBack = useCallback(() => {
    if (hasList.current || fellBack.current) return
    fellBack.current = true
    readList()
  }, [readList])
  // Whether the feed is arriving, as the overview reads it: the dots breathe
  // only once a frame has come since the socket last closed, and an open
  // socket gone quiet by the feed's own pace (a hung daemon) is a feed that
  // stopped, which the toolbar says.
  const feed = useFeedDropped({ paced: true })
  const { alive: frameArrived, opened: feedOpened, closed: feedClosed } = feed
  // The socket also closes when the page is left, and under React's
  // development double mount, which is no failure: the hook closed it itself.
  const onClose = useCallback(
    ({ byUs }: { byUs: boolean }) => {
      feedClosed()
      if (!byUs) fallBack()
    },
    [fallBack, feedClosed],
  )

  // The frame before this one, which the network rates are a difference from.
  const lastFrame = useRef<Record<string, ContainerStats>>({})
  const onMessage = useCallback(
    (envelope: Envelope, { remembered }: { remembered: boolean }) => {
      if (envelope.type === "containers") {
        hasList.current ||= !remembered
        setContainers(envelope.data as Container[])
        setReceived(true)
        setSocketError(undefined)
        setListError(undefined)
        if (!remembered) frameArrived()
      } else if (envelope.type === "stats") {
        const rows = envelope.data as ContainerStats[]
        const frame = Object.fromEntries(rows.map((r) => [r.id, r]))
        setRates(networkRates(lastFrame.current, rows))
        lastFrame.current = frame
        setStats(frame)
        frameArrived()
      } else if (envelope.type === "error") {
        setSocketError(envelope.error)
        fallBack()
      }
    },
    [fallBack, frameArrived],
  )
  const stream = useSocket("/docker/containers/stream", {
    onMessage,
    onOpen: feedOpened,
    onClose,
    answered: read,
  })

  // The socket sends the buffered past on connect and then each event as it
  // happens, so Recent is live without a poll.
  const onEvents = useCallback((envelope: Envelope) => {
    if (envelope.type !== "events") return
    const batch = envelope.data as DockerEvent[]
    setEvents((previous) => dedupeEvents([...batch, ...previous]).slice(0, EVENTS_KEPT))
  }, [])
  useSocket("/docker/events/stream", {
    query: { kinds: "container" },
    onMessage: onEvents,
  })
  const entries = useMemo(() => recentEntries(events), [events])
  // The log's kills and Docker's own verdicts off the listing, which outlive
  // a restart of the dashboard; the log's word wins where it holds the exit.
  const oomKilled = useMemo(() => oomKilledIds(entries, containers), [entries, containers])
  // A loop is said on its row while it is recent, so it is read again as the minutes pass.
  const minute = useNow(60_000)
  const loops = useMemo(() => restartLoops(entries, minute), [entries, minute])

  const { pending, act, actMany } = useContainerControl()

  // Who each container belongs to: the deployment's project, the compose
  // project, the dashboard, or nobody (`useContainerOwners`).
  const { own, ownerFor } = useContainerOwners(containers)

  /** Goes to one container, optionally straight at a tab. */
  const open = useCallback(
    (id: string, tab?: string) => {
      const suffix = tab ? `?tab=${encodeURIComponent(tab)}` : ""
      router.push(`/docker/containers/${encodeURIComponent(id)}${suffix}`)
    },
    [router],
  )

  /*
    `?container=` opened a sheet on this page until 2026-09-21, and
    `useQuerySelection` also put a remembered one back on arrival. Both are
    addresses that exist in the wild — a bookmark, a tab restored by the
    browser, a link pasted into a ticket — so they land on the container
    instead of on a list that quietly ignores them.
  */
  const legacy = params.get("container")
  useEffect(() => {
    if (legacy) router.replace(`/docker/containers/${encodeURIComponent(legacy)}`)
  }, [legacy, router])

  const bucketOf = useCallback(
    (c: Container) => containerBucket(c, oomKilled.has(c.id)),
    [oomKilled],
  )

  const counts = useMemo(() => {
    const out: Record<StateFilter, number> = {
      running: 0,
      failing: 0,
      starting: 0,
      paused: 0,
      stopped: 0,
    }
    for (const c of containers) {
      out[bucketOf(c)]++
    }
    return out
  }, [containers, bucketOf])

  const projects = useMemo(() => ownersOf(containers, ownerFor), [containers, ownerFor])
  // A project that has gone since it was chosen is no filter.
  const stackFilter = projects.some((each) => each.owner.key === stack) ? stack : ""

  const matching = useMemo(
    () =>
      sortContainers(
        matchingContainers(
          containers,
          { query, state: filter, stack: stackFilter },
          bucketOf,
          ownerFor,
        ),
        sort,
        stats,
        bucketOf,
      ),
    [containers, query, filter, stackFilter, bucketOf, ownerFor, sort, stats],
  )

  const inspection = useInspectionOrder(
    matching,
    (c) => c.id,
    JSON.stringify([query, filter, stackFilter, sort]),
  )
  const visible = inspection.rows
  // With one owner the toolbar offers no List / By project, so a remembered By
  // project would be one group round everything with no way back.
  const grouped = view === "projects" && projects.length > 1
  // A filter change is a new list rather than arrivals into this one.
  const listKey = [query, filter, stackFilter, grouped].join("\u0000")
  const groups = useMemo(
    () => (grouped ? groupByOwner(visible, ownerFor) : undefined),
    [grouped, visible, ownerFor],
  )
  // What is chosen is let go of when what is shown changes: a verb pressed
  // under "shop" would otherwise reach the twenty-five chosen under "Stopped".
  const choice = useContainerChoice({
    wide,
    containers,
    confirm,
    actMany,
    own,
    ownerOf: ownerFor,
    scope: JSON.stringify([query, filter, stackFilter]),
  })

  const toggleFilter = (next: StateFilter) => setFilter(filter === next ? "" : next)
  const toggleStack = (next: string) => setStack(stackFilter === next ? "" : next)
  const chooseOwner = (next: string) => setStack(next)
  const chooseSort = (key: SortKey) =>
    setSort(
      sort.key === key
        ? { key, dir: sort.dir === "asc" ? "desc" : "asc" }
        : { key, dir: FIRST_DIR[key] },
    )
  const clearFilters = () => {
    setQuery("")
    setFilter("")
    setStack("")
  }

  const narrowed = query.trim().length > 0 || filter !== "" || stackFilter !== ""
  const running = containers.filter((c) => c.state === "running")
  const checked = running.filter((c) => c.health === "healthy").length
  // The dashboard's own stack is not one of the server's projects.
  const owned = projects.filter(
    (each) => each.owner.kind === "deployment" || each.owner.kind === "stack",
  ).length
  const version = info.data?.ServerVersion
  const loaded = received
  // Nothing to wait for: neither the socket nor the read over HTTP gave a list.
  const failed = !loaded && listError !== undefined
  // Whether this server's list had more than one owner when it last landed, so
  // the toolbar holds the List / By project room before the list only where it
  // will be drawn: a server whose only owner is the dashboard lost a line of
  // the toolbar under the reader as its list landed (as the overview remembers
  // how many rows it drew, `useViewState`).
  const [manyOwners, rememberManyOwners] = useViewState("docker.containers.owners.many", true)
  useEffect(() => {
    if (loaded && manyOwners !== projects.length > 1) rememberManyOwners(projects.length > 1)
  }, [loaded, manyOwners, projects.length, rememberManyOwners])

  return (
    <Workspace
      name="Docker"
      refresh={readList}
      escape={() => {
        // A run under way holds what it was started on, and the search and
        // filters whose change would let go of it: a cleared search is a new
        // list, and the run's failures would not stay chosen.
        if (choice.busy) return true
        // Escape in the search, with words in it, takes the words first.
        if (query && searchHasFocus()) {
          setQuery("")
          return true
        }
        // What is chosen lets go before any filter does.
        if (choice.chosen && choice.chosen.size > 0) {
          choice.clear()
          return true
        }
        if (query) {
          setQuery("")
          return true
        }
        // The stack narrows within a state, so it lets go first.
        if (stackFilter) {
          setStack("")
          return true
        }
        if (filter) {
          setFilter("")
          return true
        }
        return false
      }}
      commands={[
        {
          id: "failing",
          label: filter === "failing" ? "Show every container" : "Show failing containers",
          run: () => toggleFilter("failing"),
        },
        ...choice.commands,
      ]}
    >
      <Page rise {...inspection.bindings}>
        {/* Containers are deployed from the Deploy pages — there is no
            standalone create flow here. */}
        <PageContext eyebrow="Docker" title="Containers" />

        <DockerIdentity
          page="Containers"
          version={version}
          host={host ?? undefined}
          hostDetail={host?.platform ? platformName(host) : undefined}
          state={
            counts.failing > 0 ? (
              <VerdictButton pressed={filter === "failing"} onPress={() => toggleFilter("failing")}>
                <Status tone="danger" label={`${plural(counts.failing, "container")} failing`} />
              </VerdictButton>
            ) : counts.starting > 0 ? (
              <Status tone="warning" label={`${plural(counts.starting, "container")} starting`} />
            ) : containers.length > 0 ? (
              <Status tone="running" label="Nothing failing" />
            ) : undefined
          }
          // One line, left off from the end where it has no room
          // (`DockerIdentity`): what runs first, the storage driver last.
          facts={
            <>
              {!failed && (
                <Fact className="numeric">
                  {loaded ? (
                    `${running.length} of ${plural(containers.length, "container")} running`
                  ) : (
                    <TextShimmer>Reading the containers…</TextShimmer>
                  )}
                </Fact>
              )}
              {owned > 0 && <Fact className="numeric">{plural(owned, "project")}</Fact>}
              {info.data && (
                <Fact className="numeric max-sm:hidden">{plural(info.data.Images, "image")}</Fact>
              )}
              {running.length > 0 && (
                <Fact
                  className="numeric max-sm:hidden"
                  title={`${plural(running.length - checked, "running container")} not vouched for by a passing health check`}
                >
                  {checked} of {running.length} pass a health check
                </Fact>
              )}
              {info.data?.Driver && <Fact className="max-sm:hidden">{info.data.Driver}</Fact>}
            </>
          }
        />

        {/* Before a list, a failing socket is answered by a read, and a read
            that fails too is said in the list's place. */}
        {loaded && socketError && <ErrorState error={new Error(socketError)} />}

        {/* No frame and no title: the page is the list, and the identity line
            above names it. The toolbar and the rows are one block, so they sit
            closer than the page's sections do. */}
        <section ref={inventoryRef} aria-label="Every container" className="min-w-0 space-y-4">
          <ContainerToolbar
            sort={
              !wide && (
                <InventorySort
                  order={sort}
                  labels={{ name: "Container", state: "State", cpu: "CPU", memory: "Memory" }}
                  onSort={chooseSort}
                />
              )
            }
            query={query}
            onQuery={setQuery}
            counts={counts}
            state={filter}
            onState={setFilter}
            owners={projects}
            owner={stackFilter}
            onOwner={chooseOwner}
            view={roomy ? view : undefined}
            onView={setView}
            connection={stream.state}
            stale={loaded && feed.dropped}
            shown={visible.length}
            total={containers.length}
            loaded={loaded}
            failed={failed}
            manyOwners={manyOwners}
            onClear={clearFilters}
          />
          {failed ? (
            <ErrorState error={listError} what="the containers" onRetry={readList} />
          ) : loaded && visible.length === 0 ? (
            <EmptyState
              icon={narrowed ? Warning : Box}
              title={narrowed ? "Nothing matches those filters" : "Nothing running yet"}
              description={
                narrowed
                  ? "Clear the filter, or look under a different state."
                  : "A container is one application, packaged with everything it needs. Everything here is deployed from the Deploy pages."
              }
              className="my-4"
              action={
                narrowed ? (
                  <Button size="sm" variant="outline" onClick={clearFilters}>
                    Clear filters
                  </Button>
                ) : (
                  can("service.control") && (
                    <Button size="sm" asChild>
                      <Link href="/deploy">Open Projects</Link>
                    </Button>
                  )
                )
              }
            />
          ) : (
            <ContainerList
              maxPorts={maxPorts}
              wide={wide}
              key={listKey}
              rows={visible}
              groups={groups}
              loading={!loaded}
              sort={sort}
              onSort={chooseSort}
              stats={stats}
              rates={rates}
              oomKilled={oomKilled}
              loops={loops}
              pending={pending}
              confirm={confirm}
              act={act}
              onOpen={open}
              live={feed.flowing}
              ownerOf={ownerFor}
              onOwner={toggleStack}
              chosen={choice.chosen}
              onChoose={choice.choose}
            />
          )}
        </section>

        {choice.bar}
        {dialog}
      </Page>
    </Workspace>
  )
}
