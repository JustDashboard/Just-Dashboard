"use client"

import { useCallback, useMemo, useState } from "react"
import { FloatingBar } from "@/components/floating-bar"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { plural } from "@/lib/format"
import type { Container } from "@/lib/types"
import type { ConfirmFn } from "@/components/docker/shared"
import { bulkPlan, type BulkAction } from "@/components/docker/containers"

type ActMany = (
  containers: Container[],
  action: string,
  progressive: string,
) => Promise<{ container: Container; error: unknown }[]>

const VERBS: {
  action: BulkAction
  label: string
  progressive: string
  /** What the operator needs for it: the single row's verb asks the same. */
  needs: "service.control" | "destructive"
}[] = [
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

/**
 * Choosing several containers and acting on them at once: the boxes in the
 * list, and a bar at the foot of the page while any are chosen, with a verb
 * for each thing that can be done to some of them and how many it would
 * reach. Start needs no confirmation, as a row's Start needs none; the rest
 * name what they reach first.
 *
 * The dashboard's own containers are left out of Stop, Restart and Remove
 * (`bulkPlan`) and the confirmation says so: choosing every container and
 * pressing Stop would otherwise stop the page doing it. Their own rows keep
 * those verbs.
 */
export function useContainerChoice({
  containers,
  confirm,
  actMany,
}: {
  containers: Container[]
  confirm: ConfirmFn
  actMany: ActMany
}) {
  const { can } = useAuth()
  const able = can("service.control") || can("destructive")
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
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
  // The verb under way and how many it reaches: the bar says so and takes no
  // second press until it is done, which a paced Stop over thirty can take a
  // minute to be.
  const [busy, setBusy] = useState<{ progressive: string; count: number }>()

  const chosenContainers = containers.filter((c) => chosen.has(c.id))

  const run = (verb: (typeof VERBS)[number]) => {
    const { apply, own } = bulkPlan(chosenContainers, verb.action)
    if (apply.length === 0 || busy) return
    const go = async () => {
      setBusy({ progressive: verb.progressive, count: apply.length })
      try {
        const failed = await actMany(apply, verb.action, verb.progressive)
        // What failed stays chosen, so it can be tried again.
        setPicked(new Set(failed.map((f) => f.container.id)))
      } finally {
        setBusy(undefined)
      }
    }
    if (verb.action === "start") {
      void go()
      return
    }
    confirm({
      title: `${verb.label} ${plural(apply.length, "container")}`,
      confirmLabel: `${verb.label} ${apply.length}`,
      description: (
        <>
          <p>{CONSEQUENCE[verb.action]}</p>
          <Names containers={apply} />
          {own.length > 0 && (
            <p className="text-muted-foreground">
              {own.length === 1
                ? "The dashboard's own container is left out: "
                : "The dashboard's own containers are left out: "}
              {own.map((c) => c.name).join(", ")}.
            </p>
          )}
        </>
      ),
      action: go,
    })
  }

  const bar =
    able && chosen.size > 0 ? (
      <FloatingBar
        label="Chosen containers"
        headline={
          busy
            ? `${busy.progressive} ${plural(busy.count, "container")}…`
            : `${plural(chosen.size, "container")} chosen`
        }
        state={busy ? "saving" : "dirty"}
        mark={false}
        note={busy ? undefined : leftOutNote(chosenContainers)}
        width="lg"
        actions={
          <>
            {VERBS.filter((verb) => can(verb.needs)).map((verb) => {
              const reach = bulkPlan(chosenContainers, verb.action).apply.length
              return (
                <Button
                  key={verb.action}
                  size="sm"
                  variant="outline"
                  disabled={reach === 0 || busy !== undefined}
                  aria-label={`${verb.label} ${plural(reach, "container")}`}
                  className={verb.action === "remove" ? "text-destructive" : undefined}
                  onClick={() => run(verb)}
                >
                  {verb.label}
                  {reach > 0 && <span className="numeric text-muted-foreground">{reach}</span>}
                </Button>
              )
            })}
            <Button size="sm" variant="ghost" disabled={busy !== undefined} onClick={clear}>
              Clear
            </Button>
          </>
        }
      />
    ) : null

  return { chosen: able ? chosen : undefined, choose, clear, bar }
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

/** Said under the count while the dashboard's own are among the chosen. */
function leftOutNote(chosen: Container[]) {
  const own = bulkPlan(chosen, "remove").own.length
  return own === 0
    ? undefined
    : own === 1
      ? "The dashboard's own container is skipped"
      : "The dashboard's own containers are skipped"
}
