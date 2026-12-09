"use client"

import { Fragment, useCallback, useMemo, useState } from "react"
import {
  ArrowCircleUp,
  Copy,
  Logs,
  MoreHorizontal,
  Pause,
  Play,
  RotateClockwise,
  StopCircle,
  Terminal,
  Trash,
} from "@/components/icons"
import { failureReason, notify } from "@/lib/toast"
import { del, post } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { cn } from "@/lib/utils"
import { plural } from "@/lib/format"
import { askedToWait } from "@/lib/backoff"
import type { Container } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import type { ConfirmFn } from "@/components/docker/shared"
import { BULK_DONE, bulkFailureWords, type BulkAction } from "@/components/docker/containers"
import { DimActions, IconAction, RowActions } from "@/components/icon-action"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

/**
 * One container's verbs, decided once.
 *
 * The table row and the phone card offer the same things to the same people,
 * and before this they each decided that for themselves: the row had five
 * icon-only buttons and no menu, the detail panel had three named buttons and
 * no way to stop anything, and neither of them agreed with the other about
 * which of those a `service.control` operator was allowed to press. Three
 * surfaces, three answers to "what can I do to this container".
 *
 * So the verbs live here as data, and a surface decides only how many of them
 * it has room to draw. What it never decides is what they are called, which
 * capability they need, or what the confirmation says.
 *
 * The labels are the other half of the point. `RotateClockwise` and
 * `ArrowCircleUp` are perfectly good glyphs and neither of them means anything
 * to somebody meeting Docker this week — every verb therefore carries a word,
 * and the overflow menu lists the words. A button that needs a tooltip before
 * you dare press it is a button you do not press.
 */

export type ContainerVerb = {
  key: string
  /** The word on the button and in the menu. */
  label: string
  icon: React.ComponentType<{ className?: string }>
  run: () => void
  /** Drawn inline in a row or a card; the rest go behind the overflow menu. */
  inline?: boolean
  /**
   * The present participle this verb reports while the request is in flight —
   * "Stopping", "Restarting". It is what the row's status cell shows in place
   * of the state Docker is still reporting, and what tells a button in the
   * detail panel that it is the one that was pressed.
   */
  progressive?: string
  danger?: boolean
  /** Drawn where it always is, not pressable for now: a command already running on the row. */
  disabled?: boolean
}

/**
 * Each lifecycle call in the past tense, for the toast that says it happened.
 * Adding "ed" to the action wrote "stoped" and "pauseed".
 */
const DONE: Record<string, string> = {
  start: "started",
  stop: "stopped",
  restart: "restarted",
  pause: "paused",
  unpause: "resumed",
  kill: "killed",
}

/**
 * How long one container in a bulk verb waits out the destructive budget
 * before it is given up as failed, and the wait when a refusal names none.
 * The backend lets an account ten destructive calls at once and one every two
 * seconds after (`destrLim`, shared by every tab and key of that person), so
 * a Stop over thirty containers is refused for twenty of them unless it is
 * paced; paced, it takes about forty seconds.
 */
const BUDGET_PATIENCE_MS = 5 * 60_000
const BUDGET_WAIT_MS = 2_000

/** How many containers a bulk verb acts on at once while the budget lets it. */
const LANES = 4
/** Calls in a row the budget let through before a run narrowed to one lane widens again. */
const CALM = 3

/**
 * A call sent again while the destructive budget refuses it, after the wait
 * the server named and a little more at random, so the calls still in flight
 * do not all meet the same refill. The 429 comes before anything runs, so the
 * same call is safe to send again. `onRefused` hears of each refusal.
 */
export async function paced(call: () => Promise<unknown>, onRefused: () => void) {
  const until = Date.now() + BUDGET_PATIENCE_MS
  for (;;) {
    try {
      return await call()
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status
      if (status !== 429 || Date.now() >= until) throw error
      onRefused()
      const asked = askedToWait(error) ?? BUDGET_WAIT_MS
      const wait = Math.min(Math.max(asked, BUDGET_WAIT_MS / 4), until - Date.now())
      await new Promise((resolve) => setTimeout(resolve, wait + Math.random() * 500))
    }
  }
}

