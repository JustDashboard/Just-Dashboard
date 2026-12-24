"use client"

import dynamic from "next/dynamic"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { Fact } from "@/components/fact-line"
import { ProductGlyph } from "@/components/product-logo"
import {
  ArrowCircleUp,
  Play,
  RotateClockwise,
  StopCircle,
  Terminal,
  Warning,
  Wrench,
} from "@/components/icons"
import { dedupeEvents } from "@/lib/docker-events"
import { notify } from "@/lib/toast"
import { ApiError, get } from "@/lib/api"
import { plural } from "@/lib/format"
import type {
  Container,
  ContainerSparkline,
  ContainerStats,
  DockerEvent,
  DockerEventFeed,
  StackDetail,
} from "@/lib/types"
import { cn } from "@/lib/utils"
import { useSessionState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { useNow } from "@/hooks/use-now"
import { useComposeJobs } from "@/components/docker/use-compose-jobs"
import {
  COMPOSE_ACTIONS,
  COMPOSE_PARTICIPLE as PARTICIPLE,
  type ComposeActionKey,
} from "@/components/docker/stack-state"
import { useComposeDraft } from "@/components/docker/stack-compose"
import type { ComposeView } from "@/components/docker/stack-compose-tab"
import { isDashboardStack, type ContainerOwner } from "@/components/docker/containers"
import { stackOwnerOf } from "@/components/docker/stack-readings"
import { useContainerOwners } from "@/components/docker/use-container-owners"
import { StackOverview } from "@/components/docker/stack-overview"
import { useServiceVerbs } from "@/components/docker/stack-service-verbs"
import {
  networkRates,
  readingOf,
  rowChanges,
  serviceChanges,
  serviceReadings,
  servicesRunning,
  stackVerdict,
  type NetRate,
  type ServiceChip,
  type ServiceReading,
} from "@/components/docker/stack-service-readings"
import { useConfirm } from "@/components/confirm-dialog"
import { LogoGlyph } from "@/components/logo"
import { ProjectMark } from "@/components/project-mark"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { VerdictButton } from "@/components/docker/docker-identity"
import { DETAIL_FRAME, DETAIL_HEAD, READING } from "@/components/detail-frame"
import { DOCKER_TOOL } from "./detail-views"
import { Page, PageContext } from "@/components/page"
import { PageViewsWaiting } from "@/components/page-views"
import { useDetailTab } from "@/components/detail-page"
import {
  ProductLogo,
  ProductLogos,
  containerProduct,
  imageProduct,
  imageProducts,
} from "@/components/product-logo"
import { Stale } from "@/components/stale"
import { ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { ViewTabList } from "@/components/tabs"
import type { Verb } from "@/components/verbs"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { decodeSegment } from "@/lib/route-params"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"

const loading = () => <LoadingRows rows={4} />
const StackComposeTab = dynamic(
  () => import("@/components/docker/stack-compose-tab").then((m) => m.StackComposeTab),
  { ssr: false, loading },
)
const StackFilesTab = dynamic(
  () => import("@/components/docker/stack-files").then((m) => m.StackFilesTab),
  { ssr: false, loading },
)
const StackLogsTab = dynamic(
  () => import("@/components/docker/stack-logs").then((m) => m.StackLogsTab),
  { ssr: false, loading },
)

/**
 * Every view a stack's page has, in navigation order, then the addresses it
 * had before 0.9.22: Services is the Overview now, and Deploy preview and
 * History are views of Compose, so an old link lands on them there.
 */
const VIEWS = ["overview", "logs", "files", "compose", "services", "preview", "history"] as const
type View = (typeof VIEWS)[number]

/**
 * A stack, as the application it is rather than as five container rows.
 *
 * It was a sheet over the stack list until 2026-09-21, then a page with the
 * Stacks list beside it from `xl` as a rail and an Alt+↑/↓ walk. On 10 Dec
 * 2026 the operator asked for what the container page had been given two days
 * before: no rail, no illustrations, fewer words, Logs and Files as
 * workbenches, and the views that were three looks at one thing merged. The
 * page is the stack, its head and its views and
 * the list is one press back.
 *
 * The head is the way back, then the stack's line: its services' products,
 * its name, the verdict (which narrows the Overview's table to what is
 * failing), the facts that are not the expected answer, Deploy and `⋯`.
 * The selected view lives in the address as `?tab=`. Logs, Files and
 * Compose own their scrolling.
 */
export function StackPage() {
  const { name } = useParams<{ name: string }>()
  const stack = decodeSegment(name)
  // Whether the Overview's table is narrowed to what is failing, which the
  // shortcut's label says.
  const [failing, setFailing] = useState(false)
  const controls = useRef<StackControls>(NO_CONTROLS)
  const onControls = useCallback((next: StackControls) => {
    controls.current = next
  }, [])

  return (
    <Workspace
      name="Stack"
      stateKey={`stack.${stack}`}
      refresh={() => controls.current.refresh()}
      search={false}
      rows={false}
      escape={() => controls.current.escape()}
      commands={[
        {
          id: "failing",
          label: failing ? "Show every service" : "Show failing services",
          run: () => controls.current.toggleFailing(),
        },
      ]}
    >
      <Page fill="workspace" className={DETAIL_FRAME}>
        <StackBody key={stack} name={stack} onFailing={setFailing} onControls={onControls} />
      </Page>
    </Workspace>
  )
}

/** What the page's keys do, which only the stack's own body knows how to. */
type StackControls = { refresh: () => void; escape: () => boolean; toggleFailing: () => void }

/** One empty list, so the owners' memo does not read a new one each frame before the socket. */
const NO_CONTAINERS: Container[] = []

const NO_CONTROLS: StackControls = {
  refresh: () => {},
  escape: () => false,
  toggleFailing: () => {},
}

/** Keep the last identities for ownership checks during a reconnect. The
 * service states come from the stack poll until the next inventory frame. */
function useStackContainers(name: string) {
  const [containers, setContainers] = useState<Container[]>()
  // The socket closed before its first frame: what waits for it stops
  // waiting, rather than holding for the fallback's seconds.
  const [socketDown, setSocketDown] = useState(false)
  const [stats, setStats] = useState<Record<string, ContainerStats>>({})
  const [rates, setRates] = useState<Record<string, NetRate>>({})
  const lastFrame = useRef<Record<string, ContainerStats>>({})
  const onContainers = useCallback(
    (envelope: Envelope) => {
      if (envelope.type === "containers") {
        setSocketDown(false)
        setContainers((envelope.data as Container[]).filter((c) => c.composeStack === name))
      } else if (envelope.type === "stats") {
        const frame = envelope.data as ContainerStats[]
        setRates(networkRates(lastFrame.current, frame))
        lastFrame.current = Object.fromEntries(frame.map((s) => [s.id, s]))
        setStats(lastFrame.current)
      }
    },
    [name],
  )
  useSocket("/docker/containers/stream", {
    onMessage: onContainers,
    onClose: ({ byUs }) => {
      if (byUs) return
      // Fall back to the stack poll. A disconnected socket's last container
      // state would otherwise override newer answers and still look live.
      setSocketDown(true)
      setStats({})
      setRates({})
      lastFrame.current = {}
    },
  })

  return { containers, socketDown, stats, rates }
}

function StackBody({
  name,
  onFailing,
  onControls,
}: {
  name: string
  /** Says whether the Overview's table is narrowed to what is failing. */
  onFailing: (failing: boolean) => void
  /** Hands the page what its keys run. */
  onControls: (controls: StackControls) => void
}) {
  const { can } = useAuth()
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  // Which view a stack opens on: the one asked for by the address, else the
  // one last left.
  const [asked, setAsked] = useDetailTab(VIEWS, { remember: "docker.stack.tab" })
  // The Overview's Recent asks Logs for its Events, handed to the pane once.
  const [logView, setLogView] = useState<string>()
  const setTab = useCallback(
    (next: string, view?: string) => {
      setLogView(view)
      setAsked(next)
    },
    [setAsked],
  )
  const [state, setState] = useSessionState<ServiceChip | "">(`docker.stack.${name}.state`, "")
  // Counts the compose commands that finished: Deploy preview and History
  // read the server again after each, since each moves what they report.
  const [epoch, setEpoch] = useState(0)
  const [draft, setDraft] = useComposeDraft(name)

  // The Compose editor unmounts on a visit to Logs or Files. The in-memory
  // draft still needs protection from a reload in any view of the stack.
  const unsaved = draft !== null
  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [unsaved])

  const runner = useComposeJobs(name, can("system.admin"), (job) => {
    if (job.kind.endsWith(".down") && job.status === "succeeded") {
      router.replace("/docker/stacks")
      return
    }
    setEpoch((n) => n + 1)
  })
  const { run, pending, busy } = runner

  const { data, error, refresh } = usePoll<StackDetail>(
    (signal) => get<StackDetail>(`/docker/stacks/${encodeURIComponent(name)}`, undefined, signal),
    // Slower while a command is running: the poll would otherwise fight the
    // console for attention, and the interesting output is in the console.
    busy ? 0 : 10000,
    [name],
  )

  useStackNamedAsComposeNamesIt(data?.name, name)

  const reload = useCallback(() => {
    refresh()
  }, [refresh])

  const { containers, socketDown, stats, rates } = useStackContainers(name)

  // An hour of shape per container, in one request: this second's reading
  // says nothing about the ten minutes a service spent pinned before it.
  const trends = usePoll<ContainerSparkline[]>(
    (signal) =>
      get<ContainerSparkline[]>(
        "/docker/containers/stats/history",
        { range: "1h", points: 40 },
        signal,
      ),
    120_000,
    [],
  )
  const trendByName = useMemo(
    () => new Map((trends.data ?? []).map((line) => [line.name, line])),
    [trends.data],
  )

  // What Docker did to the stack's containers: polled, because the polled
  // copy is the one the server laid against the audit log, and followed.
  const feed = usePoll<DockerEventFeed>(
    (signal) => get<DockerEventFeed>("/docker/events", { stack: name, limit: 300 }, signal),
    15_000,
    [name],
  )
  const refreshFeed = feed.refresh
  useEffect(() => {
    if (epoch === 0) return
    refresh()
    refreshFeed()
  }, [epoch, refresh, refreshFeed])
  const [liveEvents, setLiveEvents] = useState<DockerEvent[]>([])
  const onEvents = useCallback((envelope: Envelope) => {
    if (envelope.type !== "events") return
    setLiveEvents((prev) => [...(envelope.data as DockerEvent[])].concat(prev).slice(0, 300))
  }, [])
  useSocket("/docker/events/stream", { query: { stack: name }, onMessage: onEvents })
  const events = useMemo(
    () => dedupeEvents([...(feed.data?.events ?? []), ...liveEvents]),
    [feed.data?.events, liveEvents],
  )

  // Whether a restart loop is still the service's state is read against the clock.
  const readAt = useNow(30_000)

  const readings = useMemo(
    () =>
      data
        ? serviceReadings({
            services: data.services,
            orphans: data.orphans,
            containers: socketDown ? [] : (containers ?? []),
            stats,
            rates,
            trends: trendByName,
            events,
            now: readAt,
          })
        : [],
    [data, containers, socketDown, stats, rates, trendByName, events, readAt],
  )
  // Named by the row each happened to, so a replica's crash opens that replica.
  const changes = useMemo(() => rowChanges(serviceChanges(events), readings), [events, readings])
  const running = useMemo(() => servicesRunning(readings), [readings])
  const verdict = stackVerdict(readings, data?.deployed ?? false)

  // A service's name finds its own row, or its first replica's where a
  // scaled service has no row of that name ("web #2" and "web #3").
  const productOf = useCallback(
    (service: string) => {
      const reading = readingOf(readings, service)
      if (reading?.container) return containerProduct(reading.container)
      return reading?.service.image ? imageProduct(reading.service.image) : undefined
    },
    [readings],
  )
  const openService = useCallback(
    (service: string | ServiceReading) => {
      const reading = typeof service === "string" ? readingOf(readings, service) : service
      if (!reading?.containerId) return
      router.push(`/docker/containers/${encodeURIComponent(reading.containerId)}`)
    },
    [readings, router],
  )

  /**
   * The destructive actions all pause for a confirmation, and `down` is the one
   * that asks for the stack's name to be typed — it is the only one that
   * removes the containers. Update and restart are the ordinary redeploy cycle,
   * run several times in an afternoon, and the server narrows the phrase the
   * same way so the two cannot disagree.
   */
  const confirmRun = (action: ComposeActionKey, title: string, description: React.ReactNode) =>
    confirm({
      title,
      phrase: action === "down" ? name : undefined,
      confirmLabel: title.split(" ")[0],
      description,
      workingLabel: `${PARTICIPLE[action]} ${name}…`,
      action: async (phrase) => {
        await run(action, { confirmPhrase: phrase })
        return "reported"
      },
    })

  // The dashboard's own stack is watched here, never run, as the Stacks list
  // holds it: stopped from here it could not be started again from here, and
  // the dashboard's updater moves it, not a deploy. Its services' images say
  // so from the first read, before the socket's labels do, and the server's
  // word, which refuses the verbs, where it knows it by its data directory.
  const own = useMemo(
    () =>
      Boolean(data?.own) ||
      (Boolean(data) &&
        isDashboardStack(name, [
          ...(containers ?? []),
          ...(data?.services ?? []).map((s) => ({
            name: s.container,
            image: s.image,
            labels: {},
            composeStack: name,
            composeService: s.name,
          })),
        ])),
    [name, data, containers],
  )
  // Who runs it, as the Stacks list names it: a deployment's stack is the
  // deployment, by its project's name and mark, not the `jd-e111` it runs as.
  const owners = useContainerOwners(containers ?? NO_CONTAINERS)
  const owner = useMemo(
    () =>
      data && containers ? stackOwnerOf(data, containers, owners.ownerFor, owners.own) : undefined,
    [data, containers, owners.ownerFor, owners.own],
  )
  const deployment = owner?.kind === "deployment" && owner.project ? owner : undefined
  const shown = deployment?.name ?? name
  const control = Boolean(data?.managed) && can("system.admin") && !own
  // Why the stack takes no command here, said on the line rather than as a
  // paragraph over the page: the dashboard's own stack, a stack compose
  // cannot be pointed at, or a reader below administrator.
  const readOnly = !data
    ? undefined
    : own
      ? "The dashboard's own stack: its updater moves it, and stopped from here it could not be started again from here."
      : !data.managed
        ? "No compose file for this stack is reachable from the dashboard: it was started elsewhere, or its directory has moved. It can be watched but not acted on."
        : !can("system.admin")
          ? "Only an administrator can edit or run a compose stack."
          : undefined
  const deploySaved = () => {
    if (unsaved) {
      confirmRun(
        "up",
        "Deploy saved file",
        <>
          <p>
            Deploy <b>{name}</b> from disk? Your unsaved Compose changes stay in the editor.
          </p>
          <p className="font-mono text-hint text-muted-foreground">{COMPOSE_ACTIONS.up.command}</p>
        </>,
      )
      return
    }
    void run("up").catch((err) => notify.error("Deploy failed", err))
  }
  const verbs = useStackVerbs({ data, own, deploySaved, confirmRun, busy })
  // Deploy where the reader has just read what it will do: the preview, and
  // the editor that saved a file nothing runs yet.
  const deploy = control && !busy && can("service.control") ? deploySaved : undefined

  // The Overview's per-service verbs (stack-service-verbs.tsx).
  const service = useServiceVerbs({
    control,
    busy,
    run,
    confirm,
    productOf,
    open: (reading, view) => {
      if (!reading.containerId) return
      router.push(`/docker/containers/${encodeURIComponent(reading.containerId)}?tab=${view}`)
    },
  })

  // Where Compose opens: an old address to Deploy preview or History lands on
  // that view of it.
  const composeView: ComposeView =
    asked === "preview" ? "preview" : asked === "history" ? "history" : "file"
  const files = Boolean(data?.workingDir)
  const tab: View =
    asked === "services"
      ? "overview"
      : asked === "preview" || asked === "history"
        ? "compose"
        : asked === "files" && data && !files
          ? "overview"
          : asked
  const views = [
    { key: "overview", label: "Overview" },
    { key: "logs", label: "Logs" },
    // The stack's own directory, held where the stack is: the compose file's
    // neighbours (an `.env`, a mounted config, the data a bind mount writes)
    // are what a stack is opened to check.
    ...(files ? [{ key: "files", label: "Files" }] : []),
    {
      key: "compose",
      label: "Compose",
      dot: draft ? { tone: "warning" as const, label: "Unsaved" } : undefined,
    },
  ]

  // A verdict pressed from farther down the Overview brings Services back into view.
  const services = useRef<HTMLDivElement>(null)
  const showServices = () =>
    requestAnimationFrame(() =>
      scrollIntoViewRespectingMotion(services.current, { block: "start" }),
    )

  const refreshTrends = trends.refresh
  useEffect(() => {
    onControls({
      refresh: () => {
        reload()
        refreshFeed()
        refreshTrends()
      },
      escape: () => {
        if (!state) return false
        setState("")
        return true
      },
      toggleFailing: () => {
        setTab("overview")
        setState(state === "failing" ? "" : "failing")
        showServices()
      },
    })
  })
  useEffect(() => onFailing(state === "failing"), [onFailing, state])

  return (
    <>
      <div className={DETAIL_HEAD}>
        {/* The way back and the shortcuts' `?`, as every detail page opens. */}
        <PageContext
          back={{ href: "/docker/stacks", label: "Stacks" }}
          title={shown}
          actions={
            <span className="flex items-center max-sm:hidden">
              <WorkspaceHelp />
            </span>
          }
        />
        {data ? (
          <IdentityHeader
            className="animate-rise border-b-0 pb-0"
            label={`About ${shown}`}
            oneLine
            logo={
              <StackMark stack={data} containers={containers} own={own} deployment={deployment} />
            }
            title={shown}
            facts={stackFacts({ data, running, readOnly, deployment })}
            {...IdentityVerbs({ verbs, name: shown })}
            state={
              pending ? (
                <Status tone="notice" label={<TextShimmer>{`${pending.label}…`}</TextShimmer>} />
              ) : verdict.bucket && verdict.tone !== "running" ? (
                <VerdictButton
                  pressed={state === verdict.bucket}
                  onPress={() => {
                    setTab("overview")
                    setState(state === verdict.bucket ? "" : (verdict.bucket ?? ""))
                    showServices()
                  }}
                >
                  <Status className="hit-area" tone={verdict.tone} label={verdict.label} />
                </VerdictButton>
              ) : (
                <Status
                  tone={verdict.tone}
                  live={verdict.tone === "running" && containers !== undefined && !socketDown}
                  label={verdict.label}
                />
              )
            }
          />
        ) : error ? null : (
          <StackIdentityWaiting />
        )}
        {data && <Stale form="strip" subject="stack details" error={error} onRetry={refresh} />}
        {data?.declaredError && (
          <Notice title="The compose file does not parse" icon={Warning} tone="danger">
            <span className="block max-h-20 overflow-y-auto font-mono text-hint wrap-anywhere">
              {data.declaredError}
            </span>
          </Notice>
        )}
        {runner.console}
      </div>

      {error && !data && (
        <div className="min-h-0 overflow-y-auto">
          <ErrorState
            error={error}
            retryable={!(error instanceof ApiError && error.status === 404)}
            onRetry={refresh}
          />
        </div>
      )}
      {!data && !error && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-slot="stack-waiting">
          <PageViewsWaiting className="min-h-0 flex-1">
            <div className="flex flex-col gap-3">
              <LoadingRows rows={6} />
            </div>
          </PageViewsWaiting>
        </div>
      )}

      {data && (
        <Tabs
          pageViews="focus"
          value={tab}
          onValueChange={(next) => setTab(next)}
          className="min-h-0 flex-1"
        >
          <ViewTabList label={`Views of ${name}`} views={views} value={tab} />
          <TabsContent
            value="overview"
            className={cn(
              // The scroller owns the panels' phone gutter and reading lines' hover bleed.
              "-mx-(--bleed) min-h-0 flex-1 overflow-y-auto px-(--bleed) [--bleed:1.25rem] in-data-[focused=true]:[--bleed:0px] sm:[--bleed:0.5rem]",
              tab === "overview" && "animate-rise",
            )}
          >
            <div ref={services} className={cn(READING, "scroll-mt-4")}>
              <StackOverview
                stack={data}
                readings={readings}
                changes={changes}
                productOf={productOf}
                onOpen={openService}
                verbsFor={service.verbsFor}
                onCreate={service.onCreate}
                pending={pending}
                busy={busy}
                state={state}
                setState={setState}
                onDeploy={deploy}
                onCompose={() => setTab("compose")}
                onEvents={() => setTab("logs", "events")}
                live={containers !== undefined || socketDown}
                disconnected={socketDown}
                feed={feed}
              />
            </div>
          </TabsContent>

          <TabsContent value="logs" className={DOCKER_TOOL}>
            {tab === "logs" && (
              <StackLogsTab stack={data} readings={readings} productOf={productOf} view={logView} />
            )}
          </TabsContent>
          {files && (
            <TabsContent value="files" className={DOCKER_TOOL}>
              {tab === "files" && (
                <StackFilesTab stack={data} onOpenCompose={() => setTab("compose")} />
              )}
            </TabsContent>
          )}
          <TabsContent value="compose" className={DOCKER_TOOL}>
            {tab === "compose" && (
              <StackComposeTab
                stack={data}
                readings={readings}
                productOf={productOf}
                epoch={epoch}
                busy={busy}
                onDeploy={deploy}
                onSaved={reload}
                // The dashboard's own file is read here, never saved or
                // restored: the updater writes it, as it moves the stack.
                canWrite={can("system.admin") && can("file.write") && !own}
                canValidate={can("system.admin")}
                initialView={composeView}
                onViewChange={(view) => setTab(view === "file" ? "compose" : view)}
                draft={draft}
                setDraft={setDraft}
              />
            )}
          </TabsContent>
        </Tabs>
      )}
      {dialog}
    </>
  )
}

