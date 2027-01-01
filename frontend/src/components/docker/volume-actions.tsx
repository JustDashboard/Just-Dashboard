"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Archive, Copy, FolderOpen, Trash } from "@/components/icons"
import { del, get, post } from "@/lib/api"
import { asListed } from "@/lib/current-row"
import { copyText } from "@/lib/clipboard"
import { bytes, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { VolumeDetail } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import type { Confirm } from "@/components/confirm-dialog"
import type { ConfirmFn } from "@/components/docker/shared"
import {
  backUpFolder,
  deleteKeepsFiles,
  holderOf,
  pruneShare,
  pruneSurprise,
  standing,
  type Backup,
} from "@/components/docker/volumes"
import type { Verb } from "@/components/verbs"

/**
 * What can be done to a volume, declared once for its row and its page (§13).
 * Remove is the one glyph on a row; it stays drawn while something mounts the
 * volume, disabled with the reason as its name, because Docker refuses it and
 * a control that vanishes says nothing. Backing it up hands the Backups form
 * the folder its files are in at every moment (`volumeBackupPath`): a bind
 * volume's bound folder, not the mountpoint that is empty until a container
 * starts. A share's, memory's or another driver's volume has no such folder
 * here and is not offered one; its backup line says why.
 */
export function useVolumeVerbs({
  confirm,
  backupOf,
  onRemoved,
  ownerOf = holderOf,
}: {
  /** Of a `useConfirm` that is given the volumes as they stand, for what a question says of one. */
  confirm: Confirm<readonly VolumeDetail[]>
  /** What the Backups page says about a volume; undefined when it could not be read. */
  backupOf: (name: string) => Backup | undefined
  onRemoved: (volume: VolumeDetail) => void
  /** Whose a volume is, named as the list names it (a deployment by its project). */
  ownerOf?: (volume: VolumeDetail) => { name: string }
}) {
  const { can } = useAuth()
  const router = useRouter()
  const [removing, setRemoving] = useState<string>()

  const remove = (row: VolumeDetail) =>
    confirm((listed) => {
      const volume = asListed(listed, row, (one) => one.name)
      return {
        title: "Delete volume",
        confirmLabel: "Delete",
        description: (
          <>
            <p className="text-destructive">
              {deleteKeepsFiles(volume) ? (
                // Docker unmounts it and removes the empty mount point; the
                // folder or share it mounted is not touched.
                <>
                  Docker forgets <b>{volume.name}</b>; what it mounts ({volume.mountType}) keeps its
                  files.
                </>
              ) : (
                <>
                  Everything stored in <b>{volume.name}</b>
                  {volume.size > 0 && <> — {bytes(volume.size)} —</>} is destroyed permanently.
                </>
              )}
            </p>
            <p>
              {volume.usersUnread
                ? "Which containers mount it could not be read. Docker refuses to delete a volume a container mounts, running or stopped."
                : standing(volume) === "down"
                  ? `It is what ${ownerOf(volume).name} left when it was taken down; deploying it again would start it empty.`
                  : "Nothing mounts it. A volume outlives the container that created it, so this is often the data from something that was removed and rebuilt — look at what is in it first if you are not sure."}
            </p>
          </>
        ),
        action: async (phrase) => {
          setRemoving(volume.name)
          try {
            await del(`/docker/volumes/${encodeURIComponent(volume.name)}`, { confirm: phrase })
            notify.success(`${volume.name} deleted`)
            onRemoved(volume)
          } finally {
            setRemoving(undefined)
          }
          return "reported"
        },
      }
    })

  const verbsFor = (volume: VolumeDetail): Verb[] => {
    const verbs: Verb[] = []
    const held = volume.usedBy.length > 0
    if (can("destructive")) {
      verbs.push({
        key: "remove",
        label: held ? `Remove — mounted by ${plural(volume.usedBy.length, "container")}` : "Remove",
        icon: Trash,
        inline: true,
        danger: true,
        disabled: held || removing === volume.name,
        run: () => remove(volume),
      })
    }
    const folder = backUpFolder(volume, backupOf(volume.name))
    if (can("system.admin") && folder) {
      verbs.push({
        key: "backup",
        label: "Back up…",
        icon: Archive,
        run: () => router.push(`/backups/new?source=${encodeURIComponent(folder)}`),
      })
    }
    if (volume.dataPath || volume.mountpoint)
      verbs.push({
        key: "files",
        label: "Open in Files",
        icon: FolderOpen,
        // Where its files always are: a bind volume's mountpoint is an empty
        // folder until a container starts (`dataPath`, which the list and the
        // volume's own read both send).
        run: () =>
          router.push(`/files?path=${encodeURIComponent(volume.dataPath || volume.mountpoint)}`),
      })
    verbs.push({
      key: "copy-name",
      label: "Copy name",
      icon: Copy,
      run: () => void copyText(volume.name, "Name copied"),
    })
    if (volume.mountpoint)
      verbs.push({
        key: "copy-path",
        label: "Copy path",
        icon: Copy,
        run: () => void copyText(volume.mountpoint, "Path copied"),
      })
    return verbs
  }

  return { verbsFor, removing }
}

/**
 * Reclaiming the space the volumes nothing mounts hold: Docker's own prune,
 * behind a confirmation that names every volume it takes.
 *
 * The list is read again before the confirmation opens, so what it names is
 * what nothing mounts now rather than half a minute ago. Docker still
 * decides as the prune runs, so what it actually deleted is compared with
 * what was named, and a difference is said rather than left to be found.
 */
export function useVolumeReclaim({
  confirm,
  onRead,
  onDone,
  ownerOf = holderOf,
}: {
  confirm: ConfirmFn
  /** The fresh list, read before the confirmation opens. */
  onRead: () => void
  onDone: () => void
  /** Whose a volume is, named as the list names it (a deployment by its project). */
  ownerOf?: (volume: VolumeDetail) => { name: string }
}) {
  const [reclaiming, setReclaiming] = useState(false)

  const reclaim = async () => {
    let fresh: VolumeDetail[]
    try {
      fresh = await get<VolumeDetail[]>("/docker/volumes/")
    } catch (err) {
      notify.error("Could not read the volumes", err)
      return
    }
    onRead()
    const named = pruneShare(fresh)
    if (named.volumes.length === 0) {
      notify.info("Nothing to reclaim: a container mounts every volume")
      return
    }
    const size = named.size > 0 ? bytes(named.size) : plural(named.volumes.length, "volume")
    confirm({
      title: `Reclaim ${size}`,
      confirmLabel: "Reclaim",
      workingLabel: "Removing unused volumes…",
      description: (
        <>
          <p className="text-destructive">
            Deletes {plural(named.volumes.length, "volume")}
            {named.size > 0 && <> and the {bytes(named.size)} in them</>}, permanently:
          </p>
          <ul className="max-h-48 space-y-0.5 overflow-auto font-id text-xs">
            {named.volumes.map((v) => (
              <li key={v.name} className="flex min-w-0 justify-between gap-3">
                <span className="truncate">{v.name}</span>
                <span className="shrink-0 text-muted-foreground">
                  {standing(v) === "down" ? `${ownerOf(v).name} · ` : ""}
                  {v.size > 0 ? bytes(v.size) : "—"}
                </span>
              </li>
            ))}
          </ul>
          <p>
            Each is a local volume no container mounts, running or stopped — Docker&apos;s own
            meaning of unused. A volume a stopped container holds is kept.
            {named.volumes.some((v) => standing(v) === "down") &&
              " The ones naming a stack are what it left when it was taken down: deploying it again would start it empty."}
          </p>
          <p className="text-muted-foreground">
            Docker decides as the prune runs: a volume unmounted after this list was read goes too,
            and the result names it.
          </p>
        </>
      ),
      action: async (phrase) => {
        setReclaiming(true)
        try {
          const rep = await post<{ spaceReclaimed: number; items: string[] }>(
            "/docker/volumes/prune",
            undefined,
            { confirm: phrase },
          )
          const { extra, kept } = pruneSurprise(
            named.volumes.map((v) => v.name),
            rep.items,
          )
          const done = `Deleted ${plural(rep.items.length, "volume")}, reclaimed ${bytes(rep.spaceReclaimed)}`
          const said = [
            extra.length > 0 &&
              `Not on the list, and deleted because nothing mounted ${extra.length === 1 ? "it" : "them"} by then: ${extra.join(", ")}.`,
            kept.length > 0 &&
              `Kept because a container mounted ${kept.length === 1 ? "it" : "them"} by then: ${kept.join(", ")}.`,
          ].filter(Boolean)
          const description = said.length > 0 ? said.join(" ") : undefined
          if (extra.length > 0) notify.warning(done, { description })
          else notify.success(done, { description })
          onDone()
        } finally {
          setReclaiming(false)
        }
        return "reported"
      },
    })
  }

  return { reclaim, reclaiming }
}
