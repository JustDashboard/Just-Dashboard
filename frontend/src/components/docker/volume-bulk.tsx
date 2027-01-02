"use client"

import { Fragment, useCallback, useMemo, useState } from "react"
import { TextLink } from "@/components/inline-link"
import { FloatingBar } from "@/components/floating-bar"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { bytes, plural } from "@/lib/format"
import { failureReason, notify } from "@/lib/toast"
import type { VolumeDetail } from "@/lib/types"
import type { WorkspaceCommand } from "@/components/workspace/commands"
import type { Confirm } from "@/components/confirm-dialog"
import { paced } from "@/components/docker/container-actions"
import { focusInBar, useHandBack } from "@/components/docker/container-bulk"
import { someNames } from "@/components/docker/containers"
import type { VolumeReading } from "@/components/docker/volume-actions"
import { prepareVolumeDeletion } from "@/components/docker/volume-deletion"
import {
  deletable,
  deleteKeepsFiles,
  standing,
  storedIn,
  volumeDeletion,
  type VolumeOwner,
} from "@/components/docker/volumes"

/** What the busy bar says: how many have gone, of how many. */
type Busy = { done: number; total: number }
type Remove = (volume: VolumeDetail) => Promise<unknown>

/**
 * Choosing several volumes and deleting them at once: the boxes in the list,
 * and a bar at the foot of the page while any are chosen, saying how much they
 * hold, with Delete and Clear.
 *
 * It is the reclaim done by hand. The toolbar's Reclaim is Docker's prune,
 * which takes every volume nothing mounts; here the reader picks which. Only
 * a volume nothing mounts can be chosen (`deletable`): Docker refuses to
 * delete one a container holds, running or stopped, so its box is drawn and
 * disabled with the reason, as its row's Remove is.
 *
 * As the Containers list's bar (`useContainerChoice`): only in the wide table, where
 * the rows have their boxes; a change of what is shown (`scope`) lets go of
 * what was chosen; a run takes no second press, waits out the account's
 * destructive budget (`paced`) rather than failing part-way, ends with one
 * toast, and leaves what failed chosen to be tried again.
 */
