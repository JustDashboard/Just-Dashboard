"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Box, Clipboard, Rocket, Sparkles } from "@/components/icons"
import { get } from "@/lib/api"
import { bytes, plural } from "@/lib/format"
import type {
  ComposeStack,
  Container,
  ContainerStats,
  DockerDiskUsage,
  DockerEvent,
  DockerEventFeed,
  DockerInfo,
} from "@/lib/types"
import { useSessionState, useViewState } from "@/lib/view-state"
import { silenceAfter, withGap } from "@/lib/feed-pace"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useHost, useMetricsValue } from "@/hooks/use-metrics"
import type { MetricsState } from "@/lib/metrics/store"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { useConfirm } from "@/components/confirm-dialog"
import { useNow } from "@/hooks/use-now"
import { ChoiceList, ChoiceListSkeleton } from "@/components/choice-row"
import { Fact } from "@/components/fact-line"
import { Page, PageContext } from "@/components/page"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Row, RowList } from "@/components/row-list"
import { Status } from "@/components/status-dot"
import { EmptyNote, ErrorState } from "@/components/state"
import { TextLink } from "@/components/inline-link"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Workspace } from "@/components/workspace/workspace"
import { CleanupPanel } from "@/components/docker/cleanup"
import { DiskSummary } from "@/components/docker/disk-panel"
import { DockerIdentity, VerdictButton } from "@/components/docker/docker-identity"
import { Definition } from "@/components/docker/explain"
import { ContainerActivity } from "@/components/docker/overview-activity"
import { ContainerCards } from "@/components/docker/overview-containers"
import { StackChoiceRow } from "@/components/docker/stack-row"
import { stackLines } from "@/components/docker/stack-readings"
import { containerBucket, oomKilledIds, recentEntries } from "@/components/docker/containers"
import {
  activityWindow,
  lastExits,
  mergeEvents,
  recentChanges,
  type ContainerChange,
} from "@/components/docker/overview"
import { Button } from "@/components/ui/button"

/** How many of the newest container events the page reads; the socket carries the rest. */
const EVENTS_READ = 200

/** What a sweep has to give back before the cleanup is offered. */
const GIGABYTE = 1024 * 1024 * 1024

const selectCores = (state: MetricsState) => state.snapshot?.cpu?.cores ?? 0
const selectMemory = (state: MetricsState) => state.snapshot?.memory?.total ?? 0

/**
 * Is Docker okay right now, and what is it made of?
 *
 * The daemon first, as the line every Docker page opens on
 * (`DockerIdentity`): Docker drawn as itself with its version, the verdict
 * beside its name, the host it runs on, the storage driver, how many
 * containers are running, how many compose projects are up and how many
 * images it holds.
 *
 * Then two lists side by side, and two more under them, so the page reads as
 * things you open on the left and what happened to them on the right:
 *
 * - the containers worth naming as cards (`ContainerCards`): what is failing
 *   first, then the running by the memory they hold, each with its state and
 *   what it uses, the head saying what they take together and leading to the
 *   table of every container;
 * - what happened to them lately (`ContainerActivity`), one row a container,
 *   live off the daemon's events;
 * - the compose projects as cards that open them, beside what Docker keeps on
 *   disk (or the cleanup, once there is a gigabyte worth reclaiming).
 *
 * The first two replaced a band of bars (processor, memory, recent) and the
 * engine drawn as a picture of projects, networks and volumes, which the
 * operator found too much for this page (30 Nov 2026). The networks and the
 * volumes are their own pages, a press away in the rail; a volume nothing
 * mounts is named on the disk's side for every reader (the cleanup's last
 * line, or a line under the disk's bar), since it may be the only copy of
 * something.
 *
 * The pairs stand side by side from `xl`: in the half of a narrower screen a
 * card kept a letter of its name beside its state and figures.
 *
 * The page has its shape before anything is read: the line and every list
 * are drawn waiting, each list as many rows as it drew last time, so nothing
 * moves when the answers land.
 */