/** How a bulk verb is getting on: how many went through, of how many. */
export type BulkProgress = { done: number; total: number }

/** Which container is mid-action, and what it is doing — see `useContainerControl`. */
export type PendingMap = Record<string, string>

/**
 * The lifecycle calls, with the row's own "this is happening" state attached.
 *
 * A stop takes a container ten seconds to honour, and the table is fed by a
 * socket that reports the *old* state for every one of them. Without this the
 * row answers a press by doing nothing at all for ten seconds and then jumping,
 * which is indistinguishable from a button that did not work — and is why the
 * second press, on a restart, is so common.
 */
export function useContainerControl(onChanged?: () => void) {
  const [pending, setPending] = useState<PendingMap>({})

  const act = useCallback(
    async (container: Container, action: string, progressive: string, confirmText?: string) => {
      setPending((p) => ({ ...p, [container.id]: progressive }))
      try {
        await post(`/docker/containers/${container.id}/${action}`, undefined, {
          confirm: confirmText,
        })
        notify.success(`${container.name} ${DONE[action] ?? `${action}ed`}`)
        onChanged?.()
      } catch (err) {
        notify.error(`Could not ${action} ${container.name}`, err)
        throw err
      } finally {
        setPending((p) => {
          const next = { ...p }
          delete next[container.id]
          return next
        })
      }
    },
    [onChanged],
  )

  /**
   * One verb over several containers, four at a time: every row says what is
   * happening to it while it does, `onProgress` hears each one go through,
   * and one toast says how it went, where a toast a container was twenty
   * toasts. A refusal from the destructive budget is waited out (`paced`)
   * rather than counted as a failure, and from the first one the rest go one
   * at a time: four callers trading refusals on every refill finish no
   * sooner than one. Once `CALM` calls in a row go through unrefused, the
   * budget is keeping up (calls slow enough that the refill outruns them, a
   * Stop that waits out each container's grace), and the other three lanes
   * open again. Resolves with the ones that failed.
   */
  const actMany = useCallback(
    async (
      containers: Container[],
      action: BulkAction,
      progressive: string,
      onProgress?: (progress: BulkProgress) => void,
    ) => {
      setPending((p) => ({
        ...p,
        ...Object.fromEntries(containers.map((c) => [c.id, progressive])),
      }))
      const failed: { container: Container; error: unknown }[] = []
      const lanes = Math.min(LANES, containers.length)
      let next = 0
      let done = 0
      // One lane since the budget last refused, and the calls since that went through unrefused.
      let narrow = false
      let calm = 0
      const running = new Set<Promise<void>>()
      const alive = new Set<number>()
      const open = (lane: number) => {
        if (alive.has(lane)) return
        alive.add(lane)
        const run = worker(lane).finally(() => {
          alive.delete(lane)
          running.delete(run)
        })
        running.add(run)
      }
      const worker = async (lane: number) => {
        while (next < containers.length && (lane === 0 || !narrow)) {
          const container = containers[next++]
          // Only a call made alone says whether the budget keeps up: the
          // others' calls in flight when it refused went out before it did.
          const alone = narrow
          let refused = false
          try {
            await paced(
              () =>
                action === "remove"
                  ? del(`/docker/containers/${container.id}`, { query: { force: true } })
                  : post(`/docker/containers/${container.id}/${action}`),
              () => {
                refused = true
                narrow = true
                calm = 0
              },
            )
            done++
            onProgress?.({ done, total: containers.length })
          } catch (error) {
            failed.push({ container, error })
          } finally {
            setPending((p) => {
              const rest = { ...p }
              delete rest[container.id]
              return rest
            })
          }
          if (refused || !alone || !narrow) continue
          calm += 1
          if (calm >= CALM) {
            narrow = false
            calm = 0
            for (let other = 1; other < lanes; other++) open(other)
          }
        }
      }
      for (let lane = 0; lane < lanes; lane++) open(lane)
      while (running.size > 0) await Promise.all([...running])
      if (failed.length === 0) {
        notify.success(`${plural(done, "container")} ${BULK_DONE[action]}`)
      } else {
        const words = bulkFailureWords(
          action,
          failed.map((f) => ({ name: f.container.name, reason: failureReason(f.error) })),
          done,
        )
        notify.error(words.title, undefined, { description: words.description || undefined })
      }
      onChanged?.()
      return failed
    },
    [onChanged],
  )

  return { pending, act, actMany }
}

