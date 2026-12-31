"use client"

import { useId, useState } from "react"
import Link from "@/components/link"
import { ArrowDown, ArrowUp, Key, Plus, Terminal, Trash } from "@/components/icons"
import { get } from "@/lib/api"
import { cn } from "@/lib/utils"
import { useArrivals } from "@/hooks/use-arrivals"
import { useIsPhone } from "@/hooks/use-mobile"
import { usePoll } from "@/hooks/use-poll"
import type {
  DeploymentBuildMethod,
  DeploymentConfiguration,
  DeploymentRunSnapshot,
  DeploymentVariable,
} from "@/lib/types"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Disclosure, Field, FieldRow, FormNote } from "@/components/form"
import { DimActions, IconAction } from "@/components/icon-action"
import { ProductGlyph, ProductLogo, programProduct } from "@/components/product-logo"
import { SidePanel } from "@/components/side-panel"
import { Status } from "@/components/status-dot"
import { VerbMenu } from "@/components/verbs"
import { FilterChip } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { Textarea } from "@/components/ui/textarea"
import { RELEASE_GROUPS } from "@/components/deploy/vocabulary"
import { StageStrip } from "@/components/deploy/run-pipeline"
import { useProject } from "@/components/deploy/project-context"
import {
  buildsReleaseImage,
  defaultReleaseTaskRunner,
} from "@/components/deploy/deployment-defaults"
import { isReleaseTaskFailure } from "@/components/deploy/failure-cause"

export type ReleaseTask = NonNullable<DeploymentConfiguration["build"]["releaseTasks"]>[number]

/** What a run recorded for each task it ran. */
type TaskEvidence = { name: string; durationMs: number; exitCode: number; variableNames?: string[] }

/**
 * Where a task runs, said as a place: the release's own image, with the
 * application's toolchain, variables and volumes, or the dashboard's shell over the
 * source as committed — which has none of the application's dependencies, so
 * `npx`, `python manage.py` or `bundle exec` can only fail there.
 *
 * The hint is the line under the choice, so it starts where the chip's own
 * words stop: "Runs in the dashboard's shell" under a pressed Dashboard shell
 * was the label again. It used to sit under Command, a field away from the
 * choice it described.
 */
const RUNNERS: {
  runner: ReleaseTask["runner"]
  label: string
  hint: string
  product?: string
}[] = [
  {
    runner: "image",
    label: "Release image",
    product: "docker",
    hint: "Once, before it starts, with its volumes, its runtime variables and the ones below",
  },
  {
    runner: undefined,
    label: "Dashboard shell",
    hint: "Over the unbuilt source, without the application's dependencies",
  },
]

/**
 * A Compose release's image task runs the primary service's image on its
 * own, outside the stack — which is what preflight's
 * `release_task_outside_compose_stack` says before Deploy.
 */
const COMPOSE_IMAGE_HINT =
  "Once, in the primary service's image but outside the Compose stack, so its network and environment: entries do not apply"

/** The program a command runs, drawn as itself when it is one the product knows. */
function ProgramGlyph({ command }: { command: string }) {
  const product = programProduct(command)
  return product ? <ProductGlyph id={product} /> : null
}

function runnerHint(runner: ReleaseTask["runner"], buildMethod?: DeploymentBuildMethod) {
  if (runner === "image" && buildMethod === "compose") return COMPOSE_IMAGE_HINT
  return RUNNERS.find((option) => option.runner === runner)?.hint
}

/**
 * Named, timed gates that run after the artifact is built and before the new
 * version starts — a migration, a cache warm, a smoke script.
 *
 * Above them, where in the release they run: the release path's seven stages
 * with Release lit, because "before activation" is only a sentence until it
 * is seen as a place on the same path the run page draws. Each task is one
 * line — the program it runs drawn as itself, its name over its command, how
 * it went the last time it ran and how long it may take — and the line opens
 * the task's small form, as a variable's does. Every task used to be a framed
 * box of its fields, open all the time: a box inside the form, and three of
 * them a page of their own. The form edits the page's draft like any field on
 * it, so closing it saves nothing and the page's one Save sends the tasks.
 *
 * The order is the order they run in, so it can be changed on the line, and
 * each task says how it went the last time it ran — in a release that failed
 * on it, if one has since the live one, since that release never went live
 * and the live one would still say every task passed.
 *
 * A task's `env` is drawn only from variables already scoped to Release task,
 * so a task can never reach a value nobody granted it.
 */