export default function DockerOverviewPage() {
  const { can } = useAuth()
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  // The host's name and its size, and not the frame: the whole metrics state
  // drew the page again every two seconds for two numbers.
  const host = useHost()
  const hostCores = useMetricsValue(selectCores)
  const hostMemory = useMetricsValue(selectMemory)
  // One clock for Activity and the cards, so one exit reads one age in both.
  const now = useNow(15_000)
  // The Containers page's own state chip, so the verdict opens that table
  // already narrowed to what is failing.
  const [, setContainersState] = useSessionState<string>("docker.containers.state.075", "")

  // The list arrives once over REST, so the page draws without waiting for
  // the socket; the socket then carries every change and every reading.
  const list = usePoll<Container[]>(
    (signal) => get<Container[]>("/docker/containers/", undefined, signal),
    0,
  )
  const [streamed, setStreamed] = useState<Container[]>()
  const [stats, setStats] = useState<Record<string, ContainerStats>>({})
  const [socketError, setSocketError] = useState<string>()
  // Whether the figures are arriving: the dots breathe only once a frame has
  // come since the socket last closed, and once it has been down a moment
  // (its first attempt too) the head says they are not updating until a frame
  // comes again. A frame, not the open: an endpoint that accepts and closes
  // again opened on every retry, and the head flickered back to its figures,
  // and the dots breathed, each time. An open socket with nothing on it for
  // three of its own beats is a feed that stopped as well: a hung daemon.
  const figures = useDropped({ paced: true })
  const { alive: figuresArrived } = figures
  const onContainers = useCallback(
    (envelope: Envelope) => {
      if (envelope.type === "containers") {
        setStreamed(envelope.data as Container[])
        setSocketError(undefined)
        figuresArrived()
      } else if (envelope.type === "stats") {
        const rows = envelope.data as ContainerStats[]
        setStats(Object.fromEntries(rows.map((r) => [r.id, r])))
        figuresArrived()
      } else if (envelope.type === "error") {
        setSocketError(envelope.error)
      }
    },
    [figuresArrived],
  )
  useSocket("/docker/containers/stream", {
    onMessage: onContainers,
    onOpen: figures.opened,
    onClose: figures.closed,
  })

  const [live, setLive] = useState<DockerEvent[]>([])
  // The events socket the same way, cleared by a frame alone: the backend
  // opens every stream with its buffered past, `[]` on a quiet host, so an
  // open that is closed again before any frame is not the feed back.
  const changesFeed = useDropped()
  const { alive: changesArrived } = changesFeed
  const onEvents = useCallback(
    (envelope: Envelope) => {
      if (envelope.type !== "events") return
      setLive((previous) => mergeEvents(previous, envelope.data as DockerEvent[]))
      changesArrived()
    },
    [changesArrived],
  )
  const eventStream = useSocket("/docker/events/stream", {
    onMessage: onEvents,
    onClose: changesFeed.closed,
    query: { kinds: "container" },
  })
  const feed = usePoll<DockerEventFeed>(
    (signal) =>
      get<DockerEventFeed>("/docker/events", { kinds: "container", limit: EVENTS_READ }, signal),
    // Once: the socket carries everything after, and replays its buffer on
    // every reconnect.
    0,
  )

  const stacks = usePoll<ComposeStack[]>(
    (signal) => get<ComposeStack[]>("/docker/stacks/", undefined, signal),
    60_000,
  )
  const disk = usePoll<DockerDiskUsage>(
    (signal) => get<DockerDiskUsage>("/docker/disk-usage", undefined, signal),
    120_000,
  )
  const info = usePoll<DockerInfo>(
    (signal) => get<DockerInfo>("/docker/info", undefined, signal),
    300_000,
  )

  const read = streamed !== undefined || list.data !== undefined
  const containers = useMemo(() => streamed ?? list.data ?? [], [streamed, list.data])
  const detected = useMemo(() => stacks.data ?? [], [stacks.data])
  // The projects wait as many as they drew last time; none is the note, one card.
  const [projectsWaiting, rememberProjects] = useViewState("docker.overview.projects.rows", 3)
  const projectsLanded = Math.max(1, detected.length)
  useEffect(() => {
    if (stacks.data && projectsWaiting !== projectsLanded) rememberProjects(projectsLanded)
  }, [stacks.data, projectsWaiting, projectsLanded, rememberProjects])
  const lines = useMemo(
    () => stackLines(detected, containers, stats),
    [detected, containers, stats],
  )
  const events = useMemo(() => mergeEvents(feed.data?.events ?? [], live), [feed.data, live])
  const changes = useMemo(() => recentChanges(events, now), [events, now])
  const exits = useMemo(() => lastExits(events), [events])
  // Which containers are failing is the Containers page's reading, with its
  // event log and Docker's own verdict on the listing telling a kill for
  // memory from a stop: the verdict opens that page's table, and the two must
  // count the same containers.
  const oomKilled = useMemo(
    () => oomKilledIds(recentEntries(events), containers),
    [events, containers],
  )
  const buckets = useMemo(
    () => new Map(containers.map((c) => [c.id, containerBucket(c, oomKilled.has(c.id))])),
    [containers, oomKilled],
  )

  // A change names a container by the name a redeploy keeps; the id it had
  // may be gone, so the line opens whichever container has the name now, and
  // a container that has gone altogether is a line that opens nothing.
  const changeHref = useCallback(
    (change: ContainerChange) => {
      const current = containers.find((c) => c.name === change.name)
      return current ? `/docker/containers/${encodeURIComponent(current.id)}` : undefined
    },
    [containers],
  )
  const openFailing = useCallback(() => {
    setContainersState("failing")
    router.push("/docker/containers")
  }, [router, setContainersState])

  const header = <PageContext title="Docker" />

  // The containers could not be read at all, though Docker answered the
  // layout's check: the page still opens on what it is about, says so in a
  // sentence, and offers the read again.
  if (!read && list.error) {
    return (
      <Page>
        {header}
        <DockerIdentity
          version={info.data?.ServerVersion}
          host={{ hostname: host?.hostname || info.data?.Name, platform: host?.platform }}
          state={<Status tone="warning" label="Not read" />}
          facts={<span>The containers could not be read</span>}
        />
        <ErrorState error={list.error} onRetry={list.refresh} retryable />
      </Page>
    )
  }

  const failing = [...buckets.values()].filter((bucket) => bucket === "failing").length
  const starting = [...buckets.values()].filter((bucket) => bucket === "starting").length
  const running = containers.filter((c) => c.state === "running").length
  const active = detected.filter((s) => s.deployed)
  const reclaimable = disk.data
    ? disk.data.images.reclaimable + disk.data.buildCache.reclaimable
    : 0
  const eventsFailed = !feed.data && feed.error !== undefined && live.length === 0
  const unusedVolumes = disk.data
    ? Math.max(0, disk.data.volumes.total - disk.data.volumes.active)
    : 0
  const version = info.data?.ServerVersion
  const settled = (poll: { data?: unknown; error?: unknown }) =>
    poll.data !== undefined || poll.error !== undefined

  // A server with nothing on it is not an error state, and it is the one
  // moment where the page should be teaching rather than reporting.
  if (read && containers.length === 0 && detected.length === 0 && stacks.data) {
    return (
      <Page rise>
        {header}
        <FirstRun canDeploy={can("service.control")} />
        {dialog}
      </Page>
    )
  }

  return (
    <Workspace
      name="Docker"
      refresh={() => {
        list.refresh()
        stacks.refresh()
        disk.refresh()
        feed.refresh()
      }}
      commands={[
        {
          id: "failing",
          label: "Show failing containers",
          disabled: failing === 0,
          run: openFailing,
        },
      ]}
    >
      <Page>
        {header}

        <DockerIdentity
          version={version}
          host={{ hostname: host?.hostname || info.data?.Name, platform: host?.platform }}
          state={
            !read ? undefined : failing > 0 ? (
              <VerdictButton onPress={openFailing}>
                <Status tone="danger" label={`${plural(failing, "container")} failing`} />
              </VerdictButton>
            ) : starting > 0 ? (
              <Status tone="warning" label={`${plural(starting, "container")} starting`} />
            ) : (
              <Status tone="running" label="Nothing failing" />
            )
          }
          facts={
            !read ? (
              <TextShimmer>Reading the containers…</TextShimmer>
            ) : (
              <>
                {info.data?.Driver && (
                  <Fact className="max-sm:hidden">
                    {info.data.Driver}
                    {info.data.CgroupVersion && ` on cgroup v${info.data.CgroupVersion}`}
                  </Fact>
                )}
                <Fact className="numeric">
                  {running} of {plural(containers.length, "container")} running
                </Fact>
                {detected.length > 0 && (
                  <Fact className="numeric">
                    {active.length} of {plural(detected.length, "project")} up
                  </Fact>
                )}
                {info.data?.Images !== undefined && (
                  <Fact className="numeric max-sm:hidden">
                    {plural(info.data.Images, "image")}
                    {disk.data && ` · ${bytes(disk.data.layersSize)}`}
                  </Fact>
                )}
              </>
            )
          }
          // Its icon alone on a phone, as every identity line's command is.
          command={
            can("service.control") && (
              <Button size="sm" asChild>
                <Link href="/deploy">
                  <Rocket className="size-3.5" />
                  Open Deployments
                </Link>
              </Button>
            )
          }
        />

        {socketError && <ErrorState error={new Error(socketError)} />}

        <div className="grid min-w-0 items-start gap-x-10 gap-y-8 xl:grid-cols-2">
          <ContainerCards
            containers={containers}
            buckets={buckets}
            oomKilled={oomKilled}
            stats={stats}
            // With none to name, the note waits for the projects: a server
            // with neither is the first run, which is a page of its own.
            read={read && (containers.length > 0 || settled(stacks))}
            updating={figures.flowing}
            stale={read && figures.dropped}
            // The engine's own size first: where it is not the dashboard's
            // host (a remote engine, a VM behind it), "of N cores" read the
            // wrong machine.
            hostCores={info.data?.NCPU || hostCores || 0}
            hostMemory={info.data?.MemTotal || hostMemory || 0}
            exits={exits}
            now={now}
          />
          <ContainerActivity
            changes={changes}
            read={settled(feed) || live.length > 0}
            // A failed read is not a quiet day.
            failed={eventsFailed}
            onRetry={feed.refresh}
            listening={feed.data ? feed.data.listening : eventStream.state === "open"}
            // One warning for one outage: over the failed read's own note,
            // "Not updating" stood over a list that never was.
            stale={changesFeed.dropped && !eventsFailed}
            reach={activityWindow(feed.data, EVENTS_READ, now)}
            hrefOf={changeHref}
            now={now}
          />
        </div>

        <div className="grid min-w-0 items-start gap-x-10 gap-y-8 xl:grid-cols-2">
          <Panel plain>
            <PanelHeader
              title={
                <span className="inline-flex items-center gap-1.5">
                  Compose projects
                  <Definition name="compose" />
                </span>
              }
              count={
                stacks.data && detected.length > 0 && `${active.length} of ${detected.length} up`
              }
              link={{ href: "/docker/stacks", label: "Manage" }}
            />
            <PanelBody flush>
              {!stacks.data && stacks.error ? (
                <ErrorState error={stacks.error} onRetry={stacks.refresh} className="mt-3" />
              ) : !stacks.data ? (
                // The cards' own shape and as many as last time, so the list
                // lands where it waited.
                <ChoiceListSkeleton rows={projectsWaiting} lines={2} className="pt-3" />
              ) : detected.length === 0 ? (
                <div className="pt-3">
                  {/* One card's box, which is what it waits as next time. */}
                  <EmptyNote as="div" className="flex min-h-14.5 items-center justify-center py-0">
                    No compose projects on this server.
                  </EmptyNote>
                </div>
              ) : (
                <ChoiceList aria-label="Compose projects" className="animate-rise pt-3">
                  {lines.map((line) => (
                    <StackChoiceRow
                      key={line.stack.name}
                      line={line}
                      figures={false}
                      arrow={false}
                      oomKilled={oomKilled}
                    />
                  ))}
                </ChoiceList>
              )}
            </PanelBody>
          </Panel>

          {/*
            Cleanup appears only when there is something worth reclaiming. A
            panel offering to free 40 MB is a panel that trains people to
            ignore it.
          */}
          {can("destructive") && reclaimable > GIGABYTE ? (
            <CleanupPanel
              confirm={confirm}
              onDone={() => {
                disk.refresh()
                list.refresh()
              }}
            />
          ) : (
            disk.data && (
              // Plain, like everything around it: a bar and a legend are a reading.
              <Panel plain className="animate-rise">
                <PanelHeader title="Disk" link={{ href: "/docker/images", label: "Images" }} />
                <PanelBody className="space-y-3">
                  <DiskSummary usage={disk.data} />
                  <p className="text-hint text-muted-foreground">
                    {/* Images and build cache, which a sweep takes back: the
                        volumes are the line under it, and a sweep they make
                        worth it is not "not worth a sweep". */}
                    {reclaimable === 0
                      ? "Effectively all of it is in use by something running."
                      : reclaimable > GIGABYTE
                        ? `An administrator could reclaim ${bytes(reclaimable)} of that.`
                        : `Only ${bytes(reclaimable)} of images and build cache could be reclaimed${
                            disk.data.volumes.reclaimable > GIGABYTE
                              ? "."
                              : " — not worth a sweep yet."
                          }`}
                  </p>
                  {/* The cleanup's last line, for every reader: a volume
                      nothing mounts is often the only copy of something. */}
                  {unusedVolumes > 0 && (
                    <p className="text-hint text-muted-foreground" data-unused-volumes>
                      <TextLink href="/docker/volumes">{plural(unusedVolumes, "volume")}</TextLink>{" "}
                      {unusedVolumes === 1 ? "is" : "are"} attached to nothing
                      {disk.data.volumes.reclaimable > 0 &&
                        `, ${bytes(disk.data.volumes.reclaimable)}`}
                      .
                    </p>
                  )}
                </PanelBody>
              </Panel>
            )
          )}
        </div>

        {dialog}
      </Page>
    </Workspace>
  )
}

