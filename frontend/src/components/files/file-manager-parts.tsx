"use client"

import { useState } from "react"
import {
  ArrowMove,
  ChevronDown,
  Clipboard,
  CloudUpload,
  Cross,
  FileZip,
  FolderOpen,
  Plus,
  SettingsSliders,
  Trash,
} from "@/components/icons"
import { notify } from "@/lib/toast"
import { post } from "@/lib/api"
import type { TileSize } from "@/components/files/grid-view"
import { joinPath } from "@/components/files/media"
import { Modal } from "@/components/modal"
import { IconAction } from "@/components/icon-action"
import { EmptyState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Input } from "@/components/ui/input"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

// The file manager's smaller pieces: the menus in its strip, the bar that
// floats over a selection, the empty folder and the symlink dialog.

export type SortKey = "name" | "size" | "modified" | "owner" | "mode"
export type Sort = { key: SortKey; dir: "asc" | "desc" }
export type ViewMode = "list" | "grid"

export const SORT_KEYS: { id: SortKey; label: string }[] = [
  { id: "name", label: "Name" },
  { id: "size", label: "Size" },
  { id: "modified", label: "Modified" },
  { id: "owner", label: "Owner" },
  { id: "mode", label: "Mode" },
]
export const TILE_NAMES: Record<TileSize, string> = { sm: "Small", md: "Medium", lg: "Large" }

export function EmptyFolder({ canWrite, onUpload }: { canWrite: boolean; onUpload: () => void }) {
  return (
    <EmptyState
      className="m-4"
      icon={FolderOpen}
      title="This folder is empty"
      action={
        canWrite && (
          <Button size="sm" variant="outline" onClick={onUpload}>
            <CloudUpload className="size-4" />
            Upload files
          </Button>
        )
      }
    />
  )
}

/**
 * Sorting, hidden files and tile size in one menu.
 *
 * The table can sort by clicking a column header; the grid has no headers to
 * click, and a view that silently loses the ability to sort is a view people
 * conclude is broken.
 */
