"use client"

import { CommitPrompt } from "@/components/git/commit-prompt"
import { useEffect, useState } from "react"
import {
  ClockRewind,
  Copy,
  CornerUpLeft,
  Cross,
  RotateCounterClockwise,
  GitTag,
} from "@/components/icons"
import { errorMessage, get, post } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { relativeTime, timestamp } from "@/lib/format"
import { cn } from "@/lib/utils"
import { gitStyle, type GitTone } from "@/lib/git-status"
import type {
  GitChangedFile,
  GitCommit,
  GitCommitDetail,
  GitComparison,
  GitResult,
  GitStash,
  GitStatus,
} from "@/lib/types"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { useReadSession } from "@/hooks/use-auth"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { GraphPanel } from "@/components/git/graph-panel"
import { FilePreview } from "@/components/git/file-preview"
import type { GitFileDraft, GitFileDrafts } from "@/components/git/file-drafts"
import { DiffView } from "@/components/diff-view"
import type { GitRun } from "@/components/git/run"
import { PreviewHeader } from "@/components/git/preview-header"
import { ConflictPreview } from "@/components/git/conflict-preview"
import { PartialPreview } from "@/components/git/partial-preview"
import { WorkflowPreview } from "@/components/git/github-review"
import { PullPreview } from "@/components/git/pull-preview"
import { RebasePreview } from "@/components/git/rebase-preview"
import { SubmodulePreview, LFSPreview, PatchPreview } from "@/components/git/extras-preview"
import { ForgePreview } from "@/components/git/forge-preview"
import { BlamePreview, RecoveryPreview, CommitSignature } from "@/components/git/inspect-panels"

import { SourceBranch, SourceCommit, SourceMerge } from "@/components/git/glyphs"
import { AuthorMark } from "@/components/git/marks"
import { RefTags } from "@/components/git/ref-tags"
import { currentCheckout } from "@/components/git/change-target"
import { applyStash, stashDiff, stashPlace } from "@/components/git/stash-place"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { rowChosen } from "@/components/row-list"
import { Tag } from "@/components/tag"
import { VerbBar, type Verb } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

/** What the preview column is showing. */
export type GitPreview =
  | { kind: "graph" }
  | { kind: "partial"; file: string; staged: boolean }
  | { kind: "conflict"; file: string }
  | {
      kind: "diff"
      title: string
      subtitle?: string
      body: string
      /** One file's diff, titled with its name — the renderer can drop git's
       *  header rather than repeat it. */
      singleFile?: boolean
    }
  | { kind: "recovery" }
  | { kind: "rebase" }
  | { kind: "submodules" | "lfs" | "exchange" }
  | { kind: "forge" }
  | { kind: "blame"; file: string; ref?: string }
  | { kind: "file"; path: string }
  | { kind: "commit"; sha: string; subject?: string; file?: string }
  | { kind: "stash"; stash: GitStash }
  | { kind: "compare"; base: string; head: string }
  | { kind: "pull"; number: number; title?: string }
  | { kind: "workflow"; id: number }

/** What every preview gets from the workspace. */
export type PreviewContext = {
  fileDrafts: GitFileDrafts
  onFileDraft: (path: string, update: (current?: GitFileDraft) => GitFileDraft | undefined) => void
  repoPath: string
  branch: string
  canWrite: boolean
  canControl: boolean
  canDestruct: boolean
  canAdmin?: boolean
  status: PollState<GitStatus>
  busy?: string
  run: GitRun
  confirm: (req: ConfirmRequest) => void
  onChanged: () => void
  onSelect: (p: GitPreview) => void
  /** Narrow the history tab to one file's commits. */
  onFileHistory: (path: string) => void
  /** The GitHub account comments and reviews are posted as, when signed in. */
  githubLogin?: string
}

