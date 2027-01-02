"use client"

import { Fragment, useCallback, useMemo, useState } from "react"
import { TextLink } from "@/components/inline-link"
import { FloatingBar } from "@/components/floating-bar"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { plural } from "@/lib/format"
import type { ContainerOwner } from "@/components/docker/containers"
import { deploymentAdvice } from "@/components/docker/containers"
import type { WorkspaceCommand } from "@/components/workspace/commands"
import type { Confirm } from "@/components/confirm-dialog"
import { BulkNames } from "@/components/docker/shared"
import type { BulkProgress } from "@/components/docker/container-actions"
import type { StackAct, StackPending, StackTarget } from "@/components/docker/stack-actions"
import { focusInBar, useHandBack } from "@/components/docker/container-bulk"
import { COMPOSE_ACTIONS } from "@/components/docker/stack-state"
import {
  STACK_BULK_DONE,
  choosable,
  stackBulkPlan,
  stackDefinition,
  type StackBulkAction,
  type StackLine,
} from "@/components/docker/stack-readings"

/** A stack as the list draws it: its readings, who it belongs to and what it is called. */
export type StackRow = { line: StackLine; owner: ContainerOwner; name: string }

type ActMany = (
  stacks: StackTarget[],
  action: StackBulkAction,
  progressive: string,
  onProgress?: (progress: BulkProgress) => void,
) => Promise<{ name: string; error: unknown }[]>

export type StackConfirm = Confirm<{
  rows: StackRow[]
  waiting?: string
  act: StackAct
  pending: StackPending
  actMany: ActMany
}>

type Verb = {
  action: StackBulkAction
  label: string
  progressive: string
  /** What the operator needs for it, beside administering the server: a row's verb asks the same. */
  needs: "service.control" | "destructive"
}

const VERBS: Verb[] = [
  { action: "up", label: "Deploy", progressive: "Deploying", needs: "service.control" },
  { action: "restart", label: "Restart", progressive: "Restarting", needs: "destructive" },
  { action: "stop", label: "Stop", progressive: "Stopping", needs: "destructive" },
]

type Busy = { verb: Verb; done: number; total: number }

/**
 * Choosing several stacks and running one compose verb over them: the boxes
 * in the list, and a bar at the foot of the page while any are chosen, with
 * Deploy, Restart and Stop and how many each would reach, as the Containers
 * list's bar does (`useContainerChoice`). Deploy needs no confirmation, as a
 * row's needs none; Restart and Stop say what compose will do, name what
 * they reach, and name the deployments among them.
 *
 * Stop and remove is not one of them: it deletes a stack's containers and
 * network, and asks for each stack's name typed, which is the stack's own row
 * or page. A stack with no compose file this dashboard reaches, and the
 * dashboard's own, are never chosen (`choosable`).
 *
 * Only in the wide table, where each row has a box. A change of what is
 * shown (`scope`) lets go of what was chosen. A run holds what it was started
 * on until it ends, then lets go of all of it but what failed.
 */
