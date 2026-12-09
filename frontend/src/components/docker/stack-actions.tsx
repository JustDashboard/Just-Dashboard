"use client"

import { useCallback, useMemo, useState } from "react"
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
import type { ConfirmFn } from "@/components/docker/shared"
import { paced, type BulkProgress, type ContainerVerb } from "@/components/docker/container-actions"
import { COMPOSE_ACTIONS } from "@/components/docker/stack-state"
import {
  STACK_BULK_DONE,
  stackFailureWords,
  type StackBulkAction,
} from "@/components/docker/stack-readings"

/** Which stack is mid-command from this list, and what it is doing, by the stack's name. */
export type StackPending = Record<string, string>

/** Each compose verb the list runs, in the past tense, for the toast that says it happened. */
const DONE: Record<string, string> = {
  ...STACK_BULK_DONE,
  update: "pulled and redeployed",
  down: "stopped and removed",
}

/** How many stacks a bulk verb runs compose on at once. A deploy can pull and build for minutes. */
const LANES = 3

/**
 * The compose commands, run from the list with the row's own "this is
 * happening" state, as the Containers list's are (`useContainerControl`).
 *
 * `act` runs one, and says how it went in a toast. `actMany` runs one verb
 * over several stacks three at a time, each row saying what is happening to
 * it while it does; a refusal from the destructive budget is waited out
 * (`paced`) rather than counted as a failure, and one toast says how the run
 * went. It resolves with the stacks that failed.
 */
export function useStackControl(onChanged?: () => void) {
  const [pending, setPending] = useState<StackPending>({})
  const settle = useCallback((name: string) => {
    setPending((p) => {
      const next = { ...p }
      delete next[name]
      return next
    })
  }, [])

  const act = useCallback(
    async (name: string, action: string, progressive: string, phrase?: string) => {
      setPending((p) => ({ ...p, [name]: progressive }))
      try {
        await post(`/docker/stacks/${encodeURIComponent(name)}/${action}`, undefined, {
          confirm: phrase,
        })
        notify.success(`${name} ${DONE[action] ?? action}`)
        onChanged?.()
      } catch (err) {
        notify.error(`Could not ${action === "up" ? "deploy" : action} ${name}`, err)
        throw err
      } finally {
        settle(name)
      }
    },
    [onChanged, settle],
  )

  const actMany = useCallback(
    async (
      names: string[],
      action: StackBulkAction,
      progressive: string,
      onProgress?: (progress: BulkProgress) => void,
    ) => {
      setPending((p) => ({ ...p, ...Object.fromEntries(names.map((n) => [n, progressive])) }))
      const failed: { name: string; error: unknown }[] = []
      let next = 0
      let done = 0
      const worker = async () => {
        while (next < names.length) {
          const name = names[next++]
          try {
            await paced(
              () => post(`/docker/stacks/${encodeURIComponent(name)}/${action}`),
              () => undefined,
            )
            done++
            onProgress?.({ done, total: names.length })
          } catch (error) {
            failed.push({ name, error })
          } finally {
            settle(name)
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(LANES, names.length) }, worker))
      if (failed.length === 0) {
        notify.success(`${plural(done, "stack")} ${STACK_BULK_DONE[action]}`)
      } else {
        const words = stackFailureWords(
          action,
          failed.map((f) => ({ name: f.name, reason: failureReason(f.error) })),
          done,
        )
        notify.error(words.title, undefined, { description: words.description || undefined })
      }
      onChanged?.()
      return failed
    },
    [onChanged, settle],
  )

  return { pending, act, actMany }
}

/**
 * Every verb this operator may use on a stack from the list, in the order
 * they are wanted: the one that changes whether it is serving (Deploy where
 * it is not wholly up, Restart and Stop where it runs) as the row's icons,
 * then the ways into its page, then what replaces or removes it, each a word
 * in the row's menu. The confirmations say what compose will do and the
 * command it runs, as the stack's own page does.
 *
 * The dashboard's own stack keeps the ways in and nothing else: stopped from
 * here, it cannot be started again from here, and it is updated by the
 * dashboard's updater, not by a deploy.
 */
export function useStackRowVerbs({
  stack,
  own,
  confirm,
  act,
}: {
  stack: ComposeStack
  /** The dashboard's own stack. */
  own: boolean
  confirm: ConfirmFn
  act: (name: string, action: string, progressive: string, phrase?: string) => Promise<void>
}): ContainerVerb[] {
  const { can } = useAuth()
  const router = useRouter()
  return useMemo(() => {
    const verbs: ContainerVerb[] = []
    const name = stack.name
    const page = `/docker/stacks/${encodeURIComponent(name)}`
    const admin = can("system.admin") && stack.managed && !own
    const control = admin && can("service.control")
    const destructive = admin && can("destructive")
    const quiet = (run: Promise<void>) => void run.catch(() => undefined)
    const described = (action: keyof typeof COMPOSE_ACTIONS) => (
      <>
        <p>
          <b>{name}</b> — {COMPOSE_ACTIONS[action].blastRadius}
        </p>
        <p className="font-mono text-hint text-muted-foreground">
          {COMPOSE_ACTIONS[action].command}
        </p>
      </>
    )

    if (control && stack.state !== "running") {
      verbs.push({
        key: "up",
        label: COMPOSE_ACTIONS.up.label,
        progressive: "Deploying",
        icon: Play,
        inline: true,
        run: () => quiet(act(name, "up", "Deploying")),
      })
    }
    if (destructive && stack.running > 0) {
      verbs.push({
        key: "restart",
        label: COMPOSE_ACTIONS.restart.label,
        progressive: "Restarting",
        icon: RotateClockwise,
        inline: true,
        run: () =>
          confirm({
            title: `Restart ${name}`,
            confirmLabel: "Restart",
            description: described("restart"),
            action: (phrase) => act(name, "restart", "Restarting", phrase),
          }),
      })
      verbs.push({
        key: "stop",
        label: COMPOSE_ACTIONS.stop.label,
        progressive: "Stopping",
        icon: StopCircle,
        inline: true,
        run: () =>
          confirm({
            title: `Stop ${name}`,
            confirmLabel: "Stop",
            description: described("stop"),
            action: (phrase) => act(name, "stop", "Stopping", phrase),
          }),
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
        label: COMPOSE_ACTIONS.update.label,
        progressive: "Updating",
        icon: ArrowCircleUp,
        run: () =>
          confirm({
            title: `Pull and redeploy ${name}`,
            confirmLabel: "Pull & redeploy",
            description: described("update"),
            action: (phrase) => act(name, "update", "Updating", phrase),
          }),
      })
      verbs.push({
        key: "down",
        label: COMPOSE_ACTIONS.down.label,
        progressive: "Removing",
        icon: Trash,
        danger: true,
        run: () =>
          confirm({
            title: `Stop and remove ${name}`,
            confirmLabel: "Stop & remove",
            phrase: name,
            description: described("down"),
            action: (phrase) => act(name, "down", "Removing", phrase),
          }),
      })
    }
    return verbs
  }, [stack, own, can, confirm, act, router])
}
