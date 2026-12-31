"use client"

import { PromptDialog } from "@/components/prompt-dialog"
import { useEffect, useRef, useState } from "react"
import {
  ArrowLeftRight,
  CloudDownload,
  CloudUpload,
  Cross,
  GitTag,
  Pencil,
  Plus,
  Trash,
} from "@/components/icons"
import { get, post } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import { matchesRefName, refNameMatcher } from "@/lib/git-refs"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useSessionState } from "@/lib/view-state"
import { SourceBranch, SourceMerge } from "@/components/git/glyphs"
import type { GitBranch, GitMatchPlan, GitRepo, GitResult, GitTag as GitTagType } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { AheadBehind } from "@/components/git/ahead-behind"
import { GitExplain } from "@/components/git/help"
import { MatchOriginBody, matchPlanIsEmpty } from "@/components/git/match-origin"

import type { GitPreview } from "@/components/git/preview-panel"
import type { GitRun } from "@/components/git/run"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { SearchInput } from "@/components/search-input"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { VerbActions, type Verb } from "@/components/verbs"
import { overlayOpen } from "@/components/workspace/keys"

type BranchesPanelProps = {
  repoPath: string
  head: Pick<GitRepo, "branch" | "detached" | "empty">
  busy?: string
  canControl: boolean
  canDestruct: boolean
  run: GitRun
  confirm: (req: ConfirmRequest) => void
  onSelect: (p: GitPreview) => void
  onChanged: () => void
}

/**
 * Branches and tags: the names in this repository, and what to do with them.
 *
 * Local branches first, with the facts a decision needs on the row — current,
 * merged (safe to delete), gone (its remote branch was deleted, the state a
 * branch is left in after its pull request merges) — then the remote ones,
 * then the tags. Switching is offered only for local branches: checking a
 * remote one out directly lands in a detached HEAD, which is precisely the
 * state a newcomer cannot get out of, so a remote branch offers "check out"
 * instead, which makes a local branch that tracks it. A branch behind its
 * remote is brought up to date as it is switched to, from either row, because
 * arriving on a stale copy of it is never what the click meant.
 *
 * "Match origin" is the whole-repository version of the row verbs, for the
 * server whose list is hundreds of finished branches: it reads what it would
 * do, says so, and does it in one go (see gitx.MatchRemote).
 *
 * Every other verb sits behind one menu, by name: merge into
 * the current branch, compare, rename, delete here, delete on the remote.
 * Force delete is a separate item because the safe delete refuses to lose
 * unmerged commits and the force one exists to override exactly that.
 *
 * The search box at the top narrows all three lists by name, where History's
 * stands on its tab, so Ctrl/⌘+F finds either. It filters what is already
 * here rather than asking git again, and it is remembered per repository:
 * the panel remounts on every switch, which would otherwise empty the box
 * the moment the branch it found was checked out, and one repository's
 * `feat/` would hide every branch of the next.
 *
 * After a verb, the keyboard lands on the row it was about (`landAfter`).
 */
