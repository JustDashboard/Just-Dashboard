"use client"

import Link from "next/link"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { Clock, GitHubMark } from "@/components/icons"
import { useConfirm } from "@/components/confirm-dialog"
import { useDetailTab } from "@/components/detail-page"
import { ForgeFace } from "@/components/git/marks"
import { CloneToServerDialog } from "@/components/github/clone-dialog"
import { RepoAccess } from "@/components/github/repo/access"
import { RepoActionsWorkbench } from "@/components/github/repo/actions"
import { RepoCommitsWorkbench } from "@/components/github/repo/commits"
import { RepoIdentity } from "@/components/github/repo/identity"
import { RepoIssuesWorkbench } from "@/components/github/repo/issues"
import {
  REPO_TAB_ADDRESSES,
  REPO_TAB_LABEL,
  REPO_TABS,
  REPO_WORKBENCH,
  repoFailure,
  repoTabOf,
  repoTabShown,
  type RepoTab,
} from "@/components/github/repo/model"
import { RepoOverview } from "@/components/github/repo/overview"
import { RepoPullsWorkbench } from "@/components/github/repo/pulls"
import { RepoSettings } from "@/components/github/repo/settings"
import {
  REPO_VIEW_PARAMS,
  RepoProvider,
  repoPathOf,
  useReadAgain,
} from "@/components/github/repo/shared"
import { IdentityHeader } from "@/components/identity-header"
import { LoadingRows } from "@/components/loading"
import { MissingThing } from "@/components/missing-thing"
import { useHubSession } from "@/components/network/hub-session"
import { Page, PageContext } from "@/components/page"
import { ErrorState } from "@/components/state"
import { ViewTabList, type TabView } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { clockMinute } from "@/lib/format"
import { githubRepoApi, githubRepoHref, localCheckoutsOf } from "@/lib/github"
import type {
  GitHubConnection,
  GitHubRepositoryDetail,
  GitHubRepositoryList,
} from "@/lib/github-types"
import { decodeSegment } from "@/lib/route-params"
import type { GitRepo } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useViewState } from "@/lib/view-state"

/** Where the view last shown is kept, which a bare address opens on when the reader arrives. */
const REMEMBERED_VIEW = "github.repo.tab"

/** The page's gutter, said once for the head, the strip and the reading views. */
const GUTTER = "px-(--page-inset) [--page-inset:1.25rem] md:[--page-inset:2rem]"

/** A reading view's column: the gutter, room above and below, and a width it stops at. */
const READING = cn("mx-auto w-full max-w-[1440px] py-6 md:py-8", GUTTER)

/**
 * A workbench view's box (Commits, Pull requests, Issues, Actions): a
 * surface to work in rather than a page to read, so it runs to the sheet's
 * edges with the window's height under the strip's hairline, draws no frame
 * of its own and owns its scrolling (`recipes/workbench.md`).
 */
const WORKBENCH_PANE = "flex min-h-0 flex-1 flex-col bg-card"

/**
 * One GitHub repository, as a place of its own (D9): the way back to the
 * GitHub page, the repository's line, and its views in the address.
 *
 * It had the GitHub page's repositories beside it from `xl` as a rail, with
 * Alt+↑/↓ walking them, and its Overview opened on a picture of the
 * repository wired to its checkouts on this server. The operator took both
 * away on 11 Dec 2026, as they had on a container's page (#696): the page is
 * the repository, its line and its views, the whole width of the sheet, and
 * the checkouts are said in words on the Overview. The list is one press
 * back.
 *
 * Overview, Access and Settings are read in the page's gutter; Commits,
 * Pull requests, Issues and Actions are workbenches that run to the sheet's
 * edges, a list beside the one thing picked in it.
 *
 * Everything is read through one connection, the GitHub account the page
 * acts as (`?account=`). Without one in the address, the first active
 * connection that lists the repository is the one. The repository is read
 * once and again after every change, never on a timer: what GitHub says
 * about it changes when somebody changes it, and every view that lists
 * something reads its own list.
 *
 * What the reader may do is the repository's `can`, the backend's reading of
 * their role there and of the App's grant; a control it holds back is drawn
 * off with the reason, never as a button that does nothing. The backend
 * checks again on every write.
 */