/**
 * Every verb this operator may use on this container, in the order they are
 * wanted: the one thing that changes whether it is serving, then the two ways
 * of looking inside it, then the ones that replace or destroy it.
 */
export function useContainerVerbs({
  container,
  confirm,
  act,
  onOpenTab,
  onChanged,
}: {
  container: Container
  confirm: ConfirmFn
  act: (
    container: Container,
    action: string,
    progressive: string,
    confirm?: string,
  ) => Promise<void>
  /** Opens the detail panel at a named tab — where logs and the shell live. */
  onOpenTab: (tab: string) => void
  onChanged?: () => void
}): ContainerVerb[] {
  const { can } = useAuth()

  return useMemo(() => {
    const verbs: ContainerVerb[] = []
    const running = container.state === "running"
    const paused = container.state === "paused"
    // A crash loop between two of its starts: Docker answers Start with 304
    // and does nothing, while Stop ends the loop and Restart begins it again
    // at once, so a restarting container is offered what a running one is.
    const restarting = container.state === "restarting"

    if (can("service.control")) {
      if (paused) {
        verbs.push({
          key: "unpause",
          progressive: "Resuming",
          label: "Resume",
          icon: Play,
          inline: true,
          run: () => void act(container, "unpause", "Resuming").catch(() => undefined),
        })
      } else if (!running && !restarting) {
        verbs.push({
          key: "start",
          progressive: "Starting",
          label: "Start",
          icon: Play,
          inline: true,
          run: () => void act(container, "start", "Starting").catch(() => undefined),
        })
      }
    }

    if ((running || restarting) && can("destructive")) {
      verbs.push({
        key: "restart",
        progressive: "Restarting",
        label: "Restart",
        icon: RotateClockwise,
        inline: true,
        run: () =>
          confirm({
            title: "Restart container",
            confirmLabel: "Restart",
            description: (
              <p>
                <b>{container.name}</b> will be stopped and started again. Anything it is serving is
                interrupted for as long as it takes to come back.
              </p>
            ),
            action: (phrase) => act(container, "restart", "Restarting", phrase),
          }),
      })
      verbs.push({
        key: "stop",
        progressive: "Stopping",
        label: "Stop",
        icon: StopCircle,
        inline: true,
        run: () =>
          confirm({
            title: "Stop container",
            confirmLabel: "Stop",
            description: (
              <p>
                <b>{container.name}</b> stops serving immediately. Nothing is deleted — it stays in
                the list and can be started again whenever you want.
              </p>
            ),
            action: (phrase) => act(container, "stop", "Stopping", phrase),
          }),
      })
    }

    verbs.push({
      key: "logs",
      label: "Logs",
      icon: Logs,
      run: () => onOpenTab("logs"),
    })

    if (running && can("terminal")) {
      verbs.push({
        key: "shell",
        label: "Open a shell",
        icon: Terminal,
        run: () => onOpenTab("shell"),
      })
    }

    if (running && can("service.control") && !paused) {
      verbs.push({
        key: "pause",
        progressive: "Pausing",
        label: "Pause",
        icon: Pause,
        run: () => void act(container, "pause", "Pausing").catch(() => undefined),
      })
    }

    verbs.push({
      key: "copy-id",
      label: "Copy container id",
      icon: Copy,
      run: () => void copyText(container.id, "Container id copied"),
    })

    // Compose owns a stack's containers, so replacing one behind compose's back
    // is undone by the next deploy — silently, and days later. The detail panel
    // says so at length; here the verb is simply not offered.
    if (can("destructive") && !container.composeStack) {
      verbs.push({
        key: "update",
        label: "Update to a newer image",
        icon: ArrowCircleUp,
        run: () =>
          confirm({
            title: "Update container",
            confirmLabel: "Update",
            description: (
              <>
                <p>
                  Pulls a newer <b>{container.image}</b> and replaces <b>{container.name}</b> with a
                  container built from it, keeping every setting it has now.
                </p>
                <p>
                  Its volumes come with it. Anything written inside the container rather than into a
                  volume does not.
                </p>
              </>
            ),
            action: async (phrase) => {
              await post(
                `/docker/containers/${container.id}/recreate`,
                { pullLatest: true },
                { confirm: phrase },
              )
              onChanged?.()
            },
          }),
      })
    }

    if (can("destructive")) {
      verbs.push({
        key: "remove",
        label: "Remove",
        icon: Trash,
        danger: true,
        run: () =>
          confirm({
            title: "Remove container",
            confirmLabel: "Remove",
            description: (
              <p>
                <b>{container.name}</b> will be deleted. This cannot be undone; its anonymous
                volumes are kept.
              </p>
            ),
            action: async (phrase) => {
              await del(`/docker/containers/${container.id}`, {
                confirm: phrase,
                query: { force: true },
              })
              onChanged?.()
            },
          }),
      })
    }

    return verbs
  }, [container, can, confirm, act, onOpenTab, onChanged])
}

