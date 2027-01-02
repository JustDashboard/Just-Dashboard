"use client"

import { useState } from "react"
import { CheckCircle, Clock, Copy, CrossCircle, GitHubMark, Slash } from "@/components/icons"
import { Fact } from "@/components/fact-line"
import { Field } from "@/components/form"
import { ForgeFace } from "@/components/git/marks"
import { PullStateMark, PullStateWord } from "@/components/git/pull-state"
import { INLINE_LINK } from "@/components/inline-link"
import { Modal } from "@/components/modal"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Segments } from "@/components/segments"
import { Stale } from "@/components/stale"
import { EmptyNote, ErrorState } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { LoadingRows } from "@/components/loading"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import {
  RepoDetailBody,
  RepoDetailEmpty,
  RepoDetailHead,
  RepoDetailSummary,
  RepoListBody,
  RepoListRow,
  RepoListWorkbench,
  RepoRowLabels,
  useAddressFilter,
  useListPick,
} from "@/components/github/repo/list-workbench"
import {
  AbilityButton,
  useActReason,
  usePages,
  useReadAgain,
  useRepo,
} from "@/components/github/repo/shared"
import { usePoll } from "@/hooks/use-poll"
import { ApiError, errorMessage, get, post } from "@/lib/api"
import { useBelow } from "@/lib/breakpoints"
import { copyText } from "@/lib/clipboard"
import { repositoryMergeTarget } from "@/lib/git-pull-target"
import { MERGE_LABEL, MergeTarget } from "@/components/git/merge-pull-dialog"
import { useNow } from "@/hooks/use-now"
import { useConnectedLogin } from "@/components/github/use-connected-login"
import { ago, plural, timestamp } from "@/lib/format"
import { notify } from "@/lib/toast"
import type {
  GitHubCheck,
  GitHubMergeRequest,
  GitHubMergeResult,
  GitHubPull,
  GitHubPullDetail,
  GitHubPullPage,
} from "@/lib/github-types"
import { cn } from "@/lib/utils"

type PullFilter = "open" | "closed" | "merged" | "all"
const FILTERS: { value: PullFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "merged", label: "Merged" },
  { value: "all", label: "All" },
]

/** How long apart, and how many times, a request GitHub has not yet worked out is asked again. */
const SETTLE_MS = 3_000
const SETTLE_TRIES = 5

const asPull = (pull: GitHubPull) => ({
  state: pull.state,
  draft: pull.draft,
  merged: pull.state === "merged",
})

/**
 * The repository's pull requests by state, the list beside the one read
 * (`?pull=<n>` in the address, so a link opens it and Back steps back
 * through what was read). An address to a closed or merged one opens it
 * whatever the list's filter: the detail reads it by its number.
 */
export function RepoPullsWorkbench() {
  const { path, round } = useRepo()
  const now = useNow(60_000)
  const [filter, setFilter] = useAddressFilter<PullFilter>(
    "state",
    "open",
    FILTERS.map((f) => f.value),
  )
  const pick = useListPick("pull")
  const pages = usePages<GitHubPull, GitHubPullPage>(
    path("/pulls"),
    { state: filter },
    (p) => p.pulls,
    { round, keepRows: true },
  )
  const first = pages.items[0]?.number
  const showing = pick.number ?? (pick.desk ? first : undefined)
  const label = FILTERS.find((f) => f.value === filter)!.label
  return (
    <RepoListWorkbench
      name="Pull requests"
      column={pick.column}
      slot="github-pulls"
      opened={pick.number}
      head={
        <Segments
          label="Which pull requests"
          value={filter}
          options={FILTERS}
          onChange={setFilter}
        />
      }
      stale={
        <Stale
          form="strip"
          error={pages.stale}
          subject="the pull requests"
          onRetry={pages.reload}
        />
      }
      list={
        <RepoListBody
          pages={pages}
          label={filter === "all" ? "Pull requests" : `${label} pull requests`}
          empty={filter === "all" ? "No pull requests yet." : `No ${filter} pull requests.`}
        >
          {pages.items.map((pull) => (
            <RepoListRow
              key={pull.number}
              current={pull.number === showing}
              onOpen={() => pick.open(pull.number)}
              kind="Pull request"
              mark={<PullStateMark pull={asPull(pull)} />}
              number={pull.number}
              title={pull.title}
              time={ago(Date.parse(pull.updatedAt), now)}
              meta={
                <>
                  {pull.author} ·{" "}
                  <span className="font-id">
                    {pull.head.ref} → {pull.base.ref}
                  </span>
                </>
              }
              trailing={
                <>
                  <RepoRowLabels labels={pull.labels} />
                  {pull.draft && <Tag>draft</Tag>}
                </>
              }
            />
          ))}
        </RepoListBody>
      }
      detail={
        showing !== undefined && showing !== null ? (
          <PullDetail
            key={showing}
            number={showing}
            round={round}
            onBack={pick.back}
            onAct={() => pick.keep(showing)}
            onChanged={() => {
              pick.keep(showing)
              pages.reload()
            }}
          />
        ) : (
          <RepoDetailEmpty reading={pages.loading && pages.items.length === 0 && !pages.error} />
        )
      }
    />
  )
}

