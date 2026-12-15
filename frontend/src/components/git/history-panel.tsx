"use client"

import { PromptDialog } from "@/components/prompt-dialog"
import { useEffect, useState } from "react"
import { useSessionState } from "@/lib/view-state"
import {
  ClockRewind,
  Copy,
  CornerUpLeft,
  Cross,
  Filter,
  GitTag,
  RotateCounterClockwise,
  Warning,
} from "@/components/icons"
import { get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import { copyText } from "@/lib/clipboard"
import { commitHeadline } from "@/lib/commit-faces"
import { relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import { SourceBranch } from "@/components/git/glyphs"
import { AuthorMark } from "@/components/git/marks"
import type { GitCommit, GitResult } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import type { ConfirmRequest } from "@/components/confirm-dialog"

import type { GitPreview } from "@/components/git/preview-panel"
import { RefTags } from "@/components/git/ref-tags"
import type { GitRun } from "@/components/git/run"
import { IconAction } from "@/components/icon-action"
import { SearchInput } from "@/components/search-input"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { VerbActions, type Verb } from "@/components/verbs"

const PAGE = 100

/**
 * The repository's history: every commit a click from its message and the
 * files it touched, searchable by what the message says, narrowable to one
 * file, and paged rather than capped — the two hundredth commit used to be
 * the last one anybody could reach.
 *
 * Each commit carries its verbs behind one menu, by name:
 * branch or tag from here, copy the id, cherry-pick or revert it, and — for
 * anyone with the destructive capability — undo the branch back to it. That
 * last one is the recoverable half of reset (mixed): the working tree is
 * never touched, so nothing is lost.
 */
export function HistoryPanel({
  repoPath,
  branch,
  file,
  onClearFile,
  busy,
  canControl,
  canDestruct,
  run,
  confirm,
  onSelect,
  active,
  onChanged,
}: {
  repoPath: string
  branch: string
  /** Narrow the history to one file's commits. */
  file?: string
  onClearFile: () => void
  busy?: string
  canControl: boolean
  canDestruct: boolean
  run: GitRun
  confirm: (req: ConfirmRequest) => void
  onSelect: (p: GitPreview) => void
  active?: string
  onChanged: () => void
}) {
  const [search, setSearch] = useSessionState("git.history.search", "")
  const [term, setTerm] = useState("")
  const [author, setAuthor] = useSessionState("git.history.author", "")
  const [authorTerm, setAuthorTerm] = useState("")
  // A filter somebody is using stays open whatever the button says.
  const [authorOpen, setAuthorOpen] = useState(false)
  const showAuthor = authorOpen || author.length > 0
  const [loadingMore, setLoadingMore] = useState(false)
  const [naming, setNaming] = useState<{ kind: "branch" | "tag"; commit: GitCommit } | null>(null)

  // Typing settles for a third of a second before it becomes a query — a
  // history search is a git process per keystroke otherwise.
  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(search.trim())
      setAuthorTerm(author.trim())
    }, 300)
    return () => clearTimeout(timer)
  }, [search, author])

  // The first page follows the query; the pages after it are appended by the
  // button and tagged with the query they belong to, so a query change shows
  // the skeleton rather than the previous query's tail.
  const first = usePoll(
    (signal) =>
      get<GitCommit[]>(
        "/git/log",
        {
          path: repoPath,
          limit: PAGE,
          search: term || undefined,
          author: authorTerm || undefined,
          file,
        },
        signal,
      ),
    0,
    [repoPath, term, authorTerm, file ?? ""],
  )
  const key = JSON.stringify([repoPath, term, authorTerm, file ?? ""])
  const [extra, setExtra] = useState<{ key: string; commits: GitCommit[]; exhausted: boolean }>()
  const tail = extra?.key === key ? extra : undefined
  const commits = first.data ? [...first.data, ...(tail?.commits ?? [])] : undefined
  const exhausted = first.data ? (tail ? tail.exhausted : first.data.length < PAGE) : false
  const error = first.error

  const loadMore = async () => {
    if (!commits) return
    setLoadingMore(true)
    try {
      const rows = await get<GitCommit[]>("/git/log", {
        path: repoPath,
        limit: PAGE,
        skip: commits.length,
        search: term || undefined,
        author: authorTerm || undefined,
        file,
      })
      setExtra((prev) => ({
        key,
        commits: [...(prev?.key === key ? prev.commits : []), ...rows],
        exhausted: rows.length < PAGE,
      }))
    } catch (err) {
      notify.error("Could not load older commits", err)
    } finally {
      setLoadingMore(false)
    }
  }

  const q = { path: repoPath }

  const resetTo = (c: GitCommit, hard: boolean) =>
    confirm({
      title: hard ? `Reset hard to ${c.short}` : `Undo commits back to ${c.short}`,
      confirmLabel: hard ? "Reset hard" : "Undo to here",
      description: hard ? (
        <p className="text-destructive">
          The branch moves back to <span className="font-mono">{c.short}</span> — “{c.subject}” —
          and every file is overwritten to match it. Commits after it and every uncommitted change
          are gone.
        </p>
      ) : (
        <div className="space-y-1.5">
          <p>
            The branch moves back to <span className="font-mono">{c.short}</span> — “{c.subject}”.
            Every commit after it is undone, but the changes they made stay in your working tree as
            edits you can re-commit or discard.
          </p>
          <p className="text-muted-foreground">Your files are not touched. Nothing is deleted.</p>
        </div>
      ),
      action: async (phrase) => {
        await post("/git/reset", { ref: c.sha, hard }, { confirm: phrase, query: q })
        onChanged()
      },
    })

  const verbsFor = (c: GitCommit, i: number): Verb[] => {
    const verbs: Verb[] = [
      {
        key: "copy",
        label: "Copy SHA",
        icon: Copy,
        run: () => void copyText(c.sha, "Commit id copied"),
      },
    ]
    if (canControl) {
      verbs.push(
        {
          key: "branch",
          label: "Branch from here",
          icon: SourceBranch,
          run: () => setNaming({ kind: "branch", commit: c }),
        },
        {
          key: "tag",
          label: "Tag this commit",
          icon: GitTag,
          run: () => setNaming({ kind: "tag", commit: c }),
        },
        {
          key: "cherry",
          label: `Cherry-pick onto ${branch}`,
          icon: CornerUpLeft,
          disabled: !!busy,
          run: () =>
            void run("Cherry-picked", () =>
              post<GitResult>(
                "/git/operation/start",
                { operation: "cherry-pick", ref: c.sha },
                { query: q },
              ),
            ).catch(() => undefined),
        },
        {
          key: "revert",
          label: "Revert this commit",
          icon: RotateCounterClockwise,
          disabled: !!busy,
          run: () =>
            confirm({
              title: `Revert ${c.short}`,
              confirmLabel: "Revert",
              description: (
                <p>
                  A new commit is recorded that undoes “{c.subject}”. Nothing is rewritten. If the
                  undo clashes with later changes, resolve the conflicts in Changes and continue.
                </p>
              ),
              action: async () => {
                await run("Reverted", () =>
                  post<GitResult>(
                    "/git/operation/start",
                    { operation: "revert", ref: c.sha },
                    { query: q },
                  ),
                )
              },
            }),
        },
      )
    }
    // Undoing to the current tip is a no-op, so it is offered only below it.
    if (canDestruct && i > 0 && !file && !term && !authorTerm) {
      verbs.push(
        {
          key: "undo",
          label: "Undo to here, keep changes",
          icon: ClockRewind,
          danger: true,
          run: () => resetTo(c, false),
        },
        {
          key: "hard",
          label: "Reset hard to here",
          icon: Warning,
          danger: true,
          run: () => resetTo(c, true),
        },
      )
    }
    return verbs
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-hairline px-2 py-1.5">
        <SearchInput
          dense
          data-workspace-search
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search commits…"
          aria-label="Search commit messages"
          containerClassName="min-w-0 flex-1 sm:w-auto"
        />
        <IconAction
          label="Filter by author"
          aria-pressed={showAuthor}
          className={cn(showAuthor && "bg-accent text-foreground")}
          onClick={() => setAuthorOpen((open) => !open)}
        >
          <Filter />
        </IconAction>
      </div>
      {showAuthor && (
        <div className="flex shrink-0 items-center border-b border-hairline px-2 py-1.5">
          <SearchInput
            dense
            autoFocus={authorOpen}
            value={author}
            onChange={(e) => setAuthor(e.target.value)}
            placeholder="Author name or email…"
            aria-label="Filter commits by author"
            containerClassName="min-w-0 flex-1 sm:w-auto"
          />
        </div>
      )}
      {file && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-hairline bg-surface-header/60 px-3 py-1.5 text-hint text-muted-foreground">
          <span className="shrink-0">History of</span>
          <span className="min-w-0 flex-1 truncate font-mono text-foreground" title={file}>
            {file}
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label="Show the whole history"
            className="size-6 shrink-0 p-0 text-muted-foreground hover:text-foreground"
            onClick={onClearFile}
          >
            <Cross className="size-3.5" />
          </Button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        {error && <ErrorState error={error} className="m-3" />}
        {!commits && !error && <LoadingRows className="p-3" rows={6} />}
        {commits && commits.length === 0 && (
          <EmptyState
            className="m-3"
            icon={ClockRewind}
            title={term || file ? "No commits match" : "No commits yet"}
            description={
              term || file
                ? "Try another word, or clear the filter."
                : "Once you commit, every version shows up here."
            }
          />
        )}
        {commits && commits.length > 0 && (
          <ul className="animate-rise divide-y divide-hairline">
            {commits.map((c, i) => (
              <li
                key={c.sha}
                className={cn(
                  "group flex min-w-0 items-start gap-2.5 py-2.5 pr-1.5 pl-3 transition-colors hover:bg-row-hover",
                  active === `commit:${c.sha}` && "bg-accent",
                )}
              >
                {/* Who, by the face GitHub shows for them, then what. The rest of a
                    commit (its files, its size, its full id) is one press away in
                    the preview, and a row is read for these two. */}
                <AuthorMark name={c.author} email={c.email} size="md" className="mt-px" />
                <button
                  type="button"
                  aria-pressed={active === `commit:${c.sha}`}
                  onClick={() => onSelect({ kind: "commit", sha: c.sha, subject: c.subject, file })}
                  className="min-w-0 flex-1 text-left focus-ring-inset"
                >
                  <span
                    className={cn(
                      "block truncate text-body leading-snug",
                      c.isMerge ? "text-muted-foreground" : "font-medium",
                    )}
                    title={c.subject}
                  >
                    {commitHeadline(c.subject)}
                  </span>
                  <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
                    <span className="max-w-[9rem] min-w-0 truncate">{c.author}</span>
                    <span aria-hidden>·</span>
                    <span className="shrink-0 whitespace-nowrap">{relativeTime(c.at)}</span>
                    <RefTags
                      refs={c.refs}
                      landmarks
                      max={2}
                      className="ml-auto flex min-w-0 shrink items-center gap-1 overflow-hidden"
                    />
                  </span>
                </button>
                <VerbActions verbs={verbsFor(c, i)} reveal className="mt-0.5" />
              </li>
            ))}
          </ul>
        )}
        {commits && commits.length > 0 && !exhausted && (
          <div className="p-2">
            <Button
              size="sm"
              variant="outline"
              className="w-full"
              disabled={loadingMore}
              pending={loadingMore}
              onClick={() => void loadMore()}
            >
              Load older commits
            </Button>
          </div>
        )}
      </div>

      <PromptDialog
        refusal="git refused"
        mono
        open={naming?.kind === "branch"}
        onOpenChange={(o) => !o && setNaming(null)}
        title="Branch from this commit"
        label="Branch name"
        hint="Letters, digits, dots, dashes and slashes. You switch to it straight away."
        placeholder="fix/the-thing"
        facts={naming ? [{ label: "from", value: naming.commit.short, mono: true }] : undefined}
        verb="Create and switch"
        onSubmit={async (name) => {
          if (!naming) return
          await run(`Created ${name}`, () =>
            post<GitResult>("/git/branch", { ref: name, from: naming.commit.sha }, { query: q }),
          )
        }}
      />
      <PromptDialog
        refusal="git refused"
        mono
        open={naming?.kind === "tag"}
        onOpenChange={(o) => !o && setNaming(null)}
        title="Tag this commit"
        label="Tag name"
        hint="v1.2.0 is the usual shape. Tags are local until they are pushed."
        placeholder="v1.0.0"
        facts={naming ? [{ label: "at", value: naming.commit.short, mono: true }] : undefined}
        message={{
          label: "Message",
          hint: "With a message the tag records who made it and when — what a release wants. Leave it empty for a plain marker.",
          placeholder: "Release notes, or what this point is",
        }}
        verb="Create tag"
        onSubmit={async (name, message) => {
          if (!naming) return
          await run(`Tagged ${name}`, () =>
            post<GitResult>("/git/tag", { name, ref: naming.commit.sha, message }, { query: q }),
          )
        }}
      />
    </div>
  )
}