export function GitHubRepoPage() {
  const params = useParams<{ owner: string; repo: string }>()
  const fullName = `${decodeSegment(params.owner)}/${decodeSegment(params.repo)}`
  const refresh = useRef<() => void>(() => {})
  const onRefresh = useCallback((run: () => void) => {
    refresh.current = run
  }, [])
  return (
    <Workspace
      name="Repository"
      stateKey="github.repo.page"
      refresh={() => refresh.current()}
      search={false}
      rows={false}
    >
      <Page fill="workspace">
        <RepoBody key={fullName.toLowerCase()} fullName={fullName} onRefresh={onRefresh} />
      </Page>
    </Workspace>
  )
}

function RepoBody({
  fullName,
  onRefresh,
}: {
  fullName: string
  /** Hands the page what its refresh key reads again. */
  onRefresh: (run: () => void) => void
}) {
  const router = useRouter()
  const search = useSearchParams()
  const [address, setAddress] = useDetailTab(REPO_TAB_ADDRESSES, { remember: REMEMBERED_VIEW })
  const [remembered] = useViewState<string>(REMEMBERED_VIEW, "overview")
  // An old address to Branches or Collaborators lands on the view that holds
  // it now, and a bare one met again after moving about is the Overview's.
  const asked = search.get("tab")
  const [arrived] = useState(asked)
  const [moved, setMoved] = useState(false)
  if (!moved && asked !== arrived) setMoved(true)
  const tab = repoTabShown(asked, address, moved, search)
  // The address says the view shown, and the view shown is the one
  // remembered, however it was reached (a view pressed, a link from the
  // Overview, Back). A bare address opened on the view last left (or a place
  // such as `?pull=42` alone) has that view written in, replaced, so the step
  // Back to it later is that view's and not the Overview's; and a bare
  // address met again after moving about, which shows the Overview, makes
  // the Overview the one a reload of it opens on.
  useEffect(() => {
    const unwritten = asked === null && tab !== "overview"
    if (unwritten || tab !== repoTabOf(address) || remembered !== tab) setAddress(tab)
  }, [tab, address, asked, remembered, setAddress])
  // A rename's save moves this server's checkouts before the page follows
  // it, which can take a while: the page follows only while it is still
  // open, and onto the view shown by then, not the one Save was pressed on.
  const open = useRef(false)
  const shown = useRef(tab)
  useEffect(() => {
    shown.current = tab
  })
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])
  // Asked beside the repository rather than after it, so a session Just Hub
  // opened is known by the time Access, the danger zone and `⋯` are drawn,
  // and none of them offers Delete first and holds it a moment later.
  useHubSession()
  const account = useAccountFor(fullName, search.get("account"))
  const connection = account.connection
  const path = connection === null ? "" : githubRepoApi(connection, fullName)
  const detail = usePoll(
    (signal) => get<GitHubRepositoryDetail>(path, undefined, signal),
    0,
    [path],
    { enabled: connection !== null },
  )
  // Bumped by the page's Refresh key, so a view's own lists are read again
  // with the repository rather than only the line above them.
  const [round, setRound] = useState(0)
  const refreshDetail = detail.refresh
  const reread = useCallback(() => {
    refreshDetail()
    setRound((n) => n + 1)
  }, [refreshDetail])
  useEffect(() => onRefresh(reread), [onRefresh, reread])

  const repo = detail.data
  const back = {
    href: connection === null ? "/github" : `/github?account=${connection}`,
    label: "GitHub",
  }
  const failure = account.failure ?? (detail.error && !repo ? detail.error : undefined)
  const unavailable = Boolean(failure || account.none)

  const head = (identity: React.ReactNode) => (
    <div className={cn("flex min-w-0 shrink-0 flex-col gap-4 pt-5 md:pt-6", GUTTER)}>
      {/* The way back and the shortcuts' `?`, as every detail page opens. */}
      <PageContext
        back={back}
        title={repo?.fullName ?? fullName}
        actions={
          <span className="flex items-center max-sm:hidden">
            <WorkspaceHelp />
          </span>
        }
      />
      {identity}
    </div>
  )

  if (unavailable) {
    return (
      <>
        {head(null)}
        <div className={cn("py-6", GUTTER)}>
          <RepoUnavailable
            fullName={fullName}
            error={failure}
            none={account.none}
            back={back.href}
            onRetry={detail.refresh}
          />
        </div>
      </>
    )
  }
  if (!repo || connection === null) {
    return (
      <>
        {head(
          // The line's final shape while the repository is read, its
          // command's and menu's places held, so nothing under it moves when
          // it lands.
          <IdentityHeader
            loading
            className="border-b-0 pb-0"
            logo={
              <ForgeFace
                login={fullName.split("/")[0]}
                provider="github"
                className="size-10 rounded-lg max-sm:size-8"
              />
            }
            title={fullName.split("/")[1]}
            command
            menu={false}
          />,
        )}
        {/* The strip's own box (its margin, its 40px and its hairline across
            the sheet) and a reading view's padding, so neither moves when the
            repository lands. */}
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          data-slot="github-repo-waiting"
        >
          <div
            aria-hidden
            className={cn("mt-3 box-content h-10 shrink-0 border-b border-hairline", GUTTER)}
          />
          <div className={cn("flex flex-col gap-3 py-6 md:py-8", GUTTER)}>
            <LoadingRows rows={6} />
          </div>
        </div>
      </>
    )
  }
  return (
    <RepoLoaded
      key={`${connection}:${fullName.toLowerCase()}`}
      connection={connection}
      repo={repo}
      round={round}
      refresh={detail.refresh}
      tab={tab}
      setTab={setAddress}
      head={head}
      onRenamed={(name) => {
        if (!open.current) return
        router.replace(
          githubRepoHref(`${repo.owner.login}/${name}`, {
            account: connection,
            tab: shown.current,
          }),
        )
      }}
    />
  )
}

