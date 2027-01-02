"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { TextLink } from "@/components/inline-link"
import { IconAction } from "@/components/icon-action"
import { Workspace } from "@/components/workspace/workspace"
import {
  Archive,
  ChevronDoubleDown,
  ChevronDoubleUp,
  CloudUpload,
  CornerUpLeft,
  ClockRewind,
  FolderOpen,
  GitHubMark,
  Link as LinkIcon,
  MoreHorizontal,
  Pencil,
  RefreshClockwise,
  Terminal,
  Trash,
  UserSettings,
} from "@/components/icons"
import { get, post } from "@/lib/api"
import { gitColumns, TREE, WORK } from "@/lib/workspace-columns"
import { forgeRepository } from "@/lib/git-repos"
import { cn } from "@/lib/utils"
import type {
  GitFileChange,
  GitPullBlocked,
  GitPullRequestSummary,
  GitRepo,
  GitResult,
  GitStash,
  GitStatus,
} from "@/lib/types"
import { useMemoryDraft, useViewState } from "@/lib/view-state"
import { usePanelSize } from "@/lib/panel-size"
import { usePoll } from "@/hooks/use-poll"
import { useColumnWidth } from "@/hooks/use-column-width"
import { useGitHubAccount } from "@/hooks/use-github"
import { useAuth, useReadSession } from "@/hooks/use-auth"
import { workspaceTab } from "@/hooks/use-query-selection"
import { useConfirm } from "@/components/confirm-dialog"
import { FileTree } from "@/components/files/file-tree"
import { SourceBranch, SourceCommit, SourceFork } from "@/components/git/glyphs"
import { branchLabel, CommitAuthors } from "@/components/git/marks"
import { AheadBehind } from "@/components/git/ahead-behind"
import { ChangesPanel, Checkout } from "@/components/git/changes-panel"
import {
  changesTarget,
  checkChanges,
  currentCheckout,
  operationTarget,
  standalonePushTarget,
} from "@/components/git/change-target"
import { applyStash } from "@/components/git/stash-place"
import { HistoryPanel } from "@/components/git/history-panel"
import { BranchesPanel } from "@/components/git/branches-panel"
import { usePreview } from "@/components/git/use-preview"
import { GitHubAccountControl } from "@/components/git/github-account"
import { GitHubPanel } from "@/components/git/github-panel"
import { RepoMark } from "@/components/git/languages"
import { useCheckoutRemoval } from "@/components/git/remove-checkout"
import { IdentityDialog } from "@/components/git/identity-dialog"
import { guardGitDrafts } from "@/components/git/draft-guard"
import { updateFileDraft, type GitFileDraft } from "@/components/git/file-drafts"
import { PreviewPanel, type GitPreview, type PreviewContext } from "@/components/git/preview-panel"
import { RemotesDialog } from "@/components/git/remotes-dialog"
import { WorktreesDialog } from "@/components/git/worktrees-dialog"
import { PullBlockedDialog, pullBlocked } from "@/components/git/pull-blocked"
import { useGitRun } from "@/components/git/run"
import { ProductGlyph, hostProduct } from "@/components/product-logo"
import { JOINED_PART, JoinedBar } from "@/components/joined-bar"
import { ResizeHandle } from "@/components/resize-handle"
import { Page } from "@/components/page"
import { WorkbenchHeader } from "@/components/workbench-header"
import { PaneBar } from "@/components/phone-panes"
import { Notice } from "@/components/state"
import { Tag } from "@/components/tag"
import { ViewTabList } from "@/components/tabs"
import { Tabs as TabsPrimitive } from "radix-ui"
import { ChipCount } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { VerbMenu, type Verb } from "@/components/verbs"

type Tab = "changes" | "history" | "branches" | "github"

// Give the remote its own line clear of a draft button. On a phone the
// branch is directly below, so borrow space from the checkout name above.
const REMOTE_LINK =
  "min-h-6 min-w-6 content-center pointer-coarse:-mt-6 pointer-coarse:-mb-1.25 pointer-coarse:min-w-11 pointer-coarse:pt-6 pointer-coarse:pb-1.25"

// A draft opens its own file. Keep that button beside the two lines covered
// by the remote instead of letting it wrap between them.
const DRAFT_HEADER =
  "pointer-coarse:[&_[data-slot=workbench-name]]:grid pointer-coarse:[&_[data-slot=workbench-name]]:grid-cols-main-end pointer-coarse:[&_[data-slot=workbench-name]]:gap-x-2 pointer-coarse:[&_[data-slot=workbench-name]>:first-child]:contents pointer-coarse:[&_[data-slot=workbench-state]]:row-span-2"

const SYNC_BUTTON = cn(JOINED_PART, "px-2.5 @max-3xs:grow")

// What opens with a command of its own: merge it, resolve it, save it.
const OWN_COMMAND: ReadonlySet<GitPreview["kind"]> = new Set(["pull", "conflict", "file"])

