"use client"

import { diffCounts } from "@/lib/line-diff"
import { useMemo, useState } from "react"
import {
  ArrowCircleUp,
  ClockRewind,
  Copy,
  FileText,
  Play,
  RefreshClockwise,
  RotateClockwise,
  StopCircle,
  Trash,
} from "@/components/icons"
import { get } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { calendarDate, clockMinute } from "@/lib/format"
import { usePanelSize } from "@/lib/panel-size"
import { cn } from "@/lib/utils"
import type { StackDeployment } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useNow } from "@/hooks/use-now"
import { AuthorMark } from "@/components/git/marks"
import { ago } from "@/components/procs/units"
import { CopyAction } from "@/components/copy"
import { Pane, PaneHeader } from "@/components/panel"
import { PaneBack, PaneBar, paneShown } from "@/components/phone-panes"
import { ResizeHandle } from "@/components/resize-handle"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { StatusDot } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { VerbMenu } from "@/components/verbs"
import { ComposeDiff, ServiceLabel } from "@/components/docker/stack-diff"
import { DiffCount } from "@/components/diff-count"
import { doneWord, lineDiff, sameFile, shortDigest } from "@/components/docker/stack-views"

/** Each action's mark, in the ink of what it costs: the run console's verbs. */
const MARK: Record<string, { icon: React.ComponentType<{ className?: string }>; text: string }> = {
  up: { icon: Play, text: "text-brand" },
  update: { icon: ArrowCircleUp, text: "text-chart-2" },
  restart: { icon: RotateClockwise, text: "text-tag-cyan" },
  recreate: { icon: RefreshClockwise, text: "text-warning" },
  start: { icon: Play, text: "text-success" },
  stop: { icon: StopCircle, text: "text-muted-foreground" },
  down: { icon: Trash, text: "text-destructive" },
}

const markOf = (action?: string) => MARK[action ?? "up"] ?? MARK.up

/** The deployments this dashboard recorded, newest first: one read the tab shares. */
export function useStackHistory(stack: string, epoch: number) {
  return usePoll<StackDeployment[]>(
    (signal) =>
      get<StackDeployment[]>(
        `/docker/stacks/${encodeURIComponent(stack)}/deployments`,
        undefined,
        signal,
      ),
    60_000,
    [stack, epoch],
  )
}

export type StackHistoryState = ReturnType<typeof useStackHistory>

type Stop = "list" | "record"
const SIDE = { base: 320, min: 240, max: 480 }

/**
 * What this dashboard wrote down each time it changed the stack — which
 * exists because Docker keeps nothing.
 *
 * Two panes: the records as a rail, one height a row, and the one picked read
 * whole beside it — who did what from which commit, whether its images are
 * still here to bring it back, how its file differs from the one on disk now,
 * and the images that were running just before. Restore puts its file in the
 * File view as a draft; nothing is written until it is saved.
 *
 * The strip of time coloured by file version is gone: it drew which records
 * shared a file, which the rail says in words (the file's hash, in the
 * foreground ink where it is not the one before).
 *
 * On a phone the rail is the page, and a record opens as a page of its own
 * with a back arrow.
 */
