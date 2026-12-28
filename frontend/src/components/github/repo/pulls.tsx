"use client"

import { useState } from "react"
import { CheckCircle, Clock, Copy, CrossCircle, GitHubMark, Slash } from "@/components/icons"
import { Fact, FactLine } from "@/components/fact-line"
import { Field } from "@/components/form"
import { ForgeFace } from "@/components/git/marks"
import { PullStateMark, PullStateWord } from "@/components/git/pull-state"
import { Markdown } from "@/components/markdown"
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
  RepoListBody,
  RepoListRow,
  RepoListWorkbench,
  RepoRowLabels,
  useAddressFilter,
  useListPick,
} from "@/components/github/repo/list-workbench"
import {
  AbilityButton,
  LabelTag,
  useActReason,
  usePages,
  useReadAgain,
  useRepo,
} from "@/components/github/repo/shared"
import { usePoll } from "@/hooks/use-poll"
import { errorMessage, get, post } from "@/lib/api"
import { useBelow } from "@/lib/breakpoints"
import { copyText } from "@/lib/clipboard"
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
                  <span className="font-mono">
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
  onChanged,
}: {
  number: number
  round: number
  onBack: () => void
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
  const [merging, setMerging] = useState(false)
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
          onMerge={() => setMerging(true)}
          onChanged={() => {
            read.refresh()
            onChanged()
          }}
        />,
      )}
      <RepoDetailBody label={`Pull request #${pull.number}`}>
        <div className="flex min-w-0 flex-col gap-6" data-slot="github-pull">
          <PullFacts pull={pull} />
          <div className="min-w-0">
            {pull.body.trim() ? (
              <Markdown source={pull.body} repoUrl={repo.htmlUrl} sameTab />
            ) : (
              <p className="text-body text-muted-foreground">No description.</p>
            )}
          </div>
          <PullChecks pull={pull} />
          <PullReviews pull={pull} />
        </div>
      </RepoDetailBody>
      {merging && (
        <MergeDialog
          pull={pull}
          onClose={() => setMerging(false)}
          onMerged={() => {
            setMerging(false)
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
  pull,
  onMerge,
  onChanged,
}: {
  pull: GitHubPullDetail
  onMerge: () => void
  onChanged: () => void
}) {
  const { path, confirm } = useRepo()
  const phone = useBelow("sm")
  const stateReason = useActReason("pulls")
  const open = pull.state === "open"
  const mergeHeld = pull.draft
    ? "A draft cannot be merged. Mark it ready on GitHub first."
    : pull.mergeable === false
      ? "It has conflicts with its base. Resolve them first."
      : pull.mergeMethods.length === 0
        ? "This repository allows no merge method."
        : undefined
  const setState = () =>
    confirm({
      title: open ? `Close #${pull.number}` : `Reopen #${pull.number}`,
      confirmLabel: open ? "Close" : "Reopen",
      description: open ? (
        <p>Closes it without merging. It can be reopened.</p>
      ) : (
        <p>Opens it again for review and merging.</p>
      ),
      action: async () => {
        await post<GitHubPull>(path(`/pulls/${pull.number}/state`), {
          state: open ? "closed" : "open",
        })
        onChanged()
      },
    })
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

/** Who wants what where, its size, and whether it merges: the facts not in the head. */
function PullFacts({ pull }: { pull: GitHubPullDetail }) {
  const now = useNow(60_000)
  return (
    <FactLine className="text-hint text-muted-foreground" data-slot="github-pull-facts">
      {/* A branch name has no spaces to break at (a bot's runs past a phone's
          width), so it breaks anywhere rather than being cut at the line's edge. */}
      <Fact className="wrap-anywhere">
        <span className="text-foreground">{pull.author}</span> wants{" "}
        <span className="font-mono text-foreground">{pull.head.ref}</span> into{" "}
        <span className="font-mono text-foreground">{pull.base.ref}</span>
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
      <Fact className="numeric" title={timestamp(pull.updatedAt)}>
        updated {ago(Date.parse(pull.updatedAt), now)}
      </Fact>
      {/* A row draws its labels only on a list widened past its default, so
          the request read says them. */}
      {pull.labels.length > 0 && (
        <Fact>
          <span className="inline-flex items-center gap-1 align-middle">
            {pull.labels.map((label) => (
              <LabelTag key={label.name} label={label} />
            ))}
          </span>
        </Fact>
      )}
    </FactLine>
  )
}

/** The checks on its head, one row each; a line where GitHub would not say. */
function PullChecks({ pull }: { pull: GitHubPullDetail }) {
  if (pull.checksReadable && pull.checks.length === 0) return null
  return (
    <Panel plain aria-label="Checks">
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
              <li key={`${check.name}-${index}`} className="flex h-10 min-w-0 items-center gap-2.5">
                <CheckMark check={check} />
                <span className="min-w-0 flex-1 truncate text-body">{check.name}</span>
                {check.detailsUrl && (
                  <a
                    href={check.detailsUrl}
                    rel="noopener noreferrer"
                    className="shrink-0 rounded-sm text-hint text-brand focus-ring hover:underline"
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
    <Panel plain aria-label="Reviews">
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
 * Merging, with the method the repository allows and the head the reader
 * saw: GitHub refuses the merge if the head moved since, which is the point
 * of sending it. A refusal (a conflict, a required check) is GitHub's own
 * sentence, said in the dialog.
 */
function MergeDialog({
  pull,
  onClose,
  onMerged,
}: {
  pull: GitHubPullDetail
  onClose: () => void
  onMerged: () => void
}) {
  const { path, repo, connection } = useRepo()
  const login = useConnectedLogin(connection)
  const [method, setMethod] = useState(pull.mergeMethods[0])
  const [title, setTitle] = useState("")
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string>()
  const merge = async () => {
    setBusy(true)
    setRefused(undefined)
    try {
      const body: GitHubMergeRequest = { method, sha: pull.head.sha }
      if (title.trim() && method !== "rebase") body.title = title.trim()
      const result = await post<GitHubMergeResult>(path(`/pulls/${pull.number}/merge`), body)
      if (!result.merged) {
        setRefused(result.message)
        return
      }
      notify.success(`Merged #${pull.number}`)
      onMerged()
    } catch (err) {
      setRefused(errorMessage(err))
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
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={merge} pending={busy}>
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
          repository={repo.fullName}
          login={login}
        />
        {pull.mergeMethods.length === 1 ? (
          <p className="text-hint text-muted-foreground">Method · {MERGE_LABEL[method]}</p>
        ) : (
          <Field label="Method">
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
        {refused && (
          <p role="alert" className="text-body text-destructive">
            {refused}
          </p>
        )}
      </div>
    </Modal>
  )
}
