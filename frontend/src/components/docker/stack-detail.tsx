"use client"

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
import { get } from "@/lib/api"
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
import { RunConsole, useRunConsole } from "@/components/docker/run-console"
import {
  COMPOSE_ACTIONS,
  COMPOSE_PARTICIPLE as PARTICIPLE,
  type ComposeActionKey,
} from "@/components/docker/stack-state"
import { useComposeDraft } from "@/components/docker/stack-compose"
import { StackComposeTab, type ComposeView } from "@/components/docker/stack-compose-tab"
import { StackFilesTab } from "@/components/docker/stack-files"
import { StackLogsTab } from "@/components/docker/stack-logs"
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
import { Page, PageContext } from "@/components/page"
import { useDetailTab } from "@/components/detail-page"
import {
  ProductLogo,
  ProductLogos,
  containerProduct,
  imageProduct,
  imageProducts,
} from "@/components/product-logo"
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

/**
 * Every view a stack's page has, in the strip's order, then the addresses it
 * had before 0.9.22: Services is the Overview now, and Deploy preview and
 * History are views of Compose, so an old link lands on them there.
 */
const VIEWS = ["overview", "logs", "files", "compose", "services", "preview", "history"] as const
type View = (typeof VIEWS)[number]

/** The page's gutter, said once for the head, the strip and the reading view. */
const GUTTER = "px-(--page-inset) [--page-inset:1.25rem] md:[--page-inset:2rem]"

/**
 * A workbench view's box (Logs, Files, Compose): a surface to work in rather
 * than a page to read, so it runs to the sheet's edges with the window's
 * height under the strip's hairline, draws no frame of its own and owns its
 * scrolling (`recipes/workbench.md`).
 */
const WORKBENCH_PANE = "flex min-h-0 flex-1 flex-col bg-card"