/**
 * The right-hand column of the repo workspace: whatever the operator last
 * clicked. A changed file shows as a diff; a commit as its message and the
 * files it touched, each one a click from its own diff; a stash as what it
 * holds; a branch comparison as the commits it would bring; a pull request as
 * its review state and the button that merges it; a file picked from the tree
 * opens in place for editing. This is what keeps the whole thing on one screen
 * — the point of the integrated tree is that looking at a file, or its diff,
 * never sends you to another page.
 */
export function PreviewPanel({
  preview,
  ctx,
  onClose,
}: {
  preview: GitPreview | null
  ctx: PreviewContext
  onClose: () => void
}) {
  if (!preview) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <EmptyState
          icon={SourceMerge}
          title="Nothing selected"
          description="Click a changed file to see what changed, a commit to see what it did, or a file in the tree to open it here."
        />
      </div>
    )
  }
  switch (preview.kind) {
    case "graph":
      return <GraphPanel repoPath={ctx.repoPath} onClose={onClose} onSelect={ctx.onSelect} />
    case "partial":
      return (
        <PartialPreview
          key={`${preview.file}:${preview.staged}`}
          file={preview.file}
          staged={preview.staged}
          ctx={ctx}
          onClose={onClose}
        />
      )
    case "conflict":
      return <ConflictPreview key={preview.file} file={preview.file} ctx={ctx} onClose={onClose} />
    case "recovery":
      return <RecoveryPreview key={ctx.repoPath} ctx={ctx} onClose={onClose} />
    case "blame":
      return (
        <BlamePreview
          key={`${preview.file}:${preview.ref}`}
          ctx={ctx}
          file={preview.file}
          refName={preview.ref}
          onClose={onClose}
        />
      )
    case "diff":
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <PreviewHeader title={preview.title} subtitle={preview.subtitle} onClose={onClose} />
          <DiffView
            lineNumbers
            body={preview.body}
            singleFile={preview.singleFile}
            className="min-h-0 flex-1 animate-rise"
          />
        </div>
      )
    case "file":
      return (
        <FilePreview
          key={preview.path}
          path={preview.path}
          ctx={ctx}
          canWrite={ctx.canWrite}
          onClose={onClose}
          onChanged={ctx.onChanged}
        />
      )
    case "commit":
      return (
        <CommitPreview
          key={preview.sha}
          sha={preview.sha}
          subject={preview.subject}
          initialFile={preview.file}
          ctx={ctx}
          onClose={onClose}
        />
      )
    case "stash":
      return (
        <StashPreview key={preview.stash.sha} stash={preview.stash} ctx={ctx} onClose={onClose} />
      )
    case "compare":
      return (
        <ComparePreview
          key={`${preview.base}..${preview.head}`}
          base={preview.base}
          head={preview.head}
          ctx={ctx}
          onClose={onClose}
        />
      )
    case "pull":
      return (
        <PullPreview
          key={preview.number}
          number={preview.number}
          title={preview.title}
          ctx={ctx}
          onClose={onClose}
        />
      )
    case "workflow":
      return <WorkflowPreview key={preview.id} id={preview.id} ctx={ctx} onClose={onClose} />
    case "rebase":
      return <RebasePreview ctx={ctx} onClose={onClose} />
    case "submodules":
      return <SubmodulePreview ctx={ctx} onClose={onClose} />
    case "lfs":
      return <LFSPreview ctx={ctx} onClose={onClose} />
    case "exchange":
      return <PatchPreview ctx={ctx} onClose={onClose} />
    case "forge":
      return <ForgePreview ctx={ctx} onClose={onClose} />
  }
}

const CHANGE_TONE: Record<string, GitTone> = {
  added: "added",
  deleted: "deleted",
  renamed: "renamed",
  copied: "renamed",
}

const CHANGE_LETTER: Record<string, string> = {
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  modified: "M",
}

/**
 * One commit: its message, what it touched, and what can be done with it.
 *
 * The file list is the part a plain diff hides — in a forty-file commit the
 * question "did this touch the migrations" is answered by the list and not
 * by scrolling — and each file is a click from its own diff, drawn under the
 * list so the list stays in view. "All files" is one click away for the
 * reader who wants the whole thing.
 */