function RepoLoaded({
  connection,
  repo,
  round,
  refresh,
  tab,
  setTab,
  head,
  onRenamed,
}: {
  connection: number
  repo: GitHubRepositoryDetail
  round: number
  refresh: () => void
  tab: RepoTab
  setTab: (tab: string) => void
  head: (identity: React.ReactNode) => React.ReactNode
  onRenamed: (name: string) => void
}) {
  const { can } = useAuth()
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const [cloning, setCloning] = useState(false)
  // Local Git's own list, matched by remote rather than by folder name. The
  // page's Refresh reads it again with the checkouts kept up, so the line's
  // command does not flip to Clone and back while it does.
  const local = usePoll(
    (signal) => get<{ available: boolean; repos: GitRepo[] }>("/git/", undefined, signal),
    0,
    [],
  )
  useReadAgain(round, local.refresh)
  const checkouts = localCheckoutsOf(local.data?.repos, repo.fullName)
  const checkoutsLoading = !local.data && local.loading
  const checkoutsFailed = !local.data && local.error ? { retry: local.refresh } : undefined
  // The settings are mounted once opened and then kept, so an edit is
  // still held, and its bar still up, while another view is looked at; the
  // Settings view is marked meanwhile, since the bar does not say where.
  const [settingsOpened, setSettingsOpened] = useState(tab === "settings")
  if (tab === "settings" && !settingsOpened) setSettingsOpened(true)
  const [settingsDirty, setSettingsDirty] = useState(false)

  // A view's own place in the address (the pull request open, the branch
  // picked) belongs to that view, so moving to another leaves it behind.
  const switchTab = useCallback(
    (next: string) => {
      const url = new URL(window.location.href)
      let dropped = false
      for (const name of REPO_VIEW_PARAMS) {
        if (url.searchParams.has(name)) {
          url.searchParams.delete(name)
          dropped = true
        }
      }
      if (dropped) window.history.replaceState(null, "", `${url.pathname}${url.search}`)
      setTab(next)
    },
    [setTab],
  )
  // A press on another view's thing from this one (a pull request on the
  // Overview): a step Back returns from, so it is pushed.
  const openView = useCallback(
    (view: RepoTab, params: Record<string, string> = {}) => {
      const href = githubRepoHref(repo.fullName, { account: connection, tab: view })
      const query = new URLSearchParams(params).toString()
      router.push(query ? `${href}${href.includes("?") ? "&" : "?"}${query}` : href, {
        scroll: false,
      })
    },
    [router, repo.fullName, connection],
  )

  const views: TabView<RepoTab>[] = REPO_TABS.map((key) => ({
    key,
    label: REPO_TAB_LABEL[key],
    count: key === "issues" && repo.settings.hasIssues ? repo.openIssues || undefined : undefined,
    dot:
      key === "settings" && settingsDirty
        ? { tone: "warning" as const, label: "Unsaved" }
        : undefined,
  }))
  const value = {
    connection,
    repo,
    path: repoPathOf(connection, repo.fullName),
    refresh,
    round,
    openView,
    confirm,
    controlReason: can("service.control")
      ? undefined
      : "Your dashboard account may only read here; changes need the service control right.",
    destructiveReason: can("destructive")
      ? undefined
      : "Your dashboard account may not take destructive actions.",
  }
  const reading = (view: RepoTab) =>
    cn("min-h-0 flex-1 overflow-y-auto", tab === view && "animate-rise")
  const pane = (view: RepoTab) => (REPO_WORKBENCH[view] ? WORKBENCH_PANE : reading(view))

  return (
    <RepoProvider value={value}>
      {head(
        <RepoIdentity
          checkouts={checkouts}
          checkoutsLoading={checkoutsLoading}
          onClone={() => setCloning(true)}
        />,
      )}
      <Tabs value={tab} onValueChange={switchTab} className="flex min-h-0 flex-1 flex-col gap-0">
        <ViewTabList
          label={`Views of ${repo.fullName}`}
          views={views}
          value={tab}
          className={cn("mt-3", GUTTER)}
        />
        <TabsContent value="overview" className={pane("overview")}>
          {tab === "overview" && (
            <div className={READING}>
              <RepoOverview
                checkouts={checkouts}
                checkoutsLoading={checkoutsLoading}
                checkoutsFailed={checkoutsFailed}
                onClone={() => setCloning(true)}
              />
            </div>
          )}
        </TabsContent>
        <TabsContent value="commits" className={pane("commits")}>
          {tab === "commits" && <RepoCommitsWorkbench />}
        </TabsContent>
        <TabsContent value="pulls" className={pane("pulls")}>
          {tab === "pulls" && <RepoPullsWorkbench />}
        </TabsContent>
        <TabsContent value="issues" className={pane("issues")}>
          {tab === "issues" && <RepoIssuesWorkbench />}
        </TabsContent>
        <TabsContent value="actions" className={pane("actions")}>
          {tab === "actions" && <RepoActionsWorkbench />}
        </TabsContent>
        <TabsContent value="access" className={pane("access")}>
          {tab === "access" && (
            <div className={READING}>
              <RepoAccess />
            </div>
          )}
        </TabsContent>
        <TabsContent
          value="settings"
          forceMount
          hidden={tab !== "settings"}
          className={pane("settings")}
        >
          {settingsOpened && (
            <div className={READING}>
              <RepoSettings
                onRenamed={onRenamed}
                checkouts={local.data ? checkouts : undefined}
                onDirty={setSettingsDirty}
              />
            </div>
          )}
        </TabsContent>
      </Tabs>
      <CloneToServerDialog
        open={cloning}
        onOpenChange={setCloning}
        connection={connection}
        repository={repo}
        onCloned={() => local.refresh()}
      />
      {dialog}
    </RepoProvider>
  )
}