export function StackHistoryView({
  stack,
  history,
  current,
  productOf,
  onRestore,
}: {
  stack: string
  history: StackHistoryState
  /** The compose file on disk now, which each record is read against. */
  current?: string
  productOf: (service: string) => string | undefined
  /** Puts a record's file in the File view, unsaved; absent where the reader may not write it. */
  onRestore?: (content: string, from: string) => void
}) {
  const now = useNow(60_000)
  const [picked, setPicked] = useState<number>()
  const [shown, setShown] = useState<Stop>("list")
  const [width, setWidth, resetWidth] = usePanelSize("docker.stack.history.rail", SIDE.base)
  const side = Math.min(Math.max(width, SIDE.min), SIDE.max)
  const { data, error, loading, refresh } = history
  const records = useMemo(() => data ?? [], [data])

  if (error && !data)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <ErrorState error={error} onRetry={refresh} />
      </div>
    )
  if (data && records.length === 0) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <EmptyState
          icon={ClockRewind}
          title="No deployments recorded"
          description="The dashboard records the stack each time it changes it from here."
        />
      </div>
    )
  }

  const selected = records.find((r) => r.id === picked) ?? records[0]
  const open = (id: number) => {
    setPicked(id)
    setShown("record")
  }

  return (
    <>
      <div className="flex min-h-0 flex-1">
        <Pane
          flush
          aria-label="Deployments"
          className={cn(
            "relative shrink-0 max-lg:flex-1 lg:border-r lg:border-hairline",
            paneShown(shown === "list"),
          )}
          style={{ width: shown === "list" ? undefined : side }}
        >
          {loading && !data ? (
            <div className="p-2">
              <LoadingRows rows={6} />
            </div>
          ) : (
            <Rail records={records} selected={selected?.id} now={now} onPick={open} />
          )}
          <ResizeHandle
            side="left"
            label="Deployments width"
            value={side}
            min={SIDE.min}
            max={SIDE.max}
            onChange={(px, commit) => setWidth(Math.min(Math.max(px, SIDE.min), SIDE.max), commit)}
            onReset={resetWidth}
            className="absolute inset-y-0 -right-1 z-sticky"
          />
        </Pane>
        <Pane flush className={cn("min-w-0 flex-1", paneShown(shown === "record"))}>
          {selected ? (
            <Detail
              key={selected.id}
              stack={stack}
              record={selected}
              current={current}
              now={now}
              productOf={productOf}
              onRestore={onRestore}
              onBack={() => setShown("list")}
            />
          ) : (
            <div className="p-4">
              <LoadingRows rows={4} />
            </div>
          )}
        </Pane>
      </div>
      <PaneBar
        label="History"
        stops={[
          { key: "list", label: "Deployments", icon: <ClockRewind /> },
          { key: "record", label: "Record", icon: <FileText /> },
        ]}
        active={shown}
        onPick={setShown}
      />
    </>
  )
}

/**
 * The records, newest first, each one row of one height: what was done and
 * when, then who, from which commit, and the file it ran — in the foreground
 * ink where it is not the file the record before it ran.
 */