function CommitPreview({
  sha,
  subject,
  initialFile,
  ctx,
  onClose,
}: {
  sha: string
  subject?: string
  initialFile?: string
  ctx: PreviewContext
  onClose: () => void
}) {
  const detail = usePoll(
    (signal) => get<GitCommitDetail>("/git/commit", { path: ctx.repoPath, ref: sha }, signal),
    0,
    [ctx.repoPath, sha],
  )
  // Which file's diff is open under the list; "" is every file at once.
  const [file, setFile] = useState<string | null>(initialFile ?? null)
  const [diff, setDiff] = useState<{ key: string; body?: string; error?: string }>()
  const [naming, setNaming] = useState<"branch" | "tag" | null>(null)

  useEffect(() => {
    if (file === null) return
    const controller = new AbortController()
    const key = `${sha}:${file}`
    get<{ diff: string }>(
      "/git/diff",
      { path: ctx.repoPath, ref: sha, file: file || undefined },
      controller.signal,
    )
      .then((res) => setDiff({ key, body: res.diff }))
      .catch((err) => !controller.signal.aborted && setDiff({ key, error: errorMessage(err) }))
    return () => controller.abort()
  }, [ctx.repoPath, sha, file])

  const c = detail.data
  const q = { path: ctx.repoPath }
  const current = diff?.key === `${sha}:${file}` ? diff : undefined

  const verbs: Verb[] = []
  verbs.push({
    key: "copy",
    label: "Copy SHA",
    icon: Copy,
    inline: true,
    run: () => void copyText(sha, "Commit id copied"),
  })
  if (ctx.canControl) {
    verbs.push({
      key: "branch",
      label: "Branch here",
      icon: SourceBranch,
      run: () => setNaming("branch"),
    })
    verbs.push({
      key: "tag",
      label: "Tag this commit",
      icon: GitTag,
      run: () => setNaming("tag"),
    })
    verbs.push({
      key: "cherry",
      label: "Cherry-pick onto " + ctx.branch,
      icon: CornerUpLeft,
      disabled: !!ctx.busy,
      run: () =>
        void ctx
          .run("Cherry-picked", () =>
            post<GitResult>(
              "/git/operation/start",
              { operation: "cherry-pick", ref: sha },
              { query: q },
            ),
          )
          .catch(() => undefined),
    })
    verbs.push({
      key: "revert",
      label: "Revert this commit",
      icon: RotateCounterClockwise,
      disabled: !!ctx.busy,
      run: () =>
        ctx.confirm({
          title: `Revert ${sha.slice(0, 7)}`,
          confirmLabel: "Revert",
          description: (
            <p>
              A new commit is recorded that undoes “{c?.subject ?? subject ?? sha.slice(0, 7)}”.
              Nothing is rewritten. If the undo clashes with later changes, resolve the conflicts in
              Changes and continue.
            </p>
          ),
          action: async () => {
            await ctx.run("Reverted", () =>
              post<GitResult>(
                "/git/operation/start",
                { operation: "revert", ref: sha },
                { query: q },
              ),
            )
          },
        }),
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewHeader
        mono={false}
        title={c?.subject ?? subject ?? sha.slice(0, 7)}
        subtitle={
          c ? (
            <>
              <AuthorMark
                name={c.author}
                email={c.email}
                className="mr-1 inline-flex align-text-bottom"
              />
              <span className="font-mono">{c.short}</span> · {c.author} · {timestamp(c.at)}
              {c.isMerge ? " · merge" : ""}
            </>
          ) : (
            "loading…"
          )
        }
        onClose={onClose}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {detail.error && <ErrorState error={detail.error} className="m-3" />}
        {detail.loading && !c && <LoadingRows className="p-3" rows={5} />}
        {c && (
          <div className="animate-rise">
            <div className="space-y-2 px-3 py-2.5">
              {c.refs && <RefTags refs={c.refs} />}
              {c.body && (
                <p className="text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
                  {c.body}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-hint text-muted-foreground">
                <span className="numeric">
                  {c.changes.length} file{c.changes.length === 1 ? "" : "s"}
                </span>
                <span className="numeric font-id">
                  <span className="text-git-added">+{c.insertions}</span>{" "}
                  <span className="text-git-deleted">−{c.deletions}</span>
                </span>
                {c.parents && c.parents.length > 0 && (
                  <span className="numeric font-mono">
                    parent{c.parents.length === 1 ? "" : "s"}{" "}
                    {c.parents.map((p, i) => (
                      <button
                        key={p}
                        type="button"
                        className="min-h-6 px-1 focus-ring-inset hover:text-foreground hover:underline pointer-coarse:min-h-11"
                        onClick={() => ctx.onSelect({ kind: "commit", sha: p })}
                      >
                        {p.slice(0, 7)}
                        {i < c.parents!.length - 1 ? " " : ""}
                      </button>
                    ))}
                  </span>
                )}
              </div>
              <CommitSignature repoPath={ctx.repoPath} sha={sha} />
              <VerbBar verbs={verbs} />
            </div>

            <div className="sticky top-0 z-raised flex min-h-8 items-center gap-2 bg-card px-3 pointer-coarse:min-h-11">
              <span className="eyebrow">Files</span>
              <span className="flex-1" />
              <Button
                size="xs"
                variant="ghost"
                aria-pressed={file === ""}
                onClick={() => setFile(file === "" ? null : "")}
              >
                All files
              </Button>
            </div>
            <ul className="divide-y divide-hairline px-1.5">
              {c.changes.map((f) => (
                <ChangedFileRow
                  key={f.path}
                  file={f}
                  active={file === f.path}
                  onClick={() => setFile(file === f.path ? null : f.path)}
                  onHistory={() => ctx.onFileHistory(f.path)}
                />
              ))}
              {c.changes.length === 0 && (
                <EmptyNote as="li" dense>
                  This commit changed no files.
                </EmptyNote>
              )}
            </ul>

            {file !== null && (
              // Its own stack, so the pinned line numbers pass under the pinned "Files".
              <div className="isolate pt-2">
                {!current && <LoadingRows className="p-3" rows={4} />}
                {current?.error && <p className="p-3 text-xs text-destructive">{current.error}</p>}
                {current?.body !== undefined && (
                  <DiffView
                    lineNumbers
                    body={current.body || "No textual diff (binary file, or no line changes)."}
                    singleFile={file !== ""}
                    className="animate-rise"
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {naming && (
        <CommitPrompt
          kind={naming}
          repoPath={ctx.repoPath}
          sha={sha}
          run={ctx.run}
          onClose={() => setNaming(null)}
        />
      )}
    </div>
  )
}

function ChangedFileRow({
  file,
  active,
  onClick,
  onHistory,
}: {
  file: GitChangedFile
  active: boolean
  onClick: () => void
  onHistory: () => void
}) {
  const tone = CHANGE_TONE[file.status] ?? "modified"
  return (
    <li className="min-w-0">
      <div
        className={cn(
          "group flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-row-hover pointer-coarse:py-0",
          active && rowChosen,
        )}
        style={gitStyle(tone)}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="w-3 shrink-0 text-center font-id text-micro font-medium text-(--git-colour)">
              {CHANGE_LETTER[file.status] ?? "M"}
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {file.status}
            {file.from ? ` from ${file.from}` : ""}
          </TooltipContent>
        </Tooltip>
        <button
          type="button"
          onClick={onClick}
          aria-pressed={active}
          className={cn(
            "min-h-6 min-w-0 flex-1 truncate text-left font-id text-xs focus-ring-inset hover:underline pointer-coarse:min-h-11",
            file.status === "deleted" && "text-muted-foreground line-through",
          )}
        >
          {file.path}
        </button>
        {file.binary ? (
          <Tag>binary</Tag>
        ) : (
          <span className="numeric shrink-0 font-id text-micro">
            <span className="text-git-added">+{file.insertions}</span>{" "}
            <span className="text-git-deleted">−{file.deletions}</span>
          </span>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`History of ${file.path}`}
              className="size-6 shrink-0 p-0 text-muted-foreground hover:text-foreground pointer-coarse:size-11"
              onClick={onHistory}
            >
              <ClockRewind className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Every commit that touched this file</TooltipContent>
        </Tooltip>
      </div>
    </li>
  )
}

/** What a stash holds, and the three things to do with it. */
function StashPreview({
  stash,
  ctx,
  onClose,
}: {
  stash: GitStash
  ctx: PreviewContext
  onClose: () => void
}) {
  const session = useReadSession()
  const diff = usePoll(
    (signal) => stashDiff(ctx.repoPath, stash, signal),
    0,
    [ctx.repoPath, stash.sha],
    { remember: false },
  )
  const waiting = !!ctx.busy || diff.loading || !!diff.error || typeof diff.data?.diff !== "string"
  const cannotApply = waiting || !currentCheckout(ctx.repoPath, ctx.status)
  const verbs: Verb[] = []
  if (ctx.canControl) {
    verbs.push({
      key: "apply",
      label: "Apply",
      icon: CornerUpLeft,
      inline: true,
      disabled: cannotApply,
      run: () =>
        void ctx
          .run("Stash applied", () => applyStash(ctx.repoPath, ctx.status, session, stash, "apply"))
          .then(onClose)
          .catch(() => undefined),
    })
    verbs.push({
      key: "pop",
      label: "Pop",
      icon: RotateCounterClockwise,
      inline: true,
      disabled: cannotApply,
      run: () =>
        void ctx
          .run("Stash popped", () => applyStash(ctx.repoPath, ctx.status, session, stash, "pop"))
          .then(onClose)
          .catch(() => undefined),
    })
  }
  if (ctx.canDestruct) {
    verbs.push({
      key: "drop",
      label: "Drop",
      icon: Cross,
      danger: true,
      disabled: waiting,
      run: () =>
        ctx.confirm({
          title: "Drop stash",
          restsOn: diff,
          confirmLabel: "Drop",
          subject: {
            mark: <SourceCommit className="size-5 text-muted-foreground" />,
            name: stash.sha.slice(0, 12),
            facts: <span className="truncate">{stash.message}</span>,
          },
          description: (
            <p>“{stash.message}” is thrown away. The changes it holds are not recoverable.</p>
          ),
          action: async (c) => {
            const index = await stashPlace(ctx.repoPath, stash, session)
            await post(
              "/git/stash/drop",
              { index },
              {
                confirm: c,
                query: { path: ctx.repoPath, sha: stash.sha },
              },
            )
            ctx.onChanged()
            onClose()
          },
        }),
    })
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewHeader
        mono={false}
        title={stash.message}
        subtitle={
          <>
            stash {stash.sha.slice(0, 12)}
            {stash.branch ? ` · on ${stash.branch}` : ""}
            {stash.at ? ` · ${relativeTime(stash.at)}` : ""}
          </>
        }
        onClose={onClose}
      />
      {verbs.length > 0 && (
        <div className="shrink-0 space-y-2 px-3 py-2">
          {ctx.canControl && (
            <p className="text-hint text-muted-foreground">
              Apply keeps the stash. Pop removes it after a successful apply.
            </p>
          )}
          <VerbBar verbs={verbs} />
        </div>
      )}
      {diff.error && <ErrorState error={diff.error} onRetry={diff.refresh} className="m-3" />}
      {diff.loading && !diff.data && <LoadingRows className="p-3" rows={6} />}
      {diff.data && (
        <DiffView
          lineNumbers
          body={diff.data.diff || "This stash holds no textual changes."}
          className="min-h-0 flex-1 animate-rise"
        />
      )}
    </div>
  )
}

/** What one branch has that another does not. */
function ComparePreview({
  base,
  head,
  ctx,
  onClose,
}: {
  base: string
  head: string
  ctx: PreviewContext
  onClose: () => void
}) {
  const cmp = usePoll(
    (signal) => get<GitComparison>("/git/compare", { path: ctx.repoPath, base, head }, signal),
    0,
    [ctx.repoPath, base, head],
  )
  const d = cmp.data
  const [file, setFile] = useState<string | null>(null)
  const diff = usePoll(
    (signal) =>
      get<{ diff: string }>(
        "/git/compare/diff",
        {
          path: ctx.repoPath,
          base: d?.baseSha ?? base,
          head: d?.headSha ?? head,
          file: file || undefined,
        },
        signal,
      ),
    0,
    [ctx.repoPath, d?.baseSha, d?.headSha, base, head, file],
    { enabled: !!d && file !== null },
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewHeader
        title={`${base} ← ${head}`}
        subtitle={
          d ? (
            <>
              <span className="numeric">{d.ahead}</span> commit{d.ahead === 1 ? "" : "s"} to bring
              in{d.behind > 0 ? ` · ${base} is ${d.behind} ahead of ${head}` : ""} ·{" "}
              <span className="numeric">{d.files}</span> file{d.files === 1 ? "" : "s"} ·{" "}
              <span className="numeric font-id">
                <span className="text-git-added">+{d.insertions}</span>{" "}
                <span className="text-git-deleted">−{d.deletions}</span>
              </span>
            </>
          ) : (
            "comparing…"
          )
        }
        onClose={onClose}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {cmp.error && <ErrorState error={cmp.error} className="m-3" />}
        {cmp.loading && !d && <LoadingRows className="p-3" rows={5} />}
        {d && (d.changes?.length ?? 0) > 0 && (
          <>
            <div className="flex min-h-8 items-center gap-2 px-3 pointer-coarse:min-h-11">
              <span className="eyebrow min-w-0 flex-1">Files</span>
              <Button
                size="xs"
                variant="ghost"
                aria-pressed={file === ""}
                onClick={() => setFile(file === "" ? null : "")}
              >
                All files
              </Button>
            </div>
            <ul className="divide-y divide-hairline px-1.5">
              {d.changes?.map((f) => (
                <ChangedFileRow
                  key={f.path}
                  file={f}
                  active={file === f.path}
                  onClick={() => setFile(file === f.path ? null : f.path)}
                  onHistory={() => ctx.onFileHistory(f.path)}
                />
              ))}
            </ul>
            {file !== null && (
              <div className="py-2">
                {diff.error && <ErrorState error={diff.error} className="m-3" />}
                {diff.loading && !diff.data && <LoadingRows className="p-3" rows={4} />}
                {diff.data && <DiffView lineNumbers body={diff.data.diff} singleFile={!!file} />}
              </div>
            )}
          </>
        )}
        {d && d.commits.length === 0 && (
          <EmptyState
            className="m-3"
            icon={SourceMerge}
            title={`${base} already has everything on ${head}`}
          />
        )}
        {d && d.commits.length > 0 && (
          <ul className="animate-rise divide-y divide-hairline px-1.5">
            {d.commits.map((c) => (
              <CommitRow
                key={c.sha}
                commit={c}
                onClick={() => ctx.onSelect({ kind: "commit", sha: c.sha, subject: c.subject })}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/** A commit as one line, for the lists a preview draws. */
export function CommitRow({ commit: c, onClick }: { commit: GitCommit; onClick: () => void }) {
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={onClick}
        className="flex w-full min-w-0 items-start gap-3 rounded-lg px-1.5 py-1.5 text-left focus-ring-inset transition-colors hover:bg-row-hover"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs">{c.subject}</span>
          <span className="block truncate text-micro text-muted-foreground">
            <span className="font-mono">{c.short}</span> · {c.author} · {relativeTime(c.at)}
          </span>
        </span>
        {(c.insertions > 0 || c.deletions > 0) && (
          <span className="numeric mt-px shrink-0 font-id text-micro">
            <span className="text-git-added">+{c.insertions}</span>{" "}
            <span className="text-git-deleted">−{c.deletions}</span>
          </span>
        )}
      </button>
    </li>
  )
}