/**
 * The one command drawn in blue, which is the next step: what the open pane is
 * for, then the operation to continue, then the commit while there are changes,
 * then the push.
 */
function nextStep(preview: GitPreview | null, operation: string | undefined, changes: boolean) {
  if (preview && OWN_COMMAND.has(preview.kind)) return "pane"
  if (operation && operation !== "bisect") return "continue"
  return changes ? "commit" : "push"
}

/**
 * One repository, as a place to work rather than a report to read.
 *
 * Three columns inside one frame, the shape every git client that people
 * actually enjoy has converged on: the file tree on the left, what-changed
 * and history in the middle, and whatever you last clicked — a diff, a
 * commit, a file — filling the right. One frame with two hairlines rather
 * than three framed panels with gutters between them: three boxes floating
 * on the page read as three things, and the screen is one working surface,
 * exactly as the terminal page draws its rail, emulator and tools.
 *
 * The strip across the top is the repository's reading and its verbs: where
 * you are, which branch, how far from its upstream, then fetch, pull and push
 * inline — the three pressed every hour — and everything else behind one
 * menu where each verb carries a sentence. Everything destructive goes
 * through the shared confirmation dialog, and every unfamiliar word
 * carries its meaning one hover away (see help.tsx), so the same screen
 * serves someone committing for the first time and someone who has done it
 * ten thousand times.
 *
 * When even the work list and preview no longer fit, a phone would have
 * three short scrolling boxes inside a fourth if the columns stacked. Instead
 * there is one pane at a time, the whole height of the screen. The bar along the
 * bottom picks a list, the way a phone app's does, and pressing a row opens what
 * it opened in the third column as a page of its own, with the strip and the bar
 * out of its way and a back arrow in its head. Nothing is taken away: the verbs,
 * the commit box and the composer are the same components at a finger's size.
 *
 * The address bar may open it on a pull request (`?pull=`) or on a tab
 * (`?tab=`): the list page's cards link into the GitHub tab that way, in the
 * same history entry as the checkout. Read with `useSearchParams` rather
 * than `useQuerySelection`, whose memory is per pathname — a pull request
 * remembered for `/git` would reopen on the next checkout entered. The word
 * in the address decides the tab only until the reader presses one: the tab
 * they chose is theirs, and it is what is remembered.
 */
