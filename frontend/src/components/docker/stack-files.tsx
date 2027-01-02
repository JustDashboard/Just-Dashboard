"use client"

import { useEffect, useMemo, useState } from "react"
import { Layers } from "@/components/icons"
import { ApiError, get } from "@/lib/api"
import { cn } from "@/lib/utils"
import { rowChosen } from "@/components/row-list"
import type { FileEntry, GitStatus, StackDetail } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useSettled } from "@/hooks/use-settled"
import { Explain } from "@/components/explain"
import { Spinner } from "@/components/loading"
import { ErrorState } from "@/components/state"
import { FileIcon } from "@/components/file-icon"
import { rowReveal } from "@/components/icon-action"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { FileManager, type FileManagerScope, type ScopeAt } from "@/components/files/file-manager"
import { MountFile } from "@/components/docker/container-storage-tab"
import { serviceLane } from "@/components/docker/stack-service-readings"
import { fileRoles, walkPath } from "@/components/docker/stack-file-roles"
import {
  closedRead,
  gitMarks,
  listedWhenThere,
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
 * Missing where it is not there (with the consequence) and git's mark.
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
  // A press inside the directory while a place out of it was open: wait
  // for the manager's navigation to belong to the stack again.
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
    [stack.name, composePath],
    { enabled: Boolean(stack.configPath), remember: false },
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
  // Ask once for the complete set of paths, unless the file itself stalls.
  const checkPaths = useSettled(!config.loading, READS_WAIT_MS)
  const { found, ready } = useFound(rows, checkPaths)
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

  const open = (row: ReadRow, at: ScopeAt, showFolder: () => void) => {
    if (row.place === "compose") return onOpenCompose()
    const there = found[row.key]
    if (!row.path || there?.state !== "there") return
    // A mounted file opens over Reads. Switching panes here would
    // unmount its opener before the editor could remember it.
    if (row.place === "outside" && !there.folder) return setFile(there.entry)
    showFolder()
    if (row.place === "outside") return setPlace(row.path)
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
      pending: queued !== null,
      content: (opened, at) => (
        <ReadsList
          rows={shown}
          loading={config.loading || !ready}
          error={config.error}
          retry={config.refresh}
          found={found}
          marks={marks}
          place={place}
          at={at}
          queued={queued}
          onQueuedShown={() => setQueued(null)}
          onPick={(row) => open(row, at, opened)}
        />
      ),
    },
    explainError: (error, retry) => <Refused error={error} retry={retry} />,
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
function useFound(rows: ReadRow[], enabled: boolean) {
  const paths = rows.flatMap((row) => (row.path ? [row.path] : []))
  const key = paths.join("\n")
  const poll = usePoll<Record<string, Found>>(
    async (signal) => {
      const out: Record<string, Found> = {}
      // The column appears after five seconds even if a mount is stuck.
      // Keep the other answers usable and let the next poll try again.
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(READS_WAIT_MS)])
      await Promise.all(
        paths.map(async (path) => {
          out[path] = await foundAt(path, bounded)
        }),
      )
      return out
    },
    15_000,
    [key],
    { enabled },
  )
  return { found: poll.data ?? {}, ready: enabled && !poll.loading }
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
    return { state: "unknown" }
  }
}

/**
 * The side column: what compose reads, where Files has its places. One
 * height per row in every state, two lines, with explanations beside the paths.
 */
function ReadsList({
  rows,
  loading,
  error,
  retry,
  found,
  marks,
  place,
  at,
  queued,
  onQueuedShown,
  onPick,
}: {
  rows: ReadRow[]
  loading: boolean
  error?: Error
  retry: () => void
  found: Record<string, Found>
  marks: Map<string, string>
  place: string | null
  at: ScopeAt
  queued: { dir: string; entry?: string } | null
  onQueuedShown: () => void
  onPick: (row: ReadRow) => void
}) {
  // The folder can still be a subdirectory if the mount never finished
  // listing. Once we're back in the stack, the new choice always wins.
  useEffect(() => {
    if (!queued || place !== null) return
    onQueuedShown()
    at.reveal(queued.dir, queued.entry)
  }, [queued, place, at, onQueuedShown])

  const inside = rows.filter((row) => row.place !== "outside" && row.place !== "unresolved")
  const outside = rows.filter((row) => row.place === "outside")
  const unresolved = rows.filter((row) => row.place === "unresolved")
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
      className="min-h-0 min-w-0 flex-1 overflow-auto px-[calc(var(--tool-inset)-0.5rem)] pb-2"
    >
      <div className="flex h-10 items-center justify-between gap-2 px-2">
        <h3 className="eyebrow">Compose reads</h3>
        {loading && <Spinner label="Checking paths" className="size-3.5 text-muted-foreground" />}
      </div>
      <ul className="space-y-px">{inside.map(item)}</ul>
      {error && (
        <ErrorState what="the Compose file" error={error} onRetry={retry} className="mt-2" />
      )}
      {outside.length > 0 && (
        <section className="mt-3">
          <h3 className="eyebrow px-2 pb-1">Outside the directory</h3>
          <ul className="space-y-px">{outside.map(item)}</ul>
        </section>
      )}
      {unresolved.length > 0 && (
        <section className="mt-3">
          <h3 className="eyebrow px-2 pb-1">Set at runtime</h3>
          <ul className="space-y-px">{unresolved.map(item)}</ul>
        </section>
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
  const closed = closedRead(row, found?.state)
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
        "flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-left focus-ring-inset",
        !pressable && "cursor-default",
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
              "min-w-0 flex-1 truncate font-id text-body",
              active && "font-medium",
              !pressable && "text-muted-foreground",
            )}
          >
            {name}
          </span>
          {closed?.label ? (
            <span
              className={cn(
                "shrink-0 text-hint text-muted-foreground",
                closed.tone === "danger" && "font-medium text-destructive",
                closed.tone === "warning" && "font-medium text-warning",
              )}
            >
              {closed.label}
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
            <span className="truncate font-id">{row.path}</span>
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
    <li
      className={cn(
        "group/row flex items-center rounded-lg transition-colors",
        active ? rowChosen : pressable && "hover:bg-row-hover",
      )}
    >
      {closed ? (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent>{closed.words}</TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
      <span className="flex w-7 shrink-0 justify-center pointer-coarse:w-11">
        <Explain
          label={`Details for ${row.name}`}
          className={closed ? undefined : rowReveal("row")}
          entry={{
            title: <span className="font-id">{row.path ?? row.name}</span>,
            body: (
              <div className="space-y-1">
                {closed && <p>{closed.words}</p>}
                {line.verb && <p>{[line.verb, line.services.join(", ")].join(" ")}</p>}
                {targets.length > 0 && (
                  <p className="font-mono whitespace-pre-wrap">{targets.join("\n")}</p>
                )}
              </div>
            ),
          }}
        />
      </span>
    </li>
  )
}

/** The directory refused, said as what it means rather than as a 403. */
function Refused({ error, retry }: { error: Error; retry: () => void }) {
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
  return <ErrorState error={error} what="this folder" onRetry={retry} className="m-4" />
}

function Quiet({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center px-6 py-12 text-center text-body text-muted-foreground">
      <p>{children}</p>
    </div>
  )
}