/**
 * An address kept from before a folder found on disk was named as compose
 * names its project (My.Blog, now myblog) reaches the stack by its folder
 * (the detail alone answers so); the page moves to the name every other
 * request asks by.
 */
function useStackNamedAsComposeNamesIt(named: string | undefined, asked: string) {
  const router = useRouter()
  useEffect(() => {
    if (named && named !== asked) {
      router.replace(`/docker/stacks/${encodeURIComponent(named)}${window.location.search}`)
    }
  }, [named, asked, router])
}

/** The head's shape while the stack is read, so the line lands where it stands. */
function StackIdentityWaiting() {
  return (
    <IdentityHeader
      className="border-b-0 pb-0"
      loading
      state
      command
      logo={<Skeleton className="size-12 shrink-0 rounded-xl" />}
    />
  )
}

/**
 * The stack as what it is made of: its services' products overlapping, the
 * tile's size the identity line's, or Compose's own mark when none has one.
 * The dashboard's own stack is the dashboard, so it takes the dashboard's
 * mark, from the first read where its images say so; a deployment's is the
 * deployment's, as the Stacks list draws it.
 */
function StackMark({
  stack,
  containers,
  own,
  deployment,
}: {
  stack: StackDetail
  containers?: Container[]
  own: boolean
  deployment?: ContainerOwner
}) {
  if (deployment?.project) return <ProjectMark deployment={deployment.project} size="lg" />
  if (own) {
    return (
      <span
        aria-hidden
        className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-hairline bg-background"
      >
        <LogoGlyph className="h-6 w-auto text-brand" />
      </span>
    )
  }
  const ids =
    containers && containers.length > 0
      ? containers.map(containerProduct)
      : imageProducts(stack.services.map((s) => s.image).filter(Boolean))
  const products = [...new Set(ids)].filter((id) => id !== "docker")
  // In the 48px box the waiting line's tile holds, so the line is as tall
  // with several products' smaller tiles as with one: it was 6px shorter,
  // and the local navigation rose by that as the stack landed.
  if (products.length > 1)
    return (
      <span className="flex h-12 shrink-0 items-center">
        <ProductLogos ids={products} size="md" />
      </span>
    )
  return (
    <ProductLogo
      id={products[0] ?? "docker-compose"}
      className="size-12 rounded-xl [&_img]:size-7"
    />
  )
}

