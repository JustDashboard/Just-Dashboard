"use client"

import { INLINE_LINK } from "@/components/inline-link"
import Link from "@/components/link"
import { Download } from "@/components/icons"
import { Detail, DetailList } from "@/components/detail-list"
import { LanguageBar, LanguageList } from "@/components/git/languages"
import { BranchChip } from "@/components/git/marks"
import { LanguageMark } from "@/components/language-icon"
import { Section } from "@/components/section"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { languageShares, overviewCheckout } from "@/components/github/repo/readme-model"
import type { RepoTab } from "@/components/github/repo/model"
import { LabelTag, useReadAgain, useRepo } from "@/components/github/repo/shared"
import { usePoll } from "@/hooks/use-poll"
import { useNow } from "@/hooks/use-now"
import { get } from "@/lib/api"
import { ago, calendarDate, compactCount, plural, timestamp } from "@/lib/format"
import { githubRepoHref, localGitHref } from "@/lib/github"
import type { GitHubLanguages } from "@/lib/github-types"
import type { GitRepo } from "@/lib/types"
import { cn } from "@/lib/utils"

/**
 * The Overview's side column follows Recent commits in a narrow pane.
 * Its reads must not move the pull requests below it. About comes from the
 * repository, the checkout takes one row, and Languages keeps one height
 * whenever GitHub gave the repository a language.
 */
export function RepoAbout({
  checkouts,
  checkoutsLoading,
  checkoutsFailed,
  onClone,
  className,
}: {
  checkouts: GitRepo[]
  checkoutsLoading: boolean
  checkoutsFailed?: { retry: () => void }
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
      <OnThisServer
        checkouts={checkouts}
        loading={checkoutsLoading}
        failed={checkoutsFailed}
        onClone={onClone}
      />
      {repo.language && <Languages key={repo.fullName} />}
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
                className={cn(
                  "min-h-6 min-w-0 content-center truncate text-body font-medium pointer-coarse:min-h-11",
                  INLINE_LINK,
                )}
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
                className="hit-area block rounded-sm font-id focus-ring hover:underline"
              >
                <span className="block truncate">{repo.parent.fullName}</span>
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

/** The checkout's row, its ghost's and every other state's too. */
const CHECKOUT_ROW = "flex min-h-10 min-w-0 items-center gap-2 pointer-coarse:min-h-11"

/**
 * Where the repository is on this server: one checkout's folder, opening it
 * in Local Git, its branch, and its changes when it has some; a checkout
 * before a worktree, and how many there are in all as the head's count. One
 * row whatever the server holds, so the section is one height before Local
 * Git answers and after; the others are in Local Git, where the folder
 * leads. None is one line and **Clone**; a list Local Git could not give is
 * one line with Try again.
 */
function OnThisServer({
  checkouts,
  loading,
  failed,
  onClone,
}: {
  checkouts: GitRepo[]
  loading: boolean
  failed?: { retry: () => void }
  onClone: () => void
}) {
  const { controlReason } = useRepo()
  const { shown, others } = overviewCheckout(checkouts)
  return (
    <Section
      title="On this server"
      count={others > 0 ? plural(others + 1, "checkout") : undefined}
      className="animate-rise"
    >
      <div data-slot="github-on-this-server" className="min-w-0">
        {loading ? (
          <div aria-hidden data-slot="skeleton" className={CHECKOUT_ROW}>
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-4 w-12" />
          </div>
        ) : failed && !shown ? (
          <div className={CHECKOUT_ROW}>
            <OverviewFailed what="checkouts" onRetry={failed.retry} by="Local Git" />
          </div>
        ) : !shown ? (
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
          <div data-slot="github-checkouts" className={CHECKOUT_ROW}>
            <Link
              href={localGitHref(shown.path)}
              title={shown.worktree ? `A worktree of ${shown.main}` : shown.path}
              className="hit-area min-w-0 rounded-sm font-id text-body focus-ring hover:underline"
            >
              <span className="block truncate">{shown.path}</span>
            </Link>
            <BranchChip branch={shown.branch} detached={shown.detached} className="shrink-0" />
            {shown.dirty && shown.changes > 0 && (
              <span className="numeric ml-auto shrink-0 text-hint text-warning">
                {plural(shown.changes, "change")}
              </span>
            )}
          </div>
        )}
      </div>
    </Section>
  )
}

// Reserve the loaded measure in every state. The bar and gap take five
// steps, each language four, and the gap between the stacked rows one.
const LANGUAGES_BOX = "flex h-9 min-w-0 flex-col justify-between @max-3xs/languages:h-14"

/**
 * What it is written in: GitHub's bar in Linguist's colours, and under it
 * the largest few by their own logos and shares. Below 16rem give each
 * language a line and put the remaining count beside the first. Drawn
 * only for a repository GitHub gave a language (`RepoAbout`), which is one
 * it has measured; should the list come back empty all the same, the
 * language GitHub named stands alone in the same box. A read GitHub refused
 * is one line with Try again.
 */
function Languages() {
  const { repo, path, round } = useRepo()
  const read = usePoll((signal) => get<GitHubLanguages>(path("/languages"), undefined, signal), 0, [
    repo.fullName,
  ])
  useReadAgain(round, read.refresh)
  const shares = languageShares(read.data)
  return (
    <Section title="Languages" className="@container/languages animate-rise">
      <div data-slot="github-languages" className={LANGUAGES_BOX}>
        {read.data && shares.length > 0 ? (
          <>
            <LanguageBar languages={shares} className="h-2" />
            <LanguageList
              languages={shares}
              max={2}
              className={cn(
                "@max-3xs/languages:grid @max-3xs/languages:grid-flow-col @max-3xs/languages:grid-cols-main-end @max-3xs/languages:grid-rows-2 @max-3xs/languages:gap-y-1",
                "[&_.whitespace-nowrap]:truncate @max-3xs/languages:[&>span>.numeric]:ml-auto",
              )}
            />
          </>
        ) : read.data ? (
          <span className="mt-auto text-xs">
            <LanguageMark language={repo.language!} />
          </span>
        ) : read.error ? (
          <OverviewFailed what="languages" onRetry={read.refresh} slot="github-languages-failed" />
        ) : (
          <>
            <Skeleton aria-hidden className="h-2 w-full rounded-full" />
            <Skeleton aria-hidden className="h-4 w-3/4" />
          </>
        )}
      </div>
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

/**
 * A read that failed, in one line with the way to ask again: the words give
 * way before **Try again** does, so it stays one line in the side column too.
 */
export function OverviewFailed({
  what,
  onRetry,
  slot,
  by = "GitHub",
}: {
  what: string
  onRetry: () => void
  slot?: string
  /** Who did not answer: GitHub, or Local Git for the checkouts. */
  by?: string
}) {
  const words = `${by} did not hand over the ${what}.`
  return (
    <p
      data-slot={slot}
      className="flex min-w-0 items-baseline gap-1 text-body text-muted-foreground"
    >
      <span className="min-w-0 truncate" title={words}>
        {words}
      </span>
      <button
        type="button"
        onClick={onRetry}
        className={cn(
          INLINE_LINK,
          "min-h-6 shrink-0 font-medium text-foreground pointer-coarse:min-h-11",
        )}
      >
        Try again
      </button>
    </p>
  )
}