export function ReleaseTasks({
  tasks,
  variables,
  buildMethod,
  disabled,
  onChange,
  rowError,
}: {
  tasks: ReleaseTask[]
  variables: DeploymentVariable[]
  /** Whether the build makes an image a task can run in, and where that image runs. */
  buildMethod?: DeploymentBuildMethod
  disabled?: boolean
  onChange: (tasks: ReleaseTask[]) => void
  /** The message a save refused for this task, when it named the task but no sub-field. */
  rowError?: (index: number) => string | undefined
}) {
  const project = useProject()
  const phone = useIsPhone()
  const id = useId()
  const releaseVariables = variables.filter((variable) => variable.scopes.includes("release_task"))
  const liveRun = project.liveRun
  const failedOnTask = project.runs.find(
    (run) =>
      run.environmentId === project.environmentId &&
      isReleaseTaskFailure(run.terminalCode) &&
      run.id > (liveRun?.id ?? 0),
  )
  const lastRun = failedOnTask ?? liveRun
  const snapshot = usePoll(
    (signal) =>
      get<DeploymentRunSnapshot>(
        `/deploy/${project.projectId}/runs/${lastRun?.id}`,
        undefined,
        signal,
      ),
    0,
    [project.projectId, lastRun?.id],
    { enabled: lastRun !== undefined },
  )
  const evidence = (
    snapshot.data?.steps.find((step) => step.key === "release_task")?.evidence as
      { tasks?: TaskEvidence[] } | undefined
  )?.tasks

  // Drawn by position, so a task added is a position that was not there: it
  // rises, and one moved or typed into does not.
  const arrived = useArrivals(tasks.map((_, index) => String(index)))
  // The task whose form is open, by its place in the list.
  const [open, setOpen] = useState<number>()
  const editing = open !== undefined ? tasks[open] : undefined
  const remove = (index: number) => {
    setOpen(undefined)
    onChange(tasks.filter((_, i) => i !== index))
  }

  const update = (index: number, patch: Partial<ReleaseTask>) =>
    onChange(tasks.map((task, i) => (i === index ? { ...task, ...patch } : task)))
  const move = (index: number, by: -1 | 1) => {
    const next = [...tasks]
    const [task] = next.splice(index, 1)
    next.splice(index + by, 0, task)
    onChange(next)
    // The tasks are drawn by position, so the button pressed now belongs to
    // the task that took this one's place: the keyboard follows the task,
    // to the same arrow while it can still go that way, else the other.
    const to = index + by
    const onward = by < 0 ? to > 0 : to < next.length - 1
    const arrow = by < 0 === onward ? "up" : "down"
    requestAnimationFrame(() => document.getElementById(`${id}-task-${to}-${arrow}`)?.focus())
  }

  // A task just added opens its form, where the keyboard lands on the field
  // it cannot do without: its name, or its command when a starter named it.
  function add(name = "") {
    onChange([
      ...tasks,
      {
        name,
        command: "",
        workingDirectory: "",
        timeoutSeconds: 300,
        env: [],
        runner: defaultReleaseTaskRunner(buildMethod),
      },
    ])
    setOpen(tasks.length)
    if (name) {
      const command = `${id}-task-${tasks.length}-command`
      requestAnimationFrame(() => document.getElementById(command)?.focus())
    }
  }

  return (
    <div className="space-y-4">
      {/* Where the tasks run: the run page's seven stages, with Release lit. */}
      <StageStrip
        steps={RELEASE_GROUPS.map((group) => group.label)}
        current={RELEASE_GROUPS.findIndex((group) => group.label === "Release")}
        label="Release tasks run in the Release stage, after Build and before Start"
      />
      <FormNote>A failing task stops the release; the live version keeps serving.</FormNote>
      {tasks.length === 0 ? (
        <div className="space-y-2">
          <p className="text-body text-muted-foreground">No release tasks configured.</p>
          {!disabled && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-hint text-muted-foreground">Start from</span>
              {STARTERS.map((starter) => (
                <Button
                  key={starter}
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => add(starter)}
                >
                  <Plus className="size-3" />
                  {starter}
                </Button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <ChoiceList aria-label="Release tasks, in the order they run">
          {tasks.map((task, index) => {
            const n = index + 1
            const error = rowError?.(index)
            const last = evidence?.find((one) => one.name === task.name)
            // Named by the words the row shows, its number first (WCAG 2.5.3).
            const name = `${n} ${task.name.trim() || "Unnamed"}`
            return (
              <ChoiceRow
                key={index}
                className={cn(arrived.has(String(index)) && "animate-rise")}
                verb={`${disabled ? "Open" : "Edit"} release task ${name}`}
                onSelect={() => setOpen(index)}
                leading={
                  <ProductLogo size="sm" id={programProduct(task.command)} fallback={Terminal} />
                }
                title={
                  <span className={cn(!task.name.trim() && "text-muted-foreground")}>
                    <span className="numeric mr-1.5 text-muted-foreground">{n}</span>
                    {task.name.trim() || "Unnamed"}
                  </span>
                }
                // A refusal takes the line the command was on, so a refused
                // task is the height of every other.
                description={
                  error ? (
                    <span role="alert" className="text-destructive">
                      {error}
                    </span>
                  ) : task.command.trim() ? (
                    <span className="font-mono">{task.command.split("\n")[0]}</span>
                  ) : (
                    "No command yet"
                  )
                }
                trailing={
                  <>
                    {error ? (
                      <Status tone="danger" label="Not saved" />
                    ) : (
                      last &&
                      lastRun && (
                        <TaskOutcome
                          last={last}
                          runNumber={lastRun.runNumber}
                          className="max-sm:hidden"
                        />
                      )
                    )}
                    <span className="numeric w-14 text-right text-hint whitespace-nowrap text-muted-foreground max-sm:hidden">
                      {spoken(task.timeoutSeconds)}
                    </span>
                  </>
                }
                actions={
                  // One task has no order to change, and two arrows that can
                  // do nothing stood beside the one that opens it.
                  !disabled &&
                  tasks.length > 1 && (
                    <DimActions>
                      {phone ? (
                        // Beside a name of three words two arrows need a line
                        // of their own here, and only that task would grow.
                        <VerbMenu
                          label={`Order of ${name}`}
                          verbs={[
                            {
                              key: "up",
                              label: "Move up",
                              disabled: index === 0,
                              run: () => move(index, -1),
                            },
                            {
                              key: "down",
                              label: "Move down",
                              disabled: index === tasks.length - 1,
                              run: () => move(index, 1),
                            },
                          ]}
                        />
                      ) : (
                        <>
                          <IconAction
                            id={`${id}-task-${index}-up`}
                            label="Move up"
                            disabled={index === 0}
                            onClick={() => move(index, -1)}
                          >
                            <ArrowUp />
                          </IconAction>
                          <IconAction
                            id={`${id}-task-${index}-down`}
                            label="Move down"
                            disabled={index === tasks.length - 1}
                            onClick={() => move(index, 1)}
                          >
                            <ArrowDown />
                          </IconAction>
                        </>
                      )}
                    </DimActions>
                  )
                }
              />
            )
          })}
        </ChoiceList>
      )}
      {!disabled && (
        <Button type="button" size="sm" variant="outline" onClick={() => add()}>
          <Plus className="size-3.5" />
          Add release task
        </Button>
      )}
      <SidePanel
        open={editing !== undefined}
        onOpenChange={(next) => !next && setOpen(undefined)}
        title={editing ? editing.name.trim() || `Release task ${(open ?? 0) + 1}` : "Release task"}
        description="What this task runs, where, and how long it may take."
        size="sm"
        // A named task's name is not what the reader came to change, and
        // landing in it would select it.
        initialFocus={editing?.name.trim() ? "body" : "first"}
        footer={
          <>
            {!disabled && open !== undefined && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                onClick={() => remove(open)}
              >
                <Trash className="size-3.5" />
                Remove
              </Button>
            )}
            {!disabled && (
              <FormNote className="max-sm:order-first max-sm:basis-full">
                Save this draft on the Build page
              </FormNote>
            )}
            <Button type="button" onClick={() => setOpen(undefined)}>
              Done
            </Button>
          </>
        }
      >
        {editing && open !== undefined && (
          <TaskEditor
            id={id}
            task={editing}
            index={open}
            disabled={disabled}
            buildMethod={buildMethod}
            releaseVariables={releaseVariables}
            variablesHref={`/deploy/${project.projectId}/settings/variables`}
            last={evidence?.find((one) => one.name === editing.name)}
            runNumber={lastRun?.runNumber}
            error={rowError?.(open)}
            onChange={(patch) => update(open, patch)}
          />
        )}
      </SidePanel>
    </div>
  )
}

/** How a task went the last time it ran, and in which deployment. */
function TaskOutcome({
  last,
  runNumber,
  className,
}: {
  last: TaskEvidence
  runNumber: number
  className?: string
}) {
  return (
    <Status
      tone={last.exitCode === 0 ? "running" : "danger"}
      label={`${
        last.exitCode === 0
          ? `passed in ${(last.durationMs / 1000).toFixed(1)} s`
          : `exit ${last.exitCode}`
      } · #${runNumber}`}
      className={cn("animate-rise", className)}
    />
  )
}

/**
 * One task's form: labelled fields — a name, a timeout in seconds, where it
 * runs, the command, the directory it runs in folded away until it matters —
 * because a placeholder that vanishes once typed into is not a label, least of
 * all on a phone with the keyboard up.
 */
function TaskEditor({
  id,
  task,
  index,
  disabled,
  buildMethod,
  releaseVariables,
  variablesHref,
  last,
  runNumber,
  error,
  onChange,
}: {
  id: string
  task: ReleaseTask
  index: number
  disabled?: boolean
  buildMethod?: DeploymentBuildMethod
  releaseVariables: DeploymentVariable[]
  variablesHref: string
  last?: TaskEvidence
  runNumber?: number
  error?: string
  onChange: (patch: Partial<ReleaseTask>) => void
}) {
  const n = index + 1
  const update = (_: number, patch: Partial<ReleaseTask>) => onChange(patch)
  // What an empty directory falls back to, said the same shut and open: the
  // field read "Source root" while the facts above it said the image's own.
  const workdir = task.runner === "image" ? "the image's own" : "source root"
  return (
    <div className="space-y-4">
      {last && runNumber !== undefined && (
        <p className="flex min-w-0 items-center gap-2 text-hint text-muted-foreground">
          Last run <TaskOutcome last={last} runNumber={runNumber} />
        </p>
      )}
      <FieldRow className="sm:grid-cols-[minmax(0,1fr)_11rem]">
        <Field label="Name" htmlFor={`${id}-task-${index}-name`}>
          <Input
            id={`${id}-task-${index}-name`}
            aria-label={`Release task ${n} name`}
            value={task.name}
            onChange={(event) => update(index, { name: event.target.value })}
            placeholder="Database migration"
            readOnly={disabled}
          />
        </Field>
        <Field
          label="Timeout"
          htmlFor={`${id}-task-${index}-timeout`}
          hint={`${spoken(task.timeoutSeconds)} · at most 1 h`}
        >
          <InputGroup>
            <InputGroupInput
              id={`${id}-task-${index}-timeout`}
              aria-label={`Release task ${n} timeout seconds`}
              type="number"
              inputMode="numeric"
              min={1}
              max={3600}
              value={task.timeoutSeconds}
              onChange={(event) => update(index, { timeoutSeconds: Number(event.target.value) })}
              readOnly={disabled}
              className="numeric"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupText>seconds</InputGroupText>
            </InputGroupAddon>
          </InputGroup>
        </Field>
      </FieldRow>
      <Field
        label="Runs in"
        // Keyed on the place, so pressing the other chip brings its
        // line in rather than repainting the words under the pointer.
        hint={
          <span key={task.runner ?? "shell"} className="block animate-rise">
            {runnerHint(task.runner, buildMethod)}
          </span>
        }
      >
        <div className="flex flex-wrap gap-1.5">
          {RUNNERS.map((option) => (
            <FilterChip
              key={option.label}
              selected={task.runner === option.runner}
              disabled={disabled || (option.runner === "image" && !buildsReleaseImage(buildMethod))}
              onClick={() => update(index, { runner: option.runner })}
              className={cn(
                "h-8 font-normal disabled:opacity-60 sm:h-7",
                task.runner !== option.runner && "border-border",
              )}
            >
              {option.product && <ProductGlyph id={option.product} />}
              {option.label}
            </FilterChip>
          ))}
        </div>
      </Field>
      <Field
        label="Command"
        htmlFor={`${id}-task-${index}-command`}
        // A textarea has no addon to carry the program's mark, so
        // it rides the label's edge, where it cannot move the words.
        trailing={<ProgramGlyph command={task.command} />}
      >
        <Textarea
          id={`${id}-task-${index}-command`}
          aria-label={`Release task ${n} command`}
          value={task.command}
          onChange={(event) => update(index, { command: event.target.value })}
          placeholder="./bin/migrate"
          readOnly={disabled}
          rows={3}
          className="font-mono sm:text-xs"
          spellCheck={false}
        />
      </Field>
      <Disclosure
        quiet
        summary="Working directory"
        facts={task.workingDirectory?.trim() || workdir}
      >
        <Input
          aria-label={`Release task ${n} working directory`}
          value={task.workingDirectory ?? ""}
          onChange={(event) => update(index, { workingDirectory: event.target.value })}
          placeholder={workdir}
          readOnly={disabled}
          className="font-id sm:text-xs"
          spellCheck={false}
        />
      </Disclosure>
      <Field label="Environment">
        {releaseVariables.length === 0 ? (
          <FormNote>
            No variable reaches release tasks yet.{" "}
            <Link
              href={variablesHref}
              className="text-foreground underline-offset-2 hover:underline"
            >
              Give one the Release task scope
            </Link>
          </FormNote>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {releaseVariables.map((variable) => {
              const on = task.env.includes(variable.name)
              return (
                <FilterChip
                  key={variable.name}
                  selected={on}
                  disabled={disabled}
                  onClick={() =>
                    update(index, {
                      env: on
                        ? task.env.filter((name) => name !== variable.name)
                        : [...new Set([...task.env, variable.name])],
                    })
                  }
                  className="font-id font-normal disabled:opacity-60"
                >
                  <Key aria-hidden className="size-3 shrink-0" />
                  {variable.name}
                </FilterChip>
              )
            })}
          </div>
        )}
      </Field>
      {error && (
        <p role="alert" className="animate-rise text-hint text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

/** Names a first task is usually given; the command is left for the operator. */
const STARTERS = ["Database migrations", "Clear cache", "Warm up"]

/** A timeout the way it is said: "5 min", "90 s", "1 h". */
export function spoken(seconds: number) {
  if (!seconds || seconds < 1) return "no limit set"
  if (seconds < 120) return `${seconds} s`
  if (seconds % 3600 === 0) return `${seconds / 3600} h`
  if (seconds % 60 === 0) return `${seconds / 60} min`
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}