function PullDetail({
  number,
  round,
  onBack,
  onAct,
  onChanged,
}: {
  number: number
  round: number
  onBack: () => void
  onAct: () => void
  /** The request changed state, so the list's row may have too. */
  onChanged: () => void
}) {
  const { repo, path, refresh } = useRepo()
  // GitHub works out whether a request merges only once it is asked, and
  // says null until it has: it is asked again a few seconds apart, a few
  // times, rather than "still being worked out" standing until a refresh.
  const [settle, setSettle] = useState({ at: 0, tries: 0, again: false })
  const read = usePoll(
    (signal) => get<GitHubPullDetail>(path(`/pulls/${number}`), undefined, signal),
    settle.again ? SETTLE_MS : 0,
    [repo.fullName, number],
  )
  // The page's Refresh reads it again with the request kept in the pane.
  useReadAgain(round, read.refresh)
  // Hold the revision and methods the operator chose to review while the
  // mergeability poll and the page refresh keep reading the request.
  const [merging, setMerging] = useState<GitHubPullDetail>()
  const pull = read.data
  if (pull && read.lastSuccess !== undefined && read.lastSuccess !== settle.at) {
    const unsettled = pull.state === "open" && pull.mergeable === null
    const tries = unsettled ? settle.tries + 1 : 0
    setSettle({ at: read.lastSuccess, tries, again: unsettled && tries <= SETTLE_TRIES })
  }
  const head = (verbs?: React.ReactNode) => (
    <RepoDetailHead
      back={onBack}
      backLabel="Back to the pull requests"
      state={pull ? <PullStateWord pull={asPull(pull)} /> : undefined}
      number={number}
      title={pull?.title}
      failed={!pull && Boolean(read.error)}
    >
      {verbs}
    </RepoDetailHead>
  )
  if (!pull) {
    return (
      <>
        {head()}
        <RepoDetailBody label={`Pull request #${number}`}>
          {read.error ? (
            <ErrorState error={read.error} onRetry={read.refresh} retryable />
          ) : (
            <LoadingRows rows={4} />
          )}
        </RepoDetailBody>
      </>
    )
  }
  return (
    <>
      {head(
        <PullVerbs
          pull={pull}
          onAct={onAct}
          onMerge={() => {
            onAct()
            setMerging(pull)
          }}
          onChanged={() => {
            read.refresh()
            onChanged()
          }}
        />,
      )}
      <RepoDetailSummary
        kind="pull"
        item={pull}
        repoUrl={repo.htmlUrl}
        facts={
          <>
            {/* Bot branches can run past the width of a phone without a space. */}
            <Fact className="wrap-anywhere">
              <span className="text-foreground">{pull.author}</span> wants{" "}
              <span className="font-id text-foreground">{pull.head.ref}</span> into{" "}
              <span className="font-id text-foreground">{pull.base.ref}</span>
            </Fact>
            <Fact className="numeric" data-slot="github-pull-size">
              <span className="text-success">+{pull.additions}</span>{" "}
              <span className="text-destructive">−{pull.deletions}</span>
            </Fact>
            <Fact className="numeric">{plural(pull.changedFiles, "file")}</Fact>
            <Fact className="numeric">{plural(pull.commits, "commit")}</Fact>
            {pull.state === "open" && (
              <Fact>
                {pull.mergeable === null ? (
                  "still being worked out"
                ) : pull.mergeable ? (
                  <span className="text-success">merges cleanly</span>
                ) : (
                  <span className="text-destructive">has conflicts</span>
                )}
              </Fact>
            )}
          </>
        }
      >
        <PullChecks pull={pull} />
        <PullReviews pull={pull} />
      </RepoDetailSummary>
      {merging && (
        <MergeDialog
          pull={merging}
          current={pull}
          onRefresh={read.refresh}
          onClose={() => setMerging(undefined)}
          onMerged={() => {
            setMerging(undefined)
            read.refresh()
            onChanged()
            refresh()
          }}
        />
      )}
    </>
  )
}

/**
 * Merge, the command, held with its reason; Close or Reopen beside it on a
 * desk and in the `⋯` on a phone, where the head has room for one word; and
 * the way to it on GitHub, in the same tab.
 */