/** The names compose finds on its own, which say nothing on the line. */
const COMPOSE_NAMES = new Set([
  "compose.yaml",
  "compose.yml",
  "docker-compose.yaml",
  "docker-compose.yml",
])

/**
 * What the stack is, as facts: why it takes no command here when it does
 * not, the checkout it is (uncommitted changes mean compose will deploy
 * something that is in no commit, and "behind" means a pull would change
 * what deploying does), the directory, and how much of it runs.
 *
 * Only what is not the expected answer: the compose file is named when it is
 * not one compose finds by itself, the name the folder's file gives the
 * project when it runs under another (`-p`), and the services are counted
 * against what runs only while something does not. The ports are the Overview's table.
 * A checkout that is dirty or behind leads, so a phone's one line of facts
 * never clips it. The facts are built by a plain function, not drawn as a
 * component, so the identity line receives the `Fact`s themselves and puts
 * its dots only between them.
 */
function stackFacts({
  data,
  running,
  readOnly,
  deployment,
}: {
  data: StackDetail
  /** How many of its services run, of how many (`servicesRunning`). */
  running: { running: number; total: number }
  /** Why nothing here acts on the stack, when nothing does. */
  readOnly?: string
  /** The deployment it is, when it is one: named first, its compose name after. */
  deployment?: ContainerOwner
}) {
  const dir = data.workingDir.replace(/\/+$/, "")
  const config = data.configPath
  const file = config?.split("/").pop()
  const odd = Boolean(config && (!config.startsWith(`${dir}/`) || !COMPOSE_NAMES.has(file ?? "")))
  const git = data.git
  const gitFact = git && (
    <Fact key="git">
      <Link
        href={`/git?repo=${encodeURIComponent(git.path)}`}
        title={git.subject}
        className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-sm align-top focus-ring hover:text-foreground"
      >
        <ProductGlyph id="git" />
        {git.dirty && (
          <span className="numeric shrink-0" style={{ color: "var(--git-modified)" }}>
            {git.changes} uncommitted
          </span>
        )}
        {git.behind > 0 && <span className="numeric shrink-0">{git.behind} behind</span>}
        <span className="truncate font-mono">{git.branch ?? "repository"}</span>
      </Link>
    </Fact>
  )
  const leads = Boolean(git && (git.dirty || git.behind > 0))
  // The services, counted as the running figure is: with no compose file to
  // read, the server's total counts containers, and a service scaled to
  // three read "1 of 3 running" with all three up.
  const total = running.total || data.total
  return (
    <>
      {deployment?.project && (
        <Fact key="deployment">
          <Link
            href={`/deploy/${deployment.project.id}`}
            className="rounded-sm text-foreground focus-ring hover:underline"
          >
            {deployment.preview ? "Preview" : "Deployment"}
          </Link>
        </Fact>
      )}
      {deployment?.project && (
        <Fact key="project" mono title={`The compose project ${data.name}`}>
          {data.name}
        </Fact>
      )}
      {readOnly && (
        <Fact key="read-only" title={readOnly}>
          Read-only
        </Fact>
      )}
      {leads && gitFact}
      {total > 0 && running.running < total && (
        <Fact key="running" className="numeric">
          {running.running} of {total} running
        </Fact>
      )}
      {dir && (
        <Fact key="dir" mono title={dir} className="truncate">
          {dir}
        </Fact>
      )}
      {config && odd && (
        <Fact key="file" product="docker-compose" mono title={config}>
          {config.startsWith(`${dir}/`) ? config.slice(dir.length + 1) : config}
        </Fact>
      )}
      {data.namedInFile && (
        <Fact
          key="named"
          title={`The folder's compose file names this project ${data.namedInFile}, and it runs as ${data.name}: docker compose up there without -p ${data.name} starts a second copy.`}
        >
          named {data.namedInFile} in its file
        </Fact>
      )}
      {!leads && gitFact}
      {total > 0 && running.running === total && (
        <Fact key="services" className="numeric">
          {plural(total, "service")}
        </Fact>
      )}
    </>
  )
}

