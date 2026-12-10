"use client"

import { useEffect, useMemo, useState } from "react"
import { Layers } from "@/components/icons"
import { ApiError, get } from "@/lib/api"
import { cn } from "@/lib/utils"
import type { FileEntry, GitStatus, StackDetail } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useSettled } from "@/hooks/use-settled"
import { Explain } from "@/components/explain"
import { ErrorState } from "@/components/state"
import { FileIcon } from "@/components/file-icon"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { FileManager, type FileManagerScope, type ScopeAt } from "@/components/files/file-manager"
import { MountFile } from "@/components/docker/container-storage-tab"
import { serviceLane } from "@/components/docker/stack-service-readings"
import { fileRoles, walkPath } from "@/components/docker/stack-file-roles"
import {
  gitMarks,
  listedWhenThere,
  missingWords,
  readRows,
  readsLine,
  targetsOf,
  type ReadRow,
} from "@/components/docker/stack-file-reads"

/** What the disk says of a row's path: there (and what it is), gone, or closed to the dashboard. */
type Found =
  | { state: "there"; entry: FileEntry; folder: boolean }
  | { state: "missing" }
  | { state: "outside" }
  | { state: "unknown" }

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/"

/**
 * How long the side column waits for the compose file and the disk before it
 * lists what it has: a path on a mount that no longer answers holds its stat
 * open for as long as the kernel does.
 */
const READS_WAIT_MS = 5_000

/**
 * The stack's Files view: the file manager itself, held inside the stack's
 * directory — drag and drop, upload, rename, the Trash with Undo, the editor
 * and the viewer, quick-open, the keys — with what compose reads from it
 * where Files has its places.
 *
 * It replaces a "what compose reads" table stacked over a small browser.
 * The table's rows that earned their place are the side column: the
 * directory, the compose file, its `.env`, then each path the file names —
 * build contexts and Dockerfiles, env files, bind mounts, configs and
 * secrets, included and extended files — with the services that read it,
 * Missing where it is not there (what that costs on hover) and git's mark.
 * A press opens it here: a folder as the listing, a file chosen in its
 * folder. A bind mount outside the directory is a place of its own, as a
 * container's mounts are on its Storage tab. The compose file goes to the
 * Compose view, whose checks and draft the plain editor would skip.
 *
 * A workbench: the root runs to the box the page gives it, draws no frame and
 * owns its scrolling.
 */
export function StackFilesTab({
  stack,
  onOpenCompose,
}: {
  stack: StackDetail
  onOpenCompose: () => void
}) {
  const root = walkPath(stack.workingDir)
  const composePath = stack.configPath ? walkPath(stack.configPath) : undefined
  // The place open when it is not the directory: a bind mount out of it.
  const [place, setPlace] = useState<string | null>(null)
  // A press inside the directory while a place out of it was open: shown
  // once the manager is back at the directory's top.
  const [queued, setQueued] = useState<{ dir: string; entry?: string } | null>(null)
  // A file mounted from out of the directory opens over the view.
  const [file, setFile] = useState<FileEntry | null>(null)

  const config = usePoll<{ content: string }>(
    (signal) =>
      get<{ content: string }>(
        `/docker/stacks/${encodeURIComponent(stack.name)}/config`,
        undefined,
        signal,
      ),
    0,
    [stack.name],
    { enabled: Boolean(stack.configPath) },
  )
  const rows = useMemo(
    () =>
      readRows(
        fileRoles(config.data?.content ?? "", root, composePath ? parentOf(composePath) : root),
        root,
        composePath,
      ),
    [config.data?.content, root, composePath],
  )
  const { found, ready } = useFound(rows)
  const git = usePoll<GitStatus>(
    (signal) => get<GitStatus>("/git/status", { path: stack.git?.path }, signal),
    30_000,
    [stack.git?.path],
    { enabled: Boolean(stack.git) },
  )
  const marks = useMemo(() => gitMarks(git.data, root), [git.data, root])

  // The root `.env` and the override are compose's own when nothing names them: absent, not missing.
  // Until the file is read and the disk has answered for every row, only the
  // directory and the compose file are listed: the rest land together under
  // them, rather than the `.env` landing between rows already drawn, and going
  // and coming back as the file's own rows change what is asked of the disk.
  // A read that never answers is waited for only so long, and once listed the
  // rows stay listed.
  const settled = useSettled(!config.loading && ready, READS_WAIT_MS)
  const shown = settled
    ? rows.filter((row) => !listedWhenThere(row) || found[row.key]?.state === "there")
    : rows.filter((row) => row.place === "directory" || row.place === "compose")

  const open = (row: ReadRow, at: ScopeAt) => {
    if (row.place === "compose") return onOpenCompose()
    const there = found[row.key]
    if (!row.path || there?.state !== "there") return
    if (row.place === "outside") {
      if (there.folder) setPlace(row.path)
      else setFile(there.entry)
      return
    }
    const target = there.folder ? { dir: row.path } : { dir: parentOf(row.path), entry: row.path }
    if (place !== null) {
      setPlace(null)
      setQueued(target)
    } else at.reveal(target.dir, target.entry)
  }

  const scope: FileManagerScope = {
    root: place
      ? { path: place, label: place }
      : { path: root, label: root.split("/").pop() || "/" },
    storageKey: "docker.stack-files",
    label: "Files",
    side: {
      label: "Reads",
      icon: <Layers />,
      content: (opened, at) => (
        <ReadsList
          rows={shown}
          found={found}
          marks={marks}
          root={root}
          place={place}
          at={at}
          queued={queued}
          onQueuedShown={() => setQueued(null)}
          onPick={(row) => {
            open(row, at)
            opened()
          }}
        />
      ),
    },
    explainError: (error) => <Refused error={error} />,
    onOpenFile: (path) => {
      if (path !== composePath) return false
      onOpenCompose()
      return true
    },
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <FileManager scope={scope} />
      <MountFile entry={file} onClose={() => setFile(null)} />
    </div>
  )
}

