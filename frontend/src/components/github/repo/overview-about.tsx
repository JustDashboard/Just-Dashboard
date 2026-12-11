"use client"

import Link from "next/link"
import { Download } from "@/components/icons"
import { Detail, DetailList } from "@/components/detail-list"
import { LanguageBar, LanguageList } from "@/components/git/languages"
import { BranchChip } from "@/components/git/marks"
import { LanguageMark } from "@/components/language-icon"
import { Section } from "@/components/section"
import { Status, type DotTone } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  languageShares,
  overviewCheckouts,
  overviewChecks,
} from "@/components/github/repo/readme-model"
import { runState, type RepoTab, type RunTone } from "@/components/github/repo/model"
import { LabelTag, useRepo } from "@/components/github/repo/shared"
import { usePoll } from "@/hooks/use-poll"
import { useNow } from "@/hooks/use-now"
import { get } from "@/lib/api"
import { ago, calendarDate, compactCount, plural, timestamp } from "@/lib/format"
import { githubRepoHref, localGitHref } from "@/lib/github"
import type { GitHubLanguages, GitHubRunPage } from "@/lib/github-types"
import type { GitRepo } from "@/lib/types"
import { cn } from "@/lib/utils"

/**
 * The Overview's side column, from `lg` beside the main one and first on a
 * phone: what the repository is (About), whether it is on this server, what
 * it is written in, and how its checks last ran on the default branch.
 *
 * Sections that may not be drawn at all (Languages when GitHub measured
 * nothing, Checks when there are no runs) come last, so the ones above them
 * never move.
 */
export function RepoAbout({
  checkouts,
  checkoutsLoading,
  onClone,
  className,
}: {
  checkouts: GitRepo[]
  checkoutsLoading: boolean
  onClone: () => void
  className?: string
}) {
  const { repo } = useRepo()
  return (
    <aside
      aria-label="About this repository"
      className={cn("flex min-w-0 flex-col gap-10", className)}
    >
      <About />
      <OnThisServer checkouts={checkouts} loading={checkoutsLoading} onClone={onClone} />
      <Languages key={repo.fullName} />
      <Checks />
    </aside>
  )
}

/**
 * What the repository is, as GitHub's About says it: the description, the
 * homepage, the topics, then the facts that have a value, one line each.
 * Its visibility and the reader's role are on the identity line above.
 */
