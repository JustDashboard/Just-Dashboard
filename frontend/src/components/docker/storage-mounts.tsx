"use client"

import { Cpu, Database, File, FolderClosed, Warning, type Icon } from "@/components/icons"
import { ApiError, get } from "@/lib/api"
import { plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { FileEntry } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  knownState,
  mountKey,
  mountWhere,
  NOT_KEPT,
  openable,
  sourceState,
  whyClosed,
  type Mount,
  type MountState,
} from "@/components/docker/storage"

export type MountSource = { state: MountState; entry?: FileEntry }

/**
 * What each mount's source is on this server, read once per container: a
 * folder, a file (a bind of one config file, `/etc/localtime`), or the reason
 * it cannot be opened — gone from the disk, or outside the folders the
 * dashboard may open. Memory and sockets are known without asking.
 */
export function useMountSources(containerId: string, mounts: Mount[]) {
  const key = mounts.map((m) => `${mountKey(m)}=${m.source}`).join("|")
  return usePoll<MountSource[]>(
    (signal) =>
      Promise.all(
        mounts.map(async (mount): Promise<MountSource> => {
          const known = knownState(mount)
          if (known) return { state: known }
          try {
            const entry = await get<FileEntry>("/files/stat", { path: mount.source }, signal)
            // A link to something not a folder: what it ends at decides
            // whether it is a file to open.
            const end =
              entry.isSymlink && !entry.isDir && entry.linkEnd
                ? await get<FileEntry>("/files/stat", { path: entry.linkEnd }, signal).catch(
                    () => undefined,
                  )
                : undefined
            return { state: sourceState(entry, end), entry }
          } catch (err) {
            if (err instanceof ApiError && err.status === 404) return { state: "missing" }
            if (err instanceof ApiError && err.code === "outside_root") return { state: "outside" }
            if (signal.aborted) throw err
            // Anything else is tried as a folder: the listing then says what
            // went wrong in the place it went wrong.
            return { state: "folder" }
          }
        }),
      ),
    0,
    [containerId, key],
  )
}

const GLYPH: Record<string, Icon> = {
  volume: Database,
  folder: FolderClosed,
  file: File,
  memory: Cpu,
  socket: Warning,
}

function glyphOf(mount: Mount, state: MountState | undefined): Icon {
  if (state === "socket") return GLYPH.socket
  if (mount.type === "tmpfs") return GLYPH.memory
  if (mount.type === "volume") return GLYPH.volume
  return state === "file" || state === "device" ? GLYPH.file : GLYPH.folder
}

/**
 * The Storage tab's side column: the container's mounts, where Files has its
 * places. Each is drawn as the kind of storage it is, named by the path the
 * application inside was configured with, with where it really lives as the
 * quiet line under it. One that cannot be opened is listed all the same and
 * says why on hover. Under them, "Not kept" when the container has written
 * somewhere nothing is mounted.
 */
export function MountList({
  mounts,
  sources,
  current,
  notKept,
  onPick,
}: {
  mounts: Mount[]
  sources: MountSource[] | undefined
  /** The open mount's key, or `NOT_KEPT`. */
  current: string | null
  notKept: number | undefined
  onPick: (key: string) => void
}) {
  return (
    <nav
      aria-label="Mounts"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto px-2 py-2"
    >
      <ul className="space-y-px">
        {mounts.map((mount, i) => {
          const state = sources?.[i]?.state
          const key = mountKey(mount)
          return (
            <PlaceRow
              key={key}
              glyph={glyphOf(mount, state)}
              tone={state === "socket" ? "danger" : undefined}
              name={mount.destination}
              where={mountWhere(mount)}
              // The container cannot write there: not the answer one expects.
              readOnly={!mount.rw && mount.type !== "tmpfs"}
              active={current === key}
              // Unread yet is not closed: the row waits in its final shape.
              closed={sources ? whyClosed(state) : undefined}
              onPick={sources && openable(state) ? () => onPick(key) : undefined}
            />
          )
        })}
      </ul>
      {notKept !== 0 && (
        <ul className="mt-2 border-t border-hairline pt-2">
          <PlaceRow
            glyph={Warning}
            tone="warning"
            name="Not kept"
            mono={false}
            where={
              notKept === undefined
                ? "Unknown"
                : `${plural(notKept, "path")} in the container itself`
            }
            active={current === NOT_KEPT}
            onPick={() => onPick(NOT_KEPT)}
          />
        </ul>
      )}
    </nav>
  )
}

/** One row of the side column: one height in every state, two lines, no controls of its own. */
function PlaceRow({
  glyph: Glyph,
  tone,
  name,
  mono = true,
  where,
  readOnly,
  active,
  closed,
  onPick,
}: {
  glyph: Icon
  tone?: "warning" | "danger"
  name: string
  /** A path is set in the code face; a word is not. */
  mono?: boolean
  where: string
  readOnly?: boolean
  active: boolean
  /** Why it cannot be opened, when it cannot. */
  closed?: string
  onPick?: () => void
}) {
  const row = (
    <button
      type="button"
      aria-current={active ? "location" : undefined}
      aria-disabled={onPick ? undefined : true}
      onClick={onPick}
      className={cn(
        "flex h-11 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-left focus-ring-inset transition-colors",
        active
          ? "bg-accent text-accent-foreground"
          : onPick
            ? "hover:bg-row-hover"
            : "cursor-default",
      )}
    >
      <Glyph
        aria-hidden
        className={cn(
          "size-4.5 shrink-0",
          tone === "danger"
            ? "text-destructive"
            : tone === "warning"
              ? "text-warning"
              : onPick
                ? "text-muted-foreground"
                : "text-faint",
        )}
      />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-body",
            mono && "font-mono",
            active && "font-medium",
            !onPick && "text-muted-foreground",
          )}
        >
          {name}
        </span>
        <span className="flex min-w-0 gap-1 text-hint text-faint">
          <span className="truncate">{where}</span>
          {readOnly && <span className="shrink-0">· read-only</span>}
        </span>
      </span>
    </button>
  )
  return (
    <li>
      {closed ? (
        <Tooltip>
          <TooltipTrigger asChild>{row}</TooltipTrigger>
          <TooltipContent>{closed}</TooltipContent>
        </Tooltip>
      ) : (
        row
      )}
    </li>
  )
}