/**
 * Whether a socket's feed is arriving. `flowing` is whether a frame has come
 * since the feed last stopped, which is when a dot may breathe: an open alone
 * is not the feed. `dropped` is the feed declared stopped, once the socket has
 * been down for `grace` (a blip of a second does not flash *Not updating*).
 * `alive` is a frame, or wherever the caller knows the feed is back, `opened`
 * the socket's open and `closed` its close; all three keep their identity, so
 * they can sit in a socket's handlers.
 *
 * `paced` is for a feed that sends on a beat: no frame for three of its own
 * recent gaps (`silenceAfter`: never under six seconds nor over thirty) while
 * the socket is open is the feed stopped too, at once. A Docker daemon that
 * hangs blocks the listing behind the containers feed, the socket stays open
 * and its pings pass, and the dots breathed over figures from an hour before.
 */
function useDropped({ grace = 3_000, paced = false }: { grace?: number; paced?: boolean } = {}) {
  const [dropped, setDropped] = useState(false)
  const [flowing, setFlowing] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const quiet = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // The feed's own pace: when its last frame came, and the gaps between the
  // latest few. The pace is the host's and outlives a reconnect; only the
  // gap across a close is not one of its beats. Forgotten, it left a socket
  // that reconnected during a hang thirty seconds of breathing over the
  // pair the backend handed it.
  const lastFrame = useRef(0)
  const gaps = useRef<number[]>([])
  // The socket's own close at unmount arrives after this hook's cleanup, and
  // must not arm a timer for a page that has gone.
  const gone = useRef(false)
  const listen = useCallback(() => {
    clearTimeout(quiet.current)
    quiet.current = undefined
    if (!paced || gone.current) return
    quiet.current = setTimeout(() => {
      quiet.current = undefined
      setFlowing(false)
      setDropped(true)
    }, silenceAfter(gaps.current))
  }, [paced])
  const alive = useCallback(() => {
    const now = Date.now()
    if (lastFrame.current > 0) gaps.current = withGap(gaps.current, now - lastFrame.current)
    lastFrame.current = now
    clearTimeout(timer.current)
    timer.current = undefined
    setDropped(false)
    setFlowing(true)
    listen()
  }, [listen])
  const closed = useCallback(() => {
    clearTimeout(quiet.current)
    quiet.current = undefined
    lastFrame.current = 0
    setFlowing(false)
    if (timer.current || gone.current) return
    timer.current = setTimeout(() => {
      timer.current = undefined
      setDropped(true)
    }, grace)
  }, [grace])
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      clearTimeout(timer.current)
      clearTimeout(quiet.current)
      // A cleared timer's id left here would read as one still armed after a
      // remount (a fast refresh), and no close would arm the grace again.
      timer.current = undefined
      quiet.current = undefined
    }
  }, [])
  return { dropped, flowing, alive, opened: listen, closed }
}