function About() {
  const { repo } = useRepo()
  const now = useNow(60_000)
  const topics = repo.topics ?? []
  const pushed = repo.pushedAt ?? repo.updatedAt
  return (
    <Section title="About" className="animate-rise">
      <div data-slot="github-about" className="flex min-w-0 flex-col gap-4">
        {(repo.description || repo.homepage || topics.length > 0) && (
          <div className="flex min-w-0 flex-col gap-3">
            {repo.description && <p className="text-body text-pretty">{repo.description}</p>}
            {repo.homepage && (
              <a
                href={repo.homepage}
                rel="noopener noreferrer"
                className="min-w-0 truncate rounded-sm text-body font-medium text-brand focus-ring hover:underline"
              >
                {repo.homepage.replace(/^https?:\/\//, "").replace(/\/$/, "")}
              </a>
            )}
            {topics.length > 0 && (
              <div className="flex flex-wrap gap-1.5" aria-label="Topics">
                {topics.map((topic) => (
                  <LabelTag key={topic} label={{ name: topic, color: "" }} />
                ))}
              </div>
            )}
          </div>
        )}
        <DetailList size="body" className="numeric">
          <Detail label="Branch">
            <BranchChip branch={repo.defaultBranch} title="The default branch" />
          </Detail>
          {repo.language && (
            <Detail label="Language">
              <LanguageMark language={repo.language} />
            </Detail>
          )}
          {repo.stars > 0 && <Detail label="Stars">{compactCount(repo.stars)}</Detail>}
          {repo.forks > 0 && <Detail label="Forks">{compactCount(repo.forks)}</Detail>}
          {repo.settings.hasIssues && repo.openIssues > 0 && (
            <Detail label="Issues">{compactCount(repo.openIssues)} open</Detail>
          )}
          {repo.isTemplate && <Detail label="Template">yes</Detail>}
          {repo.parent && (
            <Detail label="Fork of">
              <a
                href={repo.parent.htmlUrl}
                rel="noopener noreferrer"
                className="block truncate rounded-sm font-mono focus-ring hover:underline"
              >
                {repo.parent.fullName}
              </a>
            </Detail>
          )}
          {repo.createdAt && (
            <Detail label="Created">
              <time dateTime={repo.createdAt} title={timestamp(repo.createdAt)}>
                {calendarDate(repo.createdAt)}
              </time>
            </Detail>
          )}
          {pushed && (
            <Detail label="Pushed">
              <time dateTime={pushed} title={timestamp(pushed)}>
                {ago(new Date(pushed).getTime(), now)}
              </time>
            </Detail>
          )}
        </DetailList>
      </div>
    </Section>
  )
}

/** One checkout row's box, its ghost's too. */
const CHECKOUT_ROW = "flex h-10 min-w-0 items-center gap-2"

/**
 * Where the repository is on this server: each checkout's folder, opening it
 * in Local Git, its branch, and its changes when it has some. The checkouts
 * come before their worktrees, and past a few worktrees the rest are one
 * line into Local Git, so the section never grows past a screen. None is one
 * line and **Clone**.
 */
function OnThisServer({
  checkouts,
  loading,
  onClone,
}: {
  checkouts: GitRepo[]
  loading: boolean
  onClone: () => void
}) {
  const { controlReason } = useRepo()
  const { shown, more } = overviewCheckouts(checkouts)
  return (
    <Section
      title="On this server"
      count={checkouts.length > 1 ? plural(checkouts.length, "checkout") : undefined}
      className="animate-rise"
    >
      <div data-slot="github-on-this-server" className="min-w-0">
        {loading ? (
          <div aria-hidden data-slot="skeleton" className={CHECKOUT_ROW}>
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-4 w-12" />
          </div>
        ) : checkouts.length === 0 ? (
          <div data-slot="github-no-checkout" className={cn(CHECKOUT_ROW, "justify-between")}>
            <p className="min-w-0 truncate text-body text-muted-foreground">No checkout yet.</p>
            {!controlReason && (
              <Button size="sm" variant="outline" onClick={onClone}>
                <Download className="size-3.5" />
                Clone
              </Button>
            )}
          </div>
        ) : (
          <ul className="min-w-0 divide-y divide-hairline" data-slot="github-checkouts">
            {shown.map((checkout) => (
              <li key={checkout.path} className={CHECKOUT_ROW}>
                <Link
                  href={localGitHref(checkout.path)}
                  title={checkout.worktree ? `A worktree of ${checkout.main}` : undefined}
                  className="min-w-0 truncate rounded-sm font-mono text-body focus-ring hover:underline"
                >
                  {checkout.path}
                </Link>
                <BranchChip
                  branch={checkout.branch}
                  detached={checkout.detached}
                  className="shrink-0"
                />
                {checkout.dirty && checkout.changes > 0 && (
                  <span className="numeric ml-auto shrink-0 text-hint text-warning">
                    {plural(checkout.changes, "change")}
                  </span>
                )}
              </li>
            ))}
            {more && (
              <li className={CHECKOUT_ROW}>
                <Link
                  href={localGitHref(more.main)}
                  className="min-w-0 truncate rounded-sm text-body text-muted-foreground focus-ring hover:text-foreground hover:underline"
                >
                  and {plural(more.count, "more worktree")}
                </Link>
              </li>
            )}
          </ul>
        )}
      </div>
    </Section>
  )
}

/**
 * What it is written in: GitHub's bar in Linguist's colours, and under it
 * the largest few by their own logos and shares, on one line so the section
 * is one height whatever the repository holds (the rest on hover). Not drawn once GitHub has
 * measured nothing; a read GitHub refused is one line with Try again.
 */
function Languages() {
  const { repo, path, round } = useRepo()
  const read = usePoll((signal) => get<GitHubLanguages>(path("/languages"), undefined, signal), 0, [
    repo.fullName,
    round,
  ])
  const shares = languageShares(read.data)
  if (read.data && shares.length === 0) return null
  return (
    <Section title="Languages" className="animate-rise">
      <div data-slot="github-languages" className="flex min-w-0 flex-col gap-3">
        {read.data ? (
          <>
            <LanguageBar languages={shares} className="h-2" />
            <LanguageList languages={shares} max={3} />
          </>
        ) : read.error ? (
          <OverviewFailed what="languages" onRetry={read.refresh} slot="github-languages-failed" />
        ) : (
          <div aria-hidden className="space-y-3">
            <Skeleton className="h-2 w-full rounded-full" />
            <Skeleton className="h-4 w-3/4" />
          </div>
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

/** One check row's box, its ghost's too. */
const CHECK_ROW = "flex h-10 min-w-0 items-center gap-3"

/**
 * How each workflow last ran on the default branch, newest first: its name,
 * its state as a dot and a word, and when. Drawn only when GitHub let the
 * runs be read and there are some; the rest of a workflow's runs are in
 * Actions.
 */
function Checks() {
  const { repo, path, round } = useRepo()
  const href = useViewHref()
  const now = useNow(60_000)
  const read = usePoll(
    (signal) =>
      get<GitHubRunPage>(path("/actions/runs"), { branch: repo.defaultBranch, page: 1 }, signal),
    0,
    [repo.fullName, repo.defaultBranch, round],
  )
  const checks = read.data ? overviewChecks(read.data.runs, repo.defaultBranch) : undefined
  if (read.error || checks?.length === 0) return null
  return (
    <Section
      title="Checks"
      link={{ href: href("actions"), label: "Actions" }}
      className="animate-rise"
    >
      <ul className="min-w-0 divide-y divide-hairline" data-slot="github-checks-latest">
        {checks
          ? checks.map((run) => {
              const state = runState(run)
              return (
                <li key={run.id} className={CHECK_ROW}>
                  <span className="min-w-0 flex-1 truncate text-body font-medium" title={run.title}>
                    {run.name}
                  </span>
                  <Status tone={CHECK_DOT[state.tone]} label={state.word} className="shrink-0" />
                  <time
                    dateTime={run.createdAt}
                    title={timestamp(run.createdAt)}
                    className="numeric w-16 shrink-0 text-right text-hint text-muted-foreground"
                  >
                    {ago(new Date(run.createdAt).getTime(), now)}
                  </time>
                </li>
              )
            })
          : Array.from({ length: 2 }, (_, index) => (
              <li key={index} aria-hidden data-slot="skeleton" className={CHECK_ROW}>
                <Skeleton className="h-4 flex-1" />
                <Skeleton className="h-4 w-16" />
              </li>
            ))}
      </ul>
    </Section>
  )
}

/** Another view of this page as a link, so Ctrl-click opens it beside this one. */
export function useViewHref() {
  const { repo, connection } = useRepo()
  return (view: RepoTab, params: Record<string, string> = {}) => {
    const href = githubRepoHref(repo.fullName, { account: connection, tab: view })
    const query = new URLSearchParams(params).toString()
    return query ? `${href}${href.includes("?") ? "&" : "?"}${query}` : href
  }
}

/** A read GitHub refused, in one line with the way to ask again. */
export function OverviewFailed({
  what,
  onRetry,
  slot,
}: {
  what: string
  onRetry: () => void
  slot?: string
}) {
  return (
    <p data-slot={slot} className="text-body text-muted-foreground">
      GitHub did not hand over the {what}.{" "}
      <button
        type="button"
        onClick={onRetry}
        className="rounded-sm font-medium text-foreground focus-ring hover:underline"
      >
        Try again
      </button>
    </p>
  )
}
