"use client"

import { useCallback, useMemo, useState } from "react"
import { FloatingBar } from "@/components/floating-bar"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { DockerImage } from "@/lib/types"
import type { WorkspaceCommand } from "@/components/workspace/commands"
import type { Confirm } from "@/components/confirm-dialog"
import { BulkNames } from "@/components/docker/shared"
import { paced } from "@/components/docker/container-actions"
import { focusInBar, useHandBack } from "@/components/docker/container-bulk"
import { deleteImage, type ImageReading, type NamedImage } from "@/components/docker/image-actions"
import { usePull } from "@/components/docker/image-pull"
import {
  IMAGE_BULK_DONE,
  imageBulkPlan,
  imagePhrase,
  primaryTag,
  type ImageBulkAction,
} from "@/components/docker/images"

type Verb = {
  action: ImageBulkAction
  label: string
  progressive: string
  /** What the operator needs for it: the row's own verb asks the same. */
  needs: "service.control" | "destructive"
}

const VERBS: Verb[] = [
  { action: "pull", label: "Pull", progressive: "Pulling", needs: "service.control" },
  { action: "remove", label: "Remove", progressive: "Removing", needs: "destructive" },
]

type Busy = { verb: Verb; done: number; total: number }

/**
 * Choosing several images and pulling or removing them together: the boxes
 * in the list, and a bar at the foot of the page while any are chosen, with
 * Pull and Remove and how many each would reach, as the Containers list's bar
 * does (`useContainerChoice`).
 *
 * Pull reaches the images a registry gave (`pullable`), one after another
 * over the pull socket, and needs no confirmation, as a row's Pull needs
 * none: it is how every image with an update is brought up to date at once.
 * Remove reaches the images nothing was made from, says what it costs and
 * names them first, and waits out the destructive budget rather than failing
 * part-way (`paced`). What a verb leaves out is said under the count: an
 * image in use for Remove, one with no registry to ask for Pull.
 *
 * Only in the wide table, where each row has a box. A change of what is
 * shown (`scope`) lets go of what was chosen. A run holds what it was started
 * on until it ends, then lets go of all of it but what failed.
 */
