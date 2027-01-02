"use client"

import { useState } from "react"
import {
  AcronymMarkdown,
  ChatBubble,
  CheckCircle,
  CrossCircle,
  External,
  FileText,
  PaperAirplane,
  RefreshClockwise,
} from "@/components/icons"
import { get, post, errorMessage } from "@/lib/api"
import { pullTarget, repositoryLabel } from "@/lib/git-pull-target"
import { usePoll } from "@/hooks/use-poll"
import { relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { Segments } from "@/components/segments"
import { DiffView } from "@/components/diff-view"
import { FileIcon } from "@/components/file-icon"
import { ErrorState, Notice } from "@/components/state"
import { Hold, LoadingRows } from "@/components/loading"
import { rowChosen } from "@/components/row-list"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { ViewTabList } from "@/components/tabs"
import { Tabs as TabsPrimitive } from "radix-ui"
import { FilterChip } from "@/components/chips"
import { ForgeFace } from "@/components/git/marks"
import { Markdown } from "@/components/markdown"
import { PreviewHeader } from "@/components/git/preview-header"
import { HistoryPaging } from "@/components/git/inspect-panels"
import type { PreviewContext } from "@/components/git/preview-panel"
import type { GitPullRequest } from "@/lib/types"
import { Select, SelectItem } from "@/components/ui/select"

type PullFile = {
  filename: string
  previous_filename?: string
  status: string
  additions: number
  deletions: number
  patch?: string
}
type Conversation = {
  entries: {
    id: number
    kind: string
    author: string
    body: string
    state?: string
    at: string
    path?: string
    line?: number
  }[]
  hasMore: boolean
}

/** A review's verdict as the timeline says it, with its mark and hue. */
const REVIEW_STATE: Record<string, { action: string; Glyph?: typeof CheckCircle; tone?: string }> =
  {
    APPROVED: { action: "approved these changes", Glyph: CheckCircle, tone: "text-success" },
    CHANGES_REQUESTED: {
      action: "requested changes",
      Glyph: CrossCircle,
      tone: "text-destructive",
    },
    COMMENTED: { action: "reviewed" },
    DISMISSED: { action: "had a review dismissed", tone: "text-muted-foreground" },
  }

/**
 * One comment on a request, the way a forge draws one: who, what they did,
 * when, and the body rendered from its Markdown inside an edge — the
 * description is the first of these, so the conversation reads as one thread
 * from the top of the request down.
 */
export function CommentCard({
  provider = "github",
  author,
  action,
  at,
  body,
  empty,
  repoUrl,
  mark,
  location,
}: {
  provider?: string
  author?: string
  action: string
  at?: string
  body?: string
  /** What the card says when the body is empty; nothing is drawn under the head without it. */
  empty?: string
  repoUrl?: string
  /** A verdict's glyph in its hue, for a review. */
  mark?: React.ReactNode
  /** The file and line an inline comment is on. */
  location?: string
}) {
  const text = body?.trim()
  return (
    <article className="space-y-2 rounded-lg border border-transparent bg-row-hover px-3 py-2.5">
      <header className="flex min-w-0 flex-wrap items-center gap-1.5 text-hint text-muted-foreground">
        <ForgeFace login={author} provider={provider} size="xs" />
        <span className="min-w-0 font-medium wrap-anywhere text-foreground">
          {author || "unknown"}
        </span>
        {mark}
        <span className="truncate">{action}</span>
        {at && <span className="ml-auto shrink-0">{relativeTime(at)}</span>}
      </header>
      {location && <p className="truncate font-id text-micro text-muted-foreground">{location}</p>}
      {text ? (
        provider === "github" ? (
          <Markdown source={text} repoUrl={repoUrl} />
        ) : (
          <p className="text-xs wrap-anywhere whitespace-pre-wrap">{body}</p>
        )
      ) : empty ? (
        <p className="text-hint text-muted-foreground">{empty}</p>
      ) : null}
    </article>
  )
}

const FILE_STATUS: Record<string, { letter: string; colour: string }> = {
  added: { letter: "A", colour: "var(--git-added)" },
  modified: { letter: "M", colour: "var(--git-modified)" },
  changed: { letter: "M", colour: "var(--git-modified)" },
  removed: { letter: "D", colour: "var(--git-deleted)" },
  renamed: { letter: "R", colour: "var(--git-renamed)" },
  copied: { letter: "C", colour: "var(--git-renamed)" },
}

type Verdict = "comment" | "APPROVE" | "REQUEST_CHANGES"
const emptyReview: { body: string; verdict: Verdict } = { body: "", verdict: "comment" }

/**
 * The conversation on a request and the files it changes, with the box to
 * answer under them.
 *
 * The answer is a section of the page, not a button that opens a dialog over
 * what is being answered. It is one box for the two things a reader says to
 * a request: a comment, which joins the conversation and needs nothing but
 * the words, and a review, which is a verdict pinned to the commit that was
 * read — so Approve and Request changes carry the head the files were loaded
 * at, and refuse once new commits arrive until the reader has reloaded and
 * looked at them. Write and Preview are the forge's two tabs: the preview is
 * the same renderer the comment will be read in.
 */
export function PullReview({
  pull,
  ctx,
  repoUrl,
  onChanged,
}: {
  pull: GitPullRequest
  ctx: PreviewContext
  repoUrl: string
  onChanged: () => void
}) {
  const [tab, setTab] = useState<"conversation" | "files">("conversation")
  const [filePage, setFilePage] = useState(1)
  const [commentPage, setCommentPage] = useState(1)
  const [file, setFile] = useState<string | null>(null)
  // A different base changes the diff even when nobody pushed a commit.
  const [target, setTarget] = useState(() => pullTarget(pull))
  const { base, headSha: head, repository } = target
  const [draft, setDraft] = useState(emptyReview)
  const { body, verdict } = draft
  const [writing, setWriting] = useState<"write" | "preview">("write")
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<Error>()
  const files = usePoll(
    (signal) =>
      get<{ files: PullFile[]; hasMore: boolean; limited: boolean }>(
        `/git/github/pulls/${pull.number}/files`,
        { path: ctx.repoPath, repository, base, head, page: filePage },
        signal,
      ),
    0,
    [ctx.repoPath, repository, pull.number, base, head, filePage],
    { enabled: tab === "files" && !!head },
  )
  const conversation = usePoll(
    (signal) =>
      get<Conversation>(
        `/git/github/pulls/${pull.number}/conversation`,
        { path: ctx.repoPath, repository, page: commentPage },
        signal,
      ),
    0,
    [ctx.repoPath, repository, pull.number, commentPage],
    { enabled: tab === "conversation" },
  )
  const selected = files.data?.files.find((f) => f.filename === file)
  const changed = pull.headSha !== head || pull.base !== base || repoUrl !== repository
  const open = pull.state === "open"
  // A review with no words is the wrapper GitHub records around a batch of
  // inline comments; the comments themselves are their own entries.
  const entries = (conversation.data?.entries ?? []).filter(
    (e) => !(e.kind === "reviews" && e.state === "COMMENTED" && !e.body.trim()),
  )

  const reload = () => {
    setTarget(pullTarget(pull))
    if (changed) {
      setFilePage(1)
      setFile(null)
    }
    files.refresh()
    conversation.refresh()
    onChanged()
  }

  const posted = () => {
    // Typing or choosing a verdict while the comment travels starts another draft.
    setDraft((current) => (current === draft ? emptyReview : current))
    setWriting("write")
    setTab("conversation")
    conversation.refresh()
    onChanged()
  }

  // A comment joins the conversation and goes straight out. A verdict is
  // published on GitHub against one commit, so it is confirmed first, naming
  // the commit it lands on.
  const send = async () => {
    setError(undefined)
    if (verdict !== "comment") {
      const event = verdict
      ctx.confirm({
        title:
          event === "APPROVE" ? `Approve #${pull.number}?` : `Request changes on #${pull.number}?`,
        description: `Publish this review on ${repositoryLabel(repository)} for commit ${head?.slice(0, 7)} into ${base}.`,
        confirmLabel: "Publish review",
        action: async () => {
          try {
            await post(
              `/git/github/pulls/${pull.number}/review`,
              { body, event, ...target },
              { query: { path: ctx.repoPath } },
            )
            posted()
          } catch (e) {
            setError(new Error(errorMessage(e)))
            throw e
          }
        },
      })
      return
    }
    setSending(true)
    try {
      await post(
        `/git/github/pulls/${pull.number}/comment`,
        { repository, body: body.trim() },
        { query: { path: ctx.repoPath } },
      )
      notify.success(`Commented on #${pull.number}`)
      posted()
    } catch (e) {
      setError(new Error(errorMessage(e)))
    } finally {
      setSending(false)
    }
  }

  const blocked =
    sending ||
    !!ctx.busy ||
    (verdict === "comment" && !body.trim()) ||
    (verdict === "REQUEST_CHANGES" && !body.trim()) ||
    (verdict !== "comment" && (!head || changed || !open))

  return (
    // The two views as real tabs: arrow keys move between them and the
    // chosen one names the view under it. They were role=tab buttons with no
    // tablist, one of axe's critical findings on /git.
    <TabsPrimitive.Root
      value={tab}
      onValueChange={(next) => {
        setTab(next as "conversation" | "files")
      }}
    >
      <ViewTabList
        label={`Views of #${pull.number}`}
        size="sm"
        value={tab}
        className="px-3"
        views={[
          {
            key: "conversation",
            label: (
              <>
                <ChatBubble aria-hidden className="size-3.5 max-sm:hidden" />
                Conversation
              </>
            ),
            count: pull.comments,
            countRoom: 2,
          },
          {
            key: "files",
            label: (
              <>
                <FileText aria-hidden className="size-3.5 max-sm:hidden" />
                Files changed
              </>
            ),
            count: pull.files ?? undefined,
            countRoom: 2,
          },
        ]}
        trailing={
          <Button size="xs" variant="ghost" onClick={reload}>
            <RefreshClockwise />
            Reload
          </Button>
        }
      />
      {changed && (
        <Notice tone="warning" title="The pull request changed" className="m-3">
          Reload and review the new comparison before approving or requesting changes.
        </Notice>
      )}

      <TabsPrimitive.Content value={tab} className="outline-none">
        {tab === "files" ? (
          <>
            {files.error && <ErrorState className="m-3" error={files.error} />}
            {files.loading && !files.data && <LoadingRows className="p-3" rows={3} />}
            {!head && (
              <p className="p-3 text-hint text-muted-foreground">
                Reload the request to read its commit revision.
              </p>
            )}
            {files.data && !files.error && !files.loading && !files.data.files.length && (
              <p className="p-3 text-hint text-muted-foreground">
                {filePage === 1
                  ? "No changed files on this revision."
                  : "No more changed files on this page."}
              </p>
            )}
            {files.data && (
              <>
                {files.data.limited && (
                  <p className="p-3 text-hint text-warning">
                    GitHub limits this list to 3,000 files. Open the request on GitHub for the
                    remaining changes.
                  </p>
                )}
                <ul className="divide-y divide-hairline px-1.5 pointer-coarse:pt-2">
                  {files.data.files.map((f) => {
                    const status = FILE_STATUS[f.status] ?? FILE_STATUS.modified
                    return (
                      <li key={f.filename}>
                        <button
                          type="button"
                          aria-pressed={file === f.filename}
                          className={cn(
                            "flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left focus-ring-inset hover:bg-row-hover pointer-coarse:min-h-11",
                            file === f.filename && rowChosen,
                          )}
                          onClick={() => setFile(file === f.filename ? null : f.filename)}
                        >
                          <span
                            aria-label={f.status}
                            className="w-3 shrink-0 font-id text-hint font-semibold"
                            style={{ color: status.colour }}
                          >
                            {status.letter}
                          </span>
                          <FileIcon
                            entry={{
                              name: f.filename.split("/").pop() ?? f.filename,
                              isDir: false,
                              isSymlink: false,
                            }}
                            className="size-4 shrink-0"
                          />
                          <span className="min-w-0 flex-1 font-id text-hint wrap-anywhere">
                            {f.previous_filename ? `${f.previous_filename} → ` : ""}
                            {f.filename}
                          </span>
                          <span className="numeric shrink-0 font-id text-hint">
                            <span className="text-git-added">+{f.additions}</span>{" "}
                            <span className="text-git-deleted">−{f.deletions}</span>
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
                <HistoryPaging
                  busy={files.loading}
                  start={(filePage - 1) * 100}
                  unit="items"
                  count={files.data.files.length}
                  hasMore={files.data.hasMore}
                  onPrevious={() => setFilePage(filePage - 1)}
                  onNext={() => setFilePage(filePage + 1)}
                />
              </>
            )}
            {selected &&
              (selected.patch ? (
                <DiffView body={selected.patch} singleFile lineNumbers />
              ) : (
                <p className="p-3 text-hint text-muted-foreground">
                  GitHub supplied no text patch for this file. It may be binary or too large; open
                  it on GitHub to inspect it.
                </p>
              ))}
          </>
        ) : (
          <div className="space-y-2.5 p-3">
            {conversation.error && <ErrorState error={conversation.error} />}
            {conversation.loading && !conversation.data && (
              <LoadingRows rows={3} label="Reading comments" />
            )}
            {conversation.data && entries.length === 0 && (
              <p className="text-hint text-muted-foreground">
                No comments yet — be the first to say something below.
              </p>
            )}
            {entries.map((e) => {
              const review = e.kind === "reviews" ? REVIEW_STATE[e.state ?? ""] : undefined
              return (
                <CommentCard
                  key={`${e.kind}:${e.id}`}
                  author={e.author}
                  action={
                    review
                      ? review.action
                      : e.kind === "inline"
                        ? "commented on a line"
                        : "commented"
                  }
                  mark={
                    review?.Glyph ? (
                      <review.Glyph aria-hidden className={cn("size-3.5 shrink-0", review.tone)} />
                    ) : undefined
                  }
                  location={e.path ? `${e.path}${e.line ? `:${e.line}` : ""}` : undefined}
                  at={e.at}
                  body={e.body}
                  repoUrl={repoUrl}
                />
              )
            })}
            {conversation.data && (conversation.data.hasMore || commentPage > 1) && (
              <HistoryPaging
                busy={conversation.loading}
                start={(commentPage - 1) * 100}
                unit="items"
                count={conversation.data.entries.length}
                hasMore={conversation.data.hasMore}
                onPrevious={() => setCommentPage(commentPage - 1)}
                onNext={() => setCommentPage(commentPage + 1)}
              />
            )}
          </div>
        )}
      </TabsPrimitive.Content>

      {ctx.canControl && <Hold until={!conversation.loading || conversation.data !== undefined} />}
      {ctx.canControl && (
        <form
          aria-label={`Comment on #${pull.number}`}
          className="space-y-2.5 p-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (!blocked) void send()
          }}
        >
          <div className="flex min-w-0 items-start gap-2.5">
            {ctx.githubLogin ? (
              <ForgeFace
                login={ctx.githubLogin}
                provider="github"
                size="sm"
                account
                className="mt-0.5 max-sm:hidden"
              />
            ) : null}
            <div className="min-w-0 flex-1 overflow-hidden rounded-lg border border-field-edge bg-field focus-ring-within transition-colors duration-fast hover:border-field-edge-hover">
              <TabsPrimitive.Root
                value={writing}
                onValueChange={(next) => setWriting(next as "write" | "preview")}
              >
                <ViewTabList
                  label="Comment"
                  size="sm"
                  value={writing}
                  className="px-1"
                  views={[
                    { key: "write", label: "Write" },
                    { key: "preview", label: "Preview" },
                  ]}
                  trailing={
                    <span className="min-w-0 truncate pr-2 text-micro text-muted-foreground">
                      {ctx.githubLogin ? `as ${ctx.githubLogin}` : "as the checkout's owner"}
                    </span>
                  }
                />
                <TabsPrimitive.Content value={writing} className="outline-none">
                  {writing === "preview" && (
                    <p className="px-3 pt-2 text-hint text-muted-foreground">
                      Draft preview · unpublished
                    </p>
                  )}
                  {writing === "write" ? (
                    <Textarea
                      aria-label="Comment"
                      value={body}
                      onChange={(e) => setDraft({ body: e.target.value, verdict })}
                      onKeyDown={(e) => {
                        if (
                          (e.metaKey || e.ctrlKey) &&
                          e.key === "Enter" &&
                          !e.nativeEvent.isComposing
                        ) {
                          e.preventDefault()
                          if (!e.repeat && !blocked) void send()
                        }
                      }}
                      maxLength={60000}
                      rows={4}
                      placeholder={
                        open ? "Leave a comment, or review the changes" : "Leave a comment"
                      }
                      className="min-h-24 resize-y rounded-none border-0 bg-transparent text-body outline-none pointer-coarse:resize-none"
                    />
                  ) : body.trim() ? (
                    <Markdown source={body} repoUrl={repoUrl} className="min-h-24 px-3 py-2.5" />
                  ) : (
                    <p className="min-h-24 px-3 py-2.5 text-hint text-muted-foreground">
                      Nothing to preview.
                    </p>
                  )}
                </TabsPrimitive.Content>
              </TabsPrimitive.Root>
              <p className="flex items-center gap-1.5 px-3 pb-2 text-micro text-muted-foreground">
                <AcronymMarkdown aria-hidden className="size-3.5" />
                Markdown works · Ctrl/⌘+Enter to send
              </p>
            </div>
          </div>
          {error != null && <ErrorState error={error} />}
          {!open && verdict !== "comment" && (
            <Notice tone="warning" title="This pull request is no longer open">
              Choose Comment to post your draft without a review.
            </Notice>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2 pointer-coarse:gap-y-4">
            {(open || verdict !== "comment") && (
              <Segments<Verdict>
                label="What to post"
                value={verdict}
                onChange={(verdict) => setDraft({ body, verdict })}
                options={[
                  { value: "comment", label: "Comment" },
                  { value: "APPROVE", label: "Approve", disabled: !open },
                  { value: "REQUEST_CHANGES", label: "Request changes", disabled: !open },
                ]}
              />
            )}
            <Button size="sm" variant="outline" type="submit" disabled={blocked} pending={sending}>
              {verdict === "APPROVE" ? (
                <CheckCircle />
              ) : verdict === "REQUEST_CHANGES" ? (
                <CrossCircle />
              ) : (
                <PaperAirplane />
              )}
              {verdict === "APPROVE"
                ? "Approve"
                : verdict === "REQUEST_CHANGES"
                  ? "Request changes"
                  : "Comment"}
            </Button>
          </div>
        </form>
      )}
    </TabsPrimitive.Root>
  )
}

type Job = {
  databaseId: number
  name: string
  status: string
  conclusion: string
  steps: { number: number; name: string; status: string; conclusion: string }[]
}
export function WorkflowPreview({
  id,
  ctx,
  onClose,
}: {
  id: number
  ctx: PreviewContext
  onClose: () => void
}) {
  const run = usePoll(
    (signal) =>
      get<{ name: string; url: string; status: string; conclusion: string; jobs: Job[] }>(
        `/git/github/runs/${id}`,
        { path: ctx.repoPath },
        signal,
      ),
    30000,
    [ctx.repoPath, id],
  )
  const [jobID, setJobID] = useState<number | null>(null)
  const [step, setStep] = useState("")
  const [failed, setFailed] = useState(false)
  const job = run.data?.jobs.find((j) => j.databaseId === jobID)
  const log = usePoll(
    (signal) =>
      get<{ body: string }>(
        `/git/github/runs/${id}/log`,
        { path: ctx.repoPath, job: jobID, step: step || undefined, failed },
        signal,
      ),
    0,
    [ctx.repoPath, id, jobID, step, failed],
    { enabled: !!jobID },
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewHeader
        title={run.data?.name || `Workflow run ${id}`}
        subtitle={
          run.data ? `${run.data.status} · ${run.data.conclusion || "pending"}` : "Loading jobs…"
        }
        onClose={onClose}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {run.error && <ErrorState error={run.error} className="m-3" />}
        {run.loading && !run.data && <LoadingRows className="p-3" rows={3} />}
        {run.data && (
          <>
            <div className="px-3 py-2">
              <Button size="xs" variant="ghost" className="-ml-1.5" asChild>
                <a href={run.data.url} target="_blank" rel="noreferrer">
                  <External />
                  Open on GitHub
                </a>
              </Button>
            </div>
            <ul className="divide-y divide-hairline px-1.5">
              {run.data.jobs.map((j) => (
                <li key={j.databaseId}>
                  <button
                    type="button"
                    aria-pressed={j.databaseId === jobID}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-1.5 py-2 text-left text-xs focus-ring-inset hover:bg-row-hover pointer-coarse:min-h-11",
                      j.databaseId === jobID && rowChosen,
                    )}
                    onClick={() => {
                      setJobID(j.databaseId)
                      setStep("")
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">{j.name}</span>
                    <span
                      className={
                        j.conclusion === "failure" ? "text-destructive" : "text-muted-foreground"
                      }
                    >
                      {j.conclusion || j.status}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {job && (
          <>
            <div className="flex flex-wrap items-center gap-2 p-3 pointer-coarse:gap-y-4">
              <p className="basis-full text-body font-medium wrap-anywhere">{job.name}</p>
              <Select
                value={step || "all"}
                onValueChange={(v) => setStep(v === "all" ? "" : v)}
                aria-label="Workflow step"
                className="min-w-0 flex-1 basis-40"
              >
                <SelectItem value="all">All steps</SelectItem>
                {job.steps.map((s) => (
                  <SelectItem key={s.number} value={s.name}>
                    {s.name} · {s.conclusion || s.status}
                  </SelectItem>
                ))}
              </Select>
              <FilterChip selected={failed} onClick={() => setFailed(!failed)}>
                Failed only
              </FilterChip>
              <Button size="xs" variant="ghost" onClick={log.refresh}>
                Reload log
              </Button>
            </div>
            {log.error && <ErrorState error={log.error} className="m-3" />}
            {log.loading && !log.data && <LoadingRows className="p-3" rows={4} />}
            {log.data && (
              <pre className="overflow-auto p-3 font-mono text-hint whitespace-pre">
                {log.data.body || "No log output for this selection."}
              </pre>
            )}
          </>
        )}
      </div>
    </div>
  )
}
