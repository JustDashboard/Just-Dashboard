"use client"

import { useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react"
import { AnimatePresence, motion } from "motion/react"
import { ArrowMove, ArrowUp, Clipboard, Cross, Question } from "@/components/icons"
import { bytes, plural, truncateMiddle } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { FileEntry, FileListing } from "@/lib/types"
import { PaneFooter } from "@/components/panel"
import { COLUMN, FileRow, type RowCaps } from "@/components/files/file-row"
import { DiskRoom } from "@/components/files/disk-room"
import type { useEntryHandlers } from "@/components/files/entry-handlers"
import { GridView, type TileSize } from "@/components/files/grid-view"
import { folderSentence } from "@/components/files/counts"
import { PlayerLine } from "@/components/files/audio-queue"
import {
  archiveHref,
  ListingContextMenu,
  type FileActions,
  type Verb,
} from "@/components/files/file-actions"
import type { HeldClip } from "@/components/files/os-clipboard"
import { UploadStrip, type useUploads } from "@/components/files/uploads"
import type { useDropTarget } from "@/components/files/dnd"
import type { useMarquee } from "@/components/files/use-marquee"
import type { ActiveEntry } from "@/components/files/use-file-operations"
import { EmptyFolder, SelectionBar, type ViewMode } from "@/components/files/file-manager-parts"
import { useStackOccupant } from "@/components/dock"
import { IconAction } from "@/components/icon-action"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  ROW_NAME,
  SortHead,
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

const EMPTY = new Set<string>()

type SortBy = (key: "name" | "size" | "modified" | "owner" | "mode") => {
  active: boolean
  descending: boolean
  onSort: () => void
}

export type ListingProps = {
  shown: boolean
  reducedMotion: boolean
  path: string | null
  listing: {
    refresh: () => void
    data?: FileListing | null
    loading: boolean
    error?: Error | null
  }
  entries: FileEntry[]
  byPath: Map<string, FileEntry>
  selected: Set<string>
  setSelected: (paths: Set<string>) => void
  clearSelection: () => void
  activeEntry: FileEntry | null
  setActive: Dispatch<SetStateAction<ActiveEntry>>
  view: ViewMode
  tile: TileSize
  sortBy: SortBy
  canWrite: boolean
  canDestruct: boolean
  caps: RowCaps
  clip: HeldClip | null
  setClip: Dispatch<SetStateAction<HeldClip | null>>
  dimmed: Set<string>
  dragging: Set<string>
  setDragging: (paths: Set<string>) => void
  up: string | null
  navigate: (path: string) => void
  actionsFor: (entry: FileEntry) => FileActions
  backgroundVerbs: Verb[][]
  entryHandlers: ReturnType<typeof useEntryHandlers>
  listingElement: RefObject<HTMLDivElement | null>
  marquee: ReturnType<typeof useMarquee>
  dropZone: ReturnType<typeof useDropTarget>
  uploads: ReturnType<typeof useUploads>
  openFileInput: () => void
  showShortcuts: () => void
  cutCopy: (mode: "cut" | "copy", paths: string[]) => void
  paste: () => Promise<void>
  bulkDelete: (permanent?: boolean) => void
  /** The open folder as the drop says it: the place's own name for it, when held inside one. */
  where: string | null
  /** A line above the rows, for what the embedding page knows about this place. */
  notice?: ReactNode
  /** What the embedding page says in place of a listing the server refused. */
  explainError?: (error: Error, retry: () => void) => ReactNode
}

/**
 * The folder: the rows or tiles, the bar that floats over a selection or a
 * held clipboard, the uploads under way, and the line at the foot that says
 * what is here.
 *
 * The body does not scroll; whatever is inside it does. That is what keeps
 * the table's header stuck to the top of the list: a sticky header sticks to
 * its nearest scrolling ancestor. The right-click menu is scoped to the body
 * too, so the path field in the strip above keeps the browser's own.
 */
export function FileManagerListing(props: ListingProps) {
  const { reducedMotion, path, listing, entries, byPath, selected, setSelected } = props
  const { clearSelection, activeEntry, setActive, view, tile, sortBy, canWrite, canDestruct } =
    props
  const { caps, clip, setClip, dimmed, dragging, setDragging, navigate, actionsFor } = props
  const { backgroundVerbs, entryHandlers, listingElement, marquee, dropZone, uploads } = props
  const { openFileInput, cutCopy, paste, bulkDelete } = props
  // A Copy toast must leave both Clear selection and Forget the clipboard reachable.
  const [bar, setBar] = useState<HTMLDivElement | null>(null)
  useStackOccupant(bar, "bar", {
    active: props.shown && (selected.size > 0 || !!clip),
    nested: true,
  })
  const parent = props.up
  const folderCount = entries.filter((e) => e.isDir).length
  const fileCount = entries.length - folderCount
  const selectedBytes = entries.reduce(
    (sum, e) => (selected.has(e.path) && !e.isDir ? sum + e.size : sum),
    0,
  )
  return (
    <div className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col", !props.shown && "hidden")}>
      {props.notice}
      <div
        ref={setBar}
        data-file-actions
        className="pointer-events-none absolute inset-x-2 bottom-12 z-sticky flex justify-center"
      >
        <AnimatePresence initial={false} mode="wait">
          {selected.size > 0 ? (
            <motion.div
              key="selection"
              initial={{ opacity: 0, y: reducedMotion ? 0 : 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: reducedMotion ? 0 : 4 }}
              transition={{ duration: reducedMotion ? 0 : 0.16 }}
              className="pointer-events-auto max-w-full"
            >
              <SelectionBar
                count={selected.size}
                size={selectedBytes}
                canWrite={canWrite}
                canDestruct={canDestruct}
                archiveHref={archiveHref(path ?? "/", [...selected], "zip")}
                onCopy={() => cutCopy("copy", [...selected])}
                onCut={() => cutCopy("cut", [...selected])}
                onDelete={() => bulkDelete()}
                onClear={clearSelection}
              />
            </motion.div>
          ) : (
            clip && (
              <motion.div
                key="clipboard"
                initial={{ opacity: 0, y: reducedMotion ? 0 : 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reducedMotion ? 0 : 4 }}
                transition={{ duration: reducedMotion ? 0 : 0.16 }}
                className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2 rounded-md border border-hairline bg-popover px-3 py-2 text-xs"
              >
                {clip.mode === "cut" ? (
                  <ArrowMove className="size-3.5 text-muted-foreground" />
                ) : (
                  <Clipboard className="size-3.5 text-muted-foreground" />
                )}
                <span className="text-muted-foreground">
                  {plural(clip.paths.length, "item")} ready to{" "}
                  {clip.mode === "cut" ? "move" : "copy"}
                </span>
                <span className="flex-1" />
                {canWrite && (
                  <Button size="xs" onClick={() => void paste()}>
                    <Clipboard className="size-3.5" />
                    Paste here
                  </Button>
                )}
                <IconAction
                  label="Forget the clipboard"
                  className="size-6"
                  onClick={() => setClip(null)}
                >
                  <Cross />
                </IconAction>
              </motion.div>
            )
          )}
        </AnimatePresence>
      </div>

      {/* The body does not scroll; whatever is inside it does. That is
                  what keeps the table's header stuck to the top of the list: a
                  sticky header sticks to its nearest scrolling ancestor. The
                  right-click menu is scoped to the body too, so the path field
                  in the strip above keeps the browser's own. */}
      <ListingContextMenu
        caps={caps}
        resolve={(p) => byPath.get(p)}
        actionsFor={actionsFor}
        background={backgroundVerbs}
        onTarget={(entry) => entry && setActive({ dir: path ?? "/", entry })}
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div
          ref={listingElement}
          data-file-listing
          data-folder-path={path ?? undefined}
          tabIndex={0}
          role="region"
          aria-label="Folder contents"
          className="@container relative flex min-h-0 flex-1 flex-col overflow-hidden focus-ring-inset"
          {...marquee.handlers}
          onDragEnd={() => setDragging(EMPTY)}
          onDropCapture={() => setDragging(EMPTY)}
          {...dropZone.handlers}
        >
          {dropZone.over && (
            <div className="pointer-events-none absolute inset-0 z-raised flex items-center justify-center bg-wash-brand">
              <span className="rounded-lg border border-dashed border-rule-brand bg-card px-4 py-2 text-body font-medium">
                Drop to upload to {truncateMiddle(props.where ?? "/", 40)}
              </span>
            </div>
          )}
          {(listing.loading || path === null) && <LoadingRows className="p-4" />}
          {listing.error &&
            (props.explainError?.(listing.error, listing.refresh) ?? (
              <ErrorState error={listing.error} onRetry={listing.refresh} className="m-4" />
            ))}

          {listing.data && view === "grid" && (
            <div data-file-scroll key={path} className="min-h-0 flex-1 animate-rise overflow-auto">
              {entries.length === 0 ? (
                <EmptyFolder canWrite={canWrite} onUpload={openFileInput} />
              ) : (
                <GridView
                  entries={entries}
                  selected={selected}
                  activePath={activeEntry?.path ?? null}
                  dimmed={dimmed}
                  dragging={dragging}
                  caps={caps}
                  size={tile}
                  handlers={entryHandlers}
                />
              )}
            </div>
          )}

          {listing.data && view === "list" && (
            <div key={path} className="relative min-h-0 flex-1 animate-rise overflow-hidden">
              <Table className="mb-24 @max-xl:table-fixed" containerClassName="h-full">
                <TableHeader className={stickyTableHeader}>
                  <TableRow>
                    <TableHead className="w-8">
                      <Checkbox
                        aria-label="Select all"
                        checked={
                          entries.length > 0 && selected.size === entries.length
                            ? true
                            : selected.size > 0
                              ? "indeterminate"
                              : false
                        }
                        onCheckedChange={(v) =>
                          setSelected(v === true ? new Set(entries.map((e) => e.path)) : new Set())
                        }
                      />
                    </TableHead>
                    <SortHead
                      label="Name"
                      {...sortBy("name")}
                      className="@max-xl:px-2 @xl:w-full"
                    />
                    <SortHead
                      label="Size"
                      {...sortBy("size")}
                      align="right"
                      className="@max-xl:w-18 @max-xl:px-1"
                    />
                    <SortHead
                      label="Modified"
                      {...sortBy("modified")}
                      className={COLUMN.modified}
                    />
                    <SortHead label="Owner" {...sortBy("owner")} className={COLUMN.owner} />
                    <SortHead
                      label="Mode"
                      {...sortBy("mode")}
                      className={cn("w-20", COLUMN.mode)}
                    />
                    <TableHead label="Actions" className="w-px @max-xl:w-24 @max-xl:px-1" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {parent && (
                    <TableRow className="select-none" onActivate={() => navigate(parent)}>
                      <TableCell />
                      <TableCell colSpan={6}>
                        {/* The row's one control, so the keyboard reaches it by
                                    name, and the row is no second stop beside it. */}
                        <button
                          type="button"
                          {...ROW_NAME}
                          onClick={() => navigate(parent)}
                          className="flex items-center gap-2 rounded-sm text-body text-muted-foreground focus-ring hover:text-foreground"
                        >
                          <ArrowUp aria-hidden className="size-3.5" />
                          Parent folder
                        </button>
                      </TableCell>
                    </TableRow>
                  )}
                  {entries.map((entry) => (
                    <FileRow
                      key={entry.path}
                      entry={entry}
                      selected={selected.has(entry.path)}
                      active={activeEntry?.path === entry.path}
                      dimmed={dimmed.has(entry.path)}
                      dragging={dragging.has(entry.path)}
                      caps={caps}
                      handlers={entryHandlers}
                    />
                  ))}
                  {entries.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={7} className="p-0">
                        <EmptyFolder canWrite={canWrite} onUpload={openFileInput} />
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
          {marquee.box && (
            <div
              data-file-marquee
              aria-hidden
              className="pointer-events-none absolute z-raised rounded-sm border border-rule-brand bg-wash-brand"
              style={{
                left: marquee.box.left,
                top: marquee.box.top,
                width: Math.max(0, marquee.box.right - marquee.box.left),
                height: Math.max(0, marquee.box.bottom - marquee.box.top),
              }}
            />
          )}
        </div>
      </ListingContextMenu>

      <UploadStrip
        items={uploads.items}
        currentDir={path ?? "/"}
        onCancel={uploads.cancel}
        onDismiss={uploads.dismiss}
        onClear={uploads.clear}
        onPause={uploads.pause}
        onResume={uploads.resume}
      />

      <PaneFooter className="relative justify-between gap-3 px-3 text-hint text-muted-foreground">
        <span aria-live="polite" aria-atomic="true" className="numeric min-w-0 truncate">
          {listing.data
            ? selected.size > 0
              ? `${plural(selected.size, "item")} selected${
                  selectedBytes > 0 ? ` · ${bytes(selectedBytes)}` : ""
                }`
              : (folderSentence(folderCount, fileCount) ?? "Empty folder")
            : ""}
        </span>
        <PlayerLine />
        <IconAction
          label="Files shortcuts"
          className="size-6 shrink-0"
          onClick={props.showShortcuts}
        >
          <Question />
        </IconAction>
        <DiskRoom path={path} />
      </PaneFooter>
    </div>
  )
}
