"use client"

import Link from "next/link"
import { useMemo } from "react"
import { ShieldCheck } from "@/components/icons"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { ForgeFace, ShortSha } from "@/components/git/marks"
import { PullStateMark } from "@/components/git/pull-state"
import { Markdown } from "@/components/markdown"
import { Section } from "@/components/section"
import { EmptyNote } from "@/components/state"
import { Status, type DotTone } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Skeleton } from "@/components/ui/skeleton"
import { OverviewFailed, RepoAbout, useViewHref } from "@/components/github/repo/overview-about"
import type { RunTone } from "@/components/github/repo/model"
import { commitChecks, readmeAddresses } from "@/components/github/repo/readme-model"
import { useReadAgain, useRepo } from "@/components/github/repo/shared"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { useNow } from "@/hooks/use-now"
import { get } from "@/lib/api"
import { ago, timestamp } from "@/lib/format"
import type {
  GitHubCommit,
  GitHubCommitPage,
  GitHubPullPage,
  GitHubReadme,
  GitHubRunPage,
} from "@/lib/github-types"
import type { GitRepo } from "@/lib/types"
import { cn } from "@/lib/utils"

/** As many as each list on the Overview shows; its view has the rest. */
const SHOWN = 5

/**
 * A repository, read top down in the order it is asked about: what it is,
 * what changed lately and whether its checks pass, what waits on the
 * reader, whether it is on this server, and its README.
 *
 * Two columns from `lg`: the main one is the recent commits on the default
 * branch (each with how its checks stand), the open pull requests and the
 * README; beside it, About (the description and the facts that have a
 * value), the checkout on this server and the languages. Below `lg` (a
 * phone, a tablet beside the sidebar) the side column comes first, as
 * GitHub's own app puts it: what a repository is, before a README that may
 * run for screens.
 *
 * It opened on a picture of the repository wired to its checkouts and
 * worktrees until 11 Dec 2026, and the README sat in a framed card headed by
 * the last commit. The operator asked for it "clean" and without the
 * picture, as the container page's Overview was redrawn (#696): sections
 * that are a title and a hairline, rows of one height, every reading in
 * words. What you may do here, which closed the main column, is the Access
 * view's.
 *
 * It holds still while it is read (D11), with any repository's numbers. The
 * side column is one height before and after its reads land: About is the
 * repository's own, the checkout one row, and Languages is drawn only for a
 * repository GitHub gave a language. The main column's lists are as long as
 * the repository makes them, so it is drawn top down: each section stands
 * once the one above it has its final shape, and nothing drawn ever moves.
 * Every read starts at once, so in practice they appear together. How each
 * commit's checks stand is a mark in its row, which takes no room of its own
 * (it was a Checks section of each workflow's last run, which was there or
 * not, and as long as the workflows, above the main column on a phone).
 *
 * Each section says its own failure in one line with Try again. The page's
 * Refresh (`round`) reads them all again with what is drawn kept up.
 */
export function RepoOverview({
  checkouts,
  checkoutsLoading,
  checkoutsFailed,
  onClone,
}: {
  checkouts: GitRepo[]
  checkoutsLoading: boolean
  /** Local Git's list could not be read: what it says, and asking again. */
  checkoutsFailed?: { retry: () => void }
  onClone: () => void
}) {
  const { commits, pulls, readme, runs } = useOverviewReads()
  return (
    <div
      data-slot="github-repo-overview"
      className="grid min-w-0 gap-10 pb-6 @3xl/reading:grid-cols-[minmax(0,1fr)_18rem] @3xl/reading:gap-x-12 @5xl/reading:gap-x-16"
    >
      <RepoAbout
        checkouts={checkouts}
        checkoutsLoading={checkoutsLoading}
        checkoutsFailed={checkoutsFailed}
        onClone={onClone}
        className="@3xl/reading:col-start-2 @3xl/reading:row-start-1"
      />
      <div className="flex min-w-0 flex-col gap-10 @3xl/reading:col-start-1 @3xl/reading:row-start-1">
        <RecentCommits read={commits} runs={runs.data?.runs} />
        {landed(commits) && <OpenPulls read={pulls} />}
        {landed(commits) && landed(pulls) && <Readme read={readme} />}
      </div>
    </div>
  )
}

/** A read has its final shape: an answer, or its failure in one line. */
function landed(read: PollState<unknown>) {
  return read.data !== undefined || read.error !== undefined
}

/**
 * The main column's reads, all started together when the Overview opens so
 * that drawing it top down never waits on one read to begin the next.
 */
