"use client"

import { useState } from "react"
import { useSearchParams } from "next/navigation"
import { GitBranch, ShieldCheck } from "@/components/icons"
import { SourceCommit } from "@/components/git/glyphs"
import { ForgeFace, ShortSha } from "@/components/git/marks"
import { Pane, PaneHeader } from "@/components/panel"
import { PaneBar, paneShown } from "@/components/phone-panes"
import { ResizeHandle } from "@/components/resize-handle"
import { Stale } from "@/components/stale"
import { EmptyNote, ErrorState } from "@/components/state"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { VerbMenu } from "@/components/verbs"
import {
  COMMITS_HEAD,
  CommitsRowsSkeleton,
  RepoBranchesPane,
  branchHref,
} from "@/components/github/repo/branches"
import { ShowMore, useOpenParam, usePages, useRepo } from "@/components/github/repo/shared"
import { useSideColumn } from "@/components/github/repo/side-column"
import { useCopy } from "@/hooks/use-copy"
import { useNow } from "@/hooks/use-now"
import { ApiError } from "@/lib/api"
import { ago, timestamp } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { GitHubCommit, GitHubCommitPage } from "@/lib/github-types"

type Stop = "branches" | "commits"
const SIDE = { base: 300, min: 220, max: 480 }
/** What the history is never squeezed below by branches dragged wide, as a list workbench's read. */
const HISTORY_MIN = 360

// Keep the signature and Copy out of the subject when a narrow pane
// leaves too little room for the author and date beside them.
const COMMIT_ROW = "h-14 @max-xs/tool:h-auto @max-xs/tool:min-h-24"

/**
 * Branches and Commits as one workbench, the way Local Git draws a
 * checkout's history beside its branches: the branches as a side column the
 * reader can widen, the picked branch's history beside it. They were two
 * views until 0.9.22, and the Commits view picked its branch from a select
 * that said nothing of the branches themselves.
 *
 * The picked branch is the address's `?branch=` (the default branch without
 * one), pushed, so Back steps back through the branches pressed. On a phone
 * one pane at a time over a bar: Commits first, Branches first for the old
 * `?tab=branches` address, and a press on a branch shows its history.
 */
export function RepoCommitsWorkbench() {
  const { repo } = useRepo()
  const search = useSearchParams()
  const [param, setParam] = useOpenParam("branch")
  const branch = param || repo.defaultBranch
  const [shown, setShown] = useState<Stop>(() =>
    search.get("tab") === "branches" ? "branches" : "commits",
  )
  const { rowRef, side, most, resize, resetWidth } = useSideColumn(
    "github.repo.branches",
    SIDE,
    HISTORY_MIN,
  )

  // The default branch is the address without `?branch=`, so picking it (or
  // landing on it once the picked one is deleted) drops the parameter rather
  // than writing `?branch=main`.
  const pick = (name: string) => {
    if (name !== branch) setParam(name === repo.defaultBranch ? null : name)
    setShown("commits")
  }

  return (
    <>
      <div ref={rowRef} className="flex min-h-0 flex-1">
        <Pane
          flush
          aria-label="Branches"
          className={cn(
            "relative @max-split/tool:flex-1 @split/tool:w-(--side) @split/tool:shrink-0 @split/tool:border-r @split/tool:border-hairline",
            paneShown(shown === "branches", "tool"),
          )}
          style={{ "--side": `${side}px` } as React.CSSProperties}
        >
          <RepoBranchesPane picked={branch} onPick={pick} />
          <ResizeHandle
            side="left"
            label="Branches width"
            value={side}
            min={SIDE.min}
            max={most}
            onChange={resize}
            onReset={resetWidth}
            className="absolute inset-y-0 -right-1 z-sticky lg:hidden @split/tool:block"
          />
        </Pane>
        <Pane
          flush
          aria-label="Commits"
          className={cn("min-w-0 flex-1", paneShown(shown === "commits", "tool"))}
        >
          <CommitsPane key={branch} branch={branch} onDefault={() => pick(repo.defaultBranch)} />
        </Pane>
      </div>
      <PaneBar
        until="tool"
        label="Commits"
        stops={[
          { key: "branches", label: "Branches", icon: <GitBranch /> },
          { key: "commits", label: "Commits", icon: <SourceCommit /> },
        ]}
        active={shown}
        onPick={setShown}
      />
    </>
  )
}

/**
 * Whether a history's read failed because there is no such branch: GitHub's
 * 404 for a name it does not know (deleted, or a link from before it was),
 * or the backend's 400 for one that is not a name at all. Try again cannot
 * help either.
 */
function noSuchBranch(error: Error | undefined) {
  return error instanceof ApiError && (error.code === "github_not_found" || error.status === 400)
}

/**
 * One branch's history, newest first: the first line of each message (the
 * whole of it on hover), who wrote it and when, whether GitHub verified its
 * signature, and the sha to copy. A row is the commit's link on GitHub.
 * Thirty at a time, **Show older** for the next.
 */
