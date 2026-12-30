"use client"

import { useEffect, useId, useRef, useState } from "react"
import { RotateCounterClockwise, StopCircle } from "@/components/icons"
import { Bone } from "@/components/bone"
import { DimActions, IconAction } from "@/components/icon-action"
import { Stale } from "@/components/stale"
import { EmptyNote, ErrorState } from "@/components/state"
import { Status, type DotTone } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { armReread } from "@/components/github/repo/live-reread"
import { runState, runVerbs, type RunTone } from "@/components/github/repo/model"
import { Blocked, ShowMore, useActReason, usePages, useRepo } from "@/components/github/repo/shared"
import { post } from "@/lib/api"
import { waitAfterFailure } from "@/lib/backoff"
import { useNow } from "@/hooks/use-now"
import { ago, timestamp } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { GitHubRun, GitHubRunPage } from "@/lib/github-types"

const DOT: Record<RunTone, DotTone> = {
  success: "running",
  danger: "danger",
  warning: "warning",
  notice: "notice",
  neutral: "stopped",
}

/** How often the runs are read again while one of them is still going. */
const LIVE_EVERY = 15_000
/**
 * After a run is started, run again or cancelled here, the list is read again
 * this soon, this many times, whether or not a run is live yet: GitHub makes
 * a dispatched run a moment after it answers, so the read straight after the
 * press found nothing live and nothing was read again until Refresh.
 */
const SOON = 5_000
const OWED = 3

// When a run has too little room for three columns, keep the verb beside
// both lines and put the state above the link. The text can still grow.
const ROW = cn(
  "group flex h-14 min-w-0 items-center gap-3 px-3",
  "@max-xs/runs:grid @max-xs/runs:h-auto @max-xs/runs:min-h-[4.5rem] @max-xs/runs:compact-toolbar",
  "@max-xs/runs:grid-cols-[minmax(0,1fr)_auto] @max-xs/runs:content-center @max-xs/runs:gap-y-0 @max-xs/runs:py-1.5",
)
const STATE = "w-22 shrink-0 @max-xs/runs:w-auto"
const SUMMARY = "min-w-0 flex-1 @max-xs/runs:col-start-1"

/**
 * The runs of one workflow, or of every one, newest first, a row each of one
 * height. The state has a dot and a word. The run's title and the line of
 * where it ran and who started it form one link to GitHub. While a run is
 * still going the list is read again, so its dot turns to how it ended,
 * unless the reader has asked for more pages than the first.
 */
export function ActionsRuns({
  workflow,
  names,
  bump,
}: {
  /** The workflow picked, by id; every workflow's runs when null. */
  workflow: string | null
  /** Each workflow's name, for the runs of all of them. */
  names: Map<number, string>
  /** Raised after a run was started here, so the list is read again. */
  bump: number
}) {
  const { path, round } = useRepo()
  const now = useNow(60_000)
  const runs = usePages<GitHubRun, GitHubRunPage>(
    path("/actions/runs"),
    { workflow: workflow ?? undefined },
    (p) => p.runs,
    { round: round + bump, keepRows: true },
  )
  // Reads owed after an act of the reader's, so its run shows without Refresh.
  const [owed, setOwed] = useState(0)
  const [seenBump, setSeenBump] = useState(bump)
  if (bump !== seenBump) {
    setSeenBump(bump)
    setOwed(OWED)
  }
  const live = runs.items.some((run) => runState(run).live || runVerbs(run).cancel)
  // A list read further than its first page is left where it is: reading it
  // again would put the reader back at the top. Another workflow, or this one
  // again, starts at its first page and is watched again. A re-read that
  // failed keeps the rows, says so, and is asked again as every live read
  // is after a failure: no sooner than the live pace, later where GitHub
  // asked for a wait (`waitAfterFailure`).
  const due = runs.page === 1 && !runs.loading && !runs.error && (live || owed > 0)
  const stale = runs.stale
  // The reads owed after an act come soon even beside a live run: Cancel acts
  // on one, and a run started beside another waited the live run's 15 s.
  const delay = owed > 0 ? SOON : LIVE_EVERY
  const reload = useRef(runs.reload)
  useEffect(() => {
    reload.current = runs.reload
  })
  // Armed afresh once each answer lands (`loading` turns false), so one timer
  // at a time and no read on top of one in flight; gone with the view.
  useEffect(() => {
    if (!due) return
    return armReread(
      () => {
        setOwed((n) => Math.max(0, n - 1))
        reload.current()
      },
      stale ? waitAfterFailure(stale, 1, LIVE_EVERY) : delay,
    )
  }, [due, delay, stale])
  const changed = () => {
    setOwed(OWED)
    runs.reload()
  }

  return (
    <>
      <Stale form="strip" error={stale} subject="the runs" onRetry={runs.reload} />
      <div className="@container/runs min-h-0 flex-1 overflow-y-auto">
        {runs.error && runs.items.length === 0 ? (
          <ErrorState error={runs.error} onRetry={runs.reload} retryable />
        ) : runs.loading && runs.items.length === 0 ? (
          <RunBones />
        ) : runs.items.length === 0 ? (
          <EmptyNote>No runs yet.</EmptyNote>
        ) : (
          <ol aria-label="Runs" data-slot="github-runs" className="divide-y divide-hairline">
            {runs.items.map((run) => (
              <RunRow
                key={run.id}
                run={run}
                now={now}
                workflow={workflow === null ? (names.get(run.workflowId) ?? run.name) : undefined}
                onChanged={changed}
              />
            ))}
          </ol>
        )}
        <div className="pb-3">
          <ShowMore pages={runs} />
        </div>
      </div>
    </>
  )
}

