"use client"

import { useEffect } from "react"
import Link from "@/components/link"
import { Box, Database } from "@/components/icons"
import { bytes } from "@/lib/format"
import type { VolumeDetail, VolumeUser } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Explain } from "@/components/explain"
import { FileManager, type FileManagerScope, type ScopeAt } from "@/components/files/file-manager"
import { StateMark } from "@/components/product-logo"
import { rowChosen } from "@/components/row-list"
import { toneFor } from "@/components/status-dot"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  DatabaseLine,
  Quiet,
  ReadOnlyLine,
  Unreachable,
} from "@/components/docker/container-storage-tab"
import { looksLikeDatabase } from "@/components/docker/shared"
import {
  shortName,
  sizeReading,
  volumeFilesRoot,
  type VolumeFilesRoot,
} from "@/components/docker/volumes"

const UP = new Set(["running", "restarting", "paused"])

/**
 * The volume's files, as the Files manager held inside the volume: drag in
 * from the desktop, drag rows into folders, rename, delete to the Trash with
 * Undo, the details pane, the viewer and the editors, the keys. The crumbs
 * start at the volume and nothing climbs out of it.
 *
 * Where its files are is `volumeFilesRoot`'s: the mountpoint of a plain
 * volume, the folder a bind volume binds, and a share's or another driver's
 * mountpoint only while a container uses it. The side column is the volume
 * and the containers that mount it, each a way to that container's Storage.
 *
 * A workbench: the root runs to the box the page gives it, draws no frame and
 * owns its scrolling. Before the volume is read it holds the same shape with
 * nothing open.
 */
export function VolumeFilesTab({
  volume,
  productOf,
  entry,
  onShown,
}: {
  entry?: string
  onShown?: () => void
  volume: VolumeDetail | undefined
  productOf: Map<string, string>
}) {
  const root = volume ? volumeFilesRoot(volume) : undefined
  const open = root?.path ?? null
  const up = volume?.usedBy.filter((user) => UP.has(user.state)) ?? []
  // Writing into a live database's own files is how a volume stops being
  // restorable; a container that is not running is not running that database.
  const databaseFiles =
    open !== null &&
    volume !== undefined &&
    up.length > 0 &&
    looksLikeDatabase(volume.name, ...up.flatMap((user) => [user.name, user.destination]))
  // Every container reads it and none writes: not the answer one expects of a
  // folder this server writes into as Files does.
  const readOnly =
    open !== null &&
    volume !== undefined &&
    volume.usedBy.length > 0 &&
    volume.usedBy.every((user) => user.readOnly)

  const scope: FileManagerScope = {
    root: volume && open ? { path: open, label: shortName(volume) } : null,
    storageKey: "docker.volume.files",
    label: "Files",
    side: {
      label: "Volume",
      icon: <Database />,
      pending: Boolean(entry),
      content: (shown, at) => (
        <VolumePlaces
          volume={volume}
          root={root}
          productOf={productOf}
          at={at}
          entry={entry}
          onShown={onShown}
          onPick={() => (open && at.path !== open ? at.reveal(open) : shown())}
        />
      ),
    },
    body: volume && !open ? <Closed volume={volume} root={root} /> : undefined,
    bodyLabel: volume && !open ? "Files" : undefined,
    notice:
      databaseFiles || readOnly ? (
        <>
          {databaseFiles && <DatabaseLine />}
          {readOnly && <ReadOnlyLine />}
        </>
      ) : undefined,
    explainError: (error, retry) => (
      <Unreachable retry={retry} error={error} place="this volume's folder" />
    ),
  }

  return (
    <div data-slot="volume-files" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <FileManager scope={scope} />
    </div>
  )
}

/** The volume's files are not on this server now, or never are: one sentence, the reason on hover. */
function Closed({ volume, root }: { volume: VolumeDetail; root: VolumeFilesRoot | undefined }) {
  if (root && root.path === null) {
    return (
      <Quiet>
        <span className="inline-flex items-center gap-1.5">
          {root.sentence}
          <Explain label="Why nothing is listed">{root.why}</Explain>
        </span>
      </Quiet>
    )
  }
  return (
    <Quiet>
      <span className="font-id">{volume.driver}</span> keeps this volume where this server cannot
      list it.
    </Quiet>
  )
}