export function useImageChoice({
  images,
  canPull,
  inUse,
  confirm,
  onChanged,
  wide,
  scope,
}: {
  images: DockerImage[]
  /** Pull starts immediately with the current tag. Removal has its own confirmation. */
  canPull: boolean
  inUse: (image: DockerImage) => boolean
  /** Its questions are put with what an image is by now. */
  confirm: Confirm<ImageReading>
  /** Something was pulled or removed: read again whatever draws it. */
  onChanged: () => void
  scope: string
  wide: boolean
}) {
  const { can } = useAuth()
  const verbs = VERBS.filter((verb) => can(verb.needs))
  const able = verbs.length > 0
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const view = `${wide}\u0000${scope}`
  const [shown, setShown] = useState(view)
  if (shown !== view) {
    setShown(view)
    if (picked.size > 0) setPicked(new Set())
  }
  // The bar's own pulls, one at a time, apart from the dialog's.
  const pull = usePull()

  // An image that has gone is no longer chosen.
  const chosen = useMemo(() => {
    const here = new Set(images.map((image) => image.id))
    return new Set([...picked].filter((id) => here.has(id)))
  }, [picked, images])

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
  const [busy, setBusy] = useState<Busy>()

  const open = able && wide && (chosen.size > 0 || busy !== undefined)
  const handBackRef = useHandBack(open, busy !== undefined)

  const chosenImages = images.filter((image) => chosen.has(image.id))
  const plan = (verb: Verb) => imageBulkPlan(chosenImages, verb.action, inUse)
  const named = (image: DockerImage): NamedImage => ({ ...image, inUse: inUse(image) })
  const waiting = (verb: Verb) => verb.action === "pull" && !canPull

  const run = (verb: Verb) => {
    const pressed = plan(verb).apply
    if (waiting(verb) || pressed.length === 0 || busy) return
    const started = new Set(chosen)
    const go = async (
      apply: NamedImage[],
      report?: (progress: { completed: number; total: number }) => void,
    ) => {
      setBusy({ verb, done: 0, total: apply.length })
      const failed: { image: NamedImage; reason: string }[] = []
      let done = 0
      try {
        for (const image of apply) {
          try {
            if (verb.action === "pull") {
              const ok = await pull.start(primaryTag(image)!)
              if (!ok) failed.push({ image, reason: "the registry refused it" })
            } else {
              const users = await paced(
                () => deleteImage({ ...image, inUse: false }),
                () => {},
              )
              if (typeof users === "number" && users > 0) {
                failed.push({ image, reason: `${plural(users, "container")} use it now` })
              }
            }
          } catch (error) {
            failed.push({ image, reason: error instanceof Error ? error.message : String(error) })
          }
          done++
          setBusy((held) => held && { ...held, done })
          report?.({ completed: done, total: apply.length })
        }
        const went = apply.length - failed.length
        if (failed.length === 0) {
          notify.success(`${plural(went, "image")} ${IMAGE_BULK_DONE[verb.action]}`)
        } else {
          notify.error(
            went > 0
              ? `${went} of ${plural(apply.length, "image")} ${IMAGE_BULK_DONE[verb.action]}`
              : `No image was ${IMAGE_BULK_DONE[verb.action]}`,
            undefined,
            {
              description: failed.map((f) => `${imagePhrase(f.image)}: ${f.reason}`).join("; "),
            },
          )
        }
        const failedIds = new Set(failed.map((f) => f.image.id))
        handBackRef.current = {
          ids: [...started],
          removed: verb.action === "remove",
          verb: verb.action,
          list: "image-list",
        }
        setPicked(
          (previous) =>
            new Set([...previous].filter((id) => !started.has(id) || failedIds.has(id))),
        )
        pull.reset()
        onChanged()
      } finally {
        setBusy(undefined)
      }
    }
    if (verb.action === "pull") {
      void go(pressed.map(named))
      return
    }
    const asked = chosenImages.map(named)
    confirm((now) => {
      // One that was free when this was asked may be in use by now.
      const current = asked.map(now).filter((image) => image !== undefined)
      const { apply, left } = imageBulkPlan(current, verb.action, (image) => image.inUse)
      const omitted = asked.length - current.length
      const count = plural(apply.length, "image")
      return {
        title: apply.length > 0 ? `Remove ${count}` : "Remove images",
        confirmLabel: apply.length > 0 ? `Remove ${apply.length}` : "Remove",
        workingLabel: `Removing ${count}…`,
        held: apply.length === 0,
        description: (
          <>
            {apply.length > 0 && (
              <>
                <p>
                  Each is deleted from this server. One from a registry comes back with a pull; one
                  built here has to be built again.
                </p>
                <BulkNames rows={apply} name={imagePhrase} />
              </>
            )}
            {left.length > 0 && (
              <p className="text-muted-foreground">
                {left.length === 1
                  ? "One is in use and is left out: "
                  : `${left.length} are in use and are left out: `}
                {left.map((image) => imagePhrase(image)).join(", ")}.
              </p>
            )}
            {omitted > 0 && (
              <p className="text-muted-foreground">
                {plural(omitted, "image")} no longer included. Choose again to review the list.
              </p>
            )}
          </>
        ),
        // The run says how it went, failures included, and never throws: the
        // dialog's own "completed" would stand beside a toast naming what failed.
        action: async (_phrase, report) => {
          if (!apply.length) return
          await go(apply, ({ completed, total }) =>
            report({
              completed,
              total,
              showCount: false,
              detail: `${completed} of ${total} removed`,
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
      handBackRef.current = { ids: [...chosen], removed: false, list: "image-list" }
    }
    clear()
  }

  const note = busy ? undefined : leftOutNote(chosenImages, verbs, inUse)
  const bar = open ? (
    <FloatingBar
      label="Chosen images"
      headline={
        busy
          ? busy.done === 0
            ? `${busy.verb.progressive} ${plural(busy.total, "image")}…`
            : `${busy.done} of ${busy.total} ${IMAGE_BULK_DONE[busy.verb.action]}`
          : `${plural(chosen.size, "image")} chosen`
      }
      state={busy ? "saving" : "dirty"}
      // Said once as a run starts, not at each of its steps; its end is the toast.
      announce={
        busy
          ? `${busy.verb.progressive} ${plural(busy.total, "image")}…`
          : `${plural(chosen.size, "image")} chosen`
      }
      mark={false}
      note={note}
      noteWraps
      width="xl"
      onEscape={letGo}
      actions={
        <>
          {verbs.map((verb) => {
            const count = plan(verb).apply.length
            return (
              <Button
                key={verb.action}
                data-verb={verb.action}
                size="sm"
                variant={verb.action === "remove" ? "danger" : "outline"}
                disabled={waiting(verb) || count === 0 || busy !== undefined}
                aria-label={`${verb.label} ${plural(count, "image")}`}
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

  // The palette's "This page" group, so the verbs are a command away.
  const commands: WorkspaceCommand[] =
    open && !busy
      ? verbs.flatMap((verb) => {
          const count = plan(verb).apply.length
          return waiting(verb) || count === 0
            ? []
            : [
                {
                  id: `chosen-${verb.action}`,
                  label: `${verb.label} ${plural(count, "chosen image")}`,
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
    /** The reference the bar's pull is moving now, so its row can say so. */
    pulling: pull.ref,
    bar,
    commands,
  }
}

/**
 * Said under the count while a verb on the bar leaves some of the choice
 * out: Remove an image a container was made from, which Docker refuses, and
 * Pull one with no registry to pull it from (built here, or a bare layer).
 */
function leftOutNote(chosen: DockerImage[], verbs: Verb[], inUse: (image: DockerImage) => boolean) {
  const parts: string[] = []
  for (const verb of verbs) {
    const left = imageBulkPlan(chosen, verb.action, inUse).left.length
    if (left === 0) continue
    parts.push(
      verb.action === "remove"
        ? `Remove skips ${left} in use.`
        : `Pull skips ${left} with no registry.`,
    )
  }
  return parts.length > 0 ? parts.join(" ") : undefined
}
