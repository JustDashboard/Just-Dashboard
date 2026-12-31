"use client"

import { useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { useSessionState } from "@/lib/view-state"
import { Plus, RefreshClockwise } from "@/components/icons"
import { get } from "@/lib/api"
import { plural } from "@/lib/format"
import {
  assignPulls,
  byUrgency,
  forgeRepository,
  repositoryFolders,
  shelve,
  splitWorktrees,
  type RepoShelf,
} from "@/lib/git-repos"
import type { GitPullRequest, GitPullRequestSummary, GitRepo } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { useGitHubAccount } from "@/hooks/use-github"
import { closeRepo, openRepoPull, useQuerySelection } from "@/hooks/use-query-selection"
import { Page, PageContext, WORKBENCH_WAITING } from "@/components/page"
import { IdentityHeader } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { Status } from "@/components/status-dot"
import { SearchInput } from "@/components/search-input"
import { ListToolbar } from "@/components/toolbar"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { GroupRule } from "@/components/choice-row"
import { CloneDialog } from "@/components/git/clone-dialog"
import { GitHubAccountControl } from "@/components/git/github-account"
import { SourceBranch, SourceRepository } from "@/components/git/glyphs"
import { ForgeFace } from "@/components/git/marks"
import { REPO_GRID, RepoCard } from "@/components/git/repo-card"
import { RepoWorkspace } from "@/components/git/repo-workspace"
import { useCheckoutRemoval } from "@/components/git/remove-checkout"
import { IconAction } from "@/components/icon-action"
import { InstallHandoff } from "@/components/install-handoff"
import { WorktreeSection } from "@/components/git/worktree-list"
import { ProductGlyph, hostProduct } from "@/components/product-logo"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Button } from "@/components/ui/button"

type Filter = "all" | "dirty" | "behind" | "ahead" | "detached" | "pulls" | "worktrees"

const FILTER_LABEL: Record<Filter, string> = {
  all: "All",
  dirty: "Uncommitted",
  behind: "Behind",
  ahead: "Unpushed",
  detached: "Detached",
  pulls: "Pull requests",
  worktrees: "Worktrees",
}