export function ArrangeMenu({
  sort,
  setSort,
  showHidden,
  setShowHidden,
  tile,
  setTile,
  grid,
}: {
  sort: Sort
  setSort: (s: Sort) => void
  showHidden: boolean
  setShowHidden: (v: boolean) => void
  tile: TileSize
  setTile: (v: TileSize) => void
  grid: boolean
}) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon-sm" aria-label="Arrange">
              <SettingsSliders className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Sort, hidden files, tile size</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        {SORT_KEYS.map((key) => (
          <DropdownMenuCheckboxItem
            key={key.id}
            checked={sort.key === key.id}
            onSelect={(e) => {
              e.preventDefault()
              setSort({
                key: key.id,
                dir: sort.key === key.id && sort.dir === "asc" ? "desc" : "asc",
              })
            }}
          >
            {key.label}
            {sort.key === key.id && (sort.dir === "asc" ? " ↑" : " ↓")}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={showHidden}
          onSelect={(e) => {
            e.preventDefault()
            setShowHidden(!showHidden)
          }}
        >
          Show hidden files
        </DropdownMenuCheckboxItem>
        {grid && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Tile size</DropdownMenuLabel>
            {(["sm", "md", "lg"] as const).map((size) => (
              <DropdownMenuCheckboxItem
                key={size}
                checked={tile === size}
                onSelect={(e) => {
                  e.preventDefault()
                  setTile(size)
                }}
              >
                {TILE_NAMES[size]}
              </DropdownMenuCheckboxItem>
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Selection commands float within the workbench, so the entries keep their positions. */
export function SelectionBar({
  summary,
  canWrite,
  canDestruct,
  archiveHref,
  onCopy,
  onCut,
  onDelete,
  onClear,
}: {
  summary: string
  canWrite: boolean
  canDestruct: boolean
  archiveHref: string
  onCopy: () => void
  onCut: () => void
  onDelete: () => void
  onClear: () => void
}) {
  return (
    <div
      role="toolbar"
      aria-label="Selection actions"
      className="flex flex-wrap items-center gap-1.5 rounded-md border border-hairline bg-popover px-2.5 py-2 @max-2xs/actions:gap-1! @max-2xs/actions:p-1! pointer-coarse:gap-x-2 pointer-coarse:gap-y-3 pointer-coarse:py-1.5 @max-xl/actions:pointer-coarse:px-2"
    >
      {/* On touch the footer carries the count, leaving a single row for the commands. */}
      <span className="numeric mr-1 text-body font-medium pointer-coarse:hidden" aria-live="polite">
        {summary}
      </span>
      {canWrite && (
        <>
          <Button variant="outline" size="xs" className="pointer-coarse:min-w-11" onClick={onCopy}>
            <Clipboard className="size-3.5 @2xs/actions:@max-xl/actions:pointer-coarse:hidden" />
            <span className="@max-2xs/actions:sr-only">Copy</span>
          </Button>
          <Button variant="outline" size="xs" className="pointer-coarse:min-w-11" onClick={onCut}>
            <ArrowMove className="size-3.5 @2xs/actions:@max-xl/actions:pointer-coarse:hidden" />
            <span className="@max-2xs/actions:sr-only">Cut</span>
          </Button>
        </>
      )}
      <Button variant="outline" size="xs" asChild>
        <a href={archiveHref} download>
          <FileZip className="size-3.5 @2xs/actions:@max-xl/actions:pointer-coarse:hidden" />
          <span className="@max-2xs/actions:sr-only">Download .zip</span>
        </a>
      </Button>
      {canDestruct && (
        <Button variant="outline" size="xs" className="text-destructive" onClick={onDelete}>
          <Trash className="size-3.5 @2xs/actions:@max-xl/actions:pointer-coarse:hidden" />
          <span className="@max-2xs/actions:sr-only">Delete</span>
        </Button>
      )}
      <span className="flex-1" />
      <IconAction label="Clear the selection" size="icon-xs" onClick={onClear}>
        <Cross />
      </IconAction>
    </div>
  )
}

export function NewMenu({
  onFolder,
  onFile,
  onSymlink,
  onLink,
}: {
  onFolder: () => void
  onFile: () => void
  onSymlink: () => void
  onLink: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" aria-label="New">
          <Plus className="size-4" />
          <span className="hidden sm:inline">New</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onSelect={onFolder}>Folder</DropdownMenuItem>
        <DropdownMenuItem onSelect={onFile}>File</DropdownMenuItem>
        <DropdownMenuItem onSelect={onSymlink}>Symlink</DropdownMenuItem>
        <DropdownMenuItem onSelect={onLink}>From a link…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The page's one command. Files, or a whole folder with its tree intact —
 * the folder picker is what makes "put this site here" a single gesture
 * rather than a directory made by hand and forty files dragged into it.
 */
export function UploadMenu({
  onFiles,
  onFolder,
  className,
}: {
  onFiles: () => void
  onFolder: () => void
  className?: string
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" aria-label="Upload" className={className}>
          <CloudUpload className="size-4" />
          <span className="hidden sm:inline">Upload</span>
          <ChevronDown className="size-3 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onSelect={onFiles}>Files…</DropdownMenuItem>
        <DropdownMenuItem onSelect={onFolder}>Folder…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function SymlinkDialog({
  open,
  dir,
  onOpenChange,
  onDone,
}: {
  open: boolean
  dir: string
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  // The body is only mounted while open (Radix unmounts closed content), so its
  // fields start empty every time without a reset effect.
  return open ? (
    <SymlinkBody
      open={open}
      onOpenChange={onOpenChange}
      dir={dir}
      onClose={() => onOpenChange(false)}
      onDone={onDone}
    />
  ) : null
}

function SymlinkBody({
  open,
  onOpenChange,
  dir,
  onClose,
  onDone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  dir: string
  onClose: () => void
  onDone: () => void
}) {
  const [target, setTarget] = useState("")
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)

  const create = async () => {
    if (!target.trim() || !name.trim()) return
    setBusy(true)
    try {
      await post("/files/symlink", { target: target.trim(), link: joinPath(dir, name.trim()) })
      notify.success(`Created link ${name.trim()}`)
      onDone()
      onClose()
    } catch (err) {
      notify.error("Could not create symlink", err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title="New symlink"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={create} disabled={busy || !target.trim() || !name.trim()}>
            Create link
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="space-y-1.5">
          <label htmlFor="symlink-target" className="text-xs text-muted-foreground">
            Points at
          </label>
          <Input
            id="symlink-target"
            autoFocus
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder="/path/it/points/to"
            className="font-mono text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="symlink-name" className="text-xs text-muted-foreground">
            Link name
          </label>
          <Input
            id="symlink-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && create()}
            placeholder="link-name"
            className="font-mono text-xs"
          />
          <p className="font-mono text-hint break-all text-muted-foreground">
            {joinPath(dir, name || "…")} → {target || "…"}
          </p>
        </div>
      </div>
    </Modal>
  )
}
