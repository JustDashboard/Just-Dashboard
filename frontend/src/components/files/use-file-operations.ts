"use client"

import { createElement, type Dispatch, type SetStateAction } from "react"
import { notify } from "@/lib/toast"
import { ApiError, get, post } from "@/lib/api"
import { plural, truncateMiddle } from "@/lib/format"
import type { FileEntry, FileListing } from "@/lib/types"
import type { useConfirm } from "@/components/confirm-dialog"
import type { usePrompt } from "@/components/prompt-dialog"
import type { HeldClip } from "@/components/files/os-clipboard"
import { inspectUpload } from "@/components/files/upload-plan"
import type { ConflictPolicy, useConflicts } from "@/components/files/conflict-dialog"
import { useDeleteFlow } from "@/components/files/delete-flow"
import type { useFileUndo } from "@/components/files/use-file-undo"
import { copyOperation, moveOperation, type Copied, type Moved } from "@/components/files/undo"
import type { ReplaceResult } from "@/components/files/trash"
import { collectTransfer, type Incoming, type useUploads } from "@/components/files/uploads"
import {
  baseOf,
  cleanPath,
  isWithin,
  joinPath,
  numberedName,
  parentOf,
  uniqueName,
} from "@/components/files/media"
import type { DropMode } from "@/components/files/dnd"

export type ActiveEntry = { dir: string; entry: FileEntry | null } | undefined

export type OperationsContext = {
  path: string | null
  entries: FileEntry[]
  names: Set<string>
  selected: Set<string>
  clip: HeldClip | null
  setClip: Dispatch<SetStateAction<HeldClip | null>>
  canDestruct: boolean
  reload: () => void
  clearSelection: () => void
  setActive: Dispatch<SetStateAction<ActiveEntry>>
  setEditing: (path: string | null) => void
  /** The server carries a folder's label along with a move and drops it with a delete. */
  afterLabelledChange: (paths: string[]) => void
  undo: ReturnType<typeof useFileUndo>
  uploads: ReturnType<typeof useUploads>
  prompt: ReturnType<typeof usePrompt>["prompt"]
  confirm: ReturnType<typeof useConfirm>["confirm"]
  conflicts: ReturnType<typeof useConflicts>
}

/** Every name in a folder, dotfiles included: what a new name must not be. */
const namesIn = async (dir: string): Promise<Set<string>> => {
  const full = await get<FileListing>("/files/list", { path: dir, hidden: true })
  return new Set(full.entries.map((e) => e.name))
}

/**
 * What the file manager does to files: uploads, moves and copies, the
 * clipboard's paste, rename, duplicate, extract, delete, and the New verbs.
 *
 * Every delete, move, rename and copy is recorded with how to undo it, for
 * the notice's Undo and for Ctrl+Z (use-file-undo.ts).
 */