/** The search box matches a pull request by its number ("#12", "12") or by a word of its title. */
function matchesPull(pull: GitPullRequest, needle: string): boolean {
  const digits = needle.replace(/^#/, "")
  if (/^\d+$/.test(digits)) return String(pull.number).startsWith(digits)
  return pull.title.toLowerCase().includes(needle)
}

/**
 * The account a shelf belongs to, drawn as itself: its picture on github.com,
 * the forge's own mark elsewhere — the way the deploy chooser draws the
 * identity a repository is cloned through. A host that is no product's gets
 * nothing here and its name in the rule's detail instead.
 */
function ShelfMark({ shelf }: { shelf: RepoShelf }) {
  if (!shelf.host) return null
  if (shelf.host === "github.com" && shelf.owner) {
    return <ForgeFace login={shelf.owner} provider="github" size="xs" />
  }
  const product = hostProduct(shelf.host)
  return product ? <ProductGlyph id={product} /> : null
}

/** What the checkouts wait for, worst first, as the page's one state. */
function Standing({ repos }: { repos: GitRepo[] }) {
  const having = (what: (repo: GitRepo) => boolean) => repos.filter(what).length
  const conflicts = having((repo) => repo.conflicts > 0)
  if (conflicts > 0) return <Status tone="danger" label={`${conflicts} with conflicts`} />
  const dirty = having((repo) => repo.dirty)
  const behind = having((repo) => repo.behind > 0)
  if (dirty > 0 || behind > 0) {
    const waiting = [dirty > 0 && `${dirty} uncommitted`, behind > 0 && `${behind} behind`]
    return <Status tone="warning" label={waiting.filter(Boolean).join(", ")} />
  }
  const ahead = having((repo) => repo.ahead > 0)
  if (ahead > 0) return <Status tone="notice" label={`${ahead} unpushed`} />
  return <Status tone="running" label="clean" />
}

/**
 * The repositories on this server, and which of them need something.
 *
 * The page opens on its name line: what the checkouts wait for, how many there
 * are and where they are kept, then the one command, which adds another. The
 * line stands while they are read and when git itself is missing.
 *
 * The filter chips show the repository, uncommitted, behind and unpushed
 * counts that once occupied four tiles (§15 pass 2). Press a chip to see
 * the matching repositories. Conflicts, detached HEADs and uncommitted
 * work put a checkout ahead of a clean one on its shelf. Shelves that
 * need attention come first too.
 *
 * The checkouts are **shelved by where their code lives** — the account or
 * group their remote belongs to (`lib/git-repos.ts`), drawn as itself on the
 * rule — rather than listed worst-first under *Needs attention* and *Up to
 * date*, which is what shipped first. Two rules over one column of identical
 * rows said only whether each row was tidy: a reader looking for a product's
 * three checkouts found them split across the two groups, a repository
 * checked out twice (a clone and its worktree) drew the same pull request
 * twice, and a row the width of the page spent most of it on nothing. A
 * shelf's cards are a grid — `git/repo-card.tsx` says what a card is — and
 * each pull request is drawn once, on the checkout that is on its branch.
 * The shelves stay under a filter: they say *where*, which a chip does not.
 *
 * Linked worktrees are not shelf-mates of the checkout they belong to, nor
 * rows inside its card: they are one section under the shelves
 * (`splitWorktrees`, `worktree-list.tsx`), each naming its repository, and a
 * card counts its own. Inside the card a long list made every card in the
 * row as tall as the one with the most worktrees. The filters and the search
 * narrow the section as they narrow the shelves, and the Worktrees chip shows
 * it alone. Taking a checkout off the server — a worktree, or a
 * repository's folder for good — goes through `remove-checkout.tsx`, whose
 * one dialog the page holds.
 *
 * The cards are choices, not readings — every one is a checkout to enter —
 * so they carry the lit edge §16 gives to things you pick.
 *
 * The chosen repository lives in the address bar (`?repo=`), so the browser's
 * back button leaves the workspace and a link into a checkout can be shared
 * — the compose stack page and the file manager both link here that way. A
 * pull request opened from a card travels the same way (`?pull=`), written
 * in the same history entry as the checkout it belongs to.
 *
 * What GitHub says is waiting on each checkout comes from a second poll,
 * answered by each checkout's own owner through gh: it is switched on by the
 * server having git at all, not by the dashboard's own GitHub sign-in, since
 * the account that answers for `/srv/app` is whoever owns `/srv/app`.
 */
export default function GitPage() {
  const { can } = useAuth()
  const phone = usePhoneScreen()
  const [selected, select] = useQuerySelection("repo")
  const openedPull = useSearchParams().get("pull") ?? ""
  const [filter, setFilter] = useSessionState("git.query", "")
  const [state, setState] = useSessionState<Filter>("git.state", "all")
  const [cloning, setCloning] = useState(false)

  const repos = usePoll(
    (signal) => get<{ available: boolean; repos: GitRepo[] }>("/git/", undefined, signal),
    60000,
  )
  const github = useGitHubAccount()
  const summary = usePoll(
    (signal) => get<GitPullRequestSummary>("/git/pull-requests", undefined, signal),
    60000,
    [],
    { enabled: Boolean(repos.data?.available) },
  )

  const list = useMemo(() => repos.data?.repos ?? [], [repos.data])
  // Linked worktrees are listed in a section of their own, not as cards.
  const { cards, worktrees, counts: worktreeCounts } = useMemo(() => splitWorktrees(list), [list])
  const mains = useMemo(() => Object.fromEntries(cards.map((r) => [r.path, r])), [cards])
  // What each card draws: the summary with every request on one card only.
  const pullsByPath = useMemo(() => assignPulls(list, summary.data?.repos), [list, summary.data])
  const counts = useMemo(
    () => ({
      all: list.length,
      dirty: list.filter((r) => r.dirty).length,
      behind: list.filter((r) => r.behind > 0).length,
      ahead: list.filter((r) => r.ahead > 0).length,
      detached: list.filter((r) => r.detached).length,
      pulls: list.filter((r) => (pullsByPath[r.path]?.pulls.length ?? 0) > 0).length,
      worktrees: list.filter((r) => r.worktree).length,
    }),
    [list, pullsByPath],
  )
  // The GitHub read lands after the checkouts. Reserve the filter and its
  // widest possible count before it does, even when it wraps onto another row.
  const showPulls =
    counts.pulls > 0 || list.some((r) => forgeRepository(r.remote)?.host === "github.com")
  const waitingForPulls = !summary.data && !summary.error
  const removal = useCheckoutRemoval(() => {
    repos.refresh()
    summary.refresh()
  })

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    const openPulls = (r: GitRepo) => pullsByPath[r.path]?.pulls ?? []
    const matches = (r: GitRepo) => {
      if (state === "dirty" && !r.dirty) return false
      if (state === "behind" && r.behind === 0) return false
      if (state === "ahead" && r.ahead === 0) return false
      if (state === "detached" && !r.detached) return false
      if (state === "pulls" && openPulls(r).length === 0) return false
      if (state === "worktrees" && !r.worktree) return false
      if (!needle) return true
      return (
        r.name.toLowerCase().includes(needle) ||
        r.path.toLowerCase().includes(needle) ||
        r.branch.toLowerCase().includes(needle) ||
        openPulls(r).some((p) => matchesPull(p, needle))
      )
    }
    // The worktrees chip is the one state no repository card is in: it shows
    // the worktree section alone.
    return {
      cards: state === "worktrees" ? [] : cards.filter(matches).sort(byUrgency),
      worktrees: worktrees.filter(matches),
    }
  }, [cards, worktrees, filter, state, pullsByPath])
  const shelves = useMemo(() => shelve(visible.cards), [visible])

  // A selected repository takes the whole page: the working copy is a place to
  // work, not a panel to peek at, and it needs the room for the tree, the
  // changes and a diff side by side. Every hook above runs first so the branch
  // here never changes the hook order. Until the list arrives the workspace is
  // opened on what the address bar says, so a deep link never flashes the
  // list first.
  const active = selected ? list.find((r) => r.path === selected) : undefined
  if (selected && (active || !repos.data)) {
    return active ? (
      <RepoWorkspace
        // A different pull request in the address is a different view of
        // the workspace: it opens on that request, and remounting is how
        // the preview column follows a back or forward between two of them.
        key={`${active.path}:${openedPull}`}
        repo={active}
        checkouts={list}
        onBack={closeRepo}
        onRepoChanged={() => {
          repos.refresh()
          summary.refresh()
        }}
        onRepoRemoved={() => {
          closeRepo()
          repos.refresh()
          summary.refresh()
        }}
      />
    ) : (
      <Page fill="workspace">
        {/* Named while the list is read, as the workspace it opens on is. */}
        <PageContext title="Local Git" />
        <LoadingPanel rows={8} plain className={WORKBENCH_WAITING} />
      </Page>
    )
  }

  const narrowed = filter.trim().length > 0 || state !== "all"
  const canClone = can("service.control")

  const reading = !repos.data && !repos.error
  const missing = repos.data?.available === false
  const add = canClone && (
    <Button size="sm" onClick={() => setCloning(true)}>
      <Plus className="size-4" />
      Add repository
    </Button>
  )
  const folders = repositoryFolders(cards)

  return (
    <Workspace
      name="Repositories"
      refresh={() => {
        repos.refresh()
        summary.refresh()
      }}
      escape={() => {
        if (!filter && state === "all") return false
        setFilter("")
        setState("all")
        return true
      }}
    >
      <Page rise>
        <PageContext title="Local Git" />
        <IdentityHeader
          label="About Local Git"
          mark="git"
          fallback={SourceBranch}
          title="Local Git"
          loading={reading}
          state={
            reading ? (
              true
            ) : repos.error && !repos.data ? (
              <Status tone="warning" label="Not read" />
            ) : list.length > 0 ? (
              <Standing repos={list} />
            ) : undefined
          }
          facts={
            repos.data &&
            !missing && (
              <>
                <Fact>
                  {list.length > 0
                    ? plural(cards.length, "repository", "repositories")
                    : "no repositories"}
                </Fact>
                {folders.length > 0 && (
                  <Fact>
                    under{" "}
                    <span className="font-id">
                      {folders.length > 2
                        ? `${folders.slice(0, 2).join(", ")} +${folders.length - 2}`
                        : folders.join(" and ")}
                    </span>
                  </Fact>
                )}
              </>
            )
          }
          // The connected identity matters before a repository is chosen too.
          aside={
            !missing && (
              <GitHubAccountControl
                status={github}
                compact={phone && github.data?.available !== false ? "avatar" : undefined}
              />
            )
          }
          // With no repository the empty page's own command is the one.
          command={reading ? canClone : list.length > 0 && add}
          menu={
            <>
              <IconAction variant="outline" label="Rescan" onClick={() => repos.refresh()}>
                <RefreshClockwise className="size-4" />
              </IconAction>
              <WorkspaceHelp />
            </>
          }
        />

        {selected && repos.data && !active && (
          <ErrorState
            error={
              new Error(
                `${selected} is not a repository the dashboard can see. It may be outside the configured git roots, or it may have been removed.`,
              )
            }
          />
        )}
        {repos.error && <ErrorState error={repos.error} onRetry={repos.refresh} />}

        {missing && (
          <InstallHandoff
            pkg="git"
            products={["git"]}
            icon={SourceRepository}
            title="git is not installed on this host"
            description="Local Git reads and changes repositories with the server's own git. Once it is in, the ones under the configured roots appear here, and cloning one is a button."
            onInstalled={repos.refresh}
            phases={false}
          />
        )}

        {(reading || repos.data?.available) &&
          (repos.data && list.length === 0 ? (
            <EmptyState
              icon={SourceRepository}
              title="No repositories found"
              description="Nothing under the configured git roots. Clone one here, or set JD_GIT_ROOTS to point at where your projects live."
              action={add}
            />
          ) : (
            <div className="flex min-w-0 flex-col gap-5">
              {/* The filters stand on the page rather than inside a panel
                header: with the readings gone there is no block above the
                shelves for them to belong to, and the shelves are the whole
                page. */}
              <ListToolbar
                search={
                  <SearchInput
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    aria-label="Search local repositories"
                    placeholder="Filter by name, path, branch or pull request"
                    containerClassName="sm:w-88"
                    className="text-ellipsis"
                  />
                }
                chips={
                  <ChipStrip aria-label="Repository filters">
                    {(
                      ["all", "dirty", "behind", "ahead", "detached", "pulls", "worktrees"] as const
                    ).map((key) =>
                      key === "all" ||
                      key === state ||
                      counts[key] > 0 ||
                      (key === "pulls" && showPulls) ? (
                        <FilterChip
                          key={key}
                          selected={state === key}
                          disabled={key === "pulls" && !summary.data}
                          aria-busy={(key === "pulls" && waitingForPulls) || undefined}
                          onClick={() => setState(key)}
                          className={
                            key === "detached" && counts.detached > 0
                              ? "text-destructive hover:text-destructive"
                              : undefined
                          }
                        >
                          {FILTER_LABEL[key]}
                          <ChipCount>
                            {key === "pulls" ? (
                              <span
                                className="inline-block text-center"
                                style={{ minWidth: Math.max(2, String(list.length).length) + "ch" }}
                              >
                                {summary.data ? (
                                  counts.pulls
                                ) : (
                                  <span aria-hidden>{waitingForPulls ? "…" : "–"}</span>
                                )}
                              </span>
                            ) : reading ? (
                              <span aria-hidden>…</span>
                            ) : (
                              counts[key]
                            )}
                          </ChipCount>
                        </FilterChip>
                      ) : null,
                    )}
                  </ChipStrip>
                }
              />

              {reading || (state === "pulls" && waitingForPulls) ? (
                <LoadingPanel />
              ) : state === "pulls" && summary.error && !summary.data ? (
                <ErrorState error={summary.error} onRetry={summary.refresh} />
              ) : visible.cards.length === 0 && visible.worktrees.length === 0 ? (
                <EmptyState
                  icon={SourceRepository}
                  title="No repository matches"
                  description={narrowed ? "Clear the filter, or pick another state." : undefined}
                  action={
                    narrowed && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setFilter("")
                          setState("all")
                        }}
                      >
                        Clear filters
                      </Button>
                    )
                  }
                />
              ) : (
                shelves.map((shelf) => (
                  <section key={shelf.key || "local"} className="flex min-w-0 flex-col gap-2.5">
                    <GroupRule
                      label={shelf.label}
                      count={shelf.repos.length}
                      leading={<ShelfMark shelf={shelf} />}
                      // The host is said once: by the picture or the mark
                      // where it is a product's, in words where it is not.
                      detail={
                        shelf.owner && shelf.host && !hostProduct(shelf.host)
                          ? shelf.host
                          : undefined
                      }
                    />
                    <ul aria-label={shelf.label} className={REPO_GRID}>
                      {shelf.repos.map((repo, index) => (
                        <RepoCard
                          key={repo.path}
                          index={index}
                          repo={repo}
                          pulls={pullsByPath[repo.path]}
                          worktrees={worktreeCounts[repo.path]}
                          onOpen={select}
                          onOpenPull={openRepoPull}
                          onPullsChanged={summary.refresh}
                          onDelete={removal.deleteCheckout}
                        />
                      ))}
                    </ul>
                  </section>
                ))
              )}
              {visible.worktrees.length > 0 && (
                <WorktreeSection
                  worktrees={visible.worktrees}
                  mains={mains}
                  pulls={pullsByPath}
                  onOpen={select}
                  onOpenPull={openRepoPull}
                  onRemove={removal.removeWorktree}
                />
              )}
            </div>
          ))}

        {removal.dialog}
        <CloneDialog
          open={cloning}
          onOpenChange={setCloning}
          github={github.data}
          onDone={(path) => {
            repos.refresh()
            select(path)
          }}
        />
      </Page>
    </Workspace>
  )
}