function Rail({
  records,
  selected,
  now,
  onPick,
}: {
  records: StackDeployment[]
  selected?: number
  now: number
  onPick: (id: number) => void
}) {
  return (
    <ol aria-label="Deployments" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
      {records.map((record, i) => {
        const here = record.id === selected
        const changed = i + 1 < records.length && records[i + 1].configHash !== record.configHash
        const { icon: Icon, text } = markOf(record.action)
        return (
          <li key={record.id} className="min-w-0">
            <button
              type="button"
              data-workspace-item={`deployment:${record.id}`}
              data-workspace-name={`${doneWord(record.action)} ${calendarDate(record.createdAt)}`}
              aria-current={here || undefined}
              onClick={() => onPick(record.id)}
              className={cn(
                "flex h-14 w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 text-left focus-ring-inset transition-colors",
                here ? "bg-accent" : "hover:bg-row-hover",
              )}
            >
              <Icon aria-hidden className={cn("size-4 shrink-0", text)} />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline justify-between gap-2">
                  <span className="truncate text-body font-medium">{doneWord(record.action)}</span>
                  <span className="numeric shrink-0 text-hint text-muted-foreground">
                    {ago(Date.parse(record.createdAt) / 1000, now)}
                  </span>
                </span>
                <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
                  <AuthorMark name={record.actor} />
                  <span className="truncate">{record.actor ?? "someone"}</span>
                  {record.gitCommit && (
                    <>
                      <span className="text-faint">·</span>
                      <span className="shrink-0 font-mono">{record.gitCommit.slice(0, 7)}</span>
                      {record.gitDirty && <StatusDot tone="warning" label="uncommitted changes" />}
                    </>
                  )}
                  <span
                    className={cn(
                      "ml-auto shrink-0 font-mono",
                      changed ? "text-foreground" : "text-faint",
                    )}
                    title={changed ? "A different file from the one before" : "The same file"}
                  >
                    {record.configHash.slice(0, 7)}
                  </span>
                </span>
              </span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}

/**
 * One record read whole. The file it holds is the one compose read for that
 * action, and the digests are what each service was running just before it.
 */
function Detail({
  stack,
  record,
  current,
  now,
  productOf,
  onRestore,
  onBack,
}: {
  stack: string
  record: StackDeployment
  /** The compose file on disk now. */
  current?: string
  now: number
  productOf: (service: string) => string | undefined
  onRestore?: (content: string, from: string) => void
  onBack: () => void
}) {
  const detail = usePoll<StackDeployment & { withheld?: boolean }>(
    (signal) =>
      get<StackDeployment & { withheld?: boolean }>(
        `/docker/stacks/${encodeURIComponent(stack)}/deployments/${record.id}`,
        undefined,
        signal,
      ),
    0,
    [stack, record.id],
  )
  const full = detail.data
  const since = useMemo(
    () => (full?.config && current !== undefined ? lineDiff(full.config, current) : undefined),
    [full, current],
  )
  const counts = diffCounts(since ?? [])
  const when = ago(Date.parse(record.createdAt) / 1000, now)
  const config = full?.config

  return (
    <>
      <PaneHeader className="min-h-11 gap-2 px-3">
        <PaneBack label="Back to the deployments" onClick={onBack} />
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold">
          {doneWord(record.action)} {when}
        </h2>
        {onRestore && config && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => onRestore(config, `the deployment ${when}`)}
          >
            Restore
          </Button>
        )}
        {config && (
          <VerbMenu
            label={`More for the deployment ${when}`}
            verbs={[
              {
                key: "copy",
                label: "Copy the file",
                icon: Copy,
                run: () => void copyText(config, "Compose file copied"),
              },
            ]}
          />
        )}
      </PaneHeader>
      <div className="min-h-0 flex-1 overflow-y-auto" aria-label="The deployment" role="region">
        <div className="flex min-w-0 flex-col gap-6 px-4 py-4 md:px-5">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-hint text-muted-foreground">
            <span className="numeric">
              {calendarDate(record.createdAt)} {clockMinute(record.createdAt)}
            </span>
            {record.actor && (
              <span className="flex items-center gap-1.5">
                <span className="text-faint">·</span>
                <AuthorMark name={record.actor} />
                <span className="text-foreground">{record.actor}</span>
              </span>
            )}
            {record.gitCommit && (
              <span className="flex items-center gap-1.5">
                <span className="text-faint">·</span>
                <span>
                  {record.gitBranch && `${record.gitBranch} @ `}
                  <span className="font-mono text-foreground">{record.gitCommit.slice(0, 7)}</span>
                </span>
                {record.gitDirty && <span className="text-warning">uncommitted</span>}
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <span className="text-faint">·</span>
              <span className="font-mono">file {record.configHash.slice(0, 7)}</span>
            </span>
            {full && (
              <span className="flex items-center gap-1.5">
                <span className="text-faint">·</span>
                {full.restorable ? (
                  <span className="text-success">every image still here</span>
                ) : (
                  <span
                    className="text-warning"
                    title="Bringing this back pulls whatever those tags point at now."
                  >
                    {full.missing?.length === 1
                      ? `${full.missing[0].split(" ")[0]} is no longer on this server`
                      : `${full.missing?.length} images are no longer on this server`}
                  </span>
                )}
              </span>
            )}
          </p>

          {detail.error && <ErrorState error={detail.error} onRetry={detail.refresh} />}
          {!full && !detail.error && <LoadingRows rows={3} />}
          {full && (
            <>
              <section aria-label="Since then" className="min-w-0">
                <header className="mb-2 flex min-h-7 items-center justify-between gap-3">
                  <h3 className="text-body font-semibold">Changed since</h3>
                  {since && since.length > 0 && (
                    <DiffCount added={counts.added} removed={counts.removed} />
                  )}
                </header>
                {full.withheld ? (
                  <EmptyNote className="px-0 py-1 text-left">
                    Recorded from outside the paths this dashboard reads.
                  </EmptyNote>
                ) : !since ? (
                  <LoadingRows rows={2} />
                ) : since.length === 0 || sameFile(full.config, current) ? (
                  <EmptyNote className="px-0 py-1 text-left">
                    The file on disk is this one.
                  </EmptyNote>
                ) : (
                  <ComposeDiff lines={since} productOf={productOf} />
                )}
              </section>

              {Object.keys(full.imageDigests).length > 0 && (
                <section aria-label="Images running just before" className="min-w-0">
                  <header className="mb-1 flex min-h-7 items-center">
                    <h3 className="text-body font-semibold">Images before</h3>
                  </header>
                  <ul className="divide-y divide-hairline">
                    {Object.entries(full.imageDigests).map(([service, digest]) => {
                      const short = shortDigest(digest)
                      return (
                        <li key={service} className="group flex h-9 min-w-0 items-center gap-3">
                          <ServiceLabel
                            name={service}
                            product={productOf(service)}
                            className="w-36 shrink-0"
                          />
                          <span
                            className="min-w-0 flex-1 truncate font-mono text-hint"
                            title={digest}
                          >
                            {short.repo && (
                              <span className="text-muted-foreground">{short.repo}@</span>
                            )}
                            {short.hash}
                          </span>
                          <CopyAction text={digest} label={`Copy ${service} digest`} reveal />
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </>
  )
}