function PullVerbs({
  onAct,
  pull,
  onMerge,
  onChanged,
}: {
  pull: GitHubPullDetail
  onAct: () => void
  onMerge: () => void
  onChanged: () => void
}) {
  const { path, confirm, repo } = useRepo()
  const phone = useBelow("sm")
  const stateReason = useActReason("pulls")
  const open = pull.state === "open"
  const mergeHeld = pull.draft
    ? "A draft cannot be merged. Mark it ready on GitHub first."
    : pull.mergeable === false
      ? "It has conflicts with its base. Resolve them first."
      : pull.mergeMethods.length === 0
        ? "This repository allows no merge method."
        : !repositoryMergeTarget(pull, repo.fullName)
          ? "Refresh and check the repository, base branch and full head commit before merging."
          : undefined
  const setState = () => {
    onAct()
    confirm({
      title: open ? `Close #${pull.number}` : `Reopen #${pull.number}`,
      confirmLabel: open ? "Close" : "Reopen",
      tone: open ? undefined : "command",
      description: (
        <p className="wrap-anywhere">
          <span className="block font-medium">{pull.title}</span>
          {open
            ? "Closes it without merging. It can be reopened."
            : "Opens it again for review and merging."}
        </p>
      ),
      action: async () => {
        await post<GitHubPull>(path(`/pulls/${pull.number}/state`), {
          state: open ? "closed" : "open",
        })
        onChanged()
      },
    })
  }
  const canChangeState = pull.state !== "merged"
  const verbs: VerbSpec[] = [
    ...(phone && canChangeState
      ? [
          {
            key: "state",
            label: open ? "Close" : "Reopen",
            icon: Slash,
            run: setState,
            disabled: Boolean(stateReason),
            reason: stateReason,
          },
        ]
      : []),
    { key: "github", label: "Open on GitHub", icon: GitHubMark, href: pull.htmlUrl },
    {
      key: "copy",
      label: "Copy link",
      icon: Copy,
      run: () => void copyText(pull.htmlUrl, "Link copied"),
    },
  ]
  return (
    <>
      {open && (
        <AbilityButton ability="merge" size="sm" disabledReason={mergeHeld} onClick={onMerge}>
          Merge
        </AbilityButton>
      )}
      {canChangeState && !phone && (
        <AbilityButton ability="pulls" size="sm" variant="outline" onClick={setState}>
          {open ? "Close" : "Reopen"}
        </AbilityButton>
      )}
      <VerbMenu verbs={verbs} label={`More for #${pull.number}`} />
    </>
  )
}