export function useVolumeChoice({
  volumes,
  confirm,
  ownerOf,
  wide,
  scope,
  onDone,
}: {
  volumes: VolumeDetail[]
  confirm: Confirm<VolumeReading>
  ownerOf: (volume: VolumeDetail) => VolumeOwner
  /** What the list is showing; when it changes, the choice is let go of. */
  scope: string
  wide: boolean
  onDone: () => void
}) {
  const { can } = useAuth()
  const able = can("destructive")
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const view = `${wide}\u0000${scope}`
  const [shown, setShown] = useState(view)
  if (shown !== view) {
    setShown(view)
    if (picked.size > 0) setPicked(new Set())
  }

  // A volume that has gone, or that a container mounts since, is no longer chosen.
  const chosen = useMemo(() => {
    const here = new Set(volumes.filter(deletable).map((v) => v.name))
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

  const open = able && wide && (chosen.size > 0 || busy !== undefined)
  const handBackRef = useHandBack(open, busy !== undefined)
  const chosenVolumes = volumes.filter((v) => chosen.has(v.name))
  const size = storedIn(chosenVolumes)

  const run = () => {
    if (chosenVolumes.length === 0 || busy) return
    const started = new Set(chosen)
    const go = async (
      apply: VolumeDetail[],
      remove: Remove,
      report: (progress: { completed: number; total: number }) => void,
    ) => {
      setBusy({ done: 0, total: apply.length })
      try {
        const failed = await deleteMany(apply, remove, (done) => {
          setBusy((held) => held && { ...held, done })
          report({ completed: done, total: apply.length })
        })
        const failedNames = new Set(failed.map((f) => f.volume.name))
        handBackRef.current = {
          ids: apply.map((volume) => volume.name),
          removed: true,
          verb: "delete",
          list: "volume-list",
        }
        setPicked(
          (previous) =>
            new Set([...previous].filter((name) => !started.has(name) || failedNames.has(name))),
        )
        onDone()
      } finally {
        setBusy(undefined)
      }
    }
    confirm(({ volumes, read }) => {
      const { apply: now, skipped, replaced, comesTo } = volumeDeletion(chosenVolumes, volumes)
      const count = plural(now.length, "volume")
      const waiting = read.error
        ? "Which volumes are mounted could not be read."
        : read.loading
          ? "Waiting for Docker to confirm which volumes are mounted."
          : undefined
      const size = storedIn(now.filter((volume) => !deleteKeepsFiles(volume)))
      const left = now.filter((v) => standing(v) === "down")
      // What a volume mounts from elsewhere is not deleted with it, so the
      // words about destroying go to the rest (`deleteKeepsFiles`).
      const kept = now.filter(deleteKeepsFiles)
      const lost = now.length - kept.length
      const deployments = [
        ...new Map(
          now
            .map(ownerOf)
            .filter((owner) => owner.kind === "deployment")
            .map((owner) => [owner.key, owner]),
        ).values(),
      ]
      return {
        title: now.length ? `Delete ${count}` : "Delete volumes",
        confirmLabel: now.length ? `Delete ${now.length}` : "Delete",
        workingLabel: `Deleting ${count}…`,
        held: Boolean(waiting) || now.length === 0,
        comesTo,
        description:
          waiting ||
          (now.length === 0 ? (
            skipped.join(" ")
          ) : (
            <>
              <p className="text-destructive">
                {lost === 0 ? (
                  "Docker forgets them; what they mount keeps its files."
                ) : (
                  <>
                    Everything stored in {kept.length > 0 ? `${lost} of them` : "them"}
                    {size > 0 && <> — {bytes(size)} —</>} is destroyed permanently.
                  </>
                )}
              </p>
              {replaced.length > 0 && (
                <p>
                  {replaced.length === 1
                    ? "A different volume now uses "
                    : "Different volumes now use "}
                  {replaced.map((v) => v.name).join(", ")}.
                </p>
              )}
              <ul className="max-h-48 space-y-0.5 overflow-auto font-id text-xs">
                {now.map((v) => (
                  <li key={v.name} className="flex min-w-0 justify-between gap-3">
                    <span className="truncate">{v.name}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {deleteKeepsFiles(v)
                        ? `${v.mountType} · files kept`
                        : v.size > 0
                          ? bytes(v.size)
                          : "—"}
                    </span>
                  </li>
                ))}
              </ul>
              {skipped.length > 0 && <p>{skipped.join(" ")}</p>}
              {left.length > 0 && (
                <p>
                  {left.length === now.length ? "They are" : `${left.length} of them are`} what a
                  stack left when it was taken down: deploying it again would start it empty.
                </p>
              )}
              {deployments.length > 0 && (
                <DeploymentsNote
                  owners={deployments}
                  count={now.filter((v) => ownerOf(v).kind === "deployment").length}
                />
              )}
            </>
          )),
        action: async (_phrase, report) => {
          if (waiting || !now.length) return
          const remove = await prepareVolumeDeletion(now, read.refresh, true)
          await go(now, remove, ({ completed, total }) =>
            report({
              completed,
              total,
              showCount: false,
              detail: `${completed} of ${total} deleted`,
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
      handBackRef.current = { ids: [...chosen], removed: false, list: "volume-list" }
    }
    clear()
  }

  const bar = open ? (
    <FloatingBar
      label="Chosen volumes"
      headline={
        busy
          ? busy.done === 0
            ? `Deleting ${plural(busy.total, "volume")}…`
            : `${busy.done} of ${busy.total} deleted`
          : `${plural(chosen.size, "volume")} chosen${size > 0 ? ` · ${bytes(size)}` : ""}`
      }
      state={busy ? "saving" : "dirty"}
      // Said once as a run starts, not at each of its steps; its end is the toast.
      announce={
        busy
          ? `Deleting ${plural(busy.total, "volume")}…`
          : `${plural(chosen.size, "volume")} chosen`
      }
      mark={false}
      width="lg"
      onEscape={letGo}
      actions={
        <>
          <Button
            data-verb="delete"
            size="sm"
            variant="danger"
            disabled={chosen.size === 0 || busy !== undefined}
            aria-label={`Delete ${plural(chosen.size, "volume")}`}
            onClick={run}
          >
            Delete
            {chosen.size > 0 && (
              <span className="numeric text-muted-foreground">{chosen.size}</span>
            )}
          </Button>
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
    open && !busy && chosen.size > 0
      ? [
          {
            id: "chosen-delete",
            label: `Delete ${plural(chosen.size, "chosen volume")}`,
            run,
          },
        ]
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

/**
 * Deletes the volumes one after another, each refusal of the destructive
 * budget waited out (`paced`), and says how it went in one toast. Resolves
 * with the ones that failed; never throws.
 */
async function deleteMany(
  volumes: VolumeDetail[],
  remove: Remove,
  onProgress: (done: number) => void,
) {
  const failed: { volume: VolumeDetail; error: unknown }[] = []
  let done = 0
  for (const volume of volumes) {
    try {
      await paced(
        () => remove(volume),
        () => {},
      )
      done++
      onProgress(done)
    } catch (error) {
      failed.push({ volume, error })
    }
  }
  if (failed.length === 0) {
    notify.success(`${plural(done, "volume")} deleted`)
  } else {
    // Which failed by name and why, as a container run's toast says it (`bulkFailureWords`).
    const reasons = [...new Set(failed.map((f) => failureReason(f.error)).filter(Boolean))]
    notify.error(
      `Could not delete ${someNames(failed.map((f) => f.volume.name))}` +
        (done > 0 ? ` (${done} deleted)` : ""),
      undefined,
      { description: reasons.slice(0, 2).join(" ") || undefined },
    )
  }
  return failed
}

/**
 * A deployment's volume is part of what it runs. Deleted here, its next
 * release starts with that volume empty; the deployment's own page is where
 * its data is moved or kept.
 */
function DeploymentsNote({ owners, count }: { owners: VolumeOwner[]; count: number }) {
  return (
    <p className="text-muted-foreground">
      {owners.length > 1
        ? "Deployments' volumes are among them: "
        : count === 1
          ? "A deployment's volume is among them: "
          : "A deployment's volumes are among them: "}
      {owners.map((owner, index) => (
        <Fragment key={owner.key}>
          {index > 0 && (index === owners.length - 1 ? " and " : ", ")}
          {owner.project ? (
            <TextLink href={`/deploy/${owner.project.id}`}>{owner.name}</TextLink>
          ) : (
            owner.name
          )}
        </Fragment>
      ))}
      . {owners.length === 1 ? "Its next release starts with " : "Their next releases start with "}
      {count === 1 ? "that volume" : "those volumes"} empty.
    </p>
  )
}