/**
 * Which connection the page reads through: the address's `account`, or the
 * first active connection whose list holds the repository, read one at a
 * time so an account with several connections asks only as far as it must.
 */
function useAccountFor(
  fullName: string,
  param: string | null,
): { connection: number | null; none: boolean; failure?: Error } {
  const chosen = param && /^\d+$/.test(param) ? Number(param) : null
  const connections = usePoll(
    (signal) => get<GitHubConnection[]>("/github/connections", undefined, signal),
    0,
    [],
    { enabled: chosen === null },
  )
  const [found, setFound] = useState<{ name: string; connection: number | null } | null>(null)
  const active = useMemo(
    () => (connections.data ?? []).filter((c) => c.status === "active"),
    [connections.data],
  )
  useEffect(() => {
    if (chosen !== null || !connections.data) return
    const controller = new AbortController()
    void (async () => {
      const key = fullName.toLowerCase()
      for (const connection of active) {
        try {
          const list = await get<GitHubRepositoryList>(
            `/github/connections/${connection.id}/repositories`,
            undefined,
            controller.signal,
          )
          if (list.repositories.some((repo) => repo.fullName.toLowerCase() === key)) {
            setFound({ name: fullName, connection: connection.id })
            return
          }
        } catch {
          if (controller.signal.aborted) return
        }
      }
      if (!controller.signal.aborted) setFound({ name: fullName, connection: null })
    })()
    return () => controller.abort()
  }, [chosen, connections.data, active, fullName])
  if (chosen !== null) return { connection: chosen, none: false }
  if (connections.error && !connections.data) {
    return { connection: null, none: false, failure: connections.error }
  }
  const result = found?.name === fullName ? found : null
  return {
    connection: result?.connection ?? null,
    none: result !== null && result.connection === null,
  }
}

