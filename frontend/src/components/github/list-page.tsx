"use client"

import { PageViewsWaiting } from "@/components/page-views"
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import {
  ChevronDown,
  Clock,
  External,
  GitHubMark,
  Link as LinkGlyph,
  Plus,
  RefreshClockwise,
  SettingsGear,
  SignIn,
  Slash,
  Trash,
} from "@/components/icons"
import { ApiError, del, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import { useSessionState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import {
  GITHUB_LIST_DEFAULTS,
  GITHUB_LIST_FILTERS_KEY,
  GITHUB_SORT_LABEL,
  isNarrowed,
  languagesOf,
  narrowRepositories,
  ownersOf,
  repositoryCounts,
  type GitHubListFilters,
  type GitHubListSort,
  type GitHubListState,
} from "@/lib/github-list"
import { githubCallbackRegistered, githubCallbackUrl, localCheckoutsOf } from "@/lib/github"
import type {
  GitHubConnection,
  GitHubEventList,
  GitHubInboxFilter,
  GitHubProfile,
  GitHubRepository,
  GitHubRepositoryList,
  GitHubSetup,
} from "@/lib/github-types"
import type { GitRepo } from "@/lib/types"
import { Page, PageContext } from "@/components/page"
import { IdentityHeader } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { ListToolbar } from "@/components/toolbar"
import { SearchInput } from "@/components/search-input"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { IconAction } from "@/components/icon-action"
import { EmptyNote, EmptyState, ErrorState, Notice } from "@/components/state"
import { ForgeFace } from "@/components/git/marks"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import { useConfirm } from "@/components/confirm-dialog"
import { Modal } from "@/components/modal"
import { Section } from "@/components/section"
import { ViewTabList, type TabView } from "@/components/tabs"
import { useDetailTab } from "@/components/detail-page"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { Select, SelectItem } from "@/components/ui/select"
import { CloneToServerDialog } from "@/components/github/clone-dialog"
import { CreateRepositoryDialog } from "@/components/github/create-dialog"
import { DeviceSignIn } from "@/components/github/device-dialog"
import { SetupDialog } from "@/components/github/setup-dialog"
import {
  GITHUB_PAGE_ROWS,
  accountFacts,
  clockTime,
  listFailure,
  pickConnection,
} from "@/components/github/list-model"
import { ActivityFeed } from "@/components/github/home/activity"
import { ContributionCalendar } from "@/components/github/home/contributions"
import { InboxPreview, InboxView } from "@/components/github/home/inbox"
import {
  HOME_TABS,
  HOME_TAB_LABEL,
  recentRepositories,
  type HomeTab,
} from "@/components/github/home/model"
import { AccessList, ProfileDetails } from "@/components/github/home/profile"
import { REPO_CARD_GRID, RepoCard, RepoCardSkeleton } from "@/components/github/home/repo-card"
import { cn } from "@/lib/utils"
import { MonoValue } from "@/components/wire/mono-value"

const STATES: { key: GitHubListState; label: string }[] = [
  { key: "all", label: "All" },
  { key: "public", label: "Public" },
  { key: "private", label: "Private" },
]

const ANY = "__any"

/**
 * The connections whose next list read asks GitHub again (`?refresh=1`)
 * rather than the server's minute-long cache: set by Refresh, taken by the
 * read it starts. Module state, read only inside the fetcher.
 */
const fresh = new Set<string>()
const askFresh = (what: string, id: number | undefined) =>
  id !== undefined && fresh.add(`${what}:${id}`)
const takeBypass = (what: string, id: number | undefined, signal: AbortSignal) =>
  id !== undefined && !signal.aborted && fresh.delete(`${what}:${id}`)

const noSubscription = () => () => {}
const browserOrigin = () => window.location.origin
const serverOrigin = () => ""

/**
 * The GitHub page: the GitHub accounts this dashboard account connected,
 * and what they reach through the dashboard's repository App — drawn as
 * GitHub draws a person's own home, because that is the picture of it the
 * reader already has.
 *
 * Once an account is connected the page has four views in the address
 * (`?tab=`). **Overview** opens with the account's recently pushed
 * repositories. The contribution calendar follows, then the pull
 * requests it opened and is asked to review, the issues assigned to it, and
 * what it did lately. **Repositories** is every repository as a card, with
 * the list's search, filters and order. **Pull requests** and **Issues** are
 * GitHub's own lists of the account's, across every repository it reaches.
 *
 * It is apart from Local Git on purpose: Local Git is the checkouts on this server and the server's own
 * git; this is GitHub, read and changed through GitHub's API as the person
 * who connected the account. Neither needs the other. A clone from here
 * lands in Local Git, and a row says when a checkout of it is on the server.
 *
 * The page opens on its identity line in every state, then the one thing
 * the state needs: setting up the App (an administrator), connecting an
 * account, reconnecting one GitHub stopped accepting, or the account's
 * access strip, toolbar and list. Filters are kept in the session
 * (`GITHUB_LIST_FILTERS_KEY`), so coming back from a repository's page finds
 * the list as the reader left it. Nothing here polls: GitHub's rate limit is
 * the reader's own, so the list is read on arrival and on Refresh.
 */
export function GitHubListPage() {
  const { can } = useAuth()
  const router = useRouter()
  const params = useSearchParams()
  const { confirm, dialog } = useConfirm()
  const admin = can("system.admin")
  const control = can("service.control")

  // Read the browser origin after mount so the first render matches the server.
  const origin = useSyncExternalStore(noSubscription, browserOrigin, serverOrigin)

  const setup = usePoll((signal) => get<GitHubSetup>("/github/app", undefined, signal), 0)
  const configured = Boolean(setup.data?.configured)
  const connections = usePoll(
    (signal) => get<GitHubConnection[]>("/github/connections", undefined, signal),
    0,
    [],
    { enabled: configured || !setup.data }, // Beside the setup: with no App there are none.
  )
  const current = pickConnection(connections.data, params.get("account"))
  const active = current?.status === "active"

  const list = usePoll(
    (signal) => {
      const fresh = takeBypass("list", current?.id, signal)
      return get<GitHubRepositoryList>(
        `/github/connections/${current?.id}/repositories`,
        fresh ? { refresh: 1 } : undefined,
        signal,
      )
    },
    0,
    [current?.id],
    { enabled: Boolean(current && active) },
  )
  const [tab, setTab] = useDetailTab(HOME_TABS)

  // The account's profile and year, once per account, and again on Refresh.
  const profile = usePoll(
    (signal) => {
      const fresh = takeBypass("profile", current?.id, signal)
      return get<GitHubProfile>(
        `/github/connections/${current?.id}/profile`,
        fresh ? { refresh: 1 } : undefined,
        signal,
      )
    },
    0,
    [current?.id],
    { enabled: Boolean(current && active) },
  )
  // What it did lately, read when the Overview is first shown.
  const events = usePoll(
    (signal) => {
      const fresh = takeBypass("events", current?.id, signal)
      return get<GitHubEventList>(
        `/github/connections/${current?.id}/events`,
        fresh ? { refresh: 1 } : undefined,
        signal,
      )
    },
    0,
    [current?.id],
    { enabled: Boolean(current && active && tab === "overview") },
  )

  // Bumped by Refresh: the pull request and issue lists on screen (the
  // Overview's previews, or a whole view) read again from GitHub.
  const [inboxRound, setInboxRound] = useState(0)

  const refreshList = useCallback(() => {
    askFresh("list", current?.id)
    list.refresh()
  }, [list, current?.id])
  const refreshAll = useCallback(() => {
    refreshList()
    askFresh("profile", current?.id)
    profile.refresh()
    if (tab === "overview") {
      askFresh("events", current?.id)
      events.refresh()
    }
    setInboxRound((n) => n + 1)
  }, [refreshList, profile, events, tab, current?.id])

  // Local Git's checkouts, once, for the "On this server" mark and Open in
  // Local Git. A server without git answers nothing, and the marks stay off.
  const local = usePoll(
    (signal) => get<{ available: boolean; repos: GitRepo[] }>("/git/", undefined, signal),
    0,
  )

  const [filters, setFilters] = useSessionState<GitHubListFilters>(
    GITHUB_LIST_FILTERS_KEY,
    GITHUB_LIST_DEFAULTS,
  )
  const set = (change: Partial<GitHubListFilters>) => setFilters({ ...filters, ...change })
  const clear = () => setFilters({ ...GITHUB_LIST_DEFAULTS, sort: filters.sort })

  // Show more holds the rows already drawn and adds the next thirty; a new
  // narrowing starts again from thirty.
  const filterKey = JSON.stringify(filters)
  const [rows, setRows] = useState({ key: filterKey, count: GITHUB_PAGE_ROWS })
  const shownRows = rows.key === filterKey ? rows.count : GITHUB_PAGE_ROWS

  const [setupOpen, setSetupOpen] = useState(false)
  const [deviceOpen, setDeviceOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [cloning, setCloning] = useState<GitHubRepository | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [refreshingAccess, setRefreshingAccess] = useState(false)

  const registered = !origin || githubCallbackRegistered(setup.data, origin)

  // Another account opens on the view the page is on. The address says which:
  // one without `?tab=` is the Overview, and the mounted page follows it.
  const goToAccount = useCallback(
    (id: number | undefined) => router.replace(id ? viewHref(id, tab) : "/github"),
    [router, tab],
  )

  const connect = async () => {
    if (!registered) {
      setHelpOpen(true)
      return
    }
    setConnecting(true)
    try {
      const { url } = await post<{ url: string }>("/github/connections/authorize", { origin })
      window.location.assign(url)
    } catch (error) {
      setConnecting(false)
      if (error instanceof ApiError && error.code === "github_callback_unregistered") {
        setHelpOpen(true)
        return
      }
      notify.error("Could not start the GitHub sign-in", error)
    }
  }

  const refreshAccess = async (connection: GitHubConnection) => {
    setRefreshingAccess(true)
    try {
      await post(`/github/connections/${connection.id}/refresh`)
      connections.refresh()
      refreshList()
    } catch (error) {
      notify.error("Could not read the access again", error)
    } finally {
      setRefreshingAccess(false)
    }
  }

  // GitHub's setup redirect (`?installed=1`, after an installation was
  // added or changed): every connection reads its installations once, and
  // the flag leaves the address so a reload does not do it again.
  const installedHandled = useRef(false)
  const installed = params.get("installed") === "1"
  useEffect(() => {
    if (!installed || installedHandled.current || !connections.data) return
    installedHandled.current = true
    const live = connections.data.filter((connection) => connection.status === "active")
    void Promise.allSettled(
      live.map((connection) => post(`/github/connections/${connection.id}/refresh`)),
    ).then(() => {
      connections.refresh()
      refreshList()
      const rest = new URLSearchParams(params.toString())
      rest.delete("installed")
      const query = rest.toString()
      router.replace(query ? `/github?${query}` : "/github")
    })
  }, [installed, connections, refreshList, params, router])

  const disconnect = (connection: GitHubConnection) =>
    confirm({
      title: `Disconnect @${connection.login}`,
      confirmLabel: "Disconnect",
      subject: {
        mark: <ForgeFace login={connection.login} provider="github" size="sm" />,
        name: `@${connection.login}`,
      },
      description: (
        <p>
          The dashboard forgets this sign-in and asks GitHub to revoke it. The repositories on
          GitHub, and any clones on this server, stay as they are.
        </p>
      ),
      action: async () => {
        await del(`/github/connections/${connection.id}`)
      },
      onDone: () => {
        connections.refresh()
        goToAccount(undefined)
      },
    })

  const removeSetup = () =>
    confirm({
      title: "Remove GitHub setup",
      confirmLabel: "Remove",
      subject: setup.data?.app && {
        mark: <GitHubMark className="size-5" />,
        name: setup.data.app.name,
      },
      description: (
        <p>
          Every GitHub account connected on this dashboard, by anyone, is disconnected and the App
          is forgotten here. The App itself stays on GitHub until its owner deletes it there.
        </p>
      ),
      action: async () => {
        await del("/github/app")
      },
      onDone: () => {
        setup.refresh()
        goToAccount(undefined)
      },
    })

  const repos = useMemo(() => list.data?.repositories ?? [], [list.data])
  // Every repository the page lists, by its lower-cased full name: a pull
  // request or event in one of them opens here, anywhere else on GitHub.
  const listed = useMemo(() => new Set(repos.map((repo) => repo.fullName.toLowerCase())), [repos])
  const counts = useMemo(
    () => (list.data ? repositoryCounts(repos) : undefined),
    [list.data, repos],
  )
  const owners = useMemo(() => ownersOf(repos, current?.login), [repos, current?.login])
  const languages = useMemo(() => languagesOf(repos), [repos])
  const shown = useMemo(() => narrowRepositories(repos, filters), [repos, filters])
  const narrowed = isNarrowed(filters)

  const app = setup.data?.app
  const many = (connections.data?.length ?? 0) > 1

  const menu: VerbSpec[] = []
  if (configured && connections.data && connections.data.length > 0) {
    if (control) {
      menu.push(
        {
          key: "connect",
          label: "Connect another account",
          icon: SignIn,
          run: () => void connect(),
        },
        {
          key: "code",
          label: "Sign in with a code",
          icon: GitHubMark,
          run: () => setDeviceOpen(true),
        },
      )
    }
    if (active)
      menu.push({ key: "refresh", label: "Refresh", icon: RefreshClockwise, run: refreshAll })
    if (app) {
      menu.push({
        key: "install",
        label: "Install on another account",
        icon: Plus,
        run: () => window.open(app.installUrl, "_blank", "noopener"),
      })
    }
  }
  if (admin && app) {
    menu.push({
      key: "settings",
      label: "App settings",
      icon: SettingsGear,
      run: () => window.open(app.settingsUrl, "_blank", "noopener"),
    })
  }
  if (current && control) {
    menu.push({
      key: "disconnect",
      label: `Disconnect @${current.login}`,
      icon: Slash,
      danger: true,
      run: () => disconnect(current),
    })
  }
  if (admin && configured) {
    menu.push({
      key: "remove",
      label: "Remove GitHub setup",
      icon: Trash,
      danger: true,
      run: removeSetup,
    })
  }

  const accountPicker = current && many && connections.data && (
    <AccountPicker current={current} connections={connections.data} onSelect={goToAccount} />
  )

  const facts = current ? (
    <>
      {!active && <Fact className="text-warning">Sign-in ended</Fact>}
      {accountFacts(current.login, counts).map((fact, index) =>
        index === 0 && accountPicker ? (
          <Fact key="account">{accountPicker}</Fact>
        ) : (
          <Fact key={fact} className={index === 0 ? "font-id" : "numeric"}>
            {fact}
          </Fact>
        ),
      )}
    </>
  ) : configured && connections.data ? (
    <Fact>Not connected</Fact>
  ) : setup.data && !configured ? (
    <Fact>Not set up</Fact>
  ) : undefined

  const loading = !setup.data || (configured && !connections.data && !connections.error)
  const command =
    active && control ? (
      <Button size="sm" onClick={() => setCreateOpen(true)} aria-label="New repository">
        <Plus className="size-3.5" />
        New
      </Button>
    ) : loading ? (
      true
    ) : undefined

  const identity = (
    <IdentityHeader
      label="About GitHub"
      slot="github-identity"
      loading={loading}
      mark="github"
      fallback={GitHubMark}
      {...overviewIdentity(active && tab === "overview" ? current : undefined, profile.data)}
      facts={facts}
      command={command}
      menu={
        <>
          {menu.length > 0 && <VerbMenu verbs={menu} label="More actions for GitHub" />}
          <span className="max-sm:hidden">
            <WorkspaceHelp compact />
          </span>
        </>
      }
    />
  )

  const connectHelp = (centred?: boolean) => (
    <ConnectHelp
      centred={centred}
      origin={origin}
      setup={setup.data}
      admin={admin}
      onCode={() => (setHelpOpen(false), setDeviceOpen(true))}
      onAdded={setup.refresh}
    />
  )

  let body: React.ReactNode
  if (setup.error && !setup.data) {
    body = <ErrorState error={setup.error} what="the GitHub setup" onRetry={setup.refresh} />
  } else if (!setup.data) {
    body = <HomeSkeleton />
  } else if (!configured) {
    body = (
      <EmptyState
        mark={<GitHubMark aria-hidden className="size-6 text-foreground" />}
        title="GitHub is not set up"
        description={
          admin
            ? "Create this dashboard's GitHub App once; then everyone here connects their own GitHub account through it."
            : "An administrator sets it up once; then you can connect your own GitHub account here."
        }
        action={
          admin && (
            <Button size="sm" onClick={() => setSetupOpen(true)}>
              <GitHubMark className="size-4" />
              Set up
            </Button>
          )
        }
      />
    )
  } else if (connections.error && !connections.data) {
    body = (
      <ErrorState
        error={connections.error}
        what="your GitHub accounts"
        onRetry={connections.refresh}
      />
    )
  } else if (!connections.data) {
    body = <HomeSkeleton />
  } else if (!current) {
    body = (
      <EmptyState
        mark={<GitHubMark aria-hidden className="size-6 text-foreground" />}
        title="Connect GitHub"
        description="Sign in with your GitHub account to list and manage the repositories it reaches."
        action={
          !control ? undefined : registered ? (
            <Button size="sm" onClick={() => void connect()} pending={connecting}>
              <SignIn className="size-4" />
              Connect GitHub
            </Button>
          ) : (
            <div className="w-full max-w-lg">{connectHelp(true)}</div>
          )
        }
      />
    )
  } else {
    const failure = list.error ? listFailure(list.error) : undefined
    const reconnect = !active || failure?.kind === "reconnect"
    body = (
      <div className="flex min-w-0 flex-col gap-4">
        {reconnect && (
          <Notice
            title={`@${current.login} needs to sign in again`}
            tone="warning"
            icon={SignIn}
            data-slot="github-reconnect"
          >
            <span className="block">
              {(failure?.kind === "reconnect" && failure.message) ||
                current.statusMessage ||
                "GitHub no longer accepts this sign-in."}
            </span>
            {control && (
              <Button
                size="sm"
                className="mt-2"
                onClick={() => void connect()}
                pending={connecting}
              >
                Reconnect
              </Button>
            )}
          </Notice>
        )}
        {list.data?.partial.map((part) => (
          <Notice
            key={part.installationId}
            title={`Could not list ${part.account}'s repositories`}
            tone="warning"
            data-slot="github-partial"
          >
            {part.message}
          </Notice>
        ))}
        {list.data?.truncated && (
          <Notice title="Only the first 3,000 repositories are listed" tone="warning">
            Narrow the installation&apos;s repositories on GitHub to see the rest here.
          </Notice>
        )}
        {active && !reconnect && (
          <HomeViews
            tab={tab}
            setTab={setTab}
            connection={current}
            counts={counts}
            overview={
              <Overview
                connection={current}
                profile={profile.data}
                profileLoading={!profile.data && !profile.error}
                repos={repos}
                listLoading={!list.data && !list.error}
                listError={
                  list.error && !list.data ? (
                    <ListError error={list.error} failure={failure} onRetry={refreshList} />
                  ) : undefined
                }
                listed={listed}
                inboxRound={inboxRound}
                events={events.data?.events}
                eventsLoading={!events.data && !events.error}
                local={local.data?.repos}
                control={control}
                onClone={setCloning}
                installUrl={app?.installUrl}
                refreshingAccess={refreshingAccess}
                onRefreshAccess={() => void refreshAccess(current)}
              />
            }
            repositories={
              <RepositoryList
                list={list.data}
                failure={failure}
                error={list.error}
                onRetry={refreshList}
                filters={filters}
                set={set}
                clear={clear}
                counts={counts}
                owners={owners}
                languages={languages}
                shown={shown}
                shownRows={shownRows}
                onMore={() => setRows({ key: filterKey, count: shownRows + GITHUB_PAGE_ROWS })}
                narrowed={narrowed}
                connection={current}
                local={local.data?.repos}
                control={control}
                onNew={() => setCreateOpen(true)}
                onClone={setCloning}
                onRefresh={refreshList}
                refreshing={list.loading}
              />
            }
            pulls={
              <InboxView kind="pull" connection={current.id} listed={listed} round={inboxRound} />
            }
            issues={
              <InboxView kind="issue" connection={current.id} listed={listed} round={inboxRound} />
            }
          />
        )}
      </div>
    )
  }

  return (
    <Workspace
      name="GitHub"
      stateKey="github.list"
      refresh={refreshAll}
      escape={() => {
        if (!narrowed) return false
        clear()
        return true
      }}
    >
      <Page>
        <PageContext title="GitHub" />
        {identity}
        {body}
        {dialog}
        <SetupDialog open={setupOpen} onOpenChange={setSetupOpen} />
        <DeviceSignIn
          open={deviceOpen}
          onOpenChange={setDeviceOpen}
          settingsUrl={app?.settingsUrl}
          onConnected={(connection) => {
            setDeviceOpen(false)
            connections.refresh()
            goToAccount(connection.id)
          }}
        />
        <Modal open={helpOpen} onOpenChange={setHelpOpen} title="Connect GitHub" size="md">
          {connectHelp()}
        </Modal>
        {current && active && (
          <CreateRepositoryDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            connection={current.id}
            login={current.login}
            onCreated={refreshList}
          />
        )}
        {current && cloning && (
          <CloneToServerDialog
            open
            onOpenChange={(open) => !open && setCloning(null)}
            connection={current.id}
            repository={cloning}
            onCloned={() => local.refresh()}
          />
        )}
      </Page>
    </Workspace>
  )
}

/**
 * The active account belongs in the opening line, above its repositories.
 * The login remains a fact so switching accounts works in every view.
 */
function overviewIdentity(account?: GitHubConnection, profile?: GitHubProfile) {
  if (!account) return { title: "GitHub" }
  const name = profile?.name || account.name
  const link = `@${account.login} on GitHub`
  return {
    logo: (
      <a
        href={profile?.htmlUrl ?? account.htmlUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={link}
        title={link}
        className="hit-area shrink-0 rounded-full focus-ring max-sm:pointer-coarse:after:-inset-2"
      >
        <ForgeFace login={account.login} provider="github" account className="size-10" />
      </a>
    ),
    title:
      name && name !== account.login ? (
        <span className="inline-flex max-w-full min-w-0 items-center gap-2 align-top">
          <span className="shrink-0">GitHub</span>
          <span className="truncate text-body font-medium text-muted-foreground" title={name}>
            {name}
          </span>
        </span>
      ) : (
        "GitHub"
      ),
  }
}

function AccountPicker({
  current,
  connections,
  onSelect,
}: {
  current: GitHubConnection
  connections: GitHubConnection[]
  onSelect: (id: number) => void
}) {
  return (
    <VerbMenu
      align="start"
      phoneTitle="Switch account"
      verbs={connections.map((connection) => ({
        key: String(connection.id),
        label: `@${connection.login}${connection.status === "active" ? "" : ` (${connection.status})`}`,
        icon: GitHubMark,
        mark: <ForgeFace login={connection.login} provider="github" size="xs" />,
        checked: connection.id === current.id,
        run: () => onSelect(connection.id),
      }))}
      trigger={
        <button
          type="button"
          aria-label={`Account @${current.login}, switch account`}
          // Keep the facts on one line while giving the login a full press.
          className="inline-flex h-4 items-center gap-1 rounded-sm text-foreground focus-ring hover:underline pointer-coarse:-my-3.5 pointer-coarse:h-11"
        >
          @{current.login}
          <ChevronDown aria-hidden className="size-3" />
        </button>
      }
    />
  )
}

/** The page before its first read, in its loaded shape: the route's Suspense fallback. */
export function GitHubListSkeleton() {
  return (
    <Page>
      <PageContext title="GitHub" />
      <IdentityHeader
        label="About GitHub"
        slot="github-identity"
        loading
        mark="github"
        fallback={GitHubMark}
        title="GitHub"
        command
        menu={false}
      />
      <HomeSkeleton />
    </Page>
  )
}

/**
 * Why the web sign-in cannot start from this address, and the two ways on:
 * the code sign-in, which works from anywhere, or adding this address to the
 * App's callback URLs on GitHub (an administrator), then telling the
 * dashboard it was added.
 */
function ConnectHelp({
  centred,
  origin,
  setup,
  admin,
  onCode,
  onAdded,
}: {
  /** On the page it stands under a centred title; in its dialog it reads from the left. */
  centred?: boolean
  origin: string
  setup?: GitHubSetup
  admin: boolean
  onCode: () => void
  onAdded: () => void
}) {
  const [adding, setAdding] = useState(false)
  const registeredUrls = setup?.app?.callbackUrls ?? []
  const add = async () => {
    setAdding(true)
    try {
      await post("/github/app/callback-urls", { origin })
      notify.success("This address can sign in now")
      onAdded()
    } catch (error) {
      notify.error("Could not add this address", error)
    } finally {
      setAdding(false)
    }
  }
  return (
    <div data-slot="github-connect-help" className={cn("space-y-3", centred && "text-center")}>
      <p className="text-body">
        GitHub only sends a sign-in back to the addresses registered on the App, and{" "}
        <MonoValue value={origin} /> is not one of them.
      </p>
      {registeredUrls.length > 0 && (
        <ul
          aria-label="Registered addresses"
          className="space-y-0.5 font-id text-xs text-muted-foreground"
        >
          {registeredUrls.map((url) => (
            <li key={url} className="wrap-anywhere">
              {url} is registered
            </li>
          ))}
        </ul>
      )}
      <div
        className={cn(
          "flex flex-wrap items-center gap-2 pointer-coarse:gap-y-4",
          centred && "justify-center",
        )}
      >
        <Button size="sm" onClick={onCode}>
          <GitHubMark className="size-4" />
          Sign in with a code
        </Button>
        {admin && setup?.app && (
          <>
            <Button size="sm" variant="outline" asChild>
              <a href={setup.app.settingsUrl} target="_blank" rel="noreferrer">
                <External className="size-3.5" />
                App settings
              </a>
            </Button>
            <Button size="sm" variant="outline" onClick={() => void add()} pending={adding}>
              <LinkGlyph className="size-3.5" />
              Add this address
            </Button>
          </>
        )}
      </div>
      {admin && setup?.app && (
        <p className="text-hint text-muted-foreground">
          Add <span className="font-id text-foreground">{githubCallbackUrl(origin)}</span> under
          Callback URL in the App settings first.
        </p>
      )}
    </div>
  )
}

/**
 * The repository list's first read failed: a spent rate limit says when it
 * lifts (the Overview's recent repositories and the Repositories view say
 * it alike), anything else is the ordinary failed read.
 */
function ListError({
  error,
  failure,
  onRetry,
}: {
  error: Error
  failure?: ReturnType<typeof listFailure>
  onRetry: () => void
}) {
  if (failure?.kind === "rate") {
    return (
      <EmptyState
        data-slot="github-rate-limited"
        icon={Clock}
        title="GitHub asks to wait"
        description={`${failure.message}${failure.until ? ` Try again after ${clockTime(failure.until)}.` : ""}`}
        action={
          <Button size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        }
      />
    )
  }
  return <ErrorState error={error} what="the repositories" onRetry={onRetry} />
}

function RepositoryList({
  list,
  failure,
  error,
  onRetry,
  filters,
  set,
  clear,
  counts,
  owners,
  languages,
  shown,
  shownRows,
  onMore,
  narrowed,
  connection,
  local,
  control,
  onNew,
  onClone,
  onRefresh,
  refreshing,
}: {
  list?: GitHubRepositoryList
  failure?: ReturnType<typeof listFailure>
  error?: Error
  onRetry: () => void
  filters: GitHubListFilters
  set: (change: Partial<GitHubListFilters>) => void
  clear: () => void
  counts?: Record<GitHubListState, number>
  owners: { login: string; count: number }[]
  languages: { name: string; count: number }[]
  shown: GitHubRepository[]
  shownRows: number
  onMore: () => void
  narrowed: boolean
  connection: GitHubConnection
  local?: GitRepo[]
  control: boolean
  onNew: () => void
  onClone: (repo: GitHubRepository) => void
  onRefresh: () => void
  refreshing: boolean
}) {
  if (error && !list) return <ListError error={error} failure={failure} onRetry={onRetry} />
  if (!list) {
    return (
      <>
        <ListToolbar
          search={
            <SearchInput
              disabled
              placeholder="Search repositories"
              aria-label="Search repositories"
            />
          }
        />
        <RepoCardSkeleton />
      </>
    )
  }
  if (list.repositories.length === 0) {
    return (
      <EmptyState
        mark={<GitHubMark aria-hidden className="size-6 text-foreground" />}
        title="No repositories yet"
        description={`Nothing the App can reach for @${connection.login}. Create one, or install the App on more repositories.`}
        action={
          control && (
            <Button size="sm" variant="outline" onClick={onNew}>
              <Plus className="size-4" />
              New
            </Button>
          )
        }
      />
    )
  }
  // Preserve a saved Archived selection from when it was a visibility choice.
  const visibility = filters.state === "archived" ? "all" : filters.state
  const archived = filters.state === "archived" || !!filters.archived
  const page = shown.slice(0, shownRows)
  return (
    <>
      <ListToolbar
        search={
          <SearchInput
            value={filters.query}
            onChange={(event) => set({ query: event.target.value })}
            placeholder="Search repositories"
            aria-label="Search repositories"
            clearable
          />
        }
        sort={
          // On a phone each filter keeps its words and takes the line's rest:
          // three in one row read "Ever…", "Ever…" and "Rece…".
          <div className="contents max-sm:flex max-sm:w-full max-sm:flex-wrap max-sm:gap-2">
            {owners.length > 1 && (
              <Select
                value={filters.owner || ANY}
                onValueChange={(value) => set({ owner: value === ANY ? "" : value })}
                size="sm"
                className="max-w-full max-sm:flex-auto sm:w-36"
                aria-label="Owner"
              >
                <SelectItem value={ANY}>Every owner</SelectItem>
                {owners.map((owner) => (
                  <SelectItem key={owner.login} value={owner.login} className="font-id">
                    {owner.login}
                  </SelectItem>
                ))}
              </Select>
            )}
            {languages.length > 1 && (
              <Select
                value={filters.language || ANY}
                onValueChange={(value) => set({ language: value === ANY ? "" : value })}
                size="sm"
                className="max-w-full max-sm:flex-auto sm:w-40"
                aria-label="Language"
              >
                <SelectItem value={ANY}>Every language</SelectItem>
                {languages.map((language) => (
                  <SelectItem key={language.name} value={language.name}>
                    {language.name}
                  </SelectItem>
                ))}
              </Select>
            )}
            <Select
              value={filters.sort}
              onValueChange={(value) => set({ sort: value as GitHubListSort })}
              size="sm"
              className="max-w-full max-sm:flex-auto sm:w-40"
              aria-label="Sort repositories"
            >
              {(Object.keys(GITHUB_SORT_LABEL) as GitHubListSort[]).map((key) => (
                <SelectItem key={key} value={key}>
                  {GITHUB_SORT_LABEL[key]}
                </SelectItem>
              ))}
            </Select>
            <IconAction
              label="Refresh from GitHub"
              variant="outline"
              size="icon-sm"
              onClick={onRefresh}
              disabled={refreshing}
            >
              <RefreshClockwise className="size-4" />
            </IconAction>
          </div>
        }
        chips={
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 pointer-coarse:gap-y-4">
            <ChipStrip aria-label="Repository visibility" bleed={false}>
              {STATES.filter(
                ({ key }) => key === "all" || key === visibility || (counts?.[key] ?? 0) > 0,
              ).map(({ key, label }) => (
                <FilterChip
                  key={key}
                  selected={visibility === key}
                  onClick={() => set({ state: key, archived })}
                >
                  {label}
                  <ChipCount>{counts?.[key] ?? 0}</ChipCount>
                </FilterChip>
              ))}
            </ChipStrip>
            {(archived || !!counts?.archived) && (
              <FilterChip
                selected={archived}
                onClick={() => set({ state: visibility, archived: !archived })}
              >
                Archived
                <ChipCount>{counts?.archived ?? 0}</ChipCount>
              </FilterChip>
            )}
          </div>
        }
      />
      {shown.length === 0 ? (
        <EmptyNote action={narrowed ? { label: "Clear filters", onClick: clear } : undefined}>
          No repository matches.
        </EmptyNote>
      ) : (
        <div className="flex min-w-0 flex-col gap-3">
          <ul aria-label={`Repositories of @${connection.login}`} className={REPO_CARD_GRID}>
            {page.map((repo, index) => (
              <RepoCard
                // The full name, which one account's list holds once.
                key={repo.fullName}
                repo={repo}
                connection={connection.id}
                checkouts={localCheckoutsOf(local, repo.fullName)}
                control={control}
                onClone={onClone}
                index={index}
              />
            ))}
          </ul>
          {shown.length > page.length && (
            <div className="flex items-center justify-center gap-3">
              <Button size="sm" variant="outline" onClick={onMore}>
                Show more
              </Button>
              <span className="numeric text-hint text-muted-foreground">
                {page.length} of {shown.length}
              </span>
            </div>
          )}
        </div>
      )}
    </>
  )
}

/** The connected account's views and the one currently open. */
function HomeViews({
  tab,
  setTab,
  connection,
  counts,
  overview,
  repositories,
  pulls,
  issues,
}: {
  tab: HomeTab
  setTab: (next: string) => void
  connection: GitHubConnection
  counts?: Record<GitHubListState, number>
  overview: React.ReactNode
  repositories: React.ReactNode
  pulls: React.ReactNode
  issues: React.ReactNode
}) {
  const views: TabView<HomeTab>[] = HOME_TABS.map((key) => ({
    key,
    label: HOME_TAB_LABEL[key],
    count: key === "repositories" ? counts?.all : undefined,
  }))
  // The pull request and issue views keep their filter in the address; the
  // next view starts on its own defaults rather than the last one's.
  const choose = (next: string) => {
    const url = new URL(window.location.href)
    url.searchParams.delete("filter")
    url.searchParams.delete("state")
    if (url.href !== window.location.href) {
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
    }
    setTab(next)
  }
  return (
    <Tabs pageViews value={tab} onValueChange={choose}>
      <ViewTabList label={`Views of @${connection.login}`} views={views} value={tab} />
      <TabsContent value="overview" className="@container/github">
        {tab === "overview" && overview}
      </TabsContent>
      <TabsContent value="repositories" className="flex flex-col gap-4">
        {tab === "repositories" && repositories}
      </TabsContent>
      <TabsContent value="pulls">{tab === "pulls" && pulls}</TabsContent>
      <TabsContent value="issues">{tab === "issues" && issues}</TabsContent>
    </Tabs>
  )
}

/**
 * The address of one of the page's views, on the account it is on, and for
 * the pull request and issue views on one of their filters.
 */
function viewHref(connection: number, tab: HomeTab, filter?: GitHubInboxFilter) {
  const query = new URLSearchParams({ account: String(connection) })
  if (tab !== "overview") query.set("tab", tab)
  if (filter && filter !== "created") query.set("filter", filter)
  return `/github?${query}`
}

/**
 * The year needs 767px for 53 weeks. Only put the profile beside it when
 * the view still has that room after the profile (16.5rem) and gap (3rem).
 * Elsewhere the profile and App access follow the calendar, so the first
 * repository holds its place while the profile is read.
 */
const HOME_GRID =
  "grid min-w-0 gap-8 @6xl/github:grid-cols-[minmax(0,1fr)_16.5rem] @6xl/github:gap-x-12"
const ACCOUNT_DETAILS =
  "grid min-w-0 self-start gap-8 @2xl/github:grid-cols-2 @6xl/github:row-span-2 @6xl/github:grid-cols-1"

function Overview({
  connection,
  profile,
  profileLoading,
  repos,
  listLoading,
  listError,
  listed,
  inboxRound,
  events,
  eventsLoading,
  local,
  control,
  onClone,
  installUrl,
  refreshingAccess,
  onRefreshAccess,
}: {
  connection: GitHubConnection
  profile?: GitHubProfile
  profileLoading: boolean
  repos: GitHubRepository[]
  listLoading: boolean
  /** The list's failed first read, said where the recent repositories would stand. */
  listError?: React.ReactNode
  listed: Set<string>
  inboxRound: number
  events?: GitHubEventList["events"]
  eventsLoading: boolean
  local?: GitRepo[]
  control: boolean
  onClone: (repo: GitHubRepository) => void
  installUrl?: string
  refreshingAccess: boolean
  onRefreshAccess: () => void
}) {
  const recent = recentRepositories(repos)
  return (
    <div className={HOME_GRID} data-slot="github-overview">
      <div data-slot="github-overview-main" className="flex min-w-0 flex-col gap-10">
        <Section
          title="Recently pushed"
          link={
            repos.length > recent.length
              ? { href: viewHref(connection.id, "repositories"), label: "All repositories" }
              : undefined
          }
        >
          {listError ? (
            listError
          ) : listLoading ? (
            <RepoCardSkeleton count={4} />
          ) : recent.length === 0 ? (
            <EmptyNote>Nothing pushed yet.</EmptyNote>
          ) : (
            <ul aria-label="Recently pushed" className={REPO_CARD_GRID}>
              {recent.map((repo, index) => (
                <RepoCard
                  key={repo.fullName}
                  repo={repo}
                  connection={connection.id}
                  checkouts={localCheckoutsOf(local, repo.fullName)}
                  control={control}
                  onClone={onClone}
                  index={index}
                />
              ))}
            </ul>
          )}
        </Section>
        <ContributionCalendar
          contributions={profile?.contributions}
          message={profile?.contributionsMessage}
          loading={profileLoading}
        />
      </div>
      <div className={ACCOUNT_DETAILS}>
        <ProfileDetails connection={connection} profile={profile} loading={profileLoading} />
        <AccessList
          connection={connection}
          installUrl={installUrl}
          refreshing={refreshingAccess}
          onRefresh={onRefreshAccess}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-10">
        <InboxPreview
          title="Your pull requests"
          kind="pull"
          filter="created"
          connection={connection.id}
          listed={listed}
          href={viewHref(connection.id, "pulls")}
          round={inboxRound}
        />
        <InboxPreview
          title="Review requests"
          kind="pull"
          filter="review"
          connection={connection.id}
          listed={listed}
          href={viewHref(connection.id, "pulls", "review")}
          round={inboxRound}
        />
        <InboxPreview
          title="Assigned issues"
          kind="issue"
          filter="assigned"
          connection={connection.id}
          listed={listed}
          href={viewHref(connection.id, "issues", "assigned")}
          round={inboxRound}
        />
        <Section title="Public activity">
          <ActivityFeed
            events={events}
            loading={eventsLoading}
            listed={listed}
            connection={connection.id}
          />
        </Section>
      </div>
    </div>
  )
}

/**
 * The shelf and its heading keep the calendar in place while the account
 * and profile arrive (§11).
 */
function HomeSkeleton() {
  return (
    <PageViewsWaiting>
      <div aria-hidden className="@container/github">
        <div className={HOME_GRID}>
          <div className="flex min-w-0 flex-col gap-10">
            <Section title="Recently pushed">
              <RepoCardSkeleton count={4} />
            </Section>
            <ContributionCalendar loading />
          </div>
          <div className={ACCOUNT_DETAILS}>
            <Skeleton className="h-32" />
            <Skeleton className="h-36" />
          </div>
        </div>
      </div>
    </PageViewsWaiting>
  )
}