/**
 * A stack, as the application it is rather than as five container rows.
 *
 * It was a sheet over the stack list until 2026-09-21, then a page with the
 * Stacks list beside it from `xl` as a rail and an Alt+↑/↓ walk. On 10 Dec
 * 2026 the operator asked for what the container page had been given two days
 * before: no rail, no illustrations, fewer words, Logs and Files as
 * workbenches, and the views that were three looks at one thing merged. The
 * page is the stack, its head and its views, the whole width of the sheet;
 * the list is one press back.
 *
 * The head is the way back, then the stack's line: its services' products,
 * its name, the verdict (which narrows the Overview's table to what is
 * failing), the facts that are not the expected answer, Deploy and `⋯`.
 * Under it the views, in the address as `?tab=`. The Overview is read in the
 * page's gutter; Logs, Files and Compose run to the sheet's edges, as Files
 * and a deployment's Logs do.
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
      <Page fill="workspace">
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
  const runner = useRunConsole()
  // The verb in flight, and the service it is for: that row says so while it runs.
  const [pending, setPending] = useState<{ service?: string; label: string }>()
  // Counts the compose commands that finished: Deploy preview and History
  // read the server again after each, since each moves what they report.
  const [epoch, setEpoch] = useState(0)
  const [draft, setDraft] = useComposeDraft(name)

  const { data, error, refresh } = usePoll<StackDetail>(
    (signal) => get<StackDetail>(`/docker/stacks/${encodeURIComponent(name)}`, undefined, signal),
    // Slower while a command is running: the poll would otherwise fight the
    // console for attention, and the interesting output is in the console.
    runner.running ? 0 : 10000,
    [name],
  )

  useStackNamedAsComposeNamesIt(data?.name, name)

  const reload = useCallback(() => {
    refresh()
  }, [refresh])

  /*
    The stack's containers from the socket the containers page reads, which
    reports a state change the moment Docker makes it and every container's
    frame every two seconds; the stack poll is ten seconds behind it. Network
    rates are measured frame against frame.
  */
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
      if (!byUs) setSocketDown(true)
    },
  })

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
    () => new Map((trends.data ?? []).map((line) => [line.name, line.cpu])),
    [trends.data],
  )

  // What Docker did to the stack's containers: polled, because the polled
  // copy is the one the server laid against the audit log, and followed.
  const feed = usePoll<DockerEventFeed>(
    (signal) => get<DockerEventFeed>("/docker/events", { stack: name, limit: 300 }, signal),
    15_000,
    [name],
  )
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
            containers: containers ?? [],
            stats,
            rates,
            trends: trendByName,
            events,
            now: readAt,
          })
        : [],
    [data, containers, stats, rates, trendByName, events, readAt],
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

  const run = async (
    action: ComposeActionKey,
    opts: { confirmPhrase?: string; service?: string; onOutput?: (line: string) => void } = {},
  ) => {
    setPending({ service: opts.service, label: PARTICIPLE[action] })
    const code = await runner
      .run(
        `/docker/stacks/${encodeURIComponent(name)}/run`,
        {
          action,
          service: opts.service,
          confirm: opts.confirmPhrase,
        },
        opts.onOutput,
      )
      .finally(() => {
        setPending(undefined)
        setEpoch((n) => n + 1)
      })
    // `down` removes the containers, and with them the stack this page is
    // about: compose only knows a stack that has some. Staying here would
    // report the disappearance as an error about something the reader just
    // asked for on purpose.
    if (action === "down" && code === 0) {
      router.replace("/docker/stacks")
      return
    }
    reload()
    feed.refresh()
    if (code !== 0)
      throw new Error(runner.failed() ?? `compose ${action} exited with status ${code}`)
  }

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
      action: (phrase, report) =>
        run(action, {
          confirmPhrase: phrase,
          onOutput: (line) => report({ detail: line.slice(-500) }),
        }),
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
  const busy = runner.running
  const verbs = useStackVerbs({ data, own, run, confirmRun, busy })
  // Deploy where the reader has just read what it will do: the preview, and
  // the editor that saved a file nothing runs yet.
  const deploy =
    control && can("service.control")
      ? () => void run("up").catch((err) => notify.error(`${COMPOSE_ACTIONS.up.label} failed`, err))
      : undefined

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

  const refreshTrends = trends.refresh
  const refreshFeed = feed.refresh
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
      },
    })
  })
  useEffect(() => onFailing(state === "failing"), [onFailing, state])

  // The table is the last block of the view now, so a press that narrows it
  // brings it to the reader rather than changing something off the screen.
  const services = useRef<HTMLDivElement>(null)
  const showServices = () =>
    requestAnimationFrame(() =>
      scrollIntoViewRespectingMotion(services.current, { block: "nearest" }),
    )

  return (
    <>
      <div className={cn("flex min-w-0 shrink-0 flex-col gap-4 pt-5 md:pt-6", GUTTER)}>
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
                  <Status tone={verdict.tone} label={verdict.label} />
                </VerdictButton>
              ) : (
                <Status
                  tone={verdict.tone}
                  live={verdict.tone === "running" && containers !== undefined}
                  label={verdict.label}
                />
              )
            }
          />
        ) : error ? null : (
          <StackIdentityWaiting />
        )}
        {data?.declaredError && (
          <Notice title="The compose file does not parse" icon={Warning} tone="danger">
            <span className="font-mono text-hint">{data.declaredError}</span>
          </Notice>
        )}
        <RunConsole
          lines={runner.lines}
          state={runner.state}
          exitCode={runner.exitCode}
          title={`compose · ${name}`}
          onDismiss={runner.reset}
        />
      </div>

      {error && !data && (
        <div className={cn("py-6", GUTTER)}>
          <ErrorState error={error} />
        </div>
      )}
      {!data && !error && (
        // The strip's own box and the Overview's padding, so neither moves
        // when the stack lands.
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-slot="stack-waiting">
          <div
            aria-hidden
            className={cn("mt-3 box-content h-10 shrink-0 border-b border-hairline", GUTTER)}
          />
          <div className={cn("flex flex-col gap-3 py-6 md:py-8", GUTTER)}>
            <LoadingRows rows={6} />
          </div>
        </div>
      )}

      {data && (
        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <ViewTabList
            label={`Views of ${name}`}
            views={views}
            value={tab}
            className={cn("mt-3", GUTTER)}
          />
          <TabsContent
            value="overview"
            className={cn("min-h-0 flex-1 overflow-y-auto", tab === "overview" && "animate-rise")}
          >
            <div
              ref={services}
              className={cn("mx-auto w-full max-w-[1440px] scroll-mt-4 py-6 md:py-8", GUTTER)}
            >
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
              />
            </div>
          </TabsContent>

          {/* The workbenches: the window's height, the sheet's edges. */}
          <TabsContent value="logs" className={WORKBENCH_PANE}>
            {tab === "logs" && (
              <StackLogsTab stack={data} readings={readings} productOf={productOf} view={logView} />
            )}
          </TabsContent>
          {files && (
            <TabsContent value="files" className={WORKBENCH_PANE}>
              {tab === "files" && (
                <StackFilesTab stack={data} onOpenCompose={() => setTab("compose")} />
              )}
            </TabsContent>
          )}
          <TabsContent value="compose" className={WORKBENCH_PANE}>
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
  // and the views' strip rose by that as the stack landed.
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
        className="inline-flex min-w-0 items-center gap-1.5 rounded-sm align-top focus-ring hover:text-foreground"
      >
        <ProductGlyph id="git" />
        <span className="truncate">{git.branch ?? "repository"}</span>
        {git.dirty && (
          <span className="numeric" style={{ color: "var(--git-modified)" }}>
            {git.changes} uncommitted
          </span>
        )}
        {git.behind > 0 && <span className="numeric">{git.behind} behind</span>}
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
      {dir && (
        <Fact key="dir" mono>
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
      {total > 0 && (
        <Fact key="running" className="numeric">
          {running.running < total
            ? `${running.running} of ${total} running`
            : plural(total, "service")}
        </Fact>
      )}
    </>
  )
}

function useStackVerbs({
  data,
  own,
  run,
  confirmRun,
  busy,
}: {
  data?: StackDetail
  /** The dashboard's own stack, which keeps only the way into its directory. */
  own: boolean
  run: (action: ComposeActionKey) => Promise<void>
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
  // A verb with no confirmation says its own failure: what failed, and why
  // under it in the error's words, as a confirmed one's dialog says it.
  const quiet = (title: string, fn: () => Promise<void>) => () => {
    fn().catch((err) => notify.error(`${title} failed`, err))
  }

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
    // Deploy is not destructive: it starts what is missing and replaces what
    // changed. It gets no confirmation for the same reason it is the command.
    verbs.push({
      key: "up",
      label: COMPOSE_ACTIONS.up.label,
      icon: Play,
      inline: true,
      disabled: busy,
      run: quiet(COMPOSE_ACTIONS.up.label, () => run("up")),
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