/**
 * The repository could not be shown: GitHub says it is not there or this
 * account cannot see it, the sign-in has to be made again, the rate limit is
 * spent, or the read failed. Each says what happened in one sentence and
 * offers the one step that helps.
 */
function RepoUnavailable({
  fullName,
  error,
  none,
  back,
  onRetry,
}: {
  fullName: string
  error?: Error
  none: boolean
  back: string
  onRetry: () => void
}) {
  const failure = error ? repoFailure(error) : undefined
  const toList = (
    <Button asChild>
      <Link href={back}>Back to GitHub</Link>
    </Button>
  )
  if (none || failure?.kind === "missing") {
    return (
      <MissingThing
        thing="github"
        icon={GitHubMark}
        title={`${fullName} is not reachable`}
        step={toList}
      >
        {none
          ? "None of your connected GitHub accounts lists it. Connect the account that can see it, or install the App where it lives."
          : "GitHub has no such repository, or the account this page reads through cannot see it."}
      </MissingThing>
    )
  }
  if (failure?.kind === "reconnect") {
    return (
      <MissingThing
        thing="github"
        icon={GitHubMark}
        title="GitHub needs you to sign in again"
        step={
          <Button asChild>
            <Link href={back}>Reconnect</Link>
          </Button>
        }
      >
        {failure.message}
      </MissingThing>
    )
  }
  if (failure?.kind === "rate") {
    return (
      <MissingThing
        icon={Clock}
        title={
          failure.until
            ? `GitHub's rate limit lifts at ${clockMinute(new Date(failure.until).toISOString())}`
            : "GitHub's rate limit is spent"
        }
        step={
          <Button variant="outline" onClick={onRetry}>
            Try again
          </Button>
        }
      >
        {failure.message}
      </MissingThing>
    )
  }
  return (
    <ErrorState
      error={error ?? new Error("The repository could not be read.")}
      onRetry={onRetry}
      retryable
    />
  )
}
