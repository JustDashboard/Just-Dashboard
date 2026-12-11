"use client"

import { useEffect, useState } from "react"
import { RotateCounterClockwise, StopCircle } from "@/components/icons"
import { Bone } from "@/components/bone"
import { DimActions, IconAction } from "@/components/icon-action"
import { EmptyNote, ErrorState } from "@/components/state"
import { Status, type DotTone } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { runState, runVerbs, type RunTone } from "@/components/github/repo/model"
import { Blocked, ShowMore, useActReason, usePages, useRepo } from "@/components/github/repo/shared"
import { post } from "@/lib/api"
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

const ROW = "group flex h-14 min-w-0 items-center gap-3 px-3"
/** The state's column: one width, so the titles beside it start on one line. */
const STATE = "w-22 shrink-0"

/**
 * The runs of one workflow, or of every one, newest first, a row each of one
 * height: the state as a dot and its word, the run's title (a link to it on
 * GitHub), and a line of where it ran and who started it. While a run is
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
    { round: round + bump },
  )
  // A list the reader has read further than its first page is left where it
  // is: reading it again would put them back at the top.
  const [further, setFurther] = useState<string | null>(null)
  const extended = further === (workflow ?? "")
  const live = runs.items.some((run) => runState(run).live || runVerbs(run).cancel)
  const { reload } = runs
  useEffect(() => {
    if (!live || extended) return
    const timer = setInterval(reload, LIVE_EVERY)
    return () => clearInterval(timer)
  }, [live, extended, reload])

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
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
              onChanged={runs.reload}
            />
          ))}
        </ol>
      )}
      <div className="pb-3">
        <ShowMore
          pages={{
            ...runs,
            more: () => {
              setFurther(workflow ?? "")
              runs.more()
            },
          }}
        />
      </div>
    </div>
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
  return (
    <li data-run={run.id} className={ROW}>
      <Status
        tone={DOT[state.tone]}
        live={state.live}
        label={state.word}
        truncate
        className={STATE}
      />
      <span className="min-w-0 flex-1">
        <a
          href={run.htmlUrl}
          rel="noopener noreferrer"
          className="block truncate rounded-sm text-body font-medium focus-ring hover:underline"
        >
          {run.title || run.name}
        </a>
        <span className="block truncate text-hint text-muted-foreground">
          {workflow && <>{workflow} · </>}
          <span className="font-mono">{run.branch}</span> · {run.event}
          {run.actor && ` · ${run.actor}`} ·{" "}
          <span className="numeric" title={timestamp(run.createdAt)}>
            {ago(Date.parse(run.createdAt), now)}
          </span>
        </span>
      </span>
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
  const rerun = async (failedOnly: boolean) => {
    try {
      await post(path(`/actions/runs/${run.id}/rerun`), { failedOnly })
      notify.success(failedOnly ? "Re-running the failed jobs" : "Re-running")
      onChanged()
    } catch (err) {
      notify.error("GitHub did not re-run it", err)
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
    <DimActions>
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
            <Button size="icon-sm" variant="ghost" aria-label={label}>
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
        <IconAction label={label} onClick={() => void rerun(false)}>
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
          <span className="min-w-0 flex-1">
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