function useStackVerbs({
  data,
  own,
  deploySaved,
  confirmRun,
  busy,
}: {
  data?: StackDetail
  /** The dashboard's own stack, which keeps only the way into its directory. */
  own: boolean
  deploySaved: () => void
  confirmRun: (action: ComposeActionKey, title: string, description: React.ReactNode) => void
  busy: boolean
}): Verb[] {
  const { can } = useAuth()
  const router = useRouter()
  if (!data || !data.managed || !can("system.admin")) return []
  const shell: Verb | undefined =
    can("terminal") && data.workingDir
      ? {
          key: "shell",
          label: "Open a shell here",
          icon: Terminal,
          run: () => router.push(`/terminal?cwd=${encodeURIComponent(data.workingDir)}`),
        }
      : undefined
  if (own) return shell ? [shell] : []
  /**
   * Compose's verbs, named for what they do to the server.
   *
   * `Up` and `Down` are precise and mean nothing without the compose reference
   * — and `Down` is the worst of the two, because it sounds like the opposite
   * of `Up` and is not: it deletes the containers and the project network.
   * Deploy is the line's one command; the rest are behind ⋯, one word to a
   * line (PGH-02). Every confirmation still carries both the blast radius and
   * the exact command being run, so an operator who knows compose can check
   * the translation.
   */
  const act = (action: ComposeActionKey, extra?: React.ReactNode) => {
    const meta = COMPOSE_ACTIONS[action]
    confirmRun(
      action,
      meta.label,
      <>
        <p>
          <b>{data.name}</b> — {meta.blastRadius}
        </p>
        {extra}
        <p className="font-mono text-hint text-muted-foreground">{meta.command}</p>
      </>,
    )
  }

  const verbs: Verb[] = []
  if (can("service.control")) {
    verbs.push({
      key: "up",
      label: COMPOSE_ACTIONS.up.label,
      icon: Play,
      inline: true,
      disabled: busy,
      run: deploySaved,
    })
  }
  if (can("destructive")) {
    verbs.push({
      key: "restart",
      label: COMPOSE_ACTIONS.restart.label,
      icon: RotateClockwise,
      disabled: busy,
      run: () => act("restart"),
    })
    verbs.push({
      key: "update",
      label: COMPOSE_ACTIONS.update.label,
      icon: ArrowCircleUp,
      disabled: busy,
      run: () => act("update"),
    })
  }
  if (can("service.control")) {
    verbs.push({
      key: "build",
      label: COMPOSE_ACTIONS.build.label,
      icon: Wrench,
      disabled: busy,
      run: () => act("build"),
    })
  }
  if (shell) verbs.push(shell)
  if (can("destructive")) {
    verbs.push({
      key: "down",
      label: COMPOSE_ACTIONS.down.label,
      icon: StopCircle,
      danger: true,
      disabled: busy,
      run: () =>
        act(
          "down",
          <p>
            Deploying afterwards brings the stack back from the same compose file, and the volumes
            it left behind are still there for it.
          </p>,
        ),
    })
  }
  return verbs
}