function useOverviewReads() {
  const { repo, path, round } = useRepo()
  const commits = usePoll(
    (signal) =>
      get<GitHubCommitPage>(path("/commits"), { sha: repo.defaultBranch, page: 1 }, signal),
    0,
    [repo.fullName, repo.defaultBranch],
  )
  const pulls = usePoll(
    (signal) => get<GitHubPullPage>(path("/pulls"), { state: "open", page: 1 }, signal),
    0,
    [repo.fullName],
  )
  const readme = usePoll((signal) => get<GitHubReadme>(path("/readme"), undefined, signal), 0, [
    repo.fullName,
    repo.defaultBranch,
  ])
  // The runs on the default branch, for each commit's checks; a repository
  // without Actions, or a read GitHub refused, marks nothing.
  const runs = usePoll(
    (signal) =>
      get<GitHubRunPage>(path("/actions/runs"), { branch: repo.defaultBranch, page: 1 }, signal),
    0,
    [repo.fullName, repo.defaultBranch],
  )
  useReadAgain(round, commits.refresh)
  useReadAgain(round, pulls.refresh)
  useReadAgain(round, readme.refresh)
  useReadAgain(round, runs.refresh)
  return { commits, pulls, readme, runs }
}

/** One commit row's box, its ghost's too, so the list holds still when it lands. */
const COMMIT_ROW = "flex h-14 min-w-0 items-center gap-3"

/**
 * The last few commits on the default branch: who, the subject's first line
 * (GitHub's page of the commit), when, how its checks stand, and whether
 * GitHub verified it.
 */