export function useFileOperations(ctx: OperationsContext) {
  const { path, names, selected, clip, setClip, canDestruct, reload, clearSelection } = ctx
  const { setActive, undo, uploads, prompt, conflicts, afterLabelledChange } = ctx

  /**
   * Files from the desktop, into a folder. Folders inside the drop are made
   * first; names that are already taken are asked about once, for the lot.
   */
  const handleIncoming = async (incoming: Incoming[], dir: string) => {
    if (incoming.length === 0) return
    try {
      const plan = await inspectUpload(incoming, dir, async (path) => {
        const listing = await get<FileListing>("/files/list", { path, hidden: true })
        return listing.entries
      })
      let policy: ConflictPolicy = "keep"
      if (plan.clashes.length > 0 || plan.merge.length > 0) {
        const answer = await conflicts.ask(plan.clashes, dir, "uploaded", plan.merge)
        if (!answer) return
        policy = answer
      }
      const jobs = plan.jobs(policy)
      for (const relative of plan.create) {
        const target = joinPath(dir, relative)
        try {
          await post("/files/mkdir", { path: target })
        } catch (err) {
          // Another upload may create the folder during review. A file that
          // claimed this name must still refuse the operation.
          if (!(err instanceof ApiError && err.status === 409)) throw err
          const entry = await get<FileEntry>("/files/stat", { path: target })
          if (!entry.isDir || entry.isSymlink) throw err
        }
      }
      uploads.enqueue(jobs)
      if (plan.create.length > 0) reload()
    } catch (err) {
      notify.error("Upload failed", err)
    }
  }

  const dropFiles = async (transfer: DataTransfer, dir: string) => {
    await handleIncoming(await collectTransfer(transfer), dir)
  }

  /**
   * Paths from the listing into a folder — the drop, the paste, the drag
   * onto a crumb. The server refuses to clobber, so a taken name is asked
   * about before anything moves rather than found out about per file.
   */
  const movePaths = async (paths: string[], dir: string, mode: DropMode): Promise<string[]> => {
    const moved = new Set<string>()
    const dest = cleanPath(dir)
    const targets = paths.filter((p) => !(mode === "move" && parentOf(p) === dest))
    if (targets.some((p) => isWithin(dest, p))) {
      notify.error("A folder cannot be moved into itself")
      return []
    }
    if (targets.length === 0) return []
    try {
      const taken = await namesIn(dest)
      const clashes = targets.map(baseOf).filter((name) => taken.has(name))
      let policy: ConflictPolicy = "keep"
      if (clashes.length > 0) {
        const answer = await conflicts.ask(clashes, dest, mode === "move" ? "moved" : "copied")
        if (!answer) return []
        policy = answer
      }
      let ok = 0
      const done: (Moved & Copied)[] = []
      for (const src of targets) {
        const base = baseOf(src)
        let name = base
        let overwrite = false
        if (taken.has(base)) {
          if (policy === "skip") continue
          if (policy === "replace") overwrite = true
          else if (mode === "copy" && parentOf(src) === dest) name = uniqueName(base, taken)
          else name = numberedName(base, taken)
        }
        try {
          const answer = await post<ReplaceResult>(`/files/${mode}`, {
            from: src,
            to: joinPath(dest, name),
            overwrite,
          })
          done.push({
            from: src,
            to: joinPath(dest, name),
            identity: answer?.identity,
            replaced: answer?.replaced?.item,
          })
          taken.add(name)
          if (mode === "move") moved.add(src)
          ok++
        } catch (err) {
          notify.error(`Could not ${mode} ${base}`, err)
        }
      }
      if (ok > 0) {
        const where = dest === path ? "" : ` to ${truncateMiddle(dest, 40)}`
        const what = ok === 1 ? baseOf(done[0].from) : plural(ok, "item")
        undo.record(
          mode === "move"
            ? moveOperation(`moving ${what}`, done)
            : copyOperation(`copying ${what}`, done, canDestruct),
          `${mode === "move" ? "Moved" : "Copied"} ${plural(ok, "item")}${where}`,
        )
        if (mode === "move") {
          afterLabelledChange([...moved])
          setActive((previous) => {
            const entry = previous?.entry
            return entry &&
              previous.dir === path &&
              [...moved].some((src) => isWithin(entry.path, src))
              ? { dir: previous.dir, entry: null }
              : previous
          })
        }
      }
      clearSelection()
      reload()
    } catch (err) {
      notify.error(`Could not ${mode}`, err)
    }
    return [...moved]
  }

  const paste = async (held: HeldClip | null = clip) => {
    if (!held || !path) return
    const moved = await movePaths(held.paths, path, held.mode === "cut" ? "move" : "copy")
    if (held.mode === "cut") {
      const remaining = held.paths.filter((path) => !moved.includes(path))
      setClip((current) =>
        current === held ? (remaining.length > 0 ? { ...held, paths: remaining } : null) : current,
      )
    }
  }

  const pathHint = (value: string) =>
    createElement("span", { className: "font-mono break-all" }, joinPath(path ?? "/", value || "…"))

  const rename = (entry: FileEntry) =>
    prompt({
      title: `Rename ${entry.name}`,
      label: "New name",
      initial: entry.name,
      verb: "Rename",
      selectBasename: true,
      validate: (v) =>
        v.includes("/")
          ? "A name cannot contain a slash."
          : v !== entry.name && names.has(v)
            ? "Something here already has that name."
            : undefined,
      hint: pathHint,
      onSubmit: async (name) => {
        if (name === entry.name) return
        const to = joinPath(path ?? "/", name)
        const answer = await post<ReplaceResult>("/files/move", { from: entry.path, to })
        undo.record(
          moveOperation(`renaming ${entry.name}`, [
            { from: entry.path, to, identity: answer?.identity },
          ]),
          `Renamed to ${name}`,
        )
        setActive({ dir: path ?? "/", entry: null })
        reload()
        afterLabelledChange([entry.path])
      },
    })

  const duplicate = async (entry: FileEntry) => {
    const name = uniqueName(entry.name, names)
    try {
      const to = joinPath(path ?? "/", name)
      const answer = await post<ReplaceResult>("/files/copy", { from: entry.path, to })
      undo.record(
        copyOperation(
          `duplicating ${entry.name}`,
          [{ to, identity: answer?.identity }],
          canDestruct,
        ),
        `Duplicated as ${name}`,
      )
      reload()
    } catch (err) {
      notify.error("Could not duplicate", err)
    }
  }

  const extract = async (entry: FileEntry) => {
    try {
      const res = await post<{ extracted: number }>("/files/extract", {
        archive: entry.path,
        destination: path,
      })
      notify.success(`Extracted ${plural(res.extracted, "item")}`)
      reload()
    } catch (err) {
      notify.error("Could not extract", err)
    }
  }

  // To the Trash, or for good with Shift+Delete or "Delete permanently"
  // (delete-flow.tsx says which, and why, before anything happens).
  const deleteEntries = useDeleteFlow({
    confirm: ctx.confirm,
    record: undo.record,
    onDeleted: (gone) => {
      clearSelection()
      setActive({ dir: path ?? "/", entry: null })
      reload()
      afterLabelledChange(gone)
    },
  })
  const deleteEntry = (entry: FileEntry, permanent?: boolean) =>
    void deleteEntries([entry], permanent === true)

  const bulkDelete = (permanent?: boolean) =>
    void deleteEntries(
      ctx.entries.filter((e) => selected.has(e.path)),
      permanent === true,
    )

  const newFolder = () =>
    prompt({
      title: "New folder",
      label: "Name",
      placeholder: "Folder name",
      verb: "Create",
      validate: (v) =>
        v.includes("/")
          ? "A name cannot contain a slash."
          : names.has(v)
            ? "Something here already has that name."
            : undefined,
      hint: pathHint,
      onSubmit: async (name) => {
        await post("/files/mkdir", { path: joinPath(path ?? "/", name) })
        notify.success(`Created ${name}`)
        reload()
      },
    })

  const newFile = () =>
    prompt({
      title: "New file",
      label: "Name",
      placeholder: "File name",
      verb: "Create",
      validate: (v) =>
        v.includes("/")
          ? "A name cannot contain a slash."
          : names.has(v)
            ? "Something here already has that name."
            : undefined,
      hint: pathHint,
      onSubmit: async (name) => {
        await post("/files/touch", { path: joinPath(path ?? "/", name) })
        notify.success(`Created ${name}`)
        reload()
        ctx.setEditing(joinPath(path ?? "/", name))
      },
    })

  // New → From a link: the server downloads it into this folder; its
  // progress is in the uploads panel (`uploads.tsx`).
  const fetchLink = () =>
    prompt({
      title: "Fetch a link",
      label: "Link",
      placeholder: "https://example.com/release.tar.gz",
      verb: "Fetch",
      validate: (v) =>
        /^https?:\/\/\S+$/i.test(v.trim()) ? undefined : "A link starts with http:// or https://.",
      hint: createElement(
        "span",
        { className: "font-mono break-all" },
        `The server downloads it into ${path ?? "/"}`,
      ),
      onSubmit: async (url) => {
        await uploads.fetchLink(path ?? "/", url.trim())
      },
    })

  const cutCopy = (mode: "cut" | "copy", paths: string[]) => {
    if (paths.length === 0) return
    setClip({ mode, paths })
    notify.success(
      `${mode === "cut" ? "Cut" : "Copied"} ${plural(paths.length, "item")} — paste in any folder`,
    )
  }

  return {
    handleIncoming,
    dropFiles,
    movePaths,
    paste,
    rename,
    duplicate,
    extract,
    deleteEntry,
    bulkDelete,
    newFolder,
    newFile,
    fetchLink,
    cutCopy,
  }
}
