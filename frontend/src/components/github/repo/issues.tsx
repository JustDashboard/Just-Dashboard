"use client"

import { useState } from "react"
import { CheckCircle, Copy, GitHubMark, Pencil } from "@/components/icons"
import { IssueMark } from "@/components/git/glyphs"
import { Fact, FactLine } from "@/components/fact-line"
import { Field } from "@/components/form"
import { CommentCount } from "@/components/git/pull-state"
import { Markdown } from "@/components/markdown"
import { MissingThing } from "@/components/missing-thing"
import { Modal } from "@/components/modal"
import { Segments } from "@/components/segments"
import { Stale } from "@/components/stale"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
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
  Blocked,
  LabelTag,
  useActReason,
  usePages,
  useReadAgain,
  useRepo,
} from "@/components/github/repo/shared"
import { usePoll } from "@/hooks/use-poll"
import { errorMessage, get, patch, post } from "@/lib/api"
import { useBelow } from "@/lib/breakpoints"
import { copyText } from "@/lib/clipboard"
import { useNow } from "@/hooks/use-now"
import { ago, timestamp } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type {
  GitHubIssue,
  GitHubIssueCreate,
  GitHubIssuePage,
  GitHubIssueUpdate,
  GitHubLabel,
} from "@/lib/github-types"

type IssueFilter = "open" | "closed" | "all"
const FILTERS: { value: IssueFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
]
const ANY_LABEL = "\u0000any"

/**
 * The repository's labels, read once for the filter and the forms, and again
 * with the page's Refresh, the ones read kept until the new answer lands: the
 * Label select is drawn only while there are labels, so dropping them moved
 * New and the filter under the reader's hand.
 */
function useLabels() {
  const { repo, path, round } = useRepo()
  const read = usePoll((signal) => get<GitHubLabel[]>(path("/labels"), undefined, signal), 0, [
    repo.fullName,
  ])
  useReadAgain(round, read.refresh)
  return read
}

/**
 * The repository's issues by state and by label, the list beside the one
 * read (`?issue=<n>`). Pull requests, which GitHub also calls issues, are
 * left out by the server. Where issues are switched off the view says so,
 * with the way to Settings, where they are switched on.
 */
export function RepoIssuesWorkbench() {
  const { repo, openView } = useRepo()
  // Only someone who may change the settings is sent to them to switch
  // issues on; anyone else would find the switch held there.
  const settable = !useActReason("administer")
  if (!repo.settings.hasIssues) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-8 md:px-8">
        <MissingThing
          thing="github"
          icon={GitHubMark}
          title="Issues are switched off"
          step={settable && <Button onClick={() => openView("settings")}>Settings</Button>}
        >
          {repo.fullName} takes no issues.{settable && " Switch them on in its settings."}
        </MissingThing>
      </div>
    )
  }
  return <IssuesWorkbench />
}