/**
 * Each row's path asked of the disk, again every little while: a file dropped
 * here shows up. `ready` once the disk has answered for these rows, not for
 * the rows before the compose file was read.
 */
function useFound(rows: ReadRow[]) {
  const paths = rows.flatMap((row) => (row.path ? [row.path] : []))
  const key = paths.join("\n")
  const poll = usePoll<Record<string, Found>>(
    async (signal) => {
      const out: Record<string, Found> = {}
      await Promise.all(
        paths.map(async (path) => {
          out[path] = await foundAt(path, signal)
        }),
      )
      return out
    },
    15_000,
    [key],
  )
  return { found: poll.data ?? {}, ready: !poll.loading }
}

async function foundAt(path: string, signal: AbortSignal): Promise<Found> {
  try {
    const entry = await get<FileEntry>("/files/stat", { path }, signal)
    // A link: what it ends at decides whether it is a folder to open.
    const end =
      entry.isSymlink && !entry.isDir && entry.linkEnd
        ? await get<FileEntry>("/files/stat", { path: entry.linkEnd }, signal).catch(
            () => undefined,
          )
        : undefined
    if (entry.linkBroken) return { state: "missing" }
    return { state: "there", entry, folder: entry.isDir || Boolean(end?.isDir) }
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return { state: "missing" }
    if (err instanceof ApiError && err.code === "outside_root") return { state: "outside" }
    if (signal.aborted) throw err
    return { state: "unknown" }
  }
}

/** Why a row cannot be opened, in words, or nothing when it can. */
function whyClosed(row: ReadRow, found: Found | undefined) {
  if (row.place === "compose") return undefined
  if (row.place === "unresolved") {
    return row.uses[0]?.unresolved === "home"
      ? "Compose reads ~ as the home folder of whoever runs it"
      : "Compose fills this in from a variable as it runs"
  }
  if (found?.state === "outside") return "Outside the folders this dashboard may open"
  if (found?.state === "missing") return missingWords(row)?.words ?? "Not on this server's disk"
  return undefined
}

/**
 * The side column: what compose reads, where Files has its places. One
 * height per row in every state, two lines, no controls of its own.
 */
