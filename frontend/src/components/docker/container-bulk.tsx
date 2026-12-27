"use client"

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { TextLink } from "@/components/inline-link"
import { FloatingBar } from "@/components/floating-bar"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { useBreakpoint } from "@/lib/breakpoints"
import { plural } from "@/lib/format"
import type { Container } from "@/lib/types"
import type { WorkspaceCommand } from "@/components/workspace/commands"
import { focusAfterDialog } from "@/components/database/data/focus"
import type { ConfirmFn } from "@/components/docker/shared"
import type { BulkProgress } from "@/components/docker/container-actions"
import {
  BULK_DONE,
  bulkPlan,
  deploymentAdvice,
  listWords,
  skippedWords,
  skippingVerbs,
  type BulkAction,
  type ContainerOwner,
} from "@/components/docker/containers"

type ActMany = (
  containers: Container[],
  action: BulkAction,
  progressive: string,
  onProgress?: (progress: BulkProgress) => void,
) => Promise<{ container: Container; error: unknown }[]>

type Verb = {
  action: BulkAction
  label: string
  progressive: string
  /** What the operator needs for it: the single row's verb asks the same. */
  needs: "service.control" | "destructive"
}

const VERBS: Verb[] = [
  { action: "start", label: "Start", progressive: "Starting", needs: "service.control" },
  { action: "restart", label: "Restart", progressive: "Restarting", needs: "destructive" },
  { action: "stop", label: "Stop", progressive: "Stopping", needs: "destructive" },
  { action: "remove", label: "Remove", progressive: "Removing", needs: "destructive" },
]

/** What each verb does to what it is given, for the confirmation. */
const CONSEQUENCE: Record<Exclude<BulkAction, "start">, string> = {
  restart:
    "Each is stopped and started again. Anything they serve is interrupted while they come back.",
  stop: "They stop serving at once. Nothing is deleted, and each can be started again.",
  remove:
    "They are deleted, running or not. This cannot be undone; their anonymous volumes are kept.",
}

/** What the busy bar says: the verb and its reach, then how many have gone through. */
type Busy = { verb: Verb; done: number; total: number }

/**
 * Where the keyboard goes when the bar closes from under it, or a run ends
 * with the bar still up: the containers it was on, whether they were
 * removed, and the verb that ran.
 */
export type HandBack = {
  ids: string[]
  removed: boolean
  verb?: string
  /** The list the rows are in, by its `data-slot`: the containers', unless said. */
  list?: string
}

/** How long a landing is watched for the list taking it away (a Remove's rows go with the next frame). */
const SETTLE_MS = 10_000

/** The watch `land` keeps on where it put the keyboard, for as long as the page is here. */
type Watch = { live: boolean; stop?: () => void }

/**
 * Choosing several containers and acting on them at once: the boxes in the
 * list, and a bar at the foot of the page while any are chosen, with a verb
 * for each thing that can be done to some of them and how many it would
 * reach. Start needs no confirmation, as a row's Start needs none; the rest
 * name what they reach first.
 *
 * Only from `xl`, where the rows have their boxes: below it nothing is chosen
 * and no bar is drawn, and a choice made wider is let go of when the window
 * narrows, rather than left acting on rows that no longer say they are
 * chosen. A change of what is shown (`scope`: the search, the state, the
 * project) lets go of it too, so a verb never reaches containers the list has
 * stopped drawing.
 *
 * The dashboard's own containers (`own`) are left out of Stop, Restart and
 * Remove (`bulkPlan`) and the bar and the confirmation say so: choosing
 * every container and pressing Stop would otherwise stop the page doing it.
 * Their own rows keep those verbs.
 *
 * A run holds what it was started on until it ends (`busy`): the bar takes no
 * second press and no Clear, the palette offers none of its verbs, and the
 * page's Escape lets nothing go. It then lets go of all of it but what
 * failed, chosen still to be tried again, and keeps what was ticked while it
 * ran; a verb that reached only some of the choice (Start, over running and
 * stopped containers) lets go of the rest too, so a second verb is chosen
 * for afresh.
 */