export function RepoWorkspace({
  repo,
  checkouts,
  onBack,
  onRepoChanged,
  onRepoRemoved,
}: {
  repo: GitRepo
  checkouts: GitRepo[]
  onBack: () => void
  onRepoChanged: () => void
  /** The checkout was deleted from the server or removed as a worktree. */
  onRepoRemoved: () => void
}) {
  const { can } = useAuth()
  const session = useReadSession()
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const search = useSearchParams()
  const pullParam = search.get("pull")
  const activePull = pullParam && /^\d+$/.test(pullParam) ? Number(pullParam) : undefined
  const askedTab = activePull ? "github" : workspaceTab(search.get("tab"))
  const [tab, setTab] = useViewState<Tab>("git.repo.tab", "changes")
  // The tab the reader pressed on this visit, which outranks the address.
  const [pressed, setPressed] = useState<Tab>()
  const shown = pressed ?? askedTab ?? tab
  const { entries, preview, open: setPreview, inspect, back } = usePreview(activePull)
  const graphOpen = preview?.kind === "graph"
  // The file tree and the list share one column until all three fit.
  const [treeWidth, setTreeWidth, resetTreeWidth] = usePanelSize("git.tree", TREE.base)
  const [workWidth, setWorkWidth, resetWorkWidth] = usePanelSize("git.work", WORK.base)
  const [rowRef, rowWidth] = useColumnWidth()
  const { single, pair, left, middle } = gitColumns(rowWidth, treeWidth, workWidth)
  const [treeShown, setTreeShown] = useState(false)
  const pick = useCallback(
    (next: Tab) => {
      setPressed(next)
      setTab(next)
      setTreeShown(false)
      // Asking for a list on a phone means seeing it, and a preview covers it.
      if (single) setPreview(null)
    },
    [setTab, single, setPreview],
  )
  const [fileDrafts, setFileDrafts] = useMemoryDraft<Record<string, GitFileDraft>>(
    `git.repo.${repo.path}.drafts`,
    {},
  )
  const [historyFile, setHistoryFile] = useState<string>()
  const [remotesOpen, setRemotesOpen] = useState(false)
  const [identityOpen, setIdentityOpen] = useState(false)
  const [worktreesOpen, setWorktreesOpen] = useState(false)

  const removal = useCheckoutRemoval(onRepoRemoved)
  const canControl = can("service.control")
  const canDestruct = can("destructive")
  const canWrite = can("file.write")
  const q = { path: repo.path }

  const status = usePoll(
    (signal) => get<GitStatus>("/git/status", { path: repo.path }, signal),
    12000,
    [repo.path],
  )
  useEffect(() => {
    guardGitDrafts(repo.path, Object.keys(fileDrafts).length > 0, status.data)
  }, [repo.path, fileDrafts, status.data])
  const stashes = usePoll(
    (signal) => get<GitStash[]>("/git/stashes", { path: repo.path }, signal),
    0,
    [repo.path, status.data?.stashes ?? 0],
    { enabled: (status.data?.stashes ?? 0) > 0 },
  )
  const head = status.data?.repo ?? repo
  const current = currentCheckout(repo.path, status)
  const forge = forgeRepository(head.remote)
  const forgeMark = forge ? (hostProduct(forge.host) ?? "git") : undefined
  const changeCount = status.data?.files.length ?? 0

  // One poll for the whole workspace: the header chip, the identity the commit
  // box shows, and the GitHub tab are three views of the same answer.
  const github = useGitHubAccount(repo.path)
  const signedIn = Boolean(github.data?.available && github.data.account?.loggedIn)
  // The open requests and the projects deploying this checkout: the GitHub
  // tab draws them, and the tab's own label counts them, so it is read once
  // here for both.
  const pullSummary = usePoll(
    (signal) => get<GitPullRequestSummary>("/git/pull-requests", { path: repo.path }, signal),
    60_000,
    [repo.path],
    { enabled: signedIn },
  )
  const openPulls = pullSummary.data?.repos?.[0]?.pulls.length ?? 0
  // Who each commit's email belongs to, for the faces in the history. Absent
  // while signed out or off GitHub, where the rows keep their initials.
  const authors = usePoll(
    (signal) => get<Record<string, string>>("/git/github/authors", { path: repo.path }, signal),
    0,
    [repo.path],
    { enabled: signedIn && forge?.host === "github.com" },
  )

  const onChanged = useCallback(() => {
    status.refresh()
    onRepoChanged()
  }, [status, onRepoChanged])
  const { busy, run } = useGitRun(onChanged)
  const pullButton = useRef<HTMLButtonElement>(null)
  const [pullBlockedBy, setPullBlockedBy] = useState<GitPullBlocked>()

  // The tree badges changed files; git reports them relative to the repo root.
  const statusMap = useMemo(() => {
    const map: Record<string, GitFileChange> = {}
    for (const f of status.data?.files ?? []) map[`${repo.path.replace(/\/$/, "")}/${f.path}`] = f
    return map
  }, [repo.path, status.data])

  const branch = head.detached ? "" : head.branch
  const activeKey = previewKey(preview)
  const changeBy = (direction: number) => {
    const items = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        "[data-native-workspace='Git'] button[data-workspace-item]",
      ),
    )
    if (!items.length) return
    const at = items.findIndex((item) => item.getAttribute("aria-pressed") === "true")
    const next = items[Math.max(0, Math.min(items.length - 1, at < 0 ? 0 : at + direction))]
    next.focus()
    next.click()
    next.scrollIntoView({ block: "nearest" })
  }

  const ctx: PreviewContext = {
    fileDrafts,
    onFileDraft: (path, update) =>
      setFileDrafts((previous) => updateFileDraft(previous, path, update)),
    canAdmin: can("system.admin"),
    repoPath: repo.path,
    branch: branch || "HEAD",
    canWrite,
    canControl,
    canDestruct,
    status,
    busy,
    run,
    confirm,
    onChanged,
    onSelect: inspect,
    onFileHistory: (path) => {
      setHistoryFile(path)
      pick("history")
    },
    githubLogin: signedIn ? github.data?.account?.login : undefined,
  }

  const stashCount = status.data?.stashes ?? 0
  const latest = stashes.data?.find((stash) => stash.index === 0)
  const clean = Boolean(status.data?.clean)
  // The menu reads in groups — the working tree, the remote, the repository
  // itself, what else it is wired to — with the one act that cannot be taken
  // back alone at the end, behind its rule.
  const more: Verb[] = []
  if (canControl) {
    more.push(
      {
        key: "stash",
        label: "Stash changes",
        icon: Archive,
        group: "Working tree",
        disabled: clean || !!busy || !current,
        run: () =>
          void run("Stashed", async () => {
            const query = await checkChanges(repo.path, status, session, changesTarget)
            return post<GitResult>("/git/stash", {}, { query })
          }).catch(() => undefined),
      },
      {
        key: "pop",
        label: "Pop the latest stash",
        icon: CornerUpLeft,
        group: "Working tree",
        disabled:
          !current || stashCount === 0 || stashes.loading || !!stashes.error || !latest || !!busy,
        run: () => {
          if (!latest) return
          void run("Stash popped", () =>
            applyStash(repo.path, status, session, latest, "latest"),
          ).catch(stashes.refresh)
        },
      },
      {
        key: "tags",
        label: "Push all tags",
        icon: CloudUpload,
        group: "Remote",
        disabled: !!busy,
        run: () =>
          void run("Pushed tags", () => post<GitResult>("/git/push/tags", {}, { query: q })).catch(
            () => undefined,
          ),
      },
    )
  }
  more.push({
    key: "remotes",
    label: "Remotes",
    icon: LinkIcon,
    group: "Remote",
    run: () => setRemotesOpen(true),
  })
  more.push({
    key: "worktrees",
    label: "Worktrees",
    icon: SourceBranch,
    group: "Repository",
    run: () => setWorktreesOpen(true),
  })
  if (canControl) {
    more.push({
      key: "identity",
      label: "Who commits here",
      icon: UserSettings,
      group: "Repository",
      run: () => setIdentityOpen(true),
    })
  }
  more.push({
    key: "recovery",
    label: "Recovery timeline",
    icon: ClockRewind,
    group: "Repository",
    run: () => setPreview({ kind: "recovery" }),
  })
  if (canControl)
    more.push({
      key: "rebase",
      label: "Edit local history",
      icon: ClockRewind,
      group: "Repository",
      disabled: !!busy || !!status.data?.operation,
      run: () => setPreview({ kind: "rebase" }),
    })
  more.push({
    key: "files",
    label: "Open in Files",
    icon: FolderOpen,
    group: "Repository",
    run: () => router.push(`/files?path=${encodeURIComponent(repo.path)}`),
  })
  if (can("terminal")) {
    more.push({
      key: "shell",
      label: "Open a shell here",
      icon: Terminal,
      group: "Repository",
      run: () => router.push(`/terminal?cwd=${encodeURIComponent(repo.path)}`),
    })
  }
  for (const item of [
    {
      kind: "forge" as const,
      label: "GitLab and Gitea",
    },
    {
      kind: "submodules" as const,
      label: "Submodules",
    },
    {
      kind: "lfs" as const,
      label: "Git LFS",
    },
    {
      kind: "exchange" as const,
      label: "Patch exchange",
    },
  ])
    more.push({
      key: item.kind,
      label: item.label,
      icon: SourceBranch,
      group: "Wired to",
      run: () => setPreview({ kind: item.kind }),
    })
  if (canDestruct) {
    if (repo.worktree && repo.main) {
      const main = repo.main
      more.push({
        key: "remove-worktree",
        label: "Remove this worktree",
        icon: SourceBranch,
        group: "Remove",
        danger: true,
        run: () => removal.removeWorktree({ ...repo, ...head }, main),
      })
    }
    more.push({
      key: "delete",
      label: "Delete from server…",
      icon: Trash,
      group: "Remove",
      danger: true,
      run: () => removal.deleteCheckout({ ...repo, ...head }),
    })
  }

  // Below `lg`, the graph has no column to open beside the list, so it is
  // reached from the menu; the tab strip that holds its button is the bar.
  more.push({
    key: "graph",
    label: "Branch graph",
    icon: SourceFork,
    group: "Repository",
    run: () => setPreview({ kind: "graph" }),
  })

  const operation = status.data?.operation
  const next = nextStep(preview, operation, tab === "changes" && changeCount > 0)
  // On a phone the one pane shown: a page opened from a list covers the rest.
  const reading = Boolean(preview)

  return (
    <Workspace
      name="Git"
      search={shown === "history" || shown === "branches"}
      stateKey={`git.${repo.path}.${shown}`}
      refresh={onChanged}
      escape={back}
      commands={[
        {
          id: "previous",
          label: "Previous changed file",
          keys: "Alt+↑",
          chord: "Alt+ArrowUp",
          run: () => changeBy(-1),
          disabled: shown !== "changes",
        },
        {
          id: "next",
          label: "Next changed file",
          keys: "Alt+↓",
          chord: "Alt+ArrowDown",
          run: () => changeBy(1),
          disabled: shown !== "changes",
        },
      ]}
    >
      <CommitAuthors.Provider value={authors.data}>
        <Page fill="workspace">
          {/* In from the sheet's edges, on its ground above the surface: a
              framed notice laid against the sheet's edge is a frame in a
              frame. */}
          <OperationNotice
            ctx={ctx}
            primary={next === "continue"}
            showChanges={() => pick("changes")}
            onAbort={() => setPreview(null)}
          />

          {/* One surface: the workbench's bar, then the three columns, parted by
          the hairline each pane is dragged by. */}
          <div
            style={
              {
                "--jd-tree": `${left.value}px`,
                "--jd-work": `${middle.value}px`,
              } as React.CSSProperties
            }
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card"
          >
            {/* The folded header gives the checkout, account and menu the
            first row, HEAD and the sync controls the second. The 6px the
            sync group gains on touch comes from the header padding. Give
            sync its own line if the branch would narrow to just its mark. */}
            <WorkbenchHeader
              className={cn(
                "pointer-coarse:py-0.75 @max-3xs:[&_[data-slot=workbench-tools]]:flex-wrap",
                Object.keys(fileDrafts).length > 0 && DRAFT_HEADER,
                single && reading && "hidden",
              )}
              back={{
                label: "Back to repositories",
                hint: "Back to Local Git",
                onClick: onBack,
              }}
              heading={repo.name}
              mark={<RepoMark repo={repo} size="sm" />}
              name={
                <>
                  <span className="truncate" title={repo.path}>
                    {repo.name}
                  </span>
                  {repo.worktree && <Tag className="shrink-0 font-normal">worktree</Tag>}
                </>
              }
              state={
                Object.keys(fileDrafts).length > 0 && (
                  <Button
                    size="xs"
                    variant="ghost"
                    className="text-warning"
                    title="Drafts stay in this tab until saved or discarded"
                    onClick={() => setPreview({ kind: "file", path: Object.keys(fileDrafts)[0] })}
                  >
                    {Object.keys(fileDrafts).length} unsaved{" "}
                    {Object.keys(fileDrafts).length === 1 ? "file" : "files"}
                  </Button>
                )
              }
              subline={
                <>
                  {forge && forgeMark && (
                    <>
                      <ProductGlyph id={forgeMark} className="size-3" />
                      {forge.url ? (
                        <a
                          href={forge.url}
                          target="_blank"
                          rel="noreferrer"
                          className={cn(
                            "max-w-[14rem] truncate text-muted-foreground hover:text-foreground hover:underline",
                            REMOTE_LINK,
                          )}
                        >
                          {forge.slug}
                        </a>
                      ) : (
                        <span className="max-w-[14rem] truncate">{forge.slug}</span>
                      )}
                      <span aria-hidden className={cn(!(repo.worktree && repo.main) && "hidden")}>
                        ·
                      </span>
                    </>
                  )}
                  {repo.worktree && repo.main ? (
                    <button
                      type="button"
                      onClick={() => router.push(`/git?repo=${encodeURIComponent(repo.main!)}`)}
                      className={cn(
                        "truncate font-id hover:text-foreground hover:underline",
                        REMOTE_LINK,
                      )}
                      title={`Open the main checkout at ${repo.main}`}
                    >
                      worktree of {repo.main}
                    </button>
                  ) : (
                    <span
                      className={cn("truncate font-id", forge && forgeMark && "hidden")}
                      title={repo.path}
                    >
                      {repo.path}
                    </span>
                  )}
                </>
              }
              tools={
                <>
                  {/* Where HEAD is: a button into Branches, carrying how far it has
                drifted. What it tracks is the tooltip, because "will this push
                go where I think" is decided there and nowhere else. */}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => pick("branches")}
                        className={cn(
                          "min-w-0 flex-1 justify-start gap-1.5 px-2.5 @max-3xs:basis-40 @4xl:max-w-[18rem] @4xl:flex-none",
                          head.detached && "text-destructive",
                        )}
                      >
                        <SourceBranch
                          className={cn(
                            "size-3.5",
                            head.detached ? "text-destructive" : "text-muted-foreground",
                          )}
                        />
                        <span className="min-w-0 truncate font-id text-xs">
                          {branchLabel(head.branch, head.detached)}
                        </span>
                        {head.detached && <Tag tone="danger">detached</Tag>}
                        {head.gone && <Tag tone="danger">gone</Tag>}
                        <AheadBehind ahead={head.ahead} behind={head.behind} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {head.empty
                        ? "No commits yet"
                        : head.detached
                          ? "HEAD is detached — switch or manage branches"
                          : head.gone
                            ? `${head.upstream} is gone — switch or manage branches`
                            : head.upstream
                              ? `Tracks ${head.upstream} — switch or manage branches`
                              : "No upstream yet — push publishes it"}
                    </TooltipContent>
                  </Tooltip>

                  {pair && (
                    <IconAction
                      variant="outline"
                      label={treeShown ? "Show repository views" : "Show file tree"}
                      aria-pressed={treeShown}
                      onClick={() => setTreeShown(!treeShown)}
                    >
                      <FolderOpen />
                    </IconAction>
                  )}
                  {/* The graph beside where HEAD is: it draws the whole
                repository's branches, not a view of the middle column, and
                on that column's strip it pushed the last of the four views
                out of sight. Below `lg` it is in the menu. */}
                  <IconAction
                    variant="outline"
                    aria-pressed={graphOpen}
                    label="Branch graph"
                    tooltip="See every branch and where it forked"
                    className="shrink-0 max-lg:hidden"
                    onClick={() => (graphOpen ? back() : setPreview({ kind: "graph" }))}
                  >
                    <SourceFork className="size-3.5" />
                  </IconAction>

                  {/* Fetch, pull and push as one control: three verbs on one
                remote, read as a set. Push keeps the command face — it is
                the one that sends anything anywhere. */}
                  <JoinedBar label="Sync with the remote" className="@max-3xs:grow">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          size="sm"
                          variant="ghost"
                          className={SYNC_BUTTON}
                          disabled={!!busy}
                          pending={busy === "Fetched"}
                          onClick={() =>
                            void run("Fetched", () =>
                              post<GitResult>("/git/fetch", undefined, {
                                query: { ...q, prune: true },
                              }),
                            ).catch(() => undefined)
                          }
                        >
                          <RefreshClockwise className="size-4" />
                          <span className="sr-only @lg:not-sr-only">Fetch</span>
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>
                        Check the remote for new commits without changing your files
                      </TooltipContent>
                    </Tooltip>
                    {canControl && (
                      <>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              size="sm"
                              variant="ghost"
                              className={SYNC_BUTTON}
                              disabled={!!busy}
                              ref={pullButton}
                              pending={busy === "Pulled"}
                              onClick={() =>
                                void run("Pulled", () =>
                                  post<GitResult>("/git/pull", undefined, { query: q }),
                                ).catch((err) => setPullBlockedBy(pullBlocked(err)))
                              }
                            >
                              <ChevronDoubleDown className="size-4" />
                              <span className="sr-only @lg:not-sr-only">Pull</span>
                              {head.behind > 0 && <ChipCount>{head.behind}</ChipCount>}
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>
                            Bring the latest committed changes down from the remote (fast-forward
                            only)
                          </TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              size="sm"
                              variant={next === "push" ? "default" : "ghost"}
                              className={SYNC_BUTTON}
                              disabled={!!busy || !current}
                              pending={busy === "Pushed"}
                              onClick={() =>
                                void run("Pushed", async () => {
                                  const query = await checkChanges(
                                    repo.path,
                                    status,
                                    session,
                                    standalonePushTarget,
                                  )
                                  return post<GitResult>("/git/push", undefined, { query })
                                }).catch(() => undefined)
                              }
                            >
                              <ChevronDoubleUp className="size-4" />
                              <span className="sr-only @lg:not-sr-only">Push</span>
                              {head.ahead > 0 && <ChipCount>{head.ahead}</ChipCount>}
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>
                            Send your committed changes up to the remote
                          </TooltipContent>
                        </Tooltip>
                      </>
                    )}
                  </JoinedBar>
                </>
              }
              menu={
                <>
                  <VerbMenu
                    verbs={more}
                    label="More git actions"
                    trigger={
                      <Button size="icon-sm" variant="outline" aria-label="More git actions">
                        <MoreHorizontal className="size-4" />
                      </Button>
                    }
                  />

                  <GitHubAccountControl repoPath={repo.path} status={github} compact="fit" />
                </>
              }
            />

            {/* The three columns. Side by side they share the frame's height and
            each scrolls inside itself. On a small screen each takes the whole
            of it, one at a time, and scrolls inside itself the same way, so
            the commit box stays above the fold. Column sizing never transitions. */}
            <div ref={rowRef} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
              <div
                className={cn(
                  "relative flex min-h-0 min-w-0 flex-col transition-none",
                  single ? "flex-1" : "w-(--jd-tree) shrink-0 border-r",
                  (single ? !treeShown || reading : pair && !treeShown) && "hidden",
                )}
              >
                <FileTree
                  // Remount on a branch switch: a different branch can be a different
                  // set of files, and a cached tree would keep showing the old one.
                  key={head.branch}
                  root={repo.path}
                  statusMap={statusMap}
                  canWrite={canWrite}
                  canDelete={canDestruct}
                  activeFile={preview?.kind === "file" ? preview.path : undefined}
                  onOpenFile={(path) => setPreview({ kind: "file", path })}
                  onConfirm={confirm}
                  onChanged={() => status.refresh()}
                  openInFiles="link"
                />
                <ResizeHandle
                  side="left"
                  label="File tree width"
                  value={left.value}
                  min={left.min}
                  max={left.max}
                  onChange={(px, commit) => setTreeWidth(left.fit(px), commit)}
                  onReset={resetTreeWidth}
                  className={cn(
                    "absolute inset-y-0 -right-1 z-sticky",
                    single ? "lg:hidden" : "block",
                  )}
                />
              </div>

              {/* The column's views as real tabs: arrow keys move along the
                  strip and each tab names the panel it shows. They were
                  role=tab buttons with no tablist, axe's critical on /git. */}
              <TabsPrimitive.Root
                value={shown}
                onValueChange={(next) => pick(next as Tab)}
                className={cn(
                  "relative flex min-h-0 min-w-0 flex-col transition-none",
                  single ? "flex-1" : "w-(--jd-work) shrink-0 border-r",
                  (single ? treeShown || reading : pair && treeShown) && "hidden",
                )}
              >
                <ViewTabList
                  label="Repository views"
                  size="sm"
                  value={shown}
                  views={[
                    {
                      key: "changes",
                      label: (
                        <>
                          <TabGlyph>
                            <Pencil />
                          </TabGlyph>
                          Changes
                          <ChipCount className="min-w-[2ch] text-left text-git-modified opacity-100">
                            {changeCount || null}
                          </ChipCount>
                        </>
                      ),
                    },
                    {
                      key: "history",
                      label: (
                        <>
                          <TabGlyph>
                            <SourceCommit />
                          </TabGlyph>
                          History
                        </>
                      ),
                    },
                    {
                      key: "branches",
                      label: (
                        <>
                          <TabGlyph>
                            <SourceBranch />
                          </TabGlyph>
                          Branches
                        </>
                      ),
                    },
                    {
                      key: "github",
                      label: (
                        <>
                          <TabGlyph>
                            <GitHubMark />
                          </TabGlyph>
                          GitHub
                          <ChipCount className="min-w-[2ch] text-left text-pull-open opacity-100">
                            {openPulls || null}
                          </ChipCount>
                        </>
                      ),
                    },
                  ]}
                  className={cn("px-1", single && "hidden")}
                />
                <TabsPrimitive.Content value="changes" className={PANEL}>
                  <ChangesPanel
                    repoPath={repo.path}
                    status={status}
                    stashes={stashCount > 0 ? (stashes.data ?? []) : []}
                    busy={busy}
                    canControl={canControl}
                    canDestruct={canDestruct}
                    commitNext={next === "commit"}
                    run={run}
                    onSelect={setPreview}
                    active={activeKey}
                    onChanged={onChanged}
                  />
                </TabsPrimitive.Content>
                <TabsPrimitive.Content value="history" className={PANEL}>
                  <HistoryPanel
                    // A commit, a reset or a switch changes what history is, so the
                    // list is keyed on the tip and remounts when it moves.
                    key={`${head.head ?? ""}:${head.branch}`}
                    repoPath={repo.path}
                    branch={branch || "HEAD"}
                    file={historyFile}
                    onClearFile={() => setHistoryFile(undefined)}
                    busy={busy}
                    canControl={canControl}
                    canDestruct={canDestruct}
                    run={run}
                    confirm={confirm}
                    onSelect={setPreview}
                    active={activeKey}
                    onChanged={onChanged}
                  />
                </TabsPrimitive.Content>
                <TabsPrimitive.Content value="branches" className={PANEL}>
                  <BranchesPanel
                    key={`${head.head ?? ""}:${head.branch}`}
                    repoPath={repo.path}
                    head={head}
                    busy={busy}
                    canControl={canControl}
                    canDestruct={canDestruct}
                    run={run}
                    confirm={confirm}
                    onSelect={setPreview}
                    onChanged={onChanged}
                  />
                </TabsPrimitive.Content>
                <TabsPrimitive.Content value="github" className={PANEL}>
                  <GitHubPanel
                    checkout={head}
                    repoPath={repo.path}
                    github={github.data}
                    summary={pullSummary}
                    busy={busy}
                    canControl={canControl}
                    canAdmin={can("system.admin")}
                    run={run}
                    confirm={confirm}
                    onSelect={setPreview}
                    active={activeKey}
                    activePull={activePull}
                    onChanged={onChanged}
                  />
                </TabsPrimitive.Content>
                <ResizeHandle
                  side="left"
                  label="Changes panel width"
                  value={middle.value}
                  min={middle.min}
                  max={middle.max}
                  onChange={(px, commit) => setWorkWidth(middle.fit(px), commit)}
                  onReset={resetWorkWidth}
                  className={cn(
                    "absolute inset-y-0 -right-1 z-sticky",
                    single ? "lg:hidden" : "block",
                  )}
                />
              </TabsPrimitive.Root>

              <div
                data-slot="git-preview"
                className={cn(
                  "relative flex min-h-0 min-w-0 flex-1 flex-col",
                  single && !reading && "hidden",
                )}
              >
                {entries.length === 0 && <PreviewPanel preview={null} ctx={ctx} onClose={back} />}
                {entries.map((entry) => (
                  <div
                    key={entry.id}
                    inert={entry.preview !== preview}
                    className={cn(
                      "flex min-h-0 min-w-0 flex-1 flex-col",
                      entry.preview !== preview && "invisible absolute inset-0",
                    )}
                  >
                    <PreviewPanel preview={entry.preview} ctx={ctx} onClose={back} />
                  </div>
                ))}
              </div>
            </div>

            {single && !reading && (
              <PaneBar
                className="lg:block"
                label="Repository"
                active={treeShown ? "files" : shown}
                onPick={(key) => (key === "files" ? setTreeShown(true) : pick(key))}
                stops={[
                  {
                    key: "changes",
                    label: "Changes",
                    icon: <Pencil />,
                    count: changeCount,
                    countClassName: "bg-git-modified",
                  },
                  { key: "history", label: "History", icon: <SourceCommit /> },
                  { key: "branches", label: "Branches", icon: <SourceBranch /> },
                  {
                    key: "github",
                    label: "GitHub",
                    icon: <GitHubMark />,
                    count: openPulls,
                    countClassName: "bg-pull-open",
                  },
                  { key: "files", label: "Files", icon: <FolderOpen /> },
                ]}
              />
            )}
          </div>
          <WorktreesDialog
            checkouts={checkouts}
            open={worktreesOpen}
            onOpenChange={setWorktreesOpen}
            repoPath={repo.path}
            canControl={canControl}
            canDestruct={canDestruct}
            canTerminal={can("terminal")}
            confirm={confirm}
            onChanged={onChanged}
            onDelete={removal.deleteCheckout}
          />
          <RemotesDialog
            open={remotesOpen}
            onOpenChange={setRemotesOpen}
            repoPath={repo.path}
            canControl={canControl}
            canDestruct={canDestruct}
            confirm={confirm}
            onChanged={onChanged}
          />
          <IdentityDialog
            open={identityOpen}
            onOpenChange={setIdentityOpen}
            repoPath={repo.path}
            identity={status.data?.identity}
            onSaved={onChanged}
          />
          {pullBlockedBy && (
            <PullBlockedDialog
              returnTo={pullButton}
              repoPath={repo.path}
              blocked={pullBlockedBy}
              onClose={() => setPullBlockedBy(undefined)}
              onChanged={onChanged}
            />
          )}
          {dialog}
          {removal.dialog}
        </Page>
      </CommitAuthors.Provider>
    </Workspace>
  )
}

