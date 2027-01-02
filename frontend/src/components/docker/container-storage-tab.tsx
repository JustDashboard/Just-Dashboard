"use client"

import { useMemo, useState } from "react"
import { Database, LockClosed, Warning } from "@/components/icons"
import { ApiError, get } from "@/lib/api"
import { cn } from "@/lib/utils"
import type { ContainerDetail, FileChange, FileEntry } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { Explain } from "@/components/explain"
import { ErrorState } from "@/components/state"
import { FileManager, type FileManagerScope } from "@/components/files/file-manager"
import { FileEditorSheet } from "@/components/files/file-editor"
import { MediaViewer } from "@/components/files/media-viewer"
import { mediaKind } from "@/components/files/media"
import { looksLikeDatabase } from "@/components/docker/shared"
import { MountList, useMountSources } from "@/components/docker/storage-mounts"
import { NotKeptView } from "@/components/docker/storage-not-kept"
import {
  containerMounts,
  mountKey,
  NOT_KEPT,
  notKeptPaths,
  shownPlace,
  type Mount,
} from "@/components/docker/storage"

/**
 * The container's storage, as the file manager: its mounts where Files has
 * its places, and each one opened in the very same manager — drag in from the
 * desktop, drag rows into folders, cut and paste, rename, delete to the Trash
 * with Undo, the details pane, the viewer and the editors, the keys.
 *
 * It replaces a framed read-only browser beside a rail, with the writable
 * layer's warning in a box under both. The question somebody opens this tab
 * with — did the backup land, what is in this volume, can I drop a file in —
 * is answered by doing it here. What the container wrote where nothing keeps
 * it is a place of its own under the mounts, hidden only when the check finds none.
 *
 * A workbench: the root runs to the box the page gives it, draws no frame and
 * owns its scrolling.
 */
export function ContainerStorageTab({ detail }: { detail: ContainerDetail }) {
  const mounts = containerMounts(detail)
  const sources = useMountSources(detail.id, mounts)
  const changes = usePoll<FileChange[]>(
    (signal) => get<FileChange[]>(`/docker/containers/${detail.id}/changes`, undefined, signal),
    0,
    [detail.id],
  )
  // A mount point is listed by `docker diff` as written; its mount keeps it.
  const notKept = useMemo(
    () =>
      notKeptPaths(
        changes.data ?? [],
        mounts.map((mount) => mount.destination),
      ),
    [changes.data, mounts],
  )
  // Only a successful, empty diff can rule out files lost on replacement.
  const unknown = changes.error !== undefined
  const layer = changes.error ? (
    <ErrorState
      what="files not kept on replacement"
      error={changes.error}
      onRetry={changes.refresh}
      className="m-4"
    />
  ) : notKept.length > 0 ? (
    <NotKeptView containerId={detail.id} paths={notKept} />
  ) : null
  const [chosen, setChosen] = useState<string | null>(null)
  // A mount that is one file opens in the viewer or the editor, over the tab.
  const [file, setFile] = useState<FileEntry | null>(null)

  const states = sources.data?.map((s) => s.state) ?? []
  // It holds still while loading (D11): no Not kept for a moment, then a mount.
  const { current, settled } = shownPlace({
    chosen,
    mounts,
    states: sources.data ? states : undefined,
    notKept: unknown ? undefined : notKept.length,
    changesRead: changes.data !== undefined || changes.error !== undefined,
  })
  const index = mounts.findIndex((m) => mountKey(m) === current)
  const mount: Mount | undefined = mounts[index]
  const open = mount && sources.data?.[index]?.state === "folder" ? mount : undefined

  if (mounts.length === 0) {
    return <NoMounts layer={layer} />
  }

  const pick = (key: string, showFolder: () => void) => {
    const at = mounts.findIndex((m) => mountKey(m) === key)
    const source = sources.data?.[at]
    // A single file opens over Mounts. Keep its row mounted for focus
    // return even when the file manager can show only one pane.
    if (source?.state === "file" && source.entry) return setFile(source.entry)
    setChosen(key)
    showFolder()
  }

  // Writing into a live database's own files is how a volume stops being
  // restorable. A stopped container is not running that database.
  const databaseFiles =
    open &&
    detail.state === "running" &&
    looksLikeDatabase(open.name, open.destination, open.source, detail.image)
  // Read-only is the container's: this server writes there as Files does, and
  // says so over the rows rather than letting a delete surprise anyone.
  const readOnly = open && !open.rw

  const scope: FileManagerScope = {
    root: open ? { path: open.source, label: open.destination } : null,
    storageKey: "docker.storage",
    label: "Storage",
    side: {
      label: "Mounts",
      icon: <Database />,
      content: (shown) => (
        <MountList
          mounts={mounts}
          sources={sources.data}
          current={current}
          notKept={unknown ? undefined : notKept.length}
          onPick={(key) => pick(key, shown)}
        />
      ),
    },
    body:
      current === NOT_KEPT ? (
        layer
      ) : settled && !open ? (
        <Quiet>
          {states.includes("file")
            ? "Pick a mount to open it."
            : "Nothing here can be opened on this server."}
        </Quiet>
      ) : undefined,
    bodyLabel: current === NOT_KEPT ? "Not kept" : undefined,
    notice:
      databaseFiles || readOnly ? (
        <>
          {databaseFiles && <DatabaseLine />}
          {readOnly && <ReadOnlyLine />}
        </>
      ) : undefined,
    explainError: (error, retry) => <Unreachable error={error} retry={retry} />,
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <FileManager scope={scope} />
      <MountFile entry={file} onClose={() => setFile(null)} />
    </div>
  )
}

