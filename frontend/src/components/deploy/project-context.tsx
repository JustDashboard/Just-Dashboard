"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { ApiError, get } from "@/lib/api"
import { useSessionState } from "@/lib/view-state"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useUnloadGuard } from "@/hooks/use-route-guard"
import type {
  BlueprintDetail,
  DeploymentEngineRun,
  DeploymentEnvironment,
  DeploymentEnvironmentConfiguration,
  DeploymentGitWatch,
  DeploymentOperations,
  DeploymentRelease,
  DeploymentRuntimeServices,
  DeploymentSummary,
  DeployProject,
  DeploymentRunsPage,
} from "@/lib/types"
import { Page, PageContext } from "@/components/page"
import { ErrorState, Notice } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { IdentityHeader } from "@/components/identity-header"
import { usePageDrafts } from "@/components/proxy/page-editor"
import { useProjectStart } from "@/components/deploy/project-verbs"
import { matchingDeployment, rollbackDomains } from "@/components/deploy/rollback-domains"
import { useDeploymentReading } from "@/components/deploy/use-deployment-reading"
import { RUN_IN_FLIGHT_POLL_MS, isActiveRun, projectProduct } from "@/components/deploy/vocabulary"
import { useColumnWidth } from "@/hooks/use-column-width"
import {
  EnvironmentChoice,
  INLINE_ENVIRONMENT_WIDTH,
  StagingUnavailable,
} from "@/components/deploy/environment-choice"
import { OverviewSkeleton } from "@/components/deploy/overview-skeleton"
import { SettingsSkeleton } from "@/components/deploy/settings/settings-skeleton"

/** A read of something that is gone, which the server's own words say best. */
export function notFound(error: Error) {
  return error instanceof ApiError && error.status === 404
}

/**
 * One project, read once for every page under it.
 *
 * The project shell (its header and identity line) and each page used to poll
 * the same detail endpoint separately, and a tab that opened from a link had to
 * fetch the project before it could draw anything. The layout owns the reads
 * now — detail, runs, releases and the slower operational evidence — and the
 * pages take what they need from here.
 *
 * So do the reads more than one page drew from separately: the environment's
 * configuration (what the source, its identity and the build are), whether
 * the branch deploys itself — the shell and the Overview each polled that on
 * the same fifteen seconds — and the template a blueprint project came from.
 *
 * Starting a run is the projects grid's own `useProjectStart`, so the header's
 * command, its menu and a card on the grid enqueue a run and word a refusal
 * the same way.
 */

export type ProjectDetail = {
  project: DeployProject
  running: boolean
  deployment: DeploymentSummary
  runtime?: DeploymentRuntimeServices
}

export type ProjectOperation = "deploy" | "redeploy" | "restart" | "force_build" | "stop" | "start"

export type ProjectEnvironmentKind = "production" | "staging"