/** Keep an open question mounted even if the operation ends in a terminal. */
function OperationNotice({
  ctx,
  primary,
  showChanges,
  onAbort,
}: {
  ctx: PreviewContext
  primary: boolean
  showChanges: () => void
  onAbort: () => void
}) {
  const { status, repoPath, busy, run } = ctx
  const { can } = useAuth()
  const session = useReadSession()
  const { confirm, dialog } = useConfirm(status, status)
  const operation = status.data?.operation
  const abort = () =>
    confirm((now) => {
      const reading = now.data?.repo.path === repoPath ? now.data : undefined
      const comesTo = reading && operationTarget(reading)
      return {
        title: comesTo ? `Abort ${reading?.operation}` : "Abort operation",
        confirmLabel: "Abort operation",
        comesTo,
        held: !comesTo || !currentCheckout(repoPath, now),
        description: comesTo ? (
          <div className="space-y-2">
            <Checkout status={reading} />
            <p>
              Return to the state before the {reading?.operation} started. Uncommitted conflict
              resolutions made since it started are discarded.
            </p>
          </div>
        ) : (
          "There is no operation to abort here."
        ),
        action: async (phrase) => {
          const query = await checkChanges(repoPath, now, session, operationTarget)
          try {
            await post("/git/operation/abort", {}, { query, confirm: phrase })
            onAbort()
          } finally {
            ctx.onChanged()
          }
        },
      }
    })
  return (
    <>
      {operation && (
        <Notice tone="warning" title={`A ${operation} is in progress`} className="m-3 shrink-0">
          {operation === "bisect"
            ? "Finish the bisect in the terminal with git bisect reset."
            : "Resolve each conflicted file in Changes, then continue when the result is ready."}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button size="xs" variant="outline" onClick={showChanges}>
              Show changes
            </Button>
            {operation !== "bisect" && ctx.canControl && (
              <Button
                size="xs"
                variant={primary ? "default" : "outline"}
                disabled={
                  !!busy ||
                  !currentCheckout(repoPath, status) ||
                  status.data?.files.some((file) => file.label === "conflicted")
                }
                onClick={() =>
                  void run("Operation continued", async () => {
                    const query = await checkChanges(repoPath, status, session, operationTarget)
                    return post<GitResult>("/git/operation/continue", {}, { query })
                  }).catch(() => undefined)
                }
              >
                Continue {operation}
              </Button>
            )}
            {operation !== "bisect" && ctx.canDestruct && (
              <Button size="xs" variant="ghost" disabled={!!busy} onClick={abort}>
                Abort
              </Button>
            )}
            {can("terminal") && (
              <TextLink
                href={`/terminal?cwd=${encodeURIComponent(repoPath)}`}
                className="text-foreground"
              >
                Open a shell here
              </TextLink>
            )}
          </div>
        </Notice>
      )}
      {dialog}
    </>
  )
}