/**
 * One file mounted on its own (`/etc/localtime`, a config file): the viewer
 * for media, the editor for the rest, as a double-click in Files would.
 */
export function MountFile({ entry, onClose }: { entry: FileEntry | null; onClose: () => void }) {
  // The viewer's "Open in the editor" hands the same file over.
  const [edit, setEdit] = useState<string | null>(null)
  const media = entry && !edit && mediaKind(entry.name)
  return (
    <>
      <MediaViewer
        items={entry && media ? [entry] : []}
        index={entry && media ? 0 : null}
        canWrite={false}
        onClose={onClose}
        onIndexChange={() => undefined}
        onEditImage={setEdit}
        onOpenEditor={setEdit}
      />
      <FileEditorSheet
        grouped
        path={entry && !media ? (edit ?? entry.path) : null}
        onOpenChange={(open) => {
          if (open) return
          setEdit(null)
          onClose()
        }}
      />
    </>
  )
}

/** Nothing mounted: the one sentence that matters, and what it has written anyway. */
function NoMounts({ layer }: { layer: React.ReactNode }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
      <Quiet className={layer ? "flex-none border-b border-hairline py-8" : undefined}>
        Nothing is mounted: everything it writes is lost when it is replaced.
      </Quiet>
      {layer}
    </div>
  )
}

export function Quiet({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 items-center justify-center px-6 py-12 text-center text-body text-muted-foreground",
        className,
      )}
    >
      <p>{children}</p>
    </div>
  )
}

/** A running database's own files are open: one line, the reason behind it on hover. */
export function DatabaseLine() {
  return (
    <p className="flex items-center gap-2 border-b border-hairline px-3 py-1.5 text-hint text-warning">
      <Warning aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">A running database&apos;s files</span>
      <Explain label="Why this matters">
        Reading is safe. Changing or deleting one underneath a running database corrupts it in ways
        that only show up later: stop the container first to write here.
      </Explain>
    </p>
  )
}

/** A mount the container cannot write to, open here where it can be written. */
export function ReadOnlyLine() {
  return (
    <p className="flex items-center gap-2 border-b border-hairline px-3 py-1.5 text-hint text-muted-foreground">
      <LockClosed aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">Read-only inside the container</span>
      <Explain label="What read-only means here">
        The container cannot change these files. This server can, as Files can: what is changed
        here, the container sees at once.
      </Explain>
    </p>
  )
}

/** A mount the server would not list, said as what it means rather than as a 403. */
export function Unreachable({
  error,
  retry,
  place = "this mount's source",
}: {
  error: Error
  retry?: () => void
  /** What could not be opened, in the hover's sentence. */
  place?: string
}) {
  if (error instanceof ApiError && error.code === "outside_root") {
    return (
      <Quiet>
        <span className="inline-flex items-center gap-1.5">
          Outside the folders this dashboard may open
          <Explain label="Why it cannot be opened">
            JD_FILE_ROOTS limits the folders the dashboard may open, and {place} is not under any of
            them. Add it there to work with these files.
          </Explain>
        </span>
      </Quiet>
    )
  }
  if (error instanceof ApiError && error.status === 404) {
    return <Quiet>This folder is no longer on this server&apos;s disk.</Quiet>
  }
  return <ErrorState retryable error={error} onRetry={retry} className="m-4" />
}