export function useContainerChoice({
  containers,
  confirm,
  actMany,
  own,
  ownerOf,
  scope,
}: {
  containers: Container[]
  confirm: ConfirmFn
  actMany: ActMany
  /** The dashboard's own compose projects (`dashboardProjects`). */
  own: ReadonlySet<string>
  /** Who a container belongs to, for naming the deployments among those a verb reaches. */
  ownerOf: (container: Container) => ContainerOwner
  /** What the list is showing; when it changes, the choice is let go of. */
  scope: string
}) {
  const { can } = useAuth()
  const able = can("service.control") || can("destructive")
  const wide = useBreakpoint("xl")
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  // A new search, state or project is a new list, and what was chosen in the
  // last one is not in it; narrowed below `xl`, the boxes are gone, and so is
  // what they chose (React's "adjusting state when a prop changes").
  const view = `${wide}\u0000${scope}`
  const [shown, setShown] = useState(view)
  if (shown !== view) {
    setShown(view)
    if (picked.size > 0) setPicked(new Set())
  }

  // A container that has gone is no longer chosen.
  const chosen = useMemo(() => {
    const here = new Set(containers.map((c) => c.id))
    return new Set([...picked].filter((id) => here.has(id)))
  }, [picked, containers])

  const choose = useCallback((ids: string[], on: boolean) => {
    setPicked((previous) => {
      const next = new Set(previous)
      for (const id of ids) {
        if (on) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }, [])
  const clear = useCallback(() => setPicked(new Set()), [])
  // The verb under way and how far it has got: the bar says so and takes no
  // second press until it is done, which a paced Stop over thirty can take a
  // minute to be.
  const [busy, setBusy] = useState<Busy>()

  const open = able && wide && (chosen.size > 0 || busy !== undefined)
  const handBackRef = useHandBack(open, busy !== undefined)

  const chosenContainers = containers.filter((c) => chosen.has(c.id))
  const verbs = VERBS.filter((verb) => can(verb.needs))

  const run = (verb: Verb) => {
    const { apply, own: left } = bulkPlan(chosenContainers, verb.action, own)
    if (apply.length === 0 || busy) return
    // What this run was started on: it lets go of all of it at the end but
    // what failed, and keeps whatever was chosen while it ran.
    const started = new Set(chosen)
    const go = async (report?: (progress: { completed: number; total: number }) => void) => {
      setBusy({ verb, done: 0, total: apply.length })
      try {
        const failed = await actMany(apply, verb.action, verb.progressive, ({ done, total }) => {
          setBusy((held) => held && { ...held, done })
          report?.({ completed: done, total })
        })
        const failedIds = new Set(failed.map((f) => f.container.id))
        // From the bar, the palette or a dialog whose opener has gone, the
        // keyboard is handed back once it is over; it moves only from the
        // document, so a field the reader went to keeps it.
        handBackRef.current = {
          ids: [...started],
          removed: verb.action === "remove",
          verb: verb.action,
        }
        // What failed stays chosen, so it can be tried again.
        setPicked(
          (previous) =>
            new Set([...previous].filter((id) => !started.has(id) || failedIds.has(id))),
        )
      } finally {
        setBusy(undefined)
      }
    }
    if (verb.action === "start") {
      void go()
      return
    }
    const deployed = deploymentsAmong(apply, ownerOf)
    confirm({
      title: `${verb.label} ${plural(apply.length, "container")}`,
      confirmLabel: `${verb.label} ${apply.length}`,
      workingLabel: `${verb.progressive} ${plural(apply.length, "container")}…`,
      description: (
        <>
          <p>{CONSEQUENCE[verb.action]}</p>
          <Names containers={apply} />
          {deployed.count > 0 && verb.action !== "restart" && (
            <DeploymentsNote
              action={verb.action}
              count={deployed.count}
              of={apply.length}
              owners={deployed.owners}
            />
          )}
          {left.length > 0 && (
            <p className="text-muted-foreground">
              {left.length === 1
                ? "The dashboard's own container is left out: "
                : "The dashboard's own containers are left out: "}
              {left.map((c) => c.name).join(", ")}.
            </p>
          )}
        </>
      ),
      // `actMany` says how it went, failures included, and never throws: the
      // dialog's own "completed" would stand beside a toast naming what failed.
      action: async (_phrase, report) => {
        await go(({ completed, total }) =>
          report({
            completed,
            total,
            showCount: false,
            detail: `${completed} of ${total} ${BULK_DONE[verb.action]}`,
          }),
        )
        return "reported" as const
      },
    })
  }

  const letGo = () => {
    if (busy) return
    if (focusInBar()) handBackRef.current = { ids: [...chosen], removed: false }
    clear()
  }

  const reach = (verb: Verb) => bulkPlan(chosenContainers, verb.action, own).apply.length
  const bar = open ? (
    <FloatingBar
      label="Chosen containers"
      headline={
        busy
          ? busy.done === 0
            ? `${busy.verb.progressive} ${plural(busy.total, "container")}…`
            : `${busy.done} of ${busy.total} ${BULK_DONE[busy.verb.action]}`
          : `${plural(chosen.size, "container")} chosen`
      }
      state={busy ? "saving" : "dirty"}
      // Said once as a run starts, not at each of its steps; its end is the toast.
      announce={
        busy
          ? `${busy.verb.progressive} ${plural(busy.total, "container")}…`
          : `${plural(chosen.size, "container")} chosen`
      }
      mark={false}
      note={busy ? undefined : leftOutNote(chosenContainers, verbs, own)}
      // Whole: beside four verbs its first words were all that fitted, and the
      // verbs it names were what was cut.
      noteWraps
      width="xl"
      onEscape={letGo}
      actions={
        <>
          {verbs.map((verb) => {
            const count = reach(verb)
            return (
              <Button
                key={verb.action}
                data-verb={verb.action}
                size="sm"
                variant="outline"
                disabled={count === 0 || busy !== undefined}
                aria-label={`${verb.label} ${plural(count, "container")}`}
                className={verb.action === "remove" ? "text-destructive" : undefined}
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

  // The palette's "This page" group, so the verbs are a command away from
  // anywhere on the page rather than the last stop of a long Tab walk.
  const commands: WorkspaceCommand[] =
    open && !busy
      ? verbs.flatMap((verb) => {
          const count = reach(verb)
          return count === 0
            ? []
            : [
                {
                  id: `chosen-${verb.action}`,
                  label: `${verb.label} ${plural(count, "chosen container")}`,
                  run: () => run(verb),
                },
              ]
        })
      : []

  return {
    chosen: able && wide ? chosen : undefined,
    choose,
    clear,
    /** A run is under way, and holds what it was started on. */
    busy: busy !== undefined,
    bar,
    commands,
  }
}

/** Whether the keyboard is on the bar, which the bar closing would leave on nothing. */
export function focusInBar() {
  return document.activeElement?.closest("[data-slot=floating-bar]") != null
}

/**
 * The bar is the last place the keyboard was, and closing it (a verb that
 * went through, Clear, Escape) would leave the keyboard on the document:
 * the next Tab would start again at the top of the sidebar. So would a run
 * begun from the palette, whose dialog has no opener left to go back to.
 * Once the bar has closed, or a run has ended with it still up, and any
 * dialog has gone, the keyboard goes where the reader was working
 * (`landingFor`).
 */
export function useHandBack(open: boolean, busy: boolean) {
  const handBackRef = useRef<HandBack | null>(null)
  const wasOpen = useRef(open)
  const wasBusy = useRef(busy)
  // Ended as the page goes, in the commit that takes it away: a container
  // opened from the list within the watch takes the list's landing with it,
  // and the next page's first control is not this page's to focus. A passive
  // effect's cleanup would come after the observer had already seen it go.
  const watch = useRef<Watch>({ live: true })
  useLayoutEffect(() => {
    const current = watch.current
    current.live = true
    return () => {
      current.live = false
      current.stop?.()
    }
  }, [])
  useEffect(() => {
    const closed = wasOpen.current && !open
    const ended = wasBusy.current && !busy
    wasOpen.current = open
    wasBusy.current = busy
    const back = handBackRef.current
    if (busy) return
    handBackRef.current = null
    if ((closed || ended) && back) {
      focusAfterDialog(() => {
        if (watch.current.live) land(back, performance.now() + SETTLE_MS, watch.current)
      })
    }
  }, [open, busy])
  return handBackRef
}

/**
 * Puts the keyboard on `landingFor`, and again if that leaves the page with
 * the keyboard on it before the list has settled: a Remove lands on the box
 * that chooses everything, and when the socket's next frame takes the last
 * rows, the list and its box go and the empty state comes.
 */
function land(back: HandBack, until: number, watch: Watch) {
  const target = landingFor(back)
  if (!target) return
  target.focus()
  watch.stop?.()
  const observer = new MutationObserver(() => {
    if (target.isConnected) return
    observer.disconnect()
    const active = document.activeElement
    const lost = active === null || active === document.body
    if (watch.live && performance.now() < until && lost) {
      land({ ...back, verb: undefined }, until, watch)
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })
  const timer = setTimeout(() => observer.disconnect(), Math.max(0, until - performance.now()))
  watch.stop = () => {
    observer.disconnect()
    clearTimeout(timer)
  }
}

/**
 * Where the keyboard goes: a run that left the bar up (something failed) to
 * its verb on the bar, to be tried again, or to Clear where that verb now
 * reaches nothing; else the first of the containers
 * that were chosen still on the page, by its name, or the box that chooses
 * every container (after a Remove, whose rows are about to go); and where the
 * list has gone, `fallbackLanding`.
 */
function landingFor({ ids, removed, verb, list: slot }: HandBack): HTMLElement | null {
  const bar = document.querySelector("[data-slot=floating-bar]")
  if (bar && verb) {
    // Its own verb if it still reaches something, else Clear: the first
    // button still pressable could be Remove.
    const again =
      bar.querySelector<HTMLElement>(`button[data-verb="${verb}"]:not(:disabled)`) ??
      bar.querySelector<HTMLElement>('button[data-verb="clear"]:not(:disabled)')
    if (again) return again
  }
  const list = document.querySelector(`[data-slot=${slot ?? "container-list"}]`)
  if (list) {
    if (!removed) {
      const wanted = new Set(ids)
      for (const row of list.querySelectorAll<HTMLElement>("[data-workspace-item]")) {
        if (!wanted.has(row.dataset.workspaceItem ?? "")) continue
        const name = row.querySelector<HTMLElement>("[data-workspace-primary]")
        if (name) return name
      }
    }
    const all = list.querySelector<HTMLButtonElement>("[role=columnheader] [role=checkbox]")
    if (all && !all.disabled) return all
    const first = list.querySelector<HTMLElement>("[data-workspace-item] [data-workspace-primary]")
    if (first) return first
  }
  return fallbackLanding()
}

/** With no list to go back to: the empty state's action, the search, or the page's first control. */
function fallbackLanding(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(
      "[data-slot=empty-state] :is(button, a[href]):not(:disabled)",
    ) ??
    document.querySelector<HTMLElement>("[data-page-search], [data-workspace-search]") ??
    document.querySelector<HTMLElement>(
      "[data-native-workspace] :is(button, a[href], input, select, textarea):not(:disabled)",
    )
  )
}

/** The deployments among the containers a verb reaches, each once, with how many containers. */
function deploymentsAmong(containers: Container[], ownerOf: (c: Container) => ContainerOwner) {
  const owners = new Map<string, ContainerOwner>()
  let count = 0
  for (const c of containers) {
    const owner = ownerOf(c)
    if (owner.kind !== "deployment") continue
    count++
    owners.set(owner.key, owner)
  }
  return { count, owners: [...owners.values()] }
}

/**
 * A deployment's containers are its live release. Stopped or removed here,
 * at Docker's level, the deployment does not know it was meant: it reads as
 * down rather than stopped on purpose, or has nothing running until it is
 * deployed again. Its own page stops it and keeps that record; a pull
 * request's preview has no Stop there, and is closed from its pull request.
 */
function DeploymentsNote({
  action,
  count,
  of,
  owners,
}: {
  action: "stop" | "remove"
  count: number
  of: number
  owners: ContainerOwner[]
}) {
  // A pull request's preview is no deployment to the reader, who knows it by its pull request.
  const previews = owners.every((owner) => owner.preview)
  const which =
    owners.length === 1
      ? previews
        ? "a preview"
        : "a deployment"
      : previews
        ? "previews"
        : "deployments"
  const who =
    of === 1
      ? "It runs"
      : count === of
        ? "They run"
        : count === 1
          ? "One of them runs"
          : `${count} of them run`
  const names = owners.map((owner) =>
    owner.project ? (
      <TextLink key={owner.key} href={`/deploy/${owner.project.id}`}>
        {owner.name}
      </TextLink>
    ) : (
      <span key={owner.key}>{owner.name}</span>
    ),
  )
  return (
    <p className="text-muted-foreground">
      {who} {which}: <Joined parts={names} />. {deploymentAdvice(action, owners)}
    </p>
  )
}

/** Parts said as a list: "a", "a and b", "a, b and c". */
function Joined({ parts }: { parts: React.ReactNode[] }) {
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && (index === parts.length - 1 ? " and " : ", ")}
          {part}
        </Fragment>
      ))}
    </>
  )
}

/** The containers a verb reaches, by name, the first eight and how many more. */
function Names({ containers }: { containers: Container[] }) {
  const shown = containers.slice(0, 8)
  return (
    <p className="font-mono text-hint break-words">
      {shown.map((c) => c.name).join(", ")}
      {containers.length > shown.length && (
        <span className="font-sans text-muted-foreground">
          {" "}
          and {containers.length - shown.length} more
        </span>
      )}
    </p>
  )
}

/**
 * Said under the count while a verb on the bar leaves one of the dashboard's
 * own containers out, naming those verbs and what they skip: a stopped one is
 * skipped by Remove alone, an operator offered Start only is skipped nothing
 * but what changes the dashboard itself (its updater, its settings restart),
 * which Start skips too (`skippedWords`).
 */
function leftOutNote(chosen: Container[], verbs: Verb[], own: ReadonlySet<string>) {
  const skipping = skippingVerbs(
    chosen,
    verbs.map((verb) => verb.action),
    own,
  )
  if (skipping.actions.length === 0) return undefined
  const by = listWords(
    skipping.actions.map((action) => VERBS.find((verb) => verb.action === action)!.label),
  )
  return skippedWords(skipping, by)
}