function CommitsPane({ branch, onDefault }: { branch: string; onDefault: () => void }) {
  const { repo, path, round } = useRepo()
  const now = useNow(60_000)
  const pages = usePages<GitHubCommit, GitHubCommitPage>(
    path("/commits"),
    { sha: branch },
    (p) => p.commits,
    { round, keepRows: true },
  )
  // A read again that finds the branch gone (deleted on GitHub since) is not
  // a last reading to keep: Try again cannot help, so it says so as a first read does.
  const gone =
    branch !== repo.defaultBranch &&
    noSuchBranch(pages.items.length === 0 ? pages.error : pages.stale)
  return (
    <>
      <PaneHeader className={COMMITS_HEAD}>
        <h2 className="min-w-0 flex-1 truncate font-mono text-body font-semibold" title={branch}>
          {branch}
        </h2>
        <VerbMenu
          label={`More for ${branch}'s history`}
          verbs={[
            {
              key: "github",
              label: "Open on GitHub",
              icon: GitBranch,
              href: branchHref(repo.htmlUrl, branch, "commits"),
            },
          ]}
        />
      </PaneHeader>
      <Stale
        form="strip"
        error={gone ? undefined : pages.stale}
        subject="the commits"
        onRetry={pages.reload}
      />
      <div className="min-h-0 flex-1 scroll-pb-3 overflow-y-auto">
        {gone ? (
          <EmptyNote
            data-slot="github-no-branch"
            action={{ label: `Show ${repo.defaultBranch}`, onClick: onDefault }}
          >
            No branch <span className="font-mono">{branch}</span>.
          </EmptyNote>
        ) : pages.error && pages.items.length === 0 ? (
          <ErrorState error={pages.error} onRetry={pages.reload} retryable className="m-3" />
        ) : pages.loading && pages.items.length === 0 ? (
          <CommitsRowsSkeleton rows={10} rowClass={COMMIT_ROW} />
        ) : pages.items.length === 0 ? (
          <EmptyNote dense>No commits on {branch}.</EmptyNote>
        ) : (
          <ul
            aria-label={`Commits on ${branch}`}
            data-slot="github-commits"
            className="min-w-0 divide-y divide-hairline"
          >
            {pages.items.map((commit) => (
              <CommitRow key={commit.sha} commit={commit} now={now} />
            ))}
          </ul>
        )}
        <div className="pb-3 @max-xs/tool:compact-toolbar">
          {!gone && <ShowMore pages={pages} label="Show older" />}
        </div>
      </div>
    </>
  )
}

function CommitRow({ commit, now }: { commit: GitHubCommit; now: number }) {
  const subject = commit.message.split("\n")[0]
  const when = commit.author.date ?? commit.committer?.date
  const who = commit.author.login ?? commit.author.name
  return (
    <li
      data-sha={commit.sha}
      className={cn(
        "group relative flex min-w-0 items-center gap-3 px-3 transition-colors hover:bg-row-hover",
        COMMIT_ROW,
        "@max-xs/tool:grid @max-xs/tool:compact-toolbar @max-xs/tool:grid-cols-[minmax(0,1fr)_auto] @max-xs/tool:gap-y-0 @max-xs/tool:py-1.5",
      )}
    >
      <ForgeFace
        login={who}
        provider={commit.author.login ? "github" : undefined}
        size="md"
        className="@max-xs/tool:hidden"
      />
      {/* The row is the commit's link; the sha and the mark sit above its stretched box. */}
      <a
        href={commit.htmlUrl}
        rel="noopener noreferrer"
        title={commit.message}
        className="min-w-0 flex-1 rounded-sm focus-ring-inset after:absolute after:inset-0 @max-xs/tool:col-span-full"
      >
        <span className="block truncate text-body font-medium @max-xs/tool:line-clamp-2 @max-xs/tool:wrap-anywhere @max-xs/tool:whitespace-normal">
          {subject}
        </span>
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
          <span className="truncate">{who}</span>
          {when && (
            <>
              <span className="text-faint">·</span>
              <span className="numeric shrink-0" title={timestamp(when)}>
                {ago(Date.parse(when), now)}
              </span>
            </>
          )}
        </span>
      </a>
      {commit.verified && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="relative inline-flex shrink-0 items-center text-success">
              <ShieldCheck aria-label="Verified signature" className="size-3.5" />
            </span>
          </TooltipTrigger>
          <TooltipContent>Verified signature</TooltipContent>
        </Tooltip>
      )}
      <CopySha sha={commit.sha} />
    </li>
  )
}

/** The short sha as a press that copies the whole one, answering where it stands. */
function CopySha({ sha }: { sha: string }) {
  const { copy, copied } = useCopy()
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : `Copy ${sha.slice(0, 7)}`}
      title={copied ? "Copied" : "Copy the sha"}
      onClick={() => void copy(sha)}
      className="relative inline-flex shrink-0 rounded-sm focus-ring @max-xs/tool:col-start-2 pointer-coarse:min-h-11 pointer-coarse:items-center"
    >
      <ShortSha sha={sha} className={cn(copied && "text-success")} />
    </button>
  )
}