/**
 * The first five minutes.
 *
 * A fresh server shows an empty table and an empty compose list, which is an
 * accurate and completely unhelpful description of a machine somebody has
 * just decided to put something on. The three routes are the same three the
 * create panel opens with, stated here because this is where the question is
 * actually asked.
 */
function FirstRun({ canDeploy }: { canDeploy: boolean }) {
  return (
    <Panel plain className="animate-rise">
      <PanelHeader
        title="Nothing is running on this server yet"
        actions={
          canDeploy && (
            <Button size="sm" asChild>
              <Link href="/deploy">Open Deployments</Link>
            </Button>
          )
        }
      />
      <PanelBody className="space-y-4">
        <p className="max-w-prose text-body leading-relaxed text-muted-foreground">
          A <b className="font-medium text-foreground">container</b> is one application packaged
          with everything it needs to run — a database, a web server, a photo library. It cannot
          disturb anything else on this machine, and removing it leaves nothing behind.
        </p>
        <RowList>
          <Route
            icon={Sparkles}
            title="Start from a template"
            detail="Postgres, Nginx, Uptime Kuma — filled in with the ports and storage each actually needs."
          />
          <Route
            icon={Clipboard}
            title="Paste a Docker command"
            detail="A docker run line from a README becomes a form you can read before anything runs."
          />
          <Route
            icon={Box}
            title="Start custom"
            detail="An empty form, with every field explained beside it."
          />
        </RowList>
      </PanelBody>
    </Panel>
  )
}

/** One way in. The glyph is wayfinding: it is the mark the Deploy page draws on the same route. */
function Route({
  icon: Icon,
  title,
  detail,
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  detail: string
}) {
  return (
    <Row
      leading={<Icon className="size-3.5 text-brand" />}
      title={title}
      subtitle={detail}
      className="py-2.5"
    />
  )
}