export function BranchesPanel({
  repoPath,
  head,
  busy,
  canControl,
  canDestruct,
  run,
  confirm,
  onSelect,
  onChanged,
}: BranchesPanelProps) {
  const [creating, setCreating] = useState<"branch" | "tag" | null>(null)
  const [editing, setEditing] = useState<{ branch: GitBranch; upstream: boolean }>()
  const [matching, setMatching] = useState(false)
  const current = (!head.detached && head.branch) || "HEAD"
  const [search, setSearch] = useSessionState(`git.${repoPath}.branches.search`, "")
  const searchBox = useRef<HTMLInputElement>(null)
  // A name made here that the search would hide lets go of the search, so
  // what was just made is on screen rather than nowhere.
  const reveal = (name: string) => setSearch((query) => (matchesRefName(name, query) ? query : ""))
  const branches = usePoll(
    (signal) => get<GitBranch[]>("/git/branches", { path: repoPath }, signal),
    0,
    [repoPath],
  )
  const tags = usePoll((signal) => get<GitTagType[]>("/git/tags", { path: repoPath }, signal), 0, [
    repoPath,
  ])
  const root = useRef<HTMLDivElement>(null)
  useLanding(repoPath, { branches: branches.lastSuccess, tags: tags.lastSuccess }, root)
  const land = (read: LandingRead, name?: string) => landAfter(repoPath, read, name)
  const q = { path: repoPath }
  const refresh = () => {
    branches.refresh()
    tags.refresh()
    onChanged()
  }

  // Cancel closes the create row the keyboard was in: back to its opener.
  const cancel = (kind: "branch" | "tag") => {
    setCreating(null)
    requestAnimationFrame(() => {
      const active = document.activeElement
      if (!active || active === document.body)
        root.current?.querySelector<HTMLElement>(`[data-create="${kind}"]`)?.focus()
    })
  }

  const act = (label: string, path: string, body: unknown, landOn?: string) => {
    if (landOn !== undefined) land("branches", landOn)
    void run(label, () => post<GitResult>(path, body, { query: q }))
      .then(refresh)
      .catch(() => undefined)
  }

  // Fetches first: the plan is only as true as the refs it is read from, and a
  // branch deleted on the remote a minute ago is the reason this was clicked.
  const matchRemote = async () => {
    setMatching(true)
    try {
      await post<GitResult>("/git/fetch", undefined, { query: { ...q, prune: true } })
      const plan = await get<GitMatchPlan>("/git/match-remote", q)
      refresh()
      if (plan.blocked) {
        notify.error(`Cannot match ${plan.remote || "a remote"}`, plan.blocked)
      } else if (matchPlanIsEmpty(plan)) {
        notify.success(`Already matches ${plan.remote}`)
      } else {
        confirmMatch(plan)
      }
    } catch (err) {
      notify.error("Could not read the remote", err)
    } finally {
      setMatching(false)
    }
  }

  const confirmMatch = (plan: GitMatchPlan) => {
    let discard = false
    confirm({
      title: `Match ${plan.remote}`,
      confirmLabel: `Match ${plan.remote}`,
      description: <MatchOriginBody plan={plan} onDiscardChange={(chosen) => (discard = chosen)} />,
      action: async () => {
        land("branches")
        const res = await post<GitResult>(
          "/git/match-remote",
          { discard: discard ? plan.unique.map(({ name, head }) => ({ name, head })) : [] },
          { query: q },
        )
        notify.success(`Matched ${plan.remote}`, { description: res.output })
        refresh()
        return "reported"
      },
    })
  }

  const remove = (b: GitBranch, force: boolean) =>
    confirm({
      title: `${force ? "Force delete" : "Delete"} branch ${b.name}`,
      confirmLabel: force ? "Force delete" : "Delete",
      description: force ? (
        <p className="text-destructive">
          Deletes <span className="font-id">{b.name}</span> even if it has commits that exist
          nowhere else. Those commits may become unreachable.
        </p>
      ) : (
        <p>
          Deletes the local branch <span className="font-id">{b.name}</span>. Git refuses if it has
          commits not merged anywhere, so nothing is lost by accident.
        </p>
      ),
      action: async () => {
        land("branches")
        await post("/git/branch/delete", { ref: b.name, hard: force }, { query: q })
        refresh()
      },
    })

  const removeRemote = (remote: string, name: string) =>
    confirm({
      title: `Delete ${name} on ${remote}`,
      confirmLabel: "Delete on remote",
      description: (
        <p>
          Removes the branch <span className="font-id">{name}</span> from{" "}
          <span className="font-id">{remote}</span>. Everyone who fetches will see it gone. The
          commits stay on the remote until it prunes them, and in any local branch that has them.
        </p>
      ),
      action: async () => {
        land("branches")
        await post("/git/branch/delete-remote", { remote, ref: name }, { query: q })
        refresh()
      },
    })

  const removeTag = (t: GitTagType) =>
    confirm({
      title: `Delete tag ${t.name}`,
      confirmLabel: "Delete tag",
      description: (
        <p>
          Removes the tag here. The commit it named is untouched, and a copy already pushed stays on
          the remote.
        </p>
      ),
      action: async () => {
        land("tags")
        await post("/git/tag/delete", { name: t.name }, { query: q })
        refresh()
      },
    })

  const localVerbs = (b: GitBranch): Verb[] => {
    const verbs: Verb[] = []
    if (!b.current) {
      verbs.push({
        key: "compare",
        label: `Compare with ${current}`,
        icon: ArrowLeftRight,
        run: () => onSelect({ kind: "compare", base: current, head: b.name }),
      })
    }
    if (canControl) {
      if (!b.current && !b.worktree) {
        verbs.push({
          key: "merge",
          label: `Merge into ${current}`,
          icon: SourceMerge,
          disabled: !!busy,
          run: () =>
            confirm({
              title: `Merge ${b.name} into ${current}`,
              confirmLabel: "Merge",
              description: (
                <p>
                  Every commit on <span className="font-id">{b.name}</span> that{" "}
                  <span className="font-id">{current}</span> lacks is brought in. A conflict pauses
                  the merge so you can resolve it in Changes and continue.
                </p>
              ),
              action: async () => {
                land("branches", b.name)
                await run(`Merged ${b.name}`, () =>
                  post<GitResult>(
                    "/git/operation/start",
                    { operation: "merge", ref: b.name },
                    { query: q },
                  ),
                )
                refresh()
              },
            }),
        })
      }
      verbs.push({
        key: "rename",
        label: "Rename",
        icon: Pencil,
        disabled: !!busy || !!b.worktree,
        run: () => setEditing({ branch: b, upstream: false }),
      })
      verbs.push({
        key: "upstream",
        label: "Set upstream",
        icon: ArrowLeftRight,
        disabled: !!busy,
        run: () => setEditing({ branch: b, upstream: true }),
      })
      if (b.upstream)
        verbs.push({
          key: "untrack",
          label: "Stop tracking upstream",
          icon: SourceBranch,
          disabled: !!busy,
          run: () => act("Upstream removed", "/git/upstream", { name: b.name, ref: "" }),
        })
    }
    if (canDestruct && !b.current && !b.worktree) {
      verbs.push(
        {
          key: "delete",
          label: "Delete branch",
          icon: Trash,
          danger: true,
          run: () => remove(b, false),
        },
        {
          key: "force",
          label: "Force delete",
          icon: Trash,
          danger: true,
          run: () => remove(b, true),
        },
      )
      if (b.upstream && !b.gone) {
        const [remote, ...rest] = b.upstream.split("/")
        verbs.push({
          key: "remote",
          label: `Delete on ${remote}`,
          icon: Cross,
          danger: true,
          run: () => removeRemote(remote, rest.join("/")),
        })
      }
    }
    return verbs
  }

  const remoteVerbs = (b: GitBranch): Verb[] => {
    const verbs: Verb[] = [
      {
        key: "compare",
        label: `Compare with ${current}`,
        icon: ArrowLeftRight,
        run: () => onSelect({ kind: "compare", base: current, head: b.name }),
      },
    ]
    if (canDestruct && b.remoteName && b.local) {
      verbs.push({
        key: "remote",
        label: `Delete on ${b.remoteName}`,
        icon: Trash,
        danger: true,
        run: () => removeRemote(b.remoteName!, b.local!),
      })
    }
    return verbs
  }

  const tagVerbs = (t: GitTagType): Verb[] => {
    const verbs: Verb[] = []
    if (t.commit) {
      verbs.push({
        key: "show",
        label: "Show the commit",
        icon: SourceBranch,
        run: () => onSelect({ kind: "commit", sha: t.commit! }),
      })
    }
    if (canControl) {
      verbs.push({
        key: "push",
        label: "Push this tag",
        icon: CloudUpload,
        disabled: !!busy,
        run: () => act(`Pushed ${t.name}`, "/git/push/tags", { ref: t.name }),
      })
    }
    if (canDestruct) {
      verbs.push({
        key: "delete",
        label: "Delete tag",
        icon: Trash,
        danger: true,
        run: () => removeTag(t),
      })
    }
    return verbs
  }

  if (branches.error) return <ErrorState error={branches.error} className="m-3" />
  // While the list is read, the box and the verbs already stand where they
  // will, and the rows land under them rather than pushing them down (D11).
  // A checkout with no commits has no branch or tag to search, and says so
  // before the list does, so its box is not drawn only to go.
  const loading = branches.loading && !branches.data

  const local = branches.data?.filter((b) => !b.remote) ?? []
  const remote = branches.data?.filter((b) => b.remote) ?? []
  const localByName = new Map(local.map((b) => [b.name, b]))
  const matchTarget = remote.some((b) => b.remoteName === "origin")
    ? "origin"
    : remote[0]?.remoteName
  const tagList = tags.data ?? []
  // Only the rows are narrowed: what a verb needs (the local branch behind a
  // remote row, the remote Match is offered for) is read from the whole list.
  const searching = search.trim().length > 0
  const matches = refNameMatcher(search)
  const shownLocal = local.filter((b) => matches(b.name))
  const shownRemote = remote.filter((b) => matches(b.name))
  const shownTags = tagList.filter((t) => matches(t.name))
  // The tags are read beside the branches, so a remembered search waits for
  // them before saying nothing matches; a matching tag would arrive after it.
  const nothingMatches =
    searching &&
    !(tags.loading && !tags.data) &&
    shownLocal.length + shownRemote.length + shownTags.length === 0
  const searchable =
    (loading && !head.empty) || searching || local.length + remote.length + tagList.length > 0

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      {searchable && (
        <div className="flex shrink-0 items-center px-2 py-1.5">
          {/* Applied after a short pause, not on every key: each value
              redraws every row, and a checkout of thousands of branches
              took a second a letter. */}
          <SearchInput
            ref={searchBox}
            dense
            data-workspace-search
            stopEscape
            value={search}
            onApply={setSearch}
            debounceMs={200}
            placeholder="Search branches and tags…"
            aria-label="Search branches and tags by name"
            containerClassName="min-w-0 flex-1 sm:w-auto"
          />
        </div>
      )}
      {canControl && (
        <BranchVerbsBar
          busy={!!busy}
          creating={creating !== null}
          match={canDestruct ? matchTarget : undefined}
          matching={matching}
          pushTags={tagList.length > 0}
          onCreate={setCreating}
          onMatch={() => void matchRemote()}
          onPushTags={() => act("Pushed tags", "/git/push/tags", {})}
        />
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        {creating === "branch" && (
          <CreateBranchRow
            busy={!!busy}
            branches={branches.data ?? []}
            onCancel={() => cancel("branch")}
            onCreate={(name, from) => {
              land("branches", name)
              void run(`Created ${name}`, () =>
                post<GitResult>("/git/branch", { ref: name, from }, { query: q }),
              )
                .then(() => {
                  setCreating(null)
                  reveal(name)
                  refresh()
                })
                .catch(() => undefined)
            }}
          />
        )}
        {creating === "tag" && (
          <CreateTagRow
            busy={!!busy}
            onCancel={() => cancel("tag")}
            onCreate={(name, message) => {
              land("tags", name)
              void run(`Tagged ${name}`, () =>
                post<GitResult>("/git/tag", { name, message }, { query: q }),
              )
                .then(() => {
                  setCreating(null)
                  reveal(name)
                  refresh()
                })
                .catch(() => undefined)
            }}
          />
        )}

        {loading ? (
          <LoadingRows className="p-3" rows={6} />
        ) : (
          <>
            {nothingMatches && (
              <NothingMatches
                onClear={() => {
                  setSearch("")
                  // The button goes with the state it stands in.
                  searchBox.current?.focus()
                }}
              />
            )}

            {/* Under a search a group with nothing in it is left out, rather
                than saying the repository has none. */}
            {(!searching || shownLocal.length > 0) && (
              <GroupLabel label="Local" explain="branch" count={shownLocal.length} />
            )}
            <ul className="divide-y divide-hairline px-1.5">
              {shownLocal.map((b) => (
                <LocalBranchRow
                  key={b.name}
                  branch={b}
                  busy={busy}
                  canControl={canControl}
                  verbs={localVerbs(b)}
                  onSwitch={() =>
                    act(
                      `Switched to ${b.name}`,
                      "/git/checkout",
                      { ref: b.name, update: updates(b) },
                      b.name,
                    )
                  }
                />
              ))}
              {local.length === 0 && !searching && (
                <EmptyNote as="li" dense>
                  No local branches yet.
                </EmptyNote>
              )}
            </ul>

            {shownRemote.length > 0 && (
              <>
                <GroupLabel label="Remote" explain="remote" count={shownRemote.length} />
                <ul className="divide-y divide-hairline px-1.5">
                  {shownRemote.map((b) => {
                    const mine = b.local ? localByName.get(b.local) : undefined
                    return (
                      <RemoteBranchRow
                        key={b.name}
                        branch={b}
                        mine={mine}
                        busy={busy}
                        canControl={canControl}
                        verbs={remoteVerbs(b)}
                        onCheckOut={() =>
                          act(
                            `Checked out ${b.local}`,
                            "/git/checkout",
                            mine
                              ? { ref: mine.name, from: b.name, update: true }
                              : { ref: b.name, local: b.local },
                            b.local,
                          )
                        }
                      />
                    )
                  })}
                </ul>
              </>
            )}

            {(!searching || shownTags.length > 0) && (
              <GroupLabel label="Tags" explain="tag" count={shownTags.length} />
            )}
            {tags.error && <ErrorState error={tags.error} className="m-3" />}
            <ul className="divide-y divide-hairline px-1.5">
              {shownTags.map((t) => (
                <TagRow key={t.name} tag={t} verbs={tagVerbs(t)} onSelect={onSelect} />
              ))}
              {tagList.length === 0 && !tags.loading && !searching && (
                <li className="px-1.5 py-3 text-hint text-muted-foreground">
                  No tags. A tag pins a name to one commit — a release, say.
                </li>
              )}
            </ul>

            {local.length === 0 && remote.length === 0 && !searching && (
              <EmptyState className="m-2" icon={SourceBranch} title="No branches" />
            )}
          </>
        )}
      </div>

      {editing && (
        <BranchPrompt
          {...editing}
          onClose={() => setEditing(undefined)}
          onSubmit={async (name) => {
            const ref = editing.branch.name
            if (editing.upstream) {
              await run("Upstream updated", () =>
                post<GitResult>("/git/upstream", { name: ref, ref: name }, { query: q }),
              )
            } else {
              land("branches", name)
              await run(`Renamed to ${name}`, () =>
                post<GitResult>("/git/branch/rename", { ref, name }, { query: q }),
              )
              reveal(name)
            }
            refresh()
          }}
        />
      )}
    </div>
  )
}

function BranchPrompt({
  branch,
  upstream,
  onClose,
  onSubmit,
}: {
  branch: GitBranch
  upstream: boolean
  onClose: () => void
  onSubmit: (value: string) => Promise<void>
}) {
  const initial = upstream ? (branch.upstream ?? "") : branch.name
  return (
    <PromptDialog
      open
      mono
      refusal="git refused"
      onOpenChange={(open) => !open && onClose()}
      title={`${upstream ? "Set upstream for" : "Rename"} ${branch.name}`}
      label={upstream ? "Upstream branch" : "New name"}
      initial={initial}
      requireChange
      placeholder={upstream ? "origin/main" : undefined}
      hint={upstream ? "Fetch first if the remote branch is new." : undefined}
      verb={upstream ? "Set upstream" : "Rename"}
      onSubmit={onSubmit}
    />
  )
}

/** Which list a landing waits for, the branches' or the tags'. */
type LandingRead = "branches" | "tags"
type Landing = { read: LandingRead; name?: string; since: number; until: number }

/**
 * Where the keyboard goes after a verb here: the row it was about, once a
 * read made after it has drawn the list, else the search box.
 *
 * The control the verb was pressed on rarely outlives it. The panel is keyed
 * on the head (`repo-workspace.tsx`), so a switch, a check out or a merge
 * draws it again from nothing; a branch made, renamed or deleted is a row
 * gained or lost, and the create row or the dialog's opener goes with it.
 * The keyboard was left on nothing, and the next Tab started at the top of
 * the window. So the verb says where to land, by checkout, and the landing
 * outlives the panel that set it, for the one drawn in its place.
 *
 * It only ever takes the keyboard from nothing, never from where it is, and
 * not while a dialog or menu is still up (its own hand-back goes first). The
 * reader's next key or press ends the wait, and so does half a minute.
 */
const landings = new Map<string, Landing>()

function landAfter(repoPath: string, read: LandingRead, name?: string) {
  const landing = { read, name, since: Date.now(), until: performance.now() + 30_000 }
  landings.set(repoPath, landing)
  // Set from inside the press that ran the verb, so it is the next one that ends it.
  const end = () => {
    if (landings.get(repoPath) === landing) landings.delete(repoPath)
    window.removeEventListener("keydown", end, true)
    window.removeEventListener("pointerdown", end, true)
  }
  window.addEventListener("keydown", end, true)
  window.addEventListener("pointerdown", end, true)
}

/**
 * A panel's part in a landing: once its list has been read since the verb,
 * it watches for a few seconds for the keyboard to fall to nothing (the old
 * row unmounting, a dialog's opener gone) and then takes it. A panel drawn
 * again in its place does the same with its own first read.
 */
function useLanding(
  repoPath: string,
  read: Record<LandingRead, number | undefined>,
  root: React.RefObject<HTMLDivElement | null>,
) {
  const { branches, tags } = read
  useEffect(() => {
    const landing = landings.get(repoPath)
    const at = landing?.read === "tags" ? tags : branches
    if (!landing || at === undefined || at < landing.since) return
    const stop = performance.now() + 5000
    let frame = 0
    const watch = () => {
      const now = performance.now()
      if (landings.get(repoPath) !== landing || now > landing.until || now > stop) return
      const active = document.activeElement
      if (!overlayOpen() && (!active || active === document.body)) {
        const by = landing.read === "tags" ? "data-tag" : "data-branch"
        const row =
          landing.name === undefined
            ? null
            : root.current?.querySelector<HTMLElement>(`[${by}="${CSS.escape(landing.name)}"]`)
        const target = row ?? root.current?.querySelector<HTMLElement>("[data-workspace-search]")
        if (target) {
          if (row) row.tabIndex = -1
          target.focus({ preventScroll: true })
          target.scrollIntoView({ block: "nearest" })
          return
        }
      }
      frame = requestAnimationFrame(watch)
    }
    watch()
    return () => cancelAnimationFrame(frame)
  }, [repoPath, branches, tags, root])
}

/**
 * The verbs over the lists: New branch and New tag, then the whole
 * repository's, Match its remote and Push tags. Drawn while the list is read,
 * so the rows land under it rather than pushing it down.
 */
function BranchVerbsBar({
  busy,
  creating,
  match,
  matching,
  pushTags,
  onCreate,
  onMatch,
  onPushTags,
}: {
  busy: boolean
  /** A create row is open: New branch and New tag wait for it. */
  creating: boolean
  /** The remote Match is offered for, when the account may delete. */
  match?: string
  matching: boolean
  pushTags: boolean
  onCreate: (kind: "branch" | "tag") => void
  onMatch: () => void
  onPushTags: () => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 px-2 py-1.5">
      <Button
        size="xs"
        variant="outline"
        disabled={busy || creating}
        data-create="branch"
        onClick={() => onCreate("branch")}
      >
        <Plus className="size-3" />
        New branch
      </Button>
      <Button
        size="xs"
        variant="outline"
        disabled={busy || creating}
        data-create="tag"
        onClick={() => onCreate("tag")}
      >
        <GitTag className="size-3" />
        New tag
      </Button>
      <span className="flex-1" />
      {match && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy || matching}
              pending={matching}
              onClick={onMatch}
            >
              <CloudDownload className="size-3" />
              {`Match ${match}`}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {`Update every branch to ${match} and delete the ones it no longer has. Shows you what first.`}
          </TooltipContent>
        </Tooltip>
      )}
      {pushTags && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="xs" variant="ghost" disabled={busy} onClick={onPushTags}>
              <CloudUpload className="size-3" />
              Push tags
            </Button>
          </TooltipTrigger>
          <TooltipContent>Publish every local tag to the remote</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}

// Only a branch that can fast-forward: one with commits of its own would stop
// at the merge and say so after the switch, which reads as a failure.
function updates(b: GitBranch): boolean {
  return b.behind > 0 && b.ahead === 0 && !b.gone
}

/** A local branch: its mark, its name and state, its last commit, and Switch. */
function LocalBranchRow({
  branch: b,
  busy,
  canControl,
  onSwitch,
  verbs,
}: {
  branch: GitBranch
  busy?: string
  canControl: boolean
  onSwitch: () => void
  verbs: Verb[]
}) {
  return (
    <li
      data-branch={b.name}
      className="min-w-0 scroll-mt-8 focus-ring-inset focus-visible:rounded-lg"
    >
      <div className="group flex min-w-0 items-center gap-2 rounded-lg py-1.5 pl-1.5 transition-colors hover:bg-row-hover">
        {/* The branch's mark says what it is before its name is read:
          the one checked out in the success hue, one whose work is
          merged as the merge in the merged hue, one whose upstream is
          gone in red. */}
        {!b.current && b.merged && !b.gone ? (
          <SourceMerge aria-hidden className="size-4 shrink-0 text-pull-merged" />
        ) : (
          <SourceBranch
            aria-hidden
            className={cn(
              "size-4 shrink-0",
              b.current
                ? "text-success"
                : b.gone
                  ? "text-destructive"
                  : b.worktree
                    ? "text-warning"
                    : "text-muted-foreground",
            )}
          />
        )}
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-1.5">
            <span className={cn("truncate font-id text-xs", b.current && "font-semibold")}>
              {b.name}
            </span>
            {b.current && <Tag tone="success">current</Tag>}
            {b.gone && <Tag tone="danger">gone</Tag>}
            {!b.current && b.merged && !b.gone && <Tag>merged</Tag>}
            {b.worktree && <Tag tone="warning">in use</Tag>}
          </p>
          <p
            className="flex min-w-0 items-center gap-1.5 text-micro text-muted-foreground"
            title={b.worktree ?? b.subject}
          >
            {b.worktree ? (
              <span className="truncate">checked out in {b.worktree}</span>
            ) : (
              <>
                {/* Tracking the same name on origin is the normal case
                  and says nothing; an upstream under another name is
                  worth the room. */}
                {b.upstream && b.upstream !== `origin/${b.name}` && (
                  <span className="max-w-[50%] min-w-0 truncate font-id text-muted-foreground">
                    {b.upstream}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate">{b.subject}</span>
                {b.at && <span className="shrink-0 whitespace-nowrap">{relativeTime(b.at)}</span>}
              </>
            )}
          </p>
        </div>
        <AheadBehind ahead={b.ahead} behind={b.behind} />
        {canControl && !b.current && !b.worktree && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="xs"
                variant="ghost"
                disabled={!!busy}
                className="shrink-0"
                onClick={onSwitch}
              >
                {updates(b) ? "Switch and update" : "Switch"}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {updates(b)
                ? `Check out ${b.name} and bring it up to ${b.upstream}`
                : `Check out ${b.name}`}
            </TooltipContent>
          </Tooltip>
        )}
        <VerbActions verbs={verbs} reveal />
      </div>
    </li>
  )
}

/**
 * A remote branch, with Check out where it can land: on the local branch that
 * tracks it (`mine`), or on a new one.
 */
function RemoteBranchRow({
  branch: b,
  mine,
  busy,
  canControl,
  onCheckOut,
  verbs,
}: {
  branch: GitBranch
  mine?: GitBranch
  busy?: string
  canControl: boolean
  onCheckOut: () => void
  verbs: Verb[]
}) {
  return (
    <li className="min-w-0">
      <div className="group flex min-w-0 items-center gap-2 rounded-lg py-1.5 pl-1.5 text-muted-foreground transition-colors hover:bg-row-hover">
        <CloudDownload aria-hidden className="size-4 shrink-0 opacity-60" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-id text-xs">{b.name}</p>
          {b.subject && (
            <p className="truncate text-micro">
              {b.subject}
              {b.at ? ` · ${relativeTime(b.at)}` : ""}
            </p>
          )}
        </div>
        {canControl && b.local && !mine?.current && !mine?.worktree && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="xs"
                variant="ghost"
                disabled={!!busy}
                className="shrink-0"
                onClick={onCheckOut}
              >
                Check out
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {mine
                ? `Switch to your ${b.local} and bring it up to ${b.name}`
                : `Make a local ${b.local} that tracks ${b.name}, and switch to it`}
            </TooltipContent>
          </Tooltip>
        )}
        <VerbActions verbs={verbs} reveal />
      </div>
    </li>
  )
}

/** No branch or tag answers the search, and the way back to all of them. */
function NothingMatches({ onClear }: { onClear: () => void }) {
  return (
    <EmptyState
      className="m-2"
      icon={SourceBranch}
      title="No branch or tag matches"
      description="Try another part of the name, or clear the search."
      action={
        <Button size="sm" variant="outline" onClick={onClear}>
          Clear the search
        </Button>
      }
    />
  )
}

/** A tag: its name, which opens the commit it names, and that commit. */
function TagRow({
  tag: t,
  verbs,
  onSelect,
}: {
  tag: GitTagType
  verbs: Verb[]
  onSelect: (p: GitPreview) => void
}) {
  return (
    <li data-tag={t.name} className="min-w-0 scroll-mt-8 focus-ring-inset focus-visible:rounded-lg">
      <div className="group flex min-w-0 items-center gap-2 rounded-lg py-1.5 pl-1.5 transition-colors hover:bg-row-hover">
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              disabled={!t.commit}
              onClick={() => t.commit && onSelect({ kind: "commit", sha: t.commit })}
              className="min-h-6 min-w-6 truncate text-left font-id text-xs focus-ring-inset hover:underline pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            >
              {t.name}
            </button>
            {t.annotated && <Tag>annotated</Tag>}
          </p>
          <p className="truncate text-micro text-muted-foreground" title={t.message}>
            {t.commit ? <span className="font-mono">{t.commit}</span> : null}
            {t.message ? ` · ${t.message}` : ""}
            {t.at ? ` · ${relativeTime(t.at)}` : ""}
          </p>
        </div>
        <VerbActions verbs={verbs} reveal />
      </div>
    </li>
  )
}

function GroupLabel({ label, explain, count }: { label: string; explain: string; count: number }) {
  return (
    <div className="sticky top-0 z-raised flex h-8 items-center gap-1.5 bg-card px-3">
      <span className="eyebrow">{label}</span>
      <span className="numeric text-hint text-muted-foreground">{count}</span>
      <GitExplain name={explain} />
    </div>
  )
}

/**
 * The create row: a name, where it starts from, and Enter. It is a row in the
 * list rather than a dialog because a branch is made a dozen times a day and
 * a modal for a dozen-times-a-day thing is a modal that gets in the way.
 */
function CreateBranchRow({
  busy,
  branches,
  onCancel,
  onCreate,
}: {
  busy: boolean
  branches: GitBranch[]
  onCancel: () => void
  onCreate: (name: string, from: string) => void
}) {
  const [name, setName] = useState("")
  const [from, setFrom] = useState("HEAD")
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.focus(), [])
  return (
    <form
      className="flex flex-wrap items-center gap-1.5 px-2 py-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) onCreate(name.trim(), from === "HEAD" ? "" : from)
      }}
    >
      <Input
        ref={ref}
        value={name}
        disabled={busy}
        spellCheck={false}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        placeholder="New branch name"
        aria-label="New branch name"
        className="h-7 min-w-0 flex-1 font-id text-xs sm:h-7"
      />
      <Select
        value={from}
        onValueChange={setFrom}
        size="sm"
        className="h-7 w-36 text-xs sm:h-7"
        aria-label="Start from"
      >
        <SelectItem value="HEAD">from here</SelectItem>
        {branches.map((b) => (
          <SelectItem key={b.name} value={b.name} className="font-id text-xs">
            {b.name}
          </SelectItem>
        ))}
      </Select>
      <Button type="submit" size="xs" variant="outline" disabled={busy || !name.trim()}>
        Create
      </Button>
      <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  )
}

function CreateTagRow({
  busy,
  onCancel,
  onCreate,
}: {
  busy: boolean
  onCancel: () => void
  onCreate: (name: string, message: string) => void
}) {
  const [name, setName] = useState("")
  const [message, setMessage] = useState("")
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.focus(), [])
  return (
    <form
      className="flex flex-wrap items-center gap-1.5 px-2 py-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) onCreate(name.trim(), message.trim())
      }}
    >
      <Input
        ref={ref}
        value={name}
        disabled={busy}
        spellCheck={false}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        placeholder="v1.0.0"
        aria-label="Tag name"
        className="h-7 w-32 font-id text-xs sm:h-7"
      />
      <Input
        value={message}
        disabled={busy}
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        placeholder="Message (optional — makes it annotated)"
        aria-label="Tag message"
        className="h-7 min-w-0 flex-1 text-xs sm:h-7"
      />
      <Button type="submit" size="xs" variant="outline" disabled={busy || !name.trim()}>
        Tag HEAD
      </Button>
      <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  )
}