/** The key a list row compares itself against to read as the one open in the preview. */
function previewKey(p: GitPreview | null): string | undefined {
  if (!p) return undefined
  switch (p.kind) {
    case "partial":
      return `${p.staged ? "staged" : "unstaged"}:${p.file}`
    case "conflict":
      return `unstaged:${p.file}`
    case "commit":
      return `commit:${p.sha}`
    case "stash":
      return `stash:${p.stash.sha}`
    case "pull":
      return `pull:${p.number}`
    case "workflow":
      return `workflow:${p.id}`
    case "diff":
      return `${p.subtitle?.startsWith("staged") ? "staged" : "unstaged"}:${p.title}`
    default:
      return undefined
  }
}

/**
 * The glyph of what a tab of the middle column holds — the edit pencil, the
 * commit on its line, the branch, GitHub's own mark — in the location blue
 * while it is the one open (§3), so four words in one grey are found by their
 * marks before they are read.
 */
function TabGlyph({ children }: { children: React.ReactNode }) {
  return (
    <span
      aria-hidden
      className="flex text-muted-foreground in-data-[state=active]:text-brand [&_svg]:size-3.5"
    >
      {children}
    </span>
  )
}

/** A view of the middle column, filling it as the list it holds did. */
const PANEL = "flex min-h-0 flex-1 flex-col focus-ring-inset"