function IssuesWorkbench() {
  const { path, round, refresh } = useRepo()
  const now = useNow(60_000)
  const [filter, setFilter] = useAddressFilter<IssueFilter>(
    "state",
    "open",
    FILTERS.map((f) => f.value),
  )
  const [label, setLabel] = useAddressFilter("label", ANY_LABEL)
  const [creating, setCreating] = useState(false)
  const labels = useLabels()
  const pick = useListPick("issue")
  const pages = usePages<GitHubIssue, GitHubIssuePage>(
    path("/issues"),
    { state: filter, labels: label === ANY_LABEL ? undefined : label },
    (p) => p.issues,
    { round, keepRows: true },
  )
  const showing = pick.number ?? (pick.desk ? pages.items[0]?.number : undefined)
  const which = FILTERS.find((f) => f.value === filter)!.label
  const labelled = label === ANY_LABEL ? "" : ` labelled ${label}`
  return (
    <>
      <RepoListWorkbench
        name="Issues"
        sideKey="github.repo.issues.list"
        slot="github-issues"
        opened={pick.number}
        head={
          <>
            <Segments label="Which issues" value={filter} options={FILTERS} onChange={setFilter} />
            {(labels.data?.length ?? 0) > 0 && (
              <Select value={label} onValueChange={setLabel}>
                <SelectTrigger aria-label="Label" size="sm" className="max-w-36 min-w-16 shrink">
                  {label === ANY_LABEL ? (
                    <span className="text-muted-foreground">Label</span>
                  ) : (
                    <SelectValue />
                  )}
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY_LABEL}>Any label</SelectItem>
                  {labels.data?.map((l) => (
                    <SelectItem key={l.name} value={l.name}>
                      {l.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {/* The edge is held by this box, not the button: a held button sits
                inside its reason's wrapper, where its own margin moved nothing. */}
            <div className="ml-auto flex">
              <AbilityButton
                ability="createIssues"
                size="sm"
                variant="outline"
                aria-label="New issue"
                onClick={() => setCreating(true)}
              >
                New
              </AbilityButton>
            </div>
          </>
        }
        stale={
          <Stale form="strip" error={pages.stale} subject="the issues" onRetry={pages.reload} />
        }
        list={
          <RepoListBody
            pages={pages}
            label={filter === "all" ? "Issues" : `${which} issues`}
            empty={filter === "all" ? `No issues${labelled}.` : `No ${filter} issues${labelled}.`}
          >
            {pages.items.map((issue) => (
              <RepoListRow
                key={issue.number}
                current={issue.number === showing}
                onOpen={() => pick.open(issue.number)}
                kind="Issue"
                mark={<IssueState issue={issue} />}
                number={issue.number}
                title={issue.title}
                time={ago(Date.parse(issue.updatedAt), now)}
                meta={issue.author}
                trailing={
                  <>
                    <RepoRowLabels labels={issue.labels} />
                    <CommentCount count={issue.comments} />
                  </>
                }
              />
            ))}
          </RepoListBody>
        }
        detail={
          showing !== undefined && showing !== null ? (
            <IssueDetail
              key={showing}
              number={showing}
              round={round}
              labels={labels.data ?? []}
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
      {creating && (
        <IssueForm
          labels={labels.data ?? []}
          onClose={() => setCreating(false)}
          onSaved={(issue) => {
            setCreating(false)
            pages.reload()
            // The repository's count of open issues, on the view strip, moved.
            refresh()
            pick.open(issue.number)
          }}
        />
      )}
    </>
  )
}

/** An issue's state as GitHub marks it: green open, violet done, grey not planned. */
function IssueState({ issue }: { issue: Pick<GitHubIssue, "state" | "stateReason"> }) {
  if (issue.state === "open") {
    return (
      <IssueMark
        role="img"
        aria-label="open"
        className="size-4 shrink-0"
        style={{ color: "var(--pull-open)" }}
      />
    )
  }
  if (issue.stateReason === "not_planned") {
    return (
      <IssueMark
        role="img"
        aria-label="not planned"
        className="size-4 shrink-0 text-muted-foreground"
      />
    )
  }
  return (
    <CheckCircle
      role="img"
      aria-label="completed"
      className="size-4 shrink-0"
      style={{ color: "var(--pull-merged)" }}
    />
  )
}

/** The state as its mark and its word, for the detail's head. */
function IssueStateWord({ issue }: { issue: GitHubIssue }) {
  const open = issue.state === "open"
  const planned = issue.stateReason !== "not_planned"
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-xs font-medium",
        !open && !planned && "text-muted-foreground",
      )}
      style={open ? { color: "var(--pull-open)" } : planned ? { color: "var(--pull-merged)" } : {}}
    >
      <IssueState issue={issue} />
      <span className="max-sm:sr-only">
        {open ? "Open" : planned ? "Completed" : "Not planned"}
      </span>
    </span>
  )
}

function IssueDetail({
  number,
  round,
  labels,
  onBack,
  onChanged,
}: {
  number: number
  round: number
  labels: GitHubLabel[]
  onBack: () => void
  /** The issue changed, so its row in the list may have too. */
  onChanged: () => void
}) {
  const { repo, path, refresh } = useRepo()
  const now = useNow(60_000)
  const read = usePoll(
    (signal) => get<GitHubIssue>(path(`/issues/${number}`), undefined, signal),
    0,
    [repo.fullName, number],
  )
  // The page's Refresh reads it again with the issue kept in the pane.
  useReadAgain(round, read.refresh)
  const [editing, setEditing] = useState(false)
  const issue = read.data
  const head = (verbs?: React.ReactNode) => (
    <RepoDetailHead
      back={onBack}
      backLabel="Back to the issues"
      state={issue ? <IssueStateWord issue={issue} /> : undefined}
      number={number}
      title={issue?.title}
      failed={!issue && Boolean(read.error)}
    >
      {verbs}
    </RepoDetailHead>
  )
  if (!issue) {
    return (
      <>
        {head()}
        <RepoDetailBody label={`Issue #${number}`}>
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
        <IssueVerbs
          issue={issue}
          onEdit={() => setEditing(true)}
          onChanged={() => {
            read.refresh()
            onChanged()
            refresh()
          }}
        />,
      )}
      <RepoDetailBody label={`Issue #${issue.number}`}>
        <div className="flex min-w-0 flex-col gap-6" data-slot="github-issue">
          <FactLine className="text-hint text-muted-foreground" data-slot="github-issue-facts">
            <Fact>
              opened by <span className="text-foreground">{issue.author}</span>
            </Fact>
            <Fact className="numeric" title={timestamp(issue.updatedAt)}>
              updated {ago(Date.parse(issue.updatedAt), now)}
            </Fact>
            {issue.labels.length > 0 && (
              <Fact>
                <span className="inline-flex items-center gap-1 align-middle">
                  {issue.labels.map((l) => (
                    <LabelTag key={l.name} label={l} />
                  ))}
                </span>
              </Fact>
            )}
          </FactLine>
          <div className="min-w-0">
            {issue.body?.trim() ? (
              <Markdown source={issue.body} repoUrl={repo.htmlUrl} sameTab />
            ) : (
              <p className="text-body text-muted-foreground">No description.</p>
            )}
          </div>
        </div>
      </RepoDetailBody>
      {editing && (
        <IssueForm
          issue={issue}
          labels={labels}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false)
            read.refresh()
            onChanged()
          }}
        />
      )}
    </>
  )
}