function RecentCommits({
  read,
  runs,
}: {
  read: PollState<GitHubCommitPage>
  runs?: GitHubRunPage["runs"]
}) {
  const href = useViewHref()
  const now = useNow(60_000)
  const commits = read.data?.commits.slice(0, SHOWN)
  return (
    <Section
      title="Recent commits"
      link={{ href: href("commits"), label: "All commits" }}
      className="animate-rise"
    >
      <div data-slot="github-recent-commits" className="min-w-0">
        {commits ? (
          commits.length === 0 ? (
            <EmptyNote>No commits yet.</EmptyNote>
          ) : (
            <ul className="min-w-0 divide-y divide-hairline" aria-label="Recent commits">
              {commits.map((commit) => (
                <CommitRow key={commit.sha} commit={commit} runs={runs} now={now} />
              ))}
            </ul>
          )
        ) : read.error ? (
          <OverviewFailed what="commits" onRetry={read.refresh} />
        ) : (
          <ul aria-hidden className="min-w-0 divide-y divide-hairline">
            {Array.from({ length: SHOWN }, (_, index) => (
              <li key={index} data-slot="skeleton" className={COMMIT_ROW}>
                <Skeleton className="size-8 shrink-0 rounded-md" />
                <span className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-2/3" />
                  <Skeleton className="h-3 w-32" />
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  )
}

const CHECK_DOT: Record<RunTone, DotTone> = {
  success: "running",
  danger: "danger",
  warning: "warning",
  notice: "notice",
  neutral: "stopped",
}

function CommitRow({
  commit,
  runs,
  now,
}: {
  commit: GitHubCommit
  runs?: GitHubRunPage["runs"]
  now: number
}) {
  const href = useViewHref()
  const who = commit.author.login ?? commit.author.name
  const subject = commit.message.split("\n")[0]
  const at = commit.author.date
  const checks = runs ? commitChecks(runs, commit.sha) : undefined
  return (
    <li data-slot="github-commit-row" className={COMMIT_ROW}>
      <ForgeFace
        login={who}
        provider={commit.author.login ? "github" : undefined}
        size="sm"
        className="shrink-0"
      />
      <span className="min-w-0 flex-1">
        <a
          href={commit.htmlUrl}
          rel="noopener noreferrer"
          title={commit.message}
          className="block truncate rounded-sm text-body leading-5 font-medium focus-ring hover:underline"
        >
          {subject}
        </a>
        <span className="flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
          <span className="truncate">{who}</span>
          {at && (
            <>
              <span className="text-faint">·</span>
              <time dateTime={at} title={timestamp(at)} className="numeric shrink-0">
                {ago(new Date(at).getTime(), now)}
              </time>
            </>
          )}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-3 text-hint text-muted-foreground">
        {checks && (
          // The worst of the commit's runs, opening its workflow in Actions;
          // each workflow's own word is in the tooltip.
          <Link
            href={href("actions", { workflow: String(checks.run.workflowId) })}
            title={checks.says}
            aria-label={`Checks: ${checks.says}`}
            data-slot="github-commit-checks"
            className="rounded-sm text-hint focus-ring hover:text-foreground"
          >
            <Status tone={CHECK_DOT[checks.tone]} label={checks.word} />
          </Link>
        )}
        {commit.verified && (
          <ShieldCheck aria-label="Verified signature" className="size-3.5 text-success" />
        )}
        <ShortSha sha={commit.sha} className="max-sm:hidden" />
      </span>
    </li>
  )
}

/**
 * The open pull requests, the few GitHub lists first, each a card that opens
 * it in the Pull requests view. None open is one quiet line, and the section
 * stays.
 */
function OpenPulls({ read }: { read: PollState<GitHubPullPage> }) {
  const href = useViewHref()
  const now = useNow(60_000)
  const all = read.data?.pulls
  const pulls = all?.slice(0, SHOWN)
  return (
    <Section
      title="Pull requests"
      count={all?.length ? `${all.length}${read.data?.hasMore ? "+" : ""} open` : undefined}
      link={{ href: href("pulls"), label: "All" }}
      className="animate-rise"
    >
      <div data-slot="github-open-pulls" className="min-w-0">
        {pulls ? (
          pulls.length === 0 ? (
            <EmptyNote>No open pull requests.</EmptyNote>
          ) : (
            <ChoiceList aria-label="Open pull requests">
              {pulls.map((pull) => (
                <ChoiceRow
                  key={pull.number}
                  href={href("pulls", { pull: String(pull.number) })}
                  leading={
                    <PullStateMark pull={{ state: pull.state, draft: pull.draft, merged: false }} />
                  }
                  verb={`Open pull request #${pull.number}`}
                  title={
                    <>
                      <span className="numeric text-muted-foreground">#{pull.number}</span>{" "}
                      {pull.title}
                    </>
                  }
                  description={
                    <>
                      {pull.author} ·{" "}
                      <span className="font-mono">
                        {pull.head.ref} → {pull.base.ref}
                      </span>{" "}
                      ·{" "}
                      <span className="numeric" title={timestamp(pull.updatedAt)}>
                        {ago(new Date(pull.updatedAt).getTime(), now)}
                      </span>
                    </>
                  }
                  trailing={pull.draft ? <Tag>draft</Tag> : undefined}
                />
              ))}
            </ChoiceList>
          )
        ) : read.error ? (
          <OverviewFailed what="pull requests" onRetry={read.refresh} />
        ) : (
          <ChoiceListSkeleton rows={2} mark={false} lines={2} />
        )}
      </div>
    </Section>
  )
}

/** The README's least height while it is read (§11); nothing is drawn under it. */
const README_WAITING = "min-h-64"

/**
 * The README, headed by its file's name and drawn on this product's ladder.
 * Its pictures and links beside it are made whole as the renderer reads them
 * (`readmeAddresses`), so a screenshot in the repository is drawn and a link
 * to `docs/` goes to GitHub, and its links open in this tab as the page's
 * others do. Every state that is not a README is one line; one too long to
 * read here says so with the way to it on GitHub.
 */
function Readme({ read }: { read: PollState<GitHubReadme> }) {
  const { repo } = useRepo()
  const data = read.data
  const name = data?.found ? (data.path ?? "README") : "README"
  const resolve = useMemo(
    () => readmeAddresses(repo.fullName, repo.defaultBranch, data?.path),
    [repo.fullName, repo.defaultBranch, data?.path],
  )
  const onGitHub = data?.htmlUrl ? (
    <a
      href={data.htmlUrl}
      rel="noopener noreferrer"
      className="rounded-sm font-medium text-foreground focus-ring hover:underline"
    >
      on GitHub
    </a>
  ) : (
    "on GitHub"
  )
  return (
    <Section title={<span className="font-mono">{name}</span>} className="animate-rise">
      <div
        aria-label="README"
        data-slot="github-readme"
        className={cn("min-w-0", !data && README_WAITING)}
      >
        {data?.found && data.content ? (
          <>
            <Markdown source={data.content} resolve={resolve} repoUrl={repo.htmlUrl} sameTab />
            {data.truncated && (
              <p className="pt-4 text-body text-muted-foreground">The rest is {onGitHub}.</p>
            )}
          </>
        ) : data?.found && data.truncated ? (
          <p className="text-body text-muted-foreground">
            The README is too long to read here; it is {onGitHub}.
          </p>
        ) : data?.found ? (
          <p className="text-body text-muted-foreground">{data.path ?? "The README"} is empty.</p>
        ) : data ? (
          <p className="text-body text-muted-foreground">No README yet.</p>
        ) : read.error ? (
          <OverviewFailed what="README" onRetry={read.refresh} />
        ) : (
          <div aria-hidden className="space-y-3">
            <Skeleton className="h-7 w-1/3" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-24 w-full rounded-lg" />
          </div>
        )}
      </div>
    </Section>
  )
}
