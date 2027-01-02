"use client"

import { useState } from "react"
import { errorMessage, get, post } from "@/lib/api"
import type { GitPartialDiff, GitResult } from "@/lib/types"
import { useReadSession } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { DiffView } from "@/components/diff-view"
import {
  checkChanges,
  checkoutHead,
  currentCheckout,
  stageTarget,
} from "@/components/git/change-target"
import { PreviewHeader } from "@/components/git/preview-header"
import type { PreviewContext } from "@/components/git/preview-panel"
import { ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"

export function PartialPreview({
  file,
  staged,
  ctx,
  onClose,
}: {
  file: string
  staged: boolean
  ctx: PreviewContext
  onClose: () => void
}) {
  const status = ctx.status.data
  const target = status && stageTarget(status, staged, file)
  const diff = usePoll(
    (signal) =>
      get<GitPartialDiff>(
        "/git/patch",
        { path: ctx.repoPath, file, staged: String(staged) },
        signal,
      ),
    0,
    // Keep a line selection when a poll reports an unrelated file changing.
    [ctx.repoPath, file, staged, status && checkoutHead(status.repo), status?.operation],
    // Lines are picked by hand out of this, and staged by the diff's own version.
    { remember: false },
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewHeader
        title={file}
        subtitle={staged ? "Staged — ready to commit" : "Working tree"}
        onClose={onClose}
      />
      {diff.error && <ErrorState error={diff.error} onRetry={diff.refresh} className="m-3" />}
      {diff.loading && !diff.data && <LoadingRows className="p-3" rows={8} />}
      {diff.data && (
        <PartialSelection
          key={diff.data.version}
          diff={diff.data}
          ctx={ctx}
          ready={
            !!target && currentCheckout(ctx.repoPath, ctx.status) && !diff.error && !diff.loading
          }
          onReload={diff.refresh}
        />
      )}
    </div>
  )
}

function PartialSelection({
  diff,
  ctx,
  ready,
  onReload,
}: {
  diff: GitPartialDiff
  ctx: PreviewContext
  ready: boolean
  onReload: () => void
}) {
  const session = useReadSession()
  const [selected, setSelected] = useState<number[]>([])
  const [error, setError] = useState<string>()
  const apply = async (whole = false) => {
    setError(undefined)
    try {
      await ctx.run(diff.staged ? "Unstaged" : "Staged", async () => {
        const query = await checkChanges(ctx.repoPath, ctx.status, session, (now) =>
          stageTarget(now, diff.staged, diff.file),
        )
        return whole
          ? post<GitResult>(
              diff.staged ? "/git/unstage" : "/git/stage",
              { files: [diff.file] },
              { query },
            )
          : post<GitResult>(
              "/git/patch/stage",
              { file: diff.file, staged: diff.staged, version: diff.version, lines: selected },
              { query },
            )
      })
      onReload()
    } catch (err) {
      setError(errorMessage(err))
    }
  }
  return (
    <>
      {error && (
        <Notice title="Could not apply the selection" tone="danger" className="m-3">
          {error}
        </Notice>
      )}
      {diff.reason && <p className="px-3 py-2 text-hint text-muted-foreground">{diff.reason}</p>}
      <DiffView
        lineNumbers
        singleFile
        body={diff.body || "No textual changes."}
        className="min-h-0 flex-1"
        selection={
          ctx.canControl && !diff.reason
            ? { lines: diff.lines, selected, onChange: setSelected, disabled: !!ctx.busy || !ready }
            : undefined
        }
      />
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2 pointer-coarse:gap-y-3">
        <Button
          size="xs"
          variant="ghost"
          className="-ml-2"
          disabled={!!ctx.busy}
          onClick={onReload}
        >
          Reload diff
        </Button>
        <span className="flex-1" />
        {ctx.canControl && (
          <>
            <Button
              size="xs"
              variant="outline"
              disabled={!!ctx.busy || !ready}
              onClick={() => void apply(true)}
            >
              {diff.staged ? "Unstage file" : "Stage file"}
            </Button>
            {!diff.reason && (
              <Button
                size="xs"
                variant="outline"
                disabled={!!ctx.busy || !ready || selected.length === 0}
                onClick={() => void apply()}
              >
                {diff.staged ? "Unstage" : "Stage"} selected ({selected.length})
              </Button>
            )}
          </>
        )}
      </div>
    </>
  )
}
