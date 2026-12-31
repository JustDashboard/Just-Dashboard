"use client"

import { useState } from "react"
import { Lightning, ListUnordered, Play } from "@/components/icons"
import { Bone } from "@/components/bone"
import { Pane, PaneHeader } from "@/components/panel"
import { PaneBar, paneShown } from "@/components/phone-panes"
import { ResizeHandle } from "@/components/resize-handle"
import { rowChosen } from "@/components/row-list"
import { EmptyNote, ErrorState } from "@/components/state"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { VerbMenu } from "@/components/verbs"
import { ActionsDispatchDialog } from "@/components/github/repo/actions-dispatch"
import { ActionsRuns } from "@/components/github/repo/actions-runs"
import { actionsWorkflowState, workflowNoRun } from "@/components/github/repo/model"
import { AbilityButton, useOpenParam, useReadAgain, useRepo } from "@/components/github/repo/shared"
import { useSideColumn } from "@/components/github/repo/side-column"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { cn } from "@/lib/utils"
import type { GitHubWorkflow, GitHubWorkflowList } from "@/lib/github-types"

type Stop = "workflows" | "runs"
const SIDE = { base: 300, min: 220, max: 440 }
/** What the runs are never squeezed below by workflows dragged wide, as a list workbench's read. */
const RUNS_MIN = 360

/**
 * The repository's Actions as GitHub's own page reads them: its workflows
 * down the side, and the runs of the one picked (or of every one) beside
 * them. The workflow picked is in the address (`?workflow=`), so a link or
 * a step Back returns to it.
 *
 * The picked workflow's head carries **Run** where GitHub can start it from
 * here (a `workflow_dispatch` trigger); one without says it runs on its
 * triggers, with GitHub's reason on hover. A finished run can be run again,
 * all of it or its failed jobs; a waiting or running one can be cancelled.
 *
 * On a phone the two panes are one at a time over a bar at the foot, and
 * picking a workflow shows its runs.
 */
export function RepoActionsWorkbench() {
  const { repo, path, round } = useRepo()
  const workflows = usePoll(
    (signal) => get<GitHubWorkflowList>(path("/actions/workflows"), undefined, signal),
    0,
    [repo.fullName],
  )
  // The page's Refresh reads them again with the list kept up: with `round`
  // among the read's deps the list went to ghosts, and the runs' head lost its
  // name and its Run, until the answer landed.
  useReadAgain(round, workflows.refresh)
  const [param, setParam] = useOpenParam("workflow")
  const [shown, setShown] = useState<Stop>("runs")
  const [dispatching, setDispatching] = useState<GitHubWorkflow>()
  const [started, setStarted] = useState(0)
  const { rowRef, side, most, resize, resetWidth } = useSideColumn(
    "github.repo.actions.workflows",
    SIDE,
    RUNS_MIN,
  )

  const list = workflows.data
  const picked = param ? list?.workflows.find((w) => String(w.id) === param) : undefined
  // An address to a workflow GitHub does not list (deleted, a typo, another
  // repository's): its runs' read was GitHub's 404 with a Try again that
  // could never help.
  const unknown = Boolean(param && list?.readable && !picked)
  const pick = (id: string | null) => {
    if (id !== param) setParam(id)
    setShown("runs")
  }

  // A repository with no workflows has nothing to list on either side.
  if (list?.readable && list.workflows.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-slot="github-actions">
        <EmptyNote data-slot="github-no-workflows">No workflows.</EmptyNote>
      </div>
    )
  }

  return (
    <>
      <div ref={rowRef} className="flex min-h-0 flex-1" data-slot="github-actions">
        <Pane
          flush
          aria-label="Workflows"
          className={cn(
            "relative @max-split/tool:flex-1 @split/tool:w-(--actions-side) @split/tool:shrink-0 @split/tool:border-r @split/tool:border-hairline",
            paneShown(shown === "workflows", "tool"),
          )}
          style={{ "--actions-side": `${side}px` } as React.CSSProperties}
        >
          <PaneHeader className="min-h-11 gap-2 px-3">
            <h2 className="text-body font-semibold">Workflows</h2>
            {list?.readable && list.workflows.length > 0 && (
              <span className="numeric text-hint text-muted-foreground">
                {list.workflows.length}
              </span>
            )}
          </PaneHeader>
          <WorkflowList
            list={list}
            error={workflows.error}
            onRetry={workflows.refresh}
            picked={param}
            onPick={pick}
          />
          <ResizeHandle
            side="left"
            label="Workflows width"
            value={side}
            min={SIDE.min}
            max={most}
            onChange={resize}
            onReset={resetWidth}
            className="absolute inset-y-0 -right-1 z-sticky lg:hidden @split/tool:block"
          />
        </Pane>
        <Pane
          flush
          aria-label="Runs"
          className={cn("min-w-0 flex-1", paneShown(shown === "runs", "tool"))}
        >
          <PaneHeader className="min-h-11 gap-2 px-3">
            <h2 className="min-w-0 flex-1 truncate text-body font-semibold">
              {!param ? (
                "All workflows"
              ) : picked ? (
                picked.name
              ) : list ? (
                `Workflow ${param}`
              ) : (
                <Bone className="w-32" />
              )}
            </h2>
            {picked && <WorkflowCommand workflow={picked} onRun={() => setDispatching(picked)} />}
            <VerbMenu
              label={`More for ${picked?.name ?? "all workflows"}`}
              verbs={[
                {
                  key: "github",
                  label: "Open on GitHub",
                  icon: Play,
                  href: picked?.htmlUrl ?? `${repo.htmlUrl}/actions`,
                },
              ]}
            />
          </PaneHeader>
          {unknown ? (
            <EmptyNote
              data-slot="github-workflow-unknown"
              action={{ label: "All workflows", onClick: () => pick(null) }}
            >
              No workflow {param}.
            </EmptyNote>
          ) : (
            <ActionsRuns
              workflow={param}
              bump={started}
              names={new Map((list?.workflows ?? []).map((w) => [w.id, w.name]))}
            />
          )}
        </Pane>
      </div>
      <PaneBar
        until="tool"
        label="Actions"
        stops={[
          { key: "workflows", label: "Workflows", icon: <Lightning /> },
          { key: "runs", label: "Runs", icon: <ListUnordered /> },
        ]}
        active={shown}
        onPick={setShown}
        className="px-0"
      />
      {dispatching && (
        <ActionsDispatchDialog
          workflow={dispatching}
          onClose={() => setDispatching(undefined)}
          onStarted={() => {
            setDispatching(undefined)
            setStarted((n) => n + 1)
          }}
        />
      )}
    </>
  )
}

