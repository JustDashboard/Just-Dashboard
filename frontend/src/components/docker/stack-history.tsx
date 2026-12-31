"use client"

import { diffCounts } from "@/lib/line-diff"
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { watchPhoneBack } from "@/hooks/use-phone-overlay"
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
import { rowChosen } from "@/components/row-list"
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
import { Stale } from "@/components/stale"
import { LoadingRows } from "@/components/loading"
import { StatusDot } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { VerbMenu } from "@/components/verbs"
import { ComposeDiff, ServiceLabel } from "@/components/docker/stack-diff"
import type { ComposeFileState } from "@/components/docker/stack-compose"
import { DiffCount } from "@/components/diff-count"
import { doneWord, lineDiff, sameFile, shortDigest } from "@/components/docker/stack-views"

/** Each action's mark, in the ink of what it costs: the run console's verbs. */
const MARK: Record<string, { icon: React.ComponentType<{ className?: string }>; text: string }> = {
  up: { icon: Play, text: "text-foreground" },
  update: { icon: ArrowCircleUp, text: "text-chart-2" },
  restart: { icon: RotateClockwise, text: "text-tag-cyan" },
  recreate: { icon: RefreshClockwise, text: "text-warning" },
  start: { icon: Play, text: "text-success" },
  stop: { icon: StopCircle, text: "text-muted-foreground" },
  down: { icon: Trash, text: "text-destructive" },
}

const markOf = (action?: string) => MARK[action ?? "up"] ?? MARK.up

type CurrentFile = Pick<ComposeFileState, "stack" | "disk" | "loadError" | "retry">

type Stop = "list" | "record"
const SIDE = { base: 320, min: 240, max: 480 }

/**
 * One fact of the record's line, with the dot that parts it from the one
 * before. The dot stands in the room the line steps out by and is cut off
 * there, so no line starts with one.
 */