/** The checks on its head, one row each; a line where GitHub would not say. */
function PullChecks({ pull }: { pull: GitHubPullDetail }) {
  if (pull.checksReadable && pull.checks.length === 0) return null
  return (
    <Panel aria-label="Checks">
      <PanelHeader
        level={3}
        title="Checks"
        count={pull.checks.length > 0 ? pull.checks.length : undefined}
      />
      <PanelBody flush>
        {!pull.checksReadable ? (
          <EmptyNote dense className="text-left">
            {pull.checksMessage ?? "GitHub did not say."}
          </EmptyNote>
        ) : (
          <ul className="divide-y divide-hairline" data-slot="github-checks">
            {pull.checks.map((check, index) => (
              <li
                key={`${check.name}-${index}`}
                className="flex min-h-10 min-w-0 items-center gap-2.5 pointer-coarse:min-h-11"
              >
                <CheckMark check={check} />
                <span className="min-w-0 flex-1 truncate text-body">{check.name}</span>
                {check.detailsUrl && (
                  <a
                    href={check.detailsUrl}
                    rel="noopener noreferrer"
                    className={cn("hit-area shrink-0 text-hint text-muted-foreground", INLINE_LINK)}
                  >
                    Details
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </PanelBody>
    </Panel>
  )
}

/** Who reviewed it and what they said; nothing while nobody has. */
function PullReviews({ pull }: { pull: GitHubPullDetail }) {
  const now = useNow(60_000)
  if (pull.reviews.length === 0) return null
  return (
    <Panel aria-label="Reviews">
      <PanelHeader level={3} title="Reviews" count={pull.reviews.length} />
      <PanelBody flush>
        <ul className="divide-y divide-hairline" data-slot="github-reviews">
          {pull.reviews.map((review) => (
            <li key={review.id} className="flex h-10 min-w-0 items-center gap-2.5 text-body">
              <ForgeFace login={review.author} provider="github" size="md" />
              <span className="min-w-0 flex-1 truncate">{review.author}</span>
              <span
                className={
                  review.state === "APPROVED"
                    ? "text-success"
                    : review.state === "CHANGES_REQUESTED"
                      ? "text-destructive"
                      : "text-muted-foreground"
                }
              >
                {REVIEW_WORD[review.state]}
              </span>
              {review.submittedAt && (
                <span
                  className="numeric shrink-0 text-hint text-muted-foreground"
                  title={timestamp(review.submittedAt)}
                >
                  {ago(Date.parse(review.submittedAt), now)}
                </span>
              )}
            </li>
          ))}
        </ul>
      </PanelBody>
    </Panel>
  )
}

const REVIEW_WORD: Record<string, string> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "asked for changes",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
  PENDING: "pending",
}

function CheckMark({ check }: { check: GitHubCheck }) {
  if (check.status !== "completed") {
    return <Clock role="img" aria-label="running" className="size-4 shrink-0 text-warning" />
  }
  if (check.conclusion === "success") {
    return <CheckCircle role="img" aria-label="passed" className="size-4 shrink-0 text-success" />
  }
  if (["failure", "timed_out", "error", "action_required"].includes(check.conclusion ?? "")) {
    return (
      <CrossCircle role="img" aria-label="failed" className="size-4 shrink-0 text-destructive" />
    )
  }
  return (
    <Slash
      role="img"
      aria-label={check.conclusion ?? "completed"}
      className="size-4 shrink-0 text-muted-foreground"
    />
  )
}

/**
 * The server rechecks the reviewed target even after the mergeability poll
 * settles. A changed target needs a new review, even with an unchanged SHA.
 */
function MergeDialog({
  current,
  pull,
  onRefresh,
  onClose,
  onMerged,
}: {
  pull: GitHubPullDetail
  current: GitHubPullDetail
  onRefresh: () => void
  onClose: () => void
  onMerged: () => void
}) {
  const { path, repo, connection } = useRepo()
  const login = useConnectedLogin(connection)
  const [method, setMethod] = useState(pull.mergeMethods[0])
  const [title, setTitle] = useState("")
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string>()
  const [refusedTarget, setRefusedTarget] = useState(false)
  const target = repositoryMergeTarget(pull, repo.fullName)
  const changed =
    refusedTarget ||
    !target ||
    current.number !== pull.number ||
    current.base.repo?.toLowerCase() !== pull.base.repo?.toLowerCase() ||
    current.head.ref !== pull.head.ref ||
    current.head.repo !== pull.head.repo ||
    current.fork !== pull.fork ||
    current.head.sha !== pull.head.sha ||
    current.base.ref !== pull.base.ref ||
    current.state !== "open" ||
    current.draft ||
    current.mergeable === false ||
    !current.mergeMethods.includes(method)
  const merge = async () => {
    if (!target || changed || busy) return
    setBusy(true)
    setRefused(undefined)
    try {
      const body: GitHubMergeRequest = { method, ...target }
      if (title.trim() && method !== "rebase") body.title = title.trim()
      const result = await post<GitHubMergeResult>(path(`/pulls/${pull.number}/merge`), body)
      if (!result.merged) {
        setRefused(result.message)
        return
      }
      notify.success(`Merged #${pull.number}`)
      onMerged()
    } catch (err) {
      if (err instanceof ApiError && err.code === "pull_request_changed") {
        setRefusedTarget(true)
        onRefresh()
      } else setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={`Merge #${pull.number}`}
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={merge} pending={busy} disabled={changed}>
            Merge
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <MergeTarget
          title={pull.title}
          head={pull.fork && pull.head.repo ? pull.head.repo + ":" + pull.head.ref : pull.head.ref}
          base={pull.base.ref}
          sha={pull.head.sha}
          repository={pull.base.repo}
          login={login}
        />
        {pull.mergeMethods.length === 1 ? (
          <p className="text-hint text-muted-foreground">Merge method · {MERGE_LABEL[method]}</p>
        ) : (
          <Field label="Merge method">
            <Segments
              value={method}
              options={pull.mergeMethods.map((m) => ({ value: m, label: MERGE_LABEL[m] }))}
              onChange={setMethod}
              size="field"
            />
          </Field>
        )}
        {method !== "rebase" && (
          <Field label="Commit title" htmlFor="merge-title">
            <Input
              id="merge-title"
              placeholder={`${pull.title} (#${pull.number})`}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
        )}
        {changed && (
          <p role="alert" className="text-body text-warning">
            This request changed. Cancel and review #{pull.number} again before merging.
          </p>
        )}
        {refused && (
          <p role="alert" className="text-body text-destructive">
            {refused}
          </p>
        )}
      </div>
    </Modal>
  )
}