/**
 * A row's controls: the two or three that matter as icons, everything else
 * behind one menu.
 *
 * Five icon-only buttons in a table cell is a row that ends in a puzzle. Worse
 * on a phone, where the reveal rule makes all five permanently visible and they
 * take a third of the width. The menu is not a place to hide things — it is
 * where a verb gets its word, which is the only form most of these are usable
 * in.
 */
export function ContainerRowActions({
  verbs,
  reveal = true,
  dim,
  menuLabel,
  className,
}: {
  verbs: ContainerVerb[]
  /** The overflow menu's name, where a row names what it is for ("More actions for shop"). */
  menuLabel?: string
  /** A row that shares its last column with something else hides these until the pointer arrives. */
  reveal?: boolean
  /**
   * For a row whose controls have a column of their own: always drawn, quiet
   * until the pointer is on the row. A reserved column left empty is worse
   * than a busy one — see `DimActions`.
   */
  dim?: boolean
  className?: string
}) {
  const inline = verbs.filter((v) => v.inline)
  const rest = verbs.filter((v) => !v.inline)
  const Wrapper = reveal ? RowActions : dim ? DimActions : PlainActions

  return (
    <Wrapper className={className}>
      {inline.map((verb) => (
        <IconAction
          key={verb.key}
          label={verb.label}
          disabled={verb.disabled}
          className={cn(verb.danger && "text-destructive")}
          onClick={(event) => {
            event.stopPropagation()
            verb.run()
          }}
        >
          <verb.icon />
        </IconAction>
      ))}
      {rest.length > 0 && <ContainerMenu verbs={rest} label={menuLabel} />}
    </Wrapper>
  )
}

function PlainActions({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex shrink-0 items-center gap-0.5", className)} {...props} />
}

/** The overflow menu, where a verb is a word rather than a glyph. */
export function ContainerMenu({
  verbs,
  align,
  disabled,
  label = "More actions",
}: {
  verbs: ContainerVerb[]
  align?: "start" | "end"
  /** A command is already in flight; every verb here would collide with it. */
  disabled?: boolean
  label?: string
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={label}
          onClick={(event) => event.stopPropagation()}
          className="[&_svg:not([class*='size-'])]:size-3.5"
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align ?? "end"} className="min-w-44">
        {verbs.map((verb, i) => (
          <Fragment key={verb.key}>
            {verb.danger && i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem
              variant={verb.danger ? "destructive" : "default"}
              disabled={disabled || verb.disabled}
              onSelect={(event) => {
                event.preventDefault()
                verb.run()
              }}
            >
              {verb.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