export type ProjectContextValue = {
  projectId: number
  /** The environment these pages read and act on: production's, or staging's when chosen. */
  environmentId: number
  environment: ProjectEnvironmentKind
  /** The deployment's production and staging environments, production first. */
  environments: DeploymentEnvironment[]
  production?: DeploymentEnvironment
  staging?: DeploymentEnvironment
  selectEnvironment: (kind: ProjectEnvironmentKind) => void
  refreshEnvironments: () => void
  /**
   * `{ environment: id }` while staging is chosen, for the project-level reads
   * that answer for one environment (operations, requests, lifecycle,
   * insights, the preview frame); undefined for production, which is their
   * default.
   */
  environmentQuery?: { environment: number }
  /**
   * A segment for the keys unsaved settings drafts are kept under, so a
   * draft typed in staging never turns up in production's form.
   */
  draftScope: string
  /** Hosted responses use the full project, environment and page path as their key. */
  responseDrafts: ReturnType<typeof usePageDrafts>
  detail: ProjectDetail
  /** Reads `detail` again, and names it for a question that is built from it (`useConfirm`). */
  refreshDetail: () => void
  /** `buildMethod !== "legacy_compose"`: the persistent engine rather than the compatibility pipeline. */
  normalized: boolean
  archived: boolean
  markArchived: () => void
  /** Undoes `markArchived` after a restore, and re-reads the project to confirm it. */
  markUnarchived: () => void
  runs: DeploymentEngineRun[]
  runsLoading: boolean
  /** Why the runs are not here, while none have ever been read: an empty list is not "none yet". */
  runsError?: Error
  /** The newest page did not reach the oldest run, so an older page can be asked for. */
  hasOlderRuns: boolean
  releases: DeploymentRelease[]
  /** The same for the releases. */
  releasesError?: Error
  operations?: DeploymentOperations
  operationsLoading: boolean
  /** Only the live release's confirmed routes, withdrawn during a refresh or after a failure. */
  rollbackDomains?: string[]
  /**
   * The environment's desired configuration — `source`, `identity`, `build`
   * and the rest. Read once, again by `refresh`, and again whenever the
   * summary's desired revision moves; a settings page that edits it keeps
   * its own copy (`useConfiguration`).
   */
  configuration?: DeploymentEnvironmentConfiguration
  /** Whether a Git project's branch deploys itself: the one fifteen-second poll. */
  gitWatch?: DeploymentGitWatch
  /** The template a blueprint project was made from: its name, and how its first sign-in works. */
  blueprint?: BlueprintDetail
  /**
   * What the project is, as a `product-logo` id — `projectProduct` read over
   * the summary, the configuration and the template together, so the header,
   * the preview and the dialogs draw one mark.
   */
  product?: string
  /**
   * The run that recorded the live release, for "deployed 3h ago by
   * operator" — by the run's release or the release's run, and only a run
   * that succeeded. Undefined when it is older than the runs read here.
   */
  liveRun?: DeploymentEngineRun
  liveRelease?: DeploymentRelease
  refresh: () => void
  refreshOperations: () => void
  /**
   * Enqueues a run and opens its page, asking "Ready to deploy?" first when
   * the check found what a build should not go past unasked. Resolves once
   * the request is answered or the question is on screen.
   */
  start: (operation: ProjectOperation) => Promise<void>
  /** The operation whose request is in flight, for a present-participle label. */
  starting?: ProjectOperation
}

const ProjectContext = createContext<ProjectContextValue | null>(null)

export function useProject() {
  const value = useContext(ProjectContext)
  if (!value) throw new Error("useProject must be used inside a ProjectProvider")
  return value
}

/** The chosen environment's draft key segment, or nothing outside a project. */
export function useDraftScope() {
  return useContext(ProjectContext)?.draftScope ?? ""
}

