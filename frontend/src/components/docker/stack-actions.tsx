"use client"

import { useCallback, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import {
  ArrowCircleUp,
  Code,
  FolderOpen,
  Layers,
  Logs,
  Play,
  RotateClockwise,
  StopCircle,
  Terminal,
  Trash,
} from "@/components/icons"
import { failureReason, notify } from "@/lib/toast"
import { post } from "@/lib/api"
import { plural } from "@/lib/format"
import type { ComposeStack } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { paced, type BulkProgress, type ContainerVerb } from "@/components/docker/container-actions"
import { useRunningCompose } from "@/components/docker/use-compose-jobs"
import { COMPOSE_ACTIONS } from "@/components/docker/stack-state"
import {
  STACK_BULK_DONE,
  stackFailureWords,
  type StackBulkAction,
} from "@/components/docker/stack-readings"
import { composeFailure, stackVerbWords } from "@/components/docker/stack-commands"

/** Which stack is mid-command from this list, and what it is doing, by the stack's name. */
export type StackPending = Record<string, string>

/** A stack a command is run on: its compose name, which the route takes, and what the list calls it. */
export type StackTarget = { name: string; label: string }

/** Runs one compose verb on one stack from the list (`useStackControl`). */
export type StackAct = (
  stack: StackTarget,
  action: string,
  progressive: string,
  phrase?: string,
) => Promise<void>

/** Each compose verb the list runs, in the past tense, for the toast that says it happened. */
const DONE: Record<string, string> = {
  ...STACK_BULK_DONE,
  update: "pulled and redeployed",
  down: "stopped and removed",
}

/** How many stacks a bulk verb runs compose on at once. A deploy can pull and build for minutes. */
const LANES = 3

/** Why a stack was not run again: it was still running the command it had been given. */
const ALREADY = new Error("it is still running the last command")

/**
 * The compose commands, run from the list with the row's own "this is
 * happening" state, as the Containers list's are (`useContainerControl`).
 *
 * `act` runs one, and says how it went in a toast. `actMany` runs one verb
 * over several stacks three at a time, each row saying what is happening to
 * it while it does; a refusal from the destructive budget is waited out
 * (`paced`) rather than counted as a failure, and one toast says how the run
 * went. It resolves with the stacks that failed.
 *
 * A stack mid-command takes no second one from here: compose run twice on
 * one project at once races itself, and the first to finish would clear the
 * row's "Stopping…" while the other still ran. The row holds its compose
 * verbs, drawn but not pressable, while it is busy (`useStackRowVerbs`); a
 * run over several stacks that reaches one counts it as failed, so it stays
 * chosen to be tried again.
 * The toasts name each stack as the list does (a deployment's by its
 * project), and say compose's own last line where it exited badly.
 */
export function useStackControl(onChanged?: () => void) {
  const { can } = useAuth()
  const { jobs, waiting } = useRunningCompose(can("system.admin"))
  const held = useMemo(
    () =>
      new Set(
        jobs
          .filter((job) => job.status === "running")
          .map((job) => job.target)
          .filter((target): target is string => !!target),
      ),
    [jobs],
  )
  const [pending, setPending] = useState<StackPending>({})
  // Read and written in the same tick as a press: state would let a second press through.
  const busy = useRef(new Set<string>())
  const settle = useCallback((name: string) => {
    busy.current.delete(name)
    setPending((p) => {
      const next = { ...p }
      delete next[name]
      return next
    })
  }, [])

  const act = useCallback<StackAct>(
    async ({ name, label }, action, progressive, phrase) => {
      if (busy.current.has(name) || held.has(name)) return
      busy.current.add(name)
      setPending((p) => ({ ...p, [name]: progressive }))
      try {
        await post(`/docker/stacks/${encodeURIComponent(name)}/${action}`, undefined, {
          confirm: phrase,
        })
        notify.success(`${label} ${DONE[action] ?? action}`)
        onChanged?.()
      } catch (err) {
        notify.error(`Could not ${stackVerbWords(action)} ${label}`, composeFailure(err))
        throw err
      } finally {
        settle(name)
      }
    },
    [held, onChanged, settle],
  )

  const actMany = useCallback(
    async (
      stacks: StackTarget[],
      action: StackBulkAction,
      progressive: string,
      onProgress?: (progress: BulkProgress) => void,
    ) => {
      const failed: { name: string; error: unknown }[] = []
      const free = stacks.filter((stack) => {
        if (!busy.current.has(stack.name) && !held.has(stack.name)) return true
        failed.push({ name: stack.name, error: ALREADY })
        return false
      })
      for (const stack of free) busy.current.add(stack.name)
      setPending((p) => ({
        ...p,
        ...Object.fromEntries(free.map((stack) => [stack.name, progressive])),
      }))
      const labels = new Map(stacks.map((stack) => [stack.name, stack.label]))
      let next = 0
      let done = 0
      const worker = async () => {
        while (next < free.length) {
          const { name } = free[next++]
          try {
            await paced(
              () => post(`/docker/stacks/${encodeURIComponent(name)}/${action}`),
              () => undefined,
            )
            done++
            onProgress?.({ done, total: stacks.length })
          } catch (error) {
            failed.push({ name, error })
          } finally {
            settle(name)
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(LANES, free.length) }, worker))
      if (failed.length === 0) {
        notify.success(`${plural(done, "stack")} ${STACK_BULK_DONE[action]}`)
      } else {
        const words = stackFailureWords(
          action,
          failed.map((f) => ({
            name: labels.get(f.name) ?? f.name,
            reason: failureReason(composeFailure(f.error)),
          })),
          done,
        )
        notify.error(words.title, undefined, { description: words.description || undefined })
      }
      onChanged?.()
      return failed
    },
    [held, onChanged, settle],
  )

  return {
    waiting,
    pending: {
      ...Object.fromEntries([...held].map((name) => [name, "Running Compose"])),
      ...pending,
    },
    act,
    actMany,
  }
}

/**
 * Every verb this operator may use on a stack from the list, in the order
 * they are wanted: the one that changes whether it is serving (Deploy where
 * it is not wholly up or a service is failing, as a bulk Deploy reaches it;
 * Restart and Stop where it runs) as the row's icons,
 * then the ways into its page, then what replaces or removes it, each a word
 * in the row's menu. The confirmations say what compose will do and the
 * command it runs, as the stack's own page does.
 *
 * The dashboard's own stack keeps the ways in and nothing else: stopped from
 * here, it cannot be started again from here, and it is updated by the
 * dashboard's updater, not by a deploy. A stack mid-command (`busy`) keeps
 * its compose verbs where they are, not pressable until the command is done:
 * gone, they would take the keyboard with them and move the row's icons.
 *
 * The titles name the stack as the list does (`label`, a deployment's by its
 * project); the phrase typed for Stop & remove stays the compose project's
 * name, which the server asks for, and the dialog says which that is.
 */
export function useStackRowVerbs({
  stack,
  label = stack.name,
  own,
  failing = false,
  busy,
  confirm,
  act,
}: {
  stack: ComposeStack
  /** What the list calls the stack, where that is not its compose name. */
  label?: string
  /** The dashboard's own stack. */
  own: boolean
  /** A service of the stack is failing: Deploy recreates what crashed. */
  failing?: boolean
  /** The command in progress or the read the next command must wait for. */
  busy?: string
  confirm: (
    command: "restart" | "stop" | "update" | "down",
    request: (act: StackAct) => ConfirmRequest,
  ) => void
  act: StackAct
}): ContainerVerb[] {
  const { can } = useAuth()
  const router = useRouter()
  return useMemo(() => {
    const verbs: ContainerVerb[] = []
    const name = stack.name
    const target = { name, label }
    const page = `/docker/stacks/${encodeURIComponent(name)}`
    const admin = can("system.admin") && stack.managed && !own
    const held = { disabled: busy !== undefined, reason: busy }
    const control = admin && can("service.control")
    const destructive = admin && can("destructive")
    const quiet = (run: Promise<void>) => void run.catch(() => undefined)
    const described = (action: keyof typeof COMPOSE_ACTIONS) => (
      <>
        <p>
          <b>{label}</b>
          {label !== name && (
            <>
              {" "}
              (the compose project <code className="font-mono">{name}</code>)
            </>
          )}{" "}
          — {COMPOSE_ACTIONS[action].blastRadius}
        </p>
        <p className="font-mono text-hint text-muted-foreground">
          {COMPOSE_ACTIONS[action].command}
        </p>
      </>
    )

    if (control && (stack.state !== "running" || failing)) {
      verbs.push({
        key: "up",
        ...held,
        label: COMPOSE_ACTIONS.up.label,
        progressive: "Deploying",
        icon: Play,
        // A stack whose jobs all ran and finished is done, not down: a bulk
        // Deploy leaves it, so its row does not offer one either, and Deploy,
        // which runs the jobs again, waits in the menu.
        inline: stack.state !== "finished" || failing,
        run: () => quiet(act(target, "up", "Deploying")),
      })
    }
    if (destructive && stack.running > 0) {
      verbs.push({
        key: "restart",
        ...held,
        label: COMPOSE_ACTIONS.restart.label,
        progressive: "Restarting",
        icon: RotateClockwise,
        inline: true,
        run: () =>
          confirm("restart", (act) => ({
            title: `Restart ${label}`,
            confirmLabel: "Restart",
            description: described("restart"),
            action: (phrase) => act(target, "restart", "Restarting", phrase),
          })),
      })
      verbs.push({
        key: "stop",
        ...held,
        label: COMPOSE_ACTIONS.stop.label,
        progressive: "Stopping",
        icon: StopCircle,
        inline: true,
        run: () =>
          confirm("stop", (act) => ({
            title: `Stop ${label}`,
            confirmLabel: "Stop",
            description: described("stop"),
            action: (phrase) => act(target, "stop", "Stopping", phrase),
          })),
      })
    }

    verbs.push({ key: "open", label: "Open", icon: Layers, run: () => router.push(page) })
    verbs.push({
      key: "logs",
      label: "Logs",
      icon: Logs,
      run: () => router.push(`${page}?tab=logs`),
    })
    verbs.push({
      key: "compose",
      label: "Compose file",
      icon: Code,
      run: () => router.push(`${page}?tab=compose`),
    })
    if (stack.workingDir) {
      verbs.push({
        key: "files",
        label: "Files",
        icon: FolderOpen,
        run: () => router.push(`/files?path=${encodeURIComponent(stack.workingDir)}`),
      })
      if (can("terminal")) {
        verbs.push({
          key: "shell",
          label: "Open a shell here",
          icon: Terminal,
          run: () => router.push(`/terminal?cwd=${encodeURIComponent(stack.workingDir)}`),
        })
      }
    }

    if (destructive && stack.deployed) {
      verbs.push({
        key: "update",
        ...held,
        label: COMPOSE_ACTIONS.update.label,
        progressive: "Updating",
        icon: ArrowCircleUp,
        run: () =>
          confirm("update", (act) => ({
            title: `Pull and redeploy ${label}`,
            confirmLabel: "Pull & redeploy",
            description: described("update"),
            action: (phrase) => act(target, "update", "Updating", phrase),
          })),
      })
      verbs.push({
        key: "down",
        ...held,
        label: COMPOSE_ACTIONS.down.label,
        progressive: "Removing",
        icon: Trash,
        danger: true,
        run: () =>
          confirm("down", (act) => ({
            title: `Stop and remove ${label}`,
            confirmLabel: "Stop & remove",
            phrase: name,
            description: described("down"),
            action: (phrase) => act(target, "down", "Removing", phrase),
          })),
      })
    }
    return verbs
  }, [stack, label, own, failing, busy, can, confirm, act, router])
}