export function useStackChoice({
  rows,
  waiting,
  confirm,
  actMany,
  wide,
  scope,
}: {
  rows: StackRow[]
  waiting?: string
  confirm: StackConfirm
  actMany: ActMany
  scope: string
  wide: boolean
}) {
  const { can } = useAuth()
  const verbs = VERBS.filter((verb) => can("system.admin") && can(verb.needs))
  const able = verbs.length > 0
  const [picked, setPicked] = useState<Map<string, string>>(() => new Map())
  const view = `${wide}\u0000${scope}`
  const [shown, setShown] = useState(view)
  if (shown !== view) {
    setShown(view)
    if (picked.size > 0) setPicked(new Map())
  }

  // Selections belong to the files the user saw, even when a name is reused.
  const definitions = useMemo(
    () =>
      new Map(
        rows
          .filter((row) => choosable(row.line, row.owner))
          .map(({ line }) => [line.stack.name, stackDefinition(line.stack)]),
      ),
    [rows],
  )
  const chosen = useMemo(
    () => new Set([...picked.keys()].filter((name) => definitions.get(name) === picked.get(name))),
    [definitions, picked],
  )

  const choose = useCallback(
    (names: string[], on: boolean) => {
      setPicked((previous) => {
        const next = new Map(previous)
        for (const name of names) {
          const definition = definitions.get(name)
          if (on && definition) next.set(name, definition)
          else next.delete(name)
        }
        return next
      })
    },
    [definitions],
  )
  const clear = useCallback(() => setPicked(new Map()), [])
  const [busy, setBusy] = useState<Busy>()

  const open = able && wide && (chosen.size > 0 || busy !== undefined)
  const handBackRef = useHandBack(open, busy !== undefined)

  const chosenRows = rows.filter((row) => chosen.has(row.line.stack.name))
  const reach = (verb: Verb) => stackBulkPlan(chosenRows, verb.action)

  const run = (verb: Verb) => {
    const pressed = reach(verb)
    if (waiting || pressed.length === 0 || busy) return
    const started = new Set(chosen)
    const go = async (
      apply: StackRow[],
      actMany: ActMany,
      report?: (progress: { completed: number; total: number }) => void,
    ) => {
      setBusy({ verb, done: 0, total: apply.length })
      try {
        const failed = await actMany(
          apply.map((row) => ({ name: row.line.stack.name, label: row.name })),
          verb.action,
          verb.progressive,
          ({ done, total }) => {
            setBusy((held) => held && { ...held, done })
            report?.({ completed: done, total })
          },
        )
        const failedNames = new Set(failed.map((f) => f.name))
        handBackRef.current = {
          ids: [...started].map((name) => `stack:${name}`),
          removed: false,
          verb: verb.action,
          list: "stack-list",
        }
        setPicked(
          (previous) =>
            new Map([...previous].filter(([name]) => !started.has(name) || failedNames.has(name))),
        )
      } finally {
        setBusy(undefined)
      }
    }
    if (verb.action === "up") {
      void go(pressed, actMany)
      return
    }
    const reviewed = new Set(pressed.map((row) => stackDefinition(row.line.stack)))
    confirm(({ rows, waiting, actMany }) => {
      const current = rows.filter((row) => reviewed.has(stackDefinition(row.line.stack)))
      const apply = stackBulkPlan(current, verb.action)
      const deployments = apply.filter((row) => row.owner.kind === "deployment")
      const count = plural(apply.length, "stack")
      const blocked =
        waiting || (!apply.length && "This command no longer applies to the chosen stacks.")
      return {
        title: apply.length ? `${verb.label} ${count}` : `${verb.label} stacks`,
        confirmLabel: apply.length ? `${verb.label} ${apply.length}` : verb.label,
        workingLabel: `${verb.progressive} ${count}…`,
        held: Boolean(blocked),
        description: blocked || (
          <>
            <p>{COMPOSE_ACTIONS[verb.action].blastRadius}</p>
            <BulkNames rows={apply} name={(row) => row.name} />
            {deployments.length > 0 && verb.action === "stop" && (
              <DeploymentsNote rows={deployments} of={apply.length} />
            )}
            <p className="font-mono text-hint text-muted-foreground">
              {COMPOSE_ACTIONS[verb.action].command}
            </p>
          </>
        ),
        action: async (_phrase, report) => {
          if (blocked) return
          await go(apply, actMany, ({ completed, total }) =>
            report({
              completed,
              total,
              showCount: false,
              detail: `${completed} of ${total} ${STACK_BULK_DONE[verb.action]}`,
            }),
          )
          return "reported" as const
        },
      }
    })
  }

  const letGo = () => {
    if (busy) return
    if (focusInBar()) {
      handBackRef.current = {
        ids: [...chosen].map((name) => `stack:${name}`),
        removed: false,
        list: "stack-list",
      }
    }
    clear()
  }

  const bar = open ? (
    <FloatingBar
      label="Chosen stacks"
      headline={
        busy
          ? busy.done === 0
            ? `${busy.verb.progressive} ${plural(busy.total, "stack")}…`
            : `${busy.done} of ${busy.total} ${STACK_BULK_DONE[busy.verb.action]}`
          : `${plural(chosen.size, "stack")} chosen`
      }
      state={busy ? "saving" : "dirty"}
      announce={
        busy
          ? `${busy.verb.progressive} ${plural(busy.total, "stack")}…`
          : `${plural(chosen.size, "stack")} chosen`
      }
      mark={false}
      note={busy ? undefined : waiting}
      width="xl"
      onEscape={letGo}
      actions={
        <>
          {verbs.map((verb) => {
            const count = reach(verb).length
            return (
              <Button
                key={verb.action}
                data-verb={verb.action}
                size="sm"
                variant="outline"
                disabled={!!waiting || count === 0 || busy !== undefined}
                aria-label={`${verb.label} ${plural(count, "stack")}`}
                onClick={() => run(verb)}
              >
                {verb.label}
                {count > 0 && <span className="numeric text-muted-foreground">{count}</span>}
              </Button>
            )
          })}
          <Button
            size="sm"
            variant="ghost"
            data-verb="clear"
            disabled={busy !== undefined}
            onClick={letGo}
          >
            Clear
          </Button>
        </>
      }
    />
  ) : null

  const commands: WorkspaceCommand[] =
    open && !busy && !waiting
      ? verbs.flatMap((verb) => {
          const count = reach(verb).length
          return count === 0
            ? []
            : [
                {
                  id: `chosen-${verb.action}`,
                  label: `${verb.label} ${plural(count, "chosen stack")}`,
                  run: () => run(verb),
                },
              ]
        })
      : []

  return {
    chosen: able && wide ? chosen : undefined,
    choose,
    clear,
    busy: busy !== undefined,
    bar,
    commands,
  }
}

/**
 * A deployment's compose project is its live release. Stopped here, the
 * deployment does not know it was meant, and reads as down rather than
 * stopped on purpose; its own page stops it and says so.
 */
function DeploymentsNote({ rows, of }: { rows: StackRow[]; of: number }) {
  const who = of === 1 ? "It is" : rows.length === of ? "They are" : `${rows.length} of them are`
  const which = rows.length === 1 ? "a deployment" : "deployments"
  return (
    <p className="text-muted-foreground">
      {who} {which}:{" "}
      {rows.map((row, index) => (
        <Fragment key={row.line.stack.name}>
          {index > 0 && (index === rows.length - 1 ? " and " : ", ")}
          {row.owner.project ? (
            <TextLink href={`/deploy/${row.owner.project.id}`}>{row.name}</TextLink>
          ) : (
            row.name
          )}
        </Fragment>
      ))}
      .{" "}
      {deploymentAdvice(
        "stop",
        rows.map((row) => row.owner),
      )}
    </p>
  )
}