/**
 * The side column: the volume, the one place this manager holds, and under it
 * the containers that mount it. Each container is a link to its Storage,
 * where the volume is one of its mounts. Every row is one height.
 */
function VolumePlaces({
  volume,
  root,
  productOf,
  onPick,
  at,
  entry,
  onShown,
}: {
  at: ScopeAt
  entry?: string
  onShown?: () => void
  volume: VolumeDetail | undefined
  root: VolumeFilesRoot | undefined
  productOf: Map<string, string>
  onPick: () => void
}) {
  // Select only a listed child of this root. Never navigate to a path from the usage report.
  useEffect(() => {
    if (!entry) return
    if (root?.path && at.path === root.path) at.reveal(root.path, entry)
    onShown?.()
  }, [at, entry, root, onShown])
  const reading = volume ? sizeReading(volume) : undefined
  // Unknown is the expected answer for a volume Docker cannot measure.
  const size =
    reading?.bytes !== undefined
      ? bytes(reading.bytes)
      : reading?.word === "empty"
        ? "empty"
        : undefined
  // Where the files are, said where it is not the mountpoint every volume has.
  const elsewhere = root?.path && volume && root.path !== volume.mountpoint ? root.path : undefined
  // Where nothing else is said, what keeps it: a share's kind, another driver's name.
  const kind = volume?.mountType ? `${volume.mountType} mount` : volume?.driver
  const users = volume?.usedBy ?? []
  return (
    <nav
      aria-label="Volume"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto px-[calc(var(--tool-inset)-0.5rem)] py-2"
    >
      <ul>
        <li>
          <Hover why={root?.why}>
            <button
              type="button"
              aria-current="location"
              disabled={!volume}
              title={volume?.name}
              onClick={onPick}
              className={cn(
                "flex h-11 w-full min-w-0 items-center gap-2.5 px-2 text-left focus-ring-inset",
                rowChosen,
              )}
            >
              <Database aria-hidden className="size-4.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-id text-body font-medium">
                  {volume ? shortName(volume) : " "}
                </span>
                <span className="flex min-w-0 gap-1 text-hint text-faint">
                  {size && <span className="shrink-0">{size}</span>}
                  {size && elsewhere && <span className="shrink-0">·</span>}
                  {elsewhere && (
                    <span className="truncate font-id" title={elsewhere}>
                      {elsewhere}
                    </span>
                  )}
                  {!size && !elsewhere && <span className="truncate">{kind ?? "\u00a0"}</span>}
                </span>
              </span>
            </button>
          </Hover>
        </li>
      </ul>
      {users.length > 0 && (
        <section aria-label="Mounted by" className="mt-3">
          <h3 className="px-2 pb-1 text-hint text-faint">Mounted by</h3>
          <ul className="space-y-px">
            {users.map((user) => (
              <MountedBy
                key={`${user.id}-${user.destination}`}
                user={user}
                product={productOf.get(user.id)}
              />
            ))}
          </ul>
        </section>
      )}
    </nav>
  )
}

/** One container that mounts the volume: its mark and state, its name, the path it sees the volume at. */
function MountedBy({ user, product }: { user: VolumeUser; product?: string }) {
  return (
    <li>
      <Link
        href={`/docker/containers/${user.id}?tab=mounts`}
        className="flex h-11 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 focus-ring-inset hover:bg-row-hover"
      >
        <StateMark
          product={product}
          glyph={Box}
          tone={toneFor(user.state)}
          size="sm"
          label={user.state}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body" title={user.name}>
            {user.name}
          </span>
          <span className="flex min-w-0 gap-1 text-hint text-faint">
            <span className="truncate font-id" title={user.destination}>
              {user.destination}
            </span>
            {user.readOnly && <span className="shrink-0">· read-only</span>}
          </span>
        </span>
      </Link>
    </li>
  )
}

function Hover({ why, children }: { why?: string; children: React.ReactElement }) {
  if (!why) return children
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent className="max-w-80">{why}</TooltipContent>
    </Tooltip>
  )
}