export function ProjectProvider({
  projectId,
  children,
}: {
  projectId: number
  children: React.ReactNode
}) {
  const valid = Number.isInteger(projectId) && projectId > 0
  const [archivedLocally, setArchivedLocally] = useState(false)
  // The loading shell unmounts Domains on every environment switch. Keep
  // its response buffers here, in memory for the life of this project.
  const responseDrafts = usePageDrafts()
  useUnloadGuard(responseDrafts.dirty)

  // The project layout stays mounted when a link or Back changes just the
  // query. An explicit target must win on that render, before scoped reads
  // and commands are prepared. Bare links inherit the tab's last choice.
  const asked = useSearchParams().get("env")
  const requested = asked === "production" || asked === "staging" ? asked : undefined
  const [remembered, remember] = useSessionState<ProjectEnvironmentKind>(
    `deploy.${projectId}.environment`,
    "production",
  )
  const environment = requested ?? remembered
  const onStaging = environment === "staging"
  useEffect(() => {
    if (requested) remember(requested)
  }, [requested, remember])
  // Changing the environment replaces every reading and command in the
  // shell. Return the keyboard to the switch only if it started there.
  const refocusSwitch = useRef(false)
  const selectEnvironment = useCallback(
    (kind: ProjectEnvironmentKind) => {
      refocusSwitch.current = Boolean(document.activeElement?.closest("#project-environment"))
      const url = new URL(window.location.href)
      if (url.searchParams.has("env")) {
        url.searchParams.set("env", kind)
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
      }
      remember(kind)
    },
    [remember],
  )
  // The layout can stay mounted while a link or the switch selects staging.
  // Ask again on that transition, even if a production page just read a list
  // without staging or with the id of a staging environment since removed.
  const environmentList = usePoll(
    (signal) =>
      get<DeploymentEnvironment[]>(`/deploy/${projectId}/environments`, undefined, signal),
    30000,
    [projectId, onStaging],
    { enabled: valid, remember: !onStaging },
  )
  const production = environmentList.data?.find((environment) => environment.kind === "production")
  const staging = environmentList.data?.find((environment) => environment.kind === "staging")
  // Undefined is production, every read's default; staging is asked for by id.
  const stagingId =
    onStaging &&
    staging &&
    Number.isSafeInteger(staging.id) &&
    staging.id > 0 &&
    staging.id !== production?.id
      ? staging.id
      : undefined
  const resolved =
    valid && (!onStaging || (!!stagingId && !environmentList.loading && !environmentList.error))
  const environmentQuery = useMemo(
    () => (stagingId ? { environment: stagingId } : undefined),
    [stagingId],
  )

  // A run in flight changes the project every second or two — its stage, its
  // release, its state — so the reads that show it follow at that pace while
  // one is running, and at their own once it ends.
  const [inFlight, setInFlight] = useState(false)
  const detail = useDeploymentReading<ProjectDetail>(
    `/deploy/${projectId}`,
    stagingId,
    inFlight ? RUN_IN_FLIGHT_POLL_MS : 5000,
    { enabled: resolved, remember: !onStaging, log: false },
  )
  const archived = archivedLocally || Boolean(detail.data?.project.archivedAt)
  const summary = detail.data?.deployment
  // A poll keeps its last answer on failure. Check the returned identity here
  // so a mismatch withdraws commands even after a matching answer.
  const wrongEnvironment =
    onStaging &&
    detail.data &&
    (!stagingId || !matchingDeployment(detail.data, projectId, stagingId, "staging"))
  const environmentId = resolved && !wrongEnvironment ? (summary?.environmentId ?? 0) : 0
  const runs = usePoll(
    (signal) =>
      get<DeploymentRunsPage>(
        `/deploy/${projectId}/runs`,
        // Production's pages read its runs and its previews'; staging's
        // own builds are asked for by naming it.
        stagingId
          ? { view: "engine", environment: stagingId }
          : { view: "engine", scope: "production" },
        signal,
      ),
    inFlight ? RUN_IN_FLIGHT_POLL_MS : 5000,
    [projectId, onStaging, stagingId],
    { enabled: resolved },
  )
  const running =
    Boolean(detail.data?.deployment.activeRun) ||
    (runs.data?.runs ?? []).some((run) => isActiveRun(run.state))
  if (running !== inFlight) setInFlight(running)
  const releases = usePoll(
    (signal) =>
      get<DeploymentRelease[]>(
        `/deploy/${projectId}/environments/${environmentId}/releases`,
        { limit: 30 },
        signal,
      ),
    10000,
    [projectId, environmentId],
    { enabled: valid && environmentId > 0 },
  )
  // Operations reads five feature owners. Start once the summary identifies
  // the release, then read on a slower cadence unless the live release changes.
  const operations = useDeploymentReading<DeploymentOperations>(
    `/deploy/${projectId}/operations`,
    stagingId,
    20000,
    {
      enabled: resolved && !wrongEnvironment && !!detail.data && !archived,
      remember: !onStaging,
      liveReleaseId: detail.data?.deployment.liveReleaseId,
    },
  )
  const configuration = usePoll(
    (signal) =>
      get<DeploymentEnvironmentConfiguration>(
        `/deploy/${projectId}/environments/${environmentId}/configuration`,
        undefined,
        signal,
      ),
    0,
    [projectId, environmentId],
    { enabled: valid && environmentId > 0 },
  )
  const gitWatch = usePoll(
    (signal) =>
      get<DeploymentGitWatch>(
        `/deploy/${projectId}/environments/${environmentId}/git-watch`,
        undefined,
        signal,
      ),
    15000,
    [projectId, environmentId],
    {
      enabled:
        valid &&
        detail.data?.deployment.buildMethod !== "legacy_compose" &&
        detail.data?.deployment.sourceKind === "git" &&
        environmentId > 0 &&
        !archived,
    },
  )
  // A template is named `id@version` — a blueprint source's reference, or the
  // multi-service template a Compose source was rendered from — and its
  // definition is read by id.
  const blueprintId = (
    detail.data?.deployment.sourceTemplate ??
    (detail.data?.deployment.sourceKind === "blueprint" ? detail.data.deployment.sourceRef : "") ??
    ""
  ).split("@")[0]
  const blueprint = usePoll(
    (signal) => get<BlueprintDetail>(`/deploy/blueprints/${blueprintId}`, undefined, signal),
    0,
    [blueprintId],
    { enabled: Boolean(blueprintId) },
  )
  // The poll objects are rebuilt every render; their refresh callbacks are the
  // stable part, so depending on those keeps the context value stable too.
  const refreshDetail = detail.refresh
  const refreshRuns = runs.refresh
  const refreshReleases = releases.refresh
  const refreshConfiguration = configuration.refresh
  const refreshEnvironments = environmentList.refresh
  const refresh = useCallback(() => {
    refreshDetail()
    refreshRuns()
    refreshReleases()
    refreshConfiguration()
    refreshEnvironments()
  }, [refreshDetail, refreshRuns, refreshReleases, refreshConfiguration, refreshEnvironments])
  // Every configuration write advances the environment's desired revision,
  // which the five-second summary carries: a save on any settings page — each
  // edits its own copy — is re-read here when it moves, so the rail's
  // per-page marks and the header's facts follow it. Not a dependency of the
  // read itself, which would clear its data and blank the facts meanwhile.
  const desiredRevision = detail.data?.deployment.desiredRevision
  const seenRevision = useRef(desiredRevision)
  useEffect(() => {
    if (desiredRevision === undefined || desiredRevision === seenRevision.current) return
    const first = seenRevision.current === undefined
    seenRevision.current = desiredRevision
    if (!first) refreshConfiguration()
  }, [desiredRevision, refreshConfiguration])

  const markUnarchived = useCallback(() => {
    setArchivedLocally(false)
    refreshDetail()
  }, [refreshDetail])

  const {} = useAuth()
  // The same request the projects grid's cards make, so a refused start is
  // worded once — and re-reads the detail, since a stop or start refused as
  // already done means this copy of `stopped` disagrees with the server.
  const { start, starting, gate } = useProjectStart(
    detail.data?.deployment ?? { id: projectId, environmentId },
    refreshDetail,
  )

  const value = useMemo<ProjectContextValue | null>(() => {
    if (!detail.data) return null
    const summary = detail.data.deployment
    const selected = environment === "staging" ? staging : production
    const confirmed = matchingDeployment(
      detail.confirmed,
      projectId,
      selected?.id ?? summary.environmentId,
      environment,
    )
    const runList = runs.data?.runs ?? []
    const liveRelease = releases.data?.find((release) => release.id === summary.liveReleaseId)
    const liveRun = summary.liveReleaseId
      ? runList.find(
          (run) =>
            run.state === "succeeded" &&
            (run.releaseId === summary.liveReleaseId || run.id === liveRelease?.runId),
        )
      : undefined
    return {
      projectId,
      environmentId: summary.environmentId,
      environment,
      environments: environmentList.data ?? [],
      production,
      staging,
      selectEnvironment,
      refreshEnvironments,
      environmentQuery,
      draftScope: `.${environment}.${summary.environmentId}`,
      responseDrafts,
      detail: detail.data,
      refreshDetail,
      normalized: summary.buildMethod !== "legacy_compose",
      archived,
      markArchived: () => setArchivedLocally(true),
      markUnarchived,
      runs: runList,
      runsLoading: runs.loading && !runs.data,
      runsError: runs.data ? undefined : runs.error,
      hasOlderRuns: runs.data?.nextBefore !== undefined,
      releases: releases.data ?? [],
      releasesError: releases.data ? undefined : releases.error,
      operations: operations.data,
      operationsLoading: operations.loading && !operations.data,
      rollbackDomains: rollbackDomains(confirmed?.liveReleaseId, operations.confirmed),
      configuration: configuration.data,
      gitWatch: gitWatch.data,
      blueprint: blueprint.data,
      product: projectProduct(
        summary,
        configuration.data,
        blueprint.data && { id: blueprint.data.id, image: blueprint.data.image.reference },
      ),
      liveRun,
      liveRelease,
      refresh,
      refreshOperations: operations.refresh,
      start,
      starting,
    }
  }, [
    detail.data,
    detail.confirmed,
    runs.data,
    runs.loading,
    runs.error,
    releases.data,
    releases.error,
    operations.data,
    operations.confirmed,
    operations.loading,
    operations.refresh,
    configuration.data,
    gitWatch.data,
    blueprint.data,
    projectId,
    responseDrafts,
    archived,
    markUnarchived,
    refresh,
    refreshDetail,
    start,
    starting,
    environment,
    environmentList.data,
    production,
    staging,
    selectEnvironment,
    refreshEnvironments,
    environmentQuery,
  ])

  const waiting = !resolved || !detail.data || (environmentList.loading && !environmentList.data)
  useLayoutEffect(() => {
    if (waiting || !refocusSwitch.current) return
    // On a wide page the switch moves into the command row once the shell
    // has measured its width. Focus the live control after that layout.
    const frame = requestAnimationFrame(() => {
      refocusSwitch.current = false
      if (document.activeElement === document.body) {
        document
          .querySelector<HTMLElement>('#project-environment [aria-checked="true"]')
          ?.focus({ preventScroll: true })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [waiting, environment])

  const lookupError = onStaging && environmentList.error
  const missingStaging = valid && onStaging && !environmentList.loading && !stagingId
  if (
    !valid ||
    lookupError ||
    missingStaging ||
    (resolved && (wrongEnvironment || (detail.error && !detail.data)))
  ) {
    return (
      <Page>
        <PageContext back={{ href: "/deploy", label: "Projects" }} title="Deployment unavailable" />
        {!valid && <Notice title="This address names no project" />}
        {lookupError ? (
          <ErrorState
            what="deployment environments"
            error={lookupError}
            onRetry={environmentList.refresh}
          />
        ) : missingStaging ? (
          <StagingUnavailable
            onProduction={production ? () => selectEnvironment("production") : undefined}
            onRefresh={environmentList.refresh}
          />
        ) : wrongEnvironment ? (
          <ErrorState
            what="staging"
            error={new Error("The project did not return the requested staging environment.")}
            onRetry={refresh}
          />
        ) : (
          // A project that is gone says so in its own words; any other failed
          // read is named, so it offers another try.
          detail.error && (
            <ErrorState
              what={notFound(detail.error) ? undefined : "this project"}
              error={detail.error}
              onRetry={detail.refresh}
            />
          )
        )}
      </Page>
    )
  }
  // Read the environment list alongside the project. A late staging switch
  // must not displace the project address or a command already in use.
  if (waiting)
    return <ShellSkeleton projectId={projectId} environment={staging ? environment : undefined} />
  return (
    <ProjectContext.Provider key={environmentId} value={value}>
      {children}
      {gate}
    </ProjectContext.Provider>
  )
}

/**
 * The project shell's silhouette while its first read is in flight: its one
 * header — the project's identity line in its loading form, bones in the
 * boxes the tile, the address, the state, the facts and the command will
 * take — then the page's own: the Overview's preview, wiring and readings on
 * the Overview, a plain block elsewhere. It was a page titled "Deployment"
 * over a framed table, and then a hand-drawn grey header a few pixels off the
 * real one, so every project opened on a header that moved when it landed.
 */
function ShellSkeleton({
  projectId,
  environment,
}: {
  projectId: number
  environment?: ProjectEnvironmentKind
}) {
  const [column, width] = useColumnWidth("rem")
  const path = usePathname()
  return (
    <Page ref={column} aria-busy="true">
      <h1 className="sr-only">Loading deployment</h1>
      <IdentityHeader
        loading
        slot="project-header"
        state
        command
        aside={
          environment &&
          width >= INLINE_ENVIRONMENT_WIDTH && <EnvironmentChoice value={environment} />
        }
      />
      {environment && width < INLINE_ENVIRONMENT_WIDTH && (
        <EnvironmentChoice value={environment} className="-mt-2" />
      )}
      {path === `/deploy/${projectId}` ? (
        <OverviewSkeleton />
      ) : path.startsWith(`/deploy/${projectId}/settings/`) ? (
        <SettingsSkeleton />
      ) : (
        <LoadingPanel plain />
      )}
    </Page>
  )
}

/**
 * The project page used to switch on `?tab=`; every tab is a route now. A
 * bookmark, a notification link or an older deep link still lands where it
 * meant to.
 */
const LEGACY_TABS: Record<string, string> = {
  overview: "",
  deployments: "/deployments",
  logs: "/logs",
  runtime: "/runtime",
  diagnostics: "/runtime",
  metrics: "/runtime",
  console: "/console",
  players: "/players",
  settings: "/game-settings",
  configuration: "/settings/build",
  "runtime-settings": "/settings/runtime",
  variables: "/settings/variables",
  network: "/settings/domains",
  storage: "/settings/storage",
  dependencies: "/settings/databases",
  automations: "/settings/automation",
  lifecycle: "/settings/danger",
}

export function useLegacyTabRedirect(projectId: number) {
  const search = useSearchParams()
  const router = useRouter()
  const tab = search.get("tab")
  useEffect(() => {
    if (!tab) return
    const target = LEGACY_TABS[tab]
    if (target === undefined) return
    const rest = new URLSearchParams(search)
    rest.delete("tab")
    const query = rest.toString()
    router.replace(
      `/deploy/${projectId}${target}${query ? `?${query}` : ""}${window.location.hash}`,
    )
  }, [tab, search, router, projectId])
  return Boolean(tab && LEGACY_TABS[tab] !== undefined)
}
