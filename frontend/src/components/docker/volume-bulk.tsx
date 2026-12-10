"use client"

import { useCallback, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { FloatingBar } from "@/components/floating-bar"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { del } from "@/lib/api"
import { useBreakpoint } from "@/lib/breakpoints"
import { bytes, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { VolumeDetail } from "@/lib/types"
import type { WorkspaceCommand } from "@/components/workspace/commands"
import type { ConfirmFn } from "@/components/docker/shared"
import { paced } from "@/components/docker/container-actions"
import { focusInBar, useHandBack } from "@/components/docker/container-bulk"
import {
  backable,
  backupsHref,
  deletable,
  holderHue,
  holderOf,
  type Backup,
} from "@/components/docker/volumes"

type Action = "backup" | "delete"

type Verb = {
  action: Action
  label: string
  /** What the operator needs for it: the row's own verb asks the same. */
  needs: "system.admin" | "destructive"
}

const VERBS: Verb[] = [
  { action: "backup", label: "Back up", needs: "system.admin" },
  { action: "delete", label: "Delete", needs: "destructive" },
]

/** What the busy bar says: how many have gone, of how many. */
type Busy = { done: number; total: number }

/**
 * Choosing several volumes and acting on them at once: the boxes in the list,
 * and a bar at the foot of the page while any are chosen, as the Containers and
 * Stacks lists have (`useContainerChoice`, `useStackChoice`).
 *
 * Two verbs, each with how many it would reach. Back up opens the Backups form
 * with every chosen path in it, leaving out what a running job covers already
 * and what another filesystem backs. Delete asks first, naming each volume and
 * the bytes, and reaches only what nothing mounts: Docker keeps a reference for
 * a stopped container's mount too and refuses the rest, so they are left out
 * and the bar says so, rather than sent to fail.
 *
 * Only from `xl`, where the rows have their boxes, and a change of what is
 * shown (`scope`) lets go of what was chosen. A Delete holds what it was
 * started on until it ends, then lets go of all of it but what failed.
 */
export function useVolumeChoice({
  volumes,
  backups,
  confirm,
  onDeleted,
  scope,
}: {
  volumes: VolumeDetail[]
  backups: Map<string, Backup>
  confirm: ConfirmFn
  onDeleted: () => void
  scope: string
}) {
  const { can } = useAuth()
  const router = useRouter()
  const verbs = VERBS.filter((verb) => can(verb.needs))
  const able = verbs.length > 0
  const wide = useBreakpoint("xl")
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const view = `${wide}\u0000${scope}`
  const [shown, setShown] = useState(view)
  if (shown !== view) {
    setShown(view)
    if (picked.size > 0) setPicked(new Set())
  }

  // A volume that has gone is no longer chosen.
  const chosen = useMemo(() => {
    const here = new Set(volumes.map((volume) => volume.name))
    return new Set([...picked].filter((name) => here.has(name)))
  }, [picked, volumes])

  const choose = useCallback((names: string[], on: boolean) => {
    setPicked((previous) => {
      const next = new Set(previous)
      for (const name of names) {
        if (on) next.add(name)
        else next.delete(name)
      }
      return next
    })
  }, [])
  const clear = useCallback(() => setPicked(new Set()), [])
  const [busy, setBusy] = useState<Busy>()
  // The volumes a Delete is on, so each row can say so while it goes.
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(() => new Set())

  const open = able && wide && (chosen.size > 0 || busy !== undefined)
  const handBackRef = useHandBack(open, busy !== undefined)

  const chosenVolumes = volumes.filter((volume) => chosen.has(volume.name))
  const reach = (verb: Verb) =>
    chosenVolumes.filter((volume) =>
      verb.action === "delete" ? deletable(volume) : backable(volume, backups.get(volume.name)),
    )

  const backUp = () => {
    const apply = reach(VERBS[0])
    if (apply.length === 0) return
    router.push(backupsHref(apply.map((volume) => volume.mountpoint)))
  }

  const remove = () => {
    const apply = reach(VERBS[1])
    if (apply.length === 0 || busy) return
    const started = new Set(chosen)
    const size = apply.reduce((sum, volume) => sum + Math.max(volume.size, 0), 0)
    confirm({
      title: `Delete ${plural(apply.length, "volume")}`,
      confirmLabel: `Delete ${apply.length}`,
      workingLabel: `Deleting ${plural(apply.length, "volume")}…`,
      description: (
        <>
          <p className="text-destructive">
            Everything stored in {apply.length === 1 ? "it" : "them"}
            {size > 0 && <> — {bytes(size)} —</>} is destroyed permanently.
          </p>
          <Names volumes={apply} />
          <p>
            Nothing mounts {apply.length === 1 ? "it" : "any of them"}. A volume outlives the
            container that made it, so this is often the data of something removed and rebuilt: look
            in first if you are not sure.
          </p>
        </>
      ),
      action: async (phrase, report) => {
        setBusy({ done: 0, total: apply.length })
        setDeleting(new Set(apply.map((volume) => volume.name)))
        const failed: { name: string; error: unknown }[] = []
        let done = 0
        try {
          // One at a time, waiting out the destructive budget (`paced`): a
          // volume's removal is quick, so lanes would only trade refusals.
          for (const volume of apply) {
            try {
              await paced(
                () =>
                  del(`/docker/volumes/${encodeURIComponent(volume.name)}`, { confirm: phrase }),
                () => {},
              )
              done++
              setBusy({ done, total: apply.length })
              report({
                completed: done,
                total: apply.length,
                showCount: false,
                detail: `${done} of ${apply.length} deleted`,
              })
            } catch (error) {
              failed.push({ name: volume.name, error })
            } finally {
              setDeleting((held) => {
                const next = new Set(held)
                next.delete(volume.name)
                return next
              })
            }
          }
          if (failed.length === 0) {
            notify.success(`Deleted ${plural(done, "volume")}`)
          } else {
            notify.error(
              done > 0
                ? `Deleted ${done} of ${plural(apply.length, "volume")}`
                : `Could not delete ${plural(apply.length, "volume")}`,
              undefined,
              {
                description: failed
                  .map(
                    (f) =>
                      `${f.name}: ${f.error instanceof Error ? f.error.message : String(f.error)}`,
                  )
                  .join("\n"),
              },
            )
          }
          const failedNames = new Set(failed.map((f) => f.name))
          handBackRef.current = {
            ids: [...started],
            removed: failed.length === 0,
            verb: "delete",
            list: "volume-list",
          }
          setPicked(
            (previous) =>
              new Set([...previous].filter((name) => !started.has(name) || failedNames.has(name))),
          )
          onDeleted()
        } finally {
          setBusy(undefined)
          setDeleting(new Set())
        }
        return "reported" as const
      },
    })
  }

  const run = (verb: Verb) => (verb.action === "backup" ? backUp() : remove())

  const letGo = () => {
    if (busy) return
    if (focusInBar()) {
      handBackRef.current = { ids: [...chosen], removed: false, list: "volume-list" }
    }
    clear()
  }

  const note = leftOut(chosenVolumes, verbs, backups)

  const bar = open ? (
    <FloatingBar
      label="Chosen volumes"
      headline={
        busy
          ? busy.done === 0
            ? `Deleting ${plural(busy.total, "volume")}…`
            : `${busy.done} of ${busy.total} deleted`
          : `${plural(chosen.size, "volume")} chosen`
      }
      note={busy ? undefined : note}
      // Whole, as Containers' is: what each verb leaves out is the part a cut
      // note lost first.
      noteWraps
      state={busy ? "saving" : "dirty"}
      announce={
        busy
          ? `Deleting ${plural(busy.total, "volume")}…`
          : `${plural(chosen.size, "volume")} chosen`
      }
      mark={false}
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
                disabled={count === 0 || busy !== undefined}
                aria-label={`${verb.label} ${plural(count, "volume")}`}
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
    open && !busy
      ? verbs.flatMap((verb) => {
          const count = reach(verb).length
          return count === 0
            ? []
            : [
                {
                  id: `chosen-${verb.action}`,
                  label: `${verb.label} ${plural(count, "chosen volume")}`,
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
    deleting,
    bar,
    commands,
  }
}

/**
 * Said under the count while a verb leaves some of what is chosen out: what
 * a container mounts, which Docker will not delete, and what a running job
 * covers already or another filesystem backs, which Back up has no reason to.
 */
function leftOut(chosen: VolumeDetail[], verbs: Verb[], backups: Map<string, Backup>) {
  const said: string[] = []
  if (verbs.some((verb) => verb.action === "delete")) {
    const mounted = chosen.filter((volume) => !deletable(volume)).length
    if (mounted > 0 && mounted < chosen.length) {
      said.push(`Delete leaves out the ${mounted} a container mounts`)
    } else if (mounted > 0) {
      said.push("A container mounts each of them, so none can be deleted")
    }
  }
  if (verbs.some((verb) => verb.action === "backup")) {
    const skipped = chosen.filter((volume) => !backable(volume, backups.get(volume.name))).length
    if (skipped > 0 && skipped < chosen.length) {
      said.push(`Back up leaves out the ${skipped} already backed up or on another filesystem`)
    }
  }
  return said.length > 0 ? said.join(". ") : undefined
}

/** The volumes a Delete reaches, each with its holder's hue and its size, the first eight and how many more. */
function Names({ volumes }: { volumes: VolumeDetail[] }) {
  const shown = volumes.slice(0, 8)
  return (
    <ul className="max-h-48 space-y-0.5 overflow-auto font-mono text-xs">
      {shown.map((volume) => {
        const holder = holderOf(volume)
        return (
          <li key={volume.name} className="flex min-w-0 items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full"
                style={{
                  background: holder.kind === "none" ? "var(--faint)" : holderHue(holder),
                }}
              />
              <span className="truncate">{volume.name}</span>
            </span>
            <span className="shrink-0 text-muted-foreground">
              {volume.size > 0 ? bytes(volume.size) : "—"}
            </span>
          </li>
        )
      })}
      {volumes.length > shown.length && (
        <li className="font-sans text-muted-foreground">
          and {volumes.length - shown.length} more
        </li>
      )}
    </ul>
  )
}