/**
 * The workflows, "All workflows" first, each one row of one height: its
 * name over its file, and a state word only where it is not active. The one
 * picked is the selection's fill.
 */
function WorkflowList({
  list,
  error,
  onRetry,
  picked,
  onPick,
}: {
  list?: GitHubWorkflowList
  error?: Error
  onRetry: () => void
  picked: string | null
  onPick: (id: string | null) => void
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <ol aria-label="Workflows" data-slot="github-workflows" className="space-y-0.5 p-1.5">
        <WorkflowItem name="All workflows" current={picked === null} onPick={() => onPick(null)} />
        {list?.readable &&
          list.workflows.map((w) => (
            <WorkflowItem
              key={w.id}
              workflow={w}
              name={w.name}
              current={picked === String(w.id)}
              onPick={() => onPick(String(w.id))}
            />
          ))}
        {!list && !error && <WorkflowBones />}
      </ol>
      {!list && error && <ErrorState error={error} onRetry={onRetry} retryable />}
      {list && !list.readable && (
        <EmptyNote dense data-slot="github-workflows-unreadable" className="text-left">
          {list.message ?? "GitHub would not list the workflows."}
        </EmptyNote>
      )}
    </div>
  )
}

const ITEM =
  "flex h-12 w-full min-w-0 items-center gap-2 rounded-lg px-2.5 text-left focus-ring-inset transition-colors"

function WorkflowItem({
  workflow,
  name,
  current,
  onPick,
}: {
  workflow?: GitHubWorkflow
  name: string
  current: boolean
  onPick: () => void
}) {
  const state = workflow ? actionsWorkflowState(workflow.state) : undefined
  return (
    <li className="min-w-0" data-workflow={workflow?.path ?? "all"}>
      <button
        type="button"
        aria-current={current || undefined}
        onClick={onPick}
        className={cn(ITEM, current ? rowChosen : "hover:bg-row-hover")}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium">{name}</span>
          {workflow && (
            <span className="block truncate font-id text-hint text-faint">{workflow.path}</span>
          )}
        </span>
        {state && (
          <span className="shrink-0 text-hint text-muted-foreground" title={state.reason}>
            {state.word}
          </span>
        )}
      </button>
    </li>
  )
}

/** The rows a workflow list will have, at their height, while it is read. */
function WorkflowBones() {
  return (
    <>
      {["w-24", "w-32", "w-20"].map((w) => (
        <li key={w} aria-hidden className={cn(ITEM, "flex-col items-start justify-center")}>
          <span className="block text-body">
            <Bone className={w} />
          </span>
          <span className="block text-hint">
            <Bone className="w-40" />
          </span>
        </li>
      ))}
    </>
  )
}

/**
 * What the picked workflow's head offers: **Run** where GitHub can start
 * it (held, with the reason, where this account may not), and otherwise a
 * quiet word for why not (it runs on its triggers, or it is switched off),
 * GitHub's reason on hover.
 */
function WorkflowCommand({ workflow, onRun }: { workflow: GitHubWorkflow; onRun: () => void }) {
  if (workflow.dispatch.available)
    return (
      <AbilityButton
        ability="actions"
        size="sm"
        onClick={onRun}
        aria-label={`Run ${workflow.name}`}
      >
        <Play />
        Run
      </AbilityButton>
    )
  const why = workflowNoRun(workflow)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- takes the keyboard so that its reason can be read without a pointer
          tabIndex={0}
          data-slot="no-dispatch"
          className="shrink-0 rounded-sm text-hint text-faint focus-ring"
        >
          {why.word}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{why.reason}</TooltipContent>
    </Tooltip>
  )
}