function RunRow({
  run,
  now,
  workflow,
  onChanged,
}: {
  run: GitHubRun
  now: number
  /** The workflow's name, where the list holds more than one workflow's runs. */
  workflow?: string
  onChanged: () => void
}) {
  const state = runState(run)
  const title = useId()
  const details = useId()
  return (
    <li data-run={run.id} className={ROW}>
      <Status
        tone={DOT[state.tone]}
        live={state.live}
        label={state.word}
        truncate
        className={STATE}
      />
      <a
        href={run.htmlUrl}
        rel="noopener noreferrer"
        aria-labelledby={title}
        aria-describedby={details}
        className={cn(SUMMARY, "group/run hit-area rounded-sm focus-ring")}
      >
        <span id={title} className="block truncate text-body font-medium group-hover/run:underline">
          {run.title || run.name}
        </span>
        <span id={details} className="block truncate text-hint text-muted-foreground">
          {workflow && <>{workflow} · </>}
          <span className="font-mono">{run.branch}</span> · {run.event}
          {run.actor && ` · ${run.actor}`} ·{" "}
          <span className="numeric" title={timestamp(run.createdAt)}>
            {ago(Date.parse(run.createdAt), now)}
          </span>
        </span>
      </a>
      <RunControls run={run} onChanged={onChanged} />
    </li>
  )
}

/**
 * A run's verbs, quiet until the row is under the pointer and always there
 * on a touch screen: run it again (all of it, or its failed jobs, as words
 * in a menu) once it has finished, or cancel it while it waits or runs.
 */
function RunControls({ run, onChanged }: { run: GitHubRun; onChanged: () => void }) {
  const { path, confirm } = useRepo()
  const reason = useActReason("actions")
  const verbs = runVerbs(run)
  // Held while GitHub is asked, so a second press is not a second re-run.
  const [busy, setBusy] = useState(false)
  const rerun = async (failedOnly: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      await post(path(`/actions/runs/${run.id}/rerun`), { failedOnly })
      notify.success(failedOnly ? "Re-running the failed jobs" : "Re-running")
      onChanged()
    } catch (err) {
      notify.error("GitHub did not re-run it", err)
    } finally {
      setBusy(false)
    }
  }
  const cancel = () =>
    confirm({
      title: `Cancel run ${run.runNumber}`,
      confirmLabel: "Cancel run",
      description: (
        <p>
          Stops it on <span className="font-mono">{run.branch}</span>. Finished jobs keep their
          results.
        </p>
      ),
      action: async () => {
        await post(path(`/actions/runs/${run.id}/cancel`))
        onChanged()
      },
    })
  if (!verbs.cancel && !verbs.rerun) return null
  const icon = verbs.cancel ? <StopCircle /> : <RotateCounterClockwise />
  const label = verbs.cancel ? `Cancel run ${run.runNumber}` : `Re-run run ${run.runNumber}`
  return (
    <DimActions className="@max-xs/runs:col-start-2 @max-xs/runs:row-span-2 @max-xs/runs:row-start-1">
      {reason ? (
        <Blocked reason={reason}>
          <IconAction label={label} disabled>
            {icon}
          </IconAction>
        </Blocked>
      ) : verbs.cancel ? (
        <IconAction label={label} onClick={cancel}>
          {icon}
        </IconAction>
      ) : verbs.rerunFailed ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label={label} disabled={busy}>
              {icon}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void rerun(false)}>Re-run all jobs</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void rerun(true)}>
              Re-run failed jobs
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <IconAction label={label} disabled={busy} onClick={() => void rerun(false)}>
          {icon}
        </IconAction>
      )}
    </DimActions>
  )
}

/** Runs at their height while the first page is read. */
function RunBones() {
  return (
    <ol aria-hidden className="divide-y divide-hairline">
      {["w-56", "w-72", "w-48", "w-64", "w-52", "w-60"].map((w) => (
        <li key={w} className={ROW}>
          <span className={cn(STATE, "text-body")}>
            <Bone className="w-16" />
          </span>
          <span className={SUMMARY}>
            <span className="block text-body">
              <Bone className={w} />
            </span>
            <span className="block text-hint">
              <Bone className="w-40" />
            </span>
          </span>
        </li>
      ))}
    </ol>
  )
}