function ReadsList({
  rows,
  found,
  marks,
  root,
  place,
  at,
  queued,
  onQueuedShown,
  onPick,
}: {
  rows: ReadRow[]
  found: Record<string, Found>
  marks: Map<string, string>
  root: string
  place: string | null
  at: ScopeAt
  queued: { dir: string; entry?: string } | null
  onQueuedShown: () => void
  onPick: (row: ReadRow) => void
}) {
  // Back at the directory's top after a place out of it: now the press can land.
  useEffect(() => {
    if (!queued || place !== null || at.path !== root) return
    onQueuedShown()
    if (queued.dir !== root || queued.entry) at.reveal(queued.dir, queued.entry)
  }, [queued, place, at, root, onQueuedShown])

  const inside = rows.filter((row) => row.place !== "outside" && row.place !== "unresolved")
  const elsewhere = rows.filter((row) => row.place === "outside" || row.place === "unresolved")
  const current = (row: ReadRow) =>
    row.place === "outside"
      ? place === row.path
      : place === null && row.path !== undefined && at.path === row.path

  const item = (row: ReadRow) => (
    <ReadItem
      key={row.key}
      row={row}
      found={found[row.key]}
      mark={row.path ? marks.get(row.path) : undefined}
      active={current(row)}
      onPick={() => onPick(row)}
    />
  )
  return (
    <nav
      aria-label="What compose reads"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto px-2 py-2"
    >
      <ul className="space-y-px">{inside.map(item)}</ul>
      {elsewhere.length > 0 && (
        <ul
          aria-label="Outside the directory"
          className="mt-2 space-y-px border-t border-hairline pt-2"
        >
          {elsewhere.map(item)}
        </ul>
      )}
    </nav>
  )
}

function ReadItem({
  row,
  found,
  mark,
  active,
  onPick,
}: {
  row: ReadRow
  found: Found | undefined
  mark?: string
  active: boolean
  onPick: () => void
}) {
  const closed = whyClosed(row, found)
  const missing = found?.state === "missing" ? missingWords(row) : null
  const folder = found?.state === "there" ? found.folder : row.folder
  // Unread yet is not closed: the row waits in its final shape.
  const pressable = row.place === "compose" || found?.state === "there"
  const line = readsLine(row)
  const targets = targetsOf(row)
  const name = row.place === "directory" || !folder ? row.name : `${row.name}/`

  const button = (
    <button
      type="button"
      data-stack-read={row.place === "directory" ? "." : row.name}
      aria-current={active ? "location" : undefined}
      aria-disabled={pressable ? undefined : true}
      onClick={pressable ? onPick : undefined}
      title={closed ? undefined : [row.path, ...targets].filter(Boolean).join("\n") || undefined}
      className={cn(
        "flex h-11 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-left focus-ring-inset transition-colors",
        active
          ? "bg-accent text-accent-foreground"
          : pressable
            ? "hover:bg-row-hover"
            : "cursor-default",
      )}
    >
      <FileIcon
        entry={{ name: row.name.split("/").pop() || row.name, isDir: folder, isSymlink: false }}
        className={cn("size-4.5 shrink-0", !pressable && row.place !== "unresolved" && "grayscale")}
      />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate font-mono text-body",
              active && "font-medium",
              !pressable && "text-muted-foreground",
            )}
          >
            {name}
          </span>
          {missing ? (
            <span
              className={cn(
                "shrink-0 text-hint font-medium",
                missing.tone === "danger" ? "text-destructive" : "text-warning",
              )}
            >
              Missing
            </span>
          ) : mark ? (
            <span
              className={cn(
                "shrink-0 text-hint",
                mark === "changes inside" ? "text-faint" : "text-warning",
              )}
            >
              {mark === "changes inside" ? "changed" : mark}
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 gap-1 truncate text-hint text-faint">
          {row.place === "directory" ? (
            <span className="truncate font-mono">{row.path}</span>
          ) : (
            <span className="truncate">
              {line.verb}
              {line.services.map((service, i) => (
                <span key={service}>
                  {i > 0 ? ", " : " "}
                  <span className="font-medium" style={{ color: serviceLane(service) }}>
                    {service}
                  </span>
                </span>
              ))}
            </span>
          )}
        </span>
      </span>
    </button>
  )
  return (
    <li>
      {closed ? (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent>{closed}</TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
    </li>
  )
}

/** The directory refused, said as what it means rather than as a 403. */
function Refused({ error }: { error: Error }) {
  if (error instanceof ApiError && error.code === "outside_root") {
    return (
      <Quiet>
        <span className="inline-flex items-center gap-1.5">
          Outside the folders this dashboard may open
          <Explain label="Why it cannot be opened">
            JD_FILE_ROOTS limits the folders the dashboard may open, and this folder is not under
            any of them. Add it there to work with these files.
          </Explain>
        </span>
      </Quiet>
    )
  }
  if (error instanceof ApiError && error.status === 404) {
    return <Quiet>This folder is no longer on this server&apos;s disk.</Quiet>
  }
  return <ErrorState error={error} className="m-4" />
}

function Quiet({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center px-6 py-12 text-center text-body text-muted-foreground">
      <p>{children}</p>
    </div>
  )
}