/**
 * Close (as completed or as not planned, a menu of words) or Reopen, the
 * command; Edit beside it on a desk and in the `⋯` on a phone; and the way
 * to it on GitHub, in the same tab.
 */
function IssueVerbs({
  issue,
  onEdit,
  onChanged,
}: {
  issue: GitHubIssue
  onEdit: () => void
  onChanged: () => void
}) {
  const { path } = useRepo()
  const phone = useBelow("sm")
  const stateReason = useActReason("issues")
  const editReason = useActReason("createIssues")
  const [busy, setBusy] = useState(false)
  const change = async (update: GitHubIssueUpdate, done: string) => {
    setBusy(true)
    try {
      await patch<GitHubIssue>(path(`/issues/${issue.number}`), update)
      notify.success(done)
      onChanged()
    } catch (err) {
      notify.error("GitHub did not take that", err)
    } finally {
      setBusy(false)
    }
  }
  const verbs: VerbSpec[] = [
    ...(phone
      ? [
          {
            key: "edit",
            label: "Edit",
            icon: Pencil,
            run: onEdit,
            disabled: Boolean(editReason),
            reason: editReason,
          },
        ]
      : []),
    { key: "github", label: "Open on GitHub", icon: GitHubMark, href: issue.htmlUrl },
    {
      key: "copy",
      label: "Copy link",
      icon: Copy,
      run: () => void copyText(issue.htmlUrl, "Link copied"),
    },
  ]
  const state =
    issue.state !== "open" ? (
      <AbilityButton
        ability="issues"
        size="sm"
        variant="outline"
        pending={busy}
        onClick={() => change({ state: "open" }, `Reopened #${issue.number}`)}
      >
        Reopen
      </AbilityButton>
    ) : stateReason ? (
      <Blocked reason={stateReason}>
        <Button size="sm" variant="outline" disabled>
          Close
        </Button>
      </Blocked>
    ) : (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline" pending={busy}>
            Close
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={() =>
              change({ state: "closed", stateReason: "completed" }, `Closed #${issue.number}`)
            }
          >
            As completed
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              change({ state: "closed", stateReason: "not_planned" }, `Closed #${issue.number}`)
            }
          >
            As not planned
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  return (
    <>
      {!phone && (
        <AbilityButton ability="createIssues" size="sm" variant="outline" onClick={onEdit}>
          Edit
        </AbilityButton>
      )}
      {state}
      <VerbMenu verbs={verbs} label={`More for #${issue.number}`} />
    </>
  )
}