const FACT =
  "relative flex items-center gap-1.5 pl-4 before:absolute before:left-1.5 before:text-faint before:content-['·']"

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
  epoch,
  file,
  productOf,
  onRestore,
}: {
  stack: string
  epoch: number
  /** A comparison needs both the record and a successful read of the current file. */
  file: CurrentFile
  productOf: (service: string) => string | undefined
  /** Puts a record's file in the File view, unsaved; absent where the reader may not write it. */
  onRestore?: (content: string, from: string) => void
}) {
  const now = useNow(60_000)
  const [picked, setPicked] = useState<number>()
  const [shown, setShown] = useState<Stop>("list")
  const [width, setWidth, resetWidth] = usePanelSize("docker.stack.history.rail", SIDE.base)
  const side = Math.min(Math.max(width, SIDE.min), SIDE.max)
  const { data, error, loading, refresh } = usePoll<StackDeployment[]>(
    (signal) =>
      get<StackDeployment[]>(
        `/docker/stacks/${encodeURIComponent(stack)}/deployments`,
        undefined,
        signal,
      ),
    60_000,
    [stack, epoch],
  )
  const records = useMemo(() => data ?? [], [data])
  const phone = usePhoneScreen()
  const panes = useRef<HTMLDivElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const moveFocus = useRef(false)
  const returnToList = useCallback(() => {
    moveFocus.current = true
    setShown("list")
  }, [])

  // Only hand off focus when the control that opened the other pane
  // disappears. The bar and a side-by-side rail keep their own focus.
  useLayoutEffect(() => {
    if (!moveFocus.current) return
    moveFocus.current = false
    if (shown === "record") back.current?.focus({ preventScroll: true })
    else
      panes.current
        ?.querySelector<HTMLButtonElement>('button[data-workspace-item][aria-current="true"]')
        ?.focus()
  }, [shown])
  useLayoutEffect(() => {
    if (phone && shown === "record" && back.current?.getClientRects().length)
      return watchPhoneBack(returnToList)
  }, [phone, shown, returnToList])

  if (error && !data)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <ErrorState what="deployment history" error={error} onRetry={refresh} />
      </div>
    )
  if (data && records.length === 0) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <EmptyState
          icon={ClockRewind}
          title="No deployments recorded"
          description="Deployments run from this dashboard appear here."
        />
      </div>
    )
  }

  const selected = records.find((r) => r.id === picked) ?? records[0]
  const open = (id: number) => {
    moveFocus.current = shown === "list"
    setPicked(id)
    setShown("record")
  }

  return (
    <>
      <Stale form="strip" subject="deployment history" error={error} onRetry={refresh} />
      <div ref={panes} className="flex min-h-0 flex-1">
        <Pane
          flush
          aria-label="Deployments"
          className={cn(
            "relative shrink-0 @max-split/tool:flex-1 @split/tool:w-[min(var(--rail),45cqw)] @split/tool:border-r @split/tool:border-hairline",
            paneShown(shown === "list", "tool"),
          )}
          style={{ "--rail": `${side}px` } as React.CSSProperties}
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
            className="absolute inset-y-0 -right-1 z-sticky lg:hidden @split/tool:block"
          />
        </Pane>
        <Pane flush className={cn("min-w-0 flex-1", paneShown(shown === "record", "tool"))}>
          {selected ? (
            <Detail
              key={selected.id}
              stack={stack}
              record={selected}
              file={file}
              now={now}
              productOf={productOf}
              onRestore={onRestore}
              backRef={back}
              onBack={returnToList}
            />
          ) : (
            <div className="p-4">
              <LoadingRows rows={4} />
            </div>
          )}
        </Pane>
      </div>
      <PaneBar
        className="px-2 pt-2"
        until="tool"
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
                "flex h-14 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left focus-ring-inset transition-colors",
                here ? rowChosen : "hover:bg-row-hover",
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
  file,
  now,
  productOf,
  onRestore,
  backRef,
  onBack,
}: {
  stack: string
  record: StackDeployment
  file: CurrentFile
  now: number
  productOf: (service: string) => string | undefined
  onRestore?: (content: string, from: string) => void
  backRef: React.Ref<HTMLButtonElement>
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
  const current = file.disk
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
        <PaneBack ref={backRef} until="tool" label="Back to the deployments" onClick={onBack} />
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
          <p className="overflow-x-clip text-hint wrap-anywhere text-muted-foreground">
            <span className="-ml-4 flex min-w-0 flex-wrap items-center gap-y-1">
              <span className={cn(FACT, "numeric")}>
                {calendarDate(record.createdAt)} {clockMinute(record.createdAt)}
              </span>
              {record.actor && (
                <span className={FACT}>
                  <AuthorMark name={record.actor} />
                  <span className="text-foreground">{record.actor}</span>
                </span>
              )}
              {record.gitCommit && (
                <span className={FACT}>
                  <span>
                    {record.gitBranch && `${record.gitBranch} @ `}
                    <span className="font-mono text-foreground">
                      {record.gitCommit.slice(0, 7)}
                    </span>
                  </span>
                  {record.gitDirty && <span className="text-warning">uncommitted</span>}
                </span>
              )}
              <span className={FACT}>
                <span>
                  file <span className="font-mono">{record.configHash.slice(0, 7)}</span>
                </span>
              </span>
              {full && full.restorable !== undefined && (
                <span className={FACT}>
                  {full.restorable ? (
                    <span className="text-success">every image still here</span>
                  ) : (
                    <span
                      className="text-warning"
                      title="Bringing this back pulls whatever those tags point at now."
                    >
                      {full.missing?.length === 1
                        ? `${full.missing[0].split(" ")[0]} is no longer on this server`
                        : full.missing?.length
                          ? `${full.missing.length} images are no longer on this server`
                          : "Some images are unavailable"}
                    </span>
                  )}
                </span>
              )}
            </span>
          </p>

          {detail.error && (
            <ErrorState what="the deployment" error={detail.error} onRetry={detail.refresh} />
          )}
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
                ) : !config || !file.stack.configPath ? (
                  <EmptyNote dense className="px-0 text-left">
                    {!config
                      ? "This deployment has no recorded file."
                      : "No compose file on disk to compare."}
                  </EmptyNote>
                ) : file.loadError ? (
                  <ErrorState what="the compose file" error={file.loadError} onRetry={file.retry} />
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
                            className="w-1/3 max-w-36 shrink-0"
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