/**
 * Opening or editing an issue: its title, its body, and its labels where
 * the repository lets this account label (`issues`); without that, GitHub
 * would drop them, so the field is not offered.
 */
function IssueForm({
  issue,
  labels,
  onClose,
  onSaved,
}: {
  issue?: GitHubIssue
  labels: GitHubLabel[]
  onClose: () => void
  onSaved: (issue: GitHubIssue) => void
}) {
  const { repo, path } = useRepo()
  const [title, setTitle] = useState(issue?.title ?? "")
  const [body, setBody] = useState(issue?.body ?? "")
  const [chosen, setChosen] = useState<string[]>(issue?.labels.map((l) => l.name) ?? [])
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string>()
  const canLabel = repo.can.issues && labels.length > 0
  const save = async () => {
    if (!title.trim() || busy) return
    setBusy(true)
    setRefused(undefined)
    try {
      let saved: GitHubIssue
      if (issue) {
        const update: GitHubIssueUpdate = {}
        if (title.trim() !== issue.title) update.title = title.trim()
        if (body !== (issue.body ?? "")) update.body = body
        const before = issue.labels.map((l) => l.name).sort()
        if (canLabel && JSON.stringify([...chosen].sort()) !== JSON.stringify(before)) {
          update.labels = chosen
        }
        saved = await patch<GitHubIssue>(path(`/issues/${issue.number}`), update)
      } else {
        const create: GitHubIssueCreate = { title: title.trim() }
        if (body.trim()) create.body = body
        if (canLabel && chosen.length > 0) create.labels = chosen
        saved = await post<GitHubIssue>(path("/issues"), create)
      }
      notify.success(issue ? `Saved #${saved.number}` : `Opened #${saved.number}`)
      onSaved(saved)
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
      title={issue ? `Edit #${issue.number}` : "New issue"}
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!title.trim()} pending={busy}>
            {issue ? "Save" : "Open"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Title" htmlFor="issue-title">
          <Input id="issue-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Description" htmlFor="issue-body">
          <Textarea
            id="issue-body"
            rows={8}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </Field>
        {canLabel && (
          <fieldset className="space-y-1.5">
            <legend className="pb-1 text-body font-medium">Labels</legend>
            <div className="grid max-h-48 gap-1 overflow-y-auto sm:grid-cols-2">
              {labels.map((l) => {
                const id = `issue-label-${l.name}`
                return (
                  <label key={l.name} htmlFor={id} className="flex min-w-0 items-center gap-2 py-1">
                    <Checkbox
                      id={id}
                      checked={chosen.includes(l.name)}
                      onCheckedChange={(on) =>
                        setChosen((held) =>
                          on ? [...held, l.name] : held.filter((name) => name !== l.name),
                        )
                      }
                    />
                    <LabelTag label={l} />
                  </label>
                )
              })}
            </div>
          </fieldset>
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
