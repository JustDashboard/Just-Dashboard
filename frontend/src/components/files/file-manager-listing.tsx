"use client"

import {
  useCallback,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react"
import { AnimatePresence, motion } from "@/lib/motion-library"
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
import { archiveHref, ListingContextMenu, type FileActions } from "@/components/files/file-actions"
import type { MenuVerb } from "@/components/verbs"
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
  landscape: boolean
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
  backgroundVerbs: MenuVerb[][]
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
    order: 1,
  })
  // A transfer can arrive, pause or disappear while the selection stays put.
  // The bottom stack observes this offset too, so a toast clears the new position.
  const [footHeight, setFootHeight] = useState(0)
  const watchFoot = useCallback((foot: HTMLDivElement | null) => {
    if (!foot) return
    const observer = new ResizeObserver(() => setFootHeight(foot.offsetHeight))
    observer.observe(foot)
    return () => observer.disconnect()
  }, [])
  // The bars slide in from the foot at full opacity: an element that is fading
  // is one its own blur has stopped looking through.
  const away = { y: reducedMotion ? 0 : "calc(100% + 0.5rem)" }
  const rise = {
    initial: away,
    animate: { y: 0 },
    exit: away,
    transition: { duration: reducedMotion ? 0 : 0.16 },
  }
  // On a short phone, put transfers beside the rows so the folder still scrolls.
  const beside = props.landscape && uploads.items.length > 0
  const parent = props.up
  const folderCount = entries.filter((e) => e.isDir).length
  const fileCount = entries.length - folderCount
  const selectedBytes = entries.reduce(
    (sum, e) => (selected.has(e.path) && !e.isDir ? sum + e.size : sum),
    0,
  )
  const selection = selected.size
    ? `${plural(selected.size, "item")} selected${selectedBytes ? ` · ${bytes(selectedBytes)}` : ""}`
    : ""
  return (
    <div
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col",
        beside && "mr-72",
        !props.shown && "hidden",
      )}
    >
      {props.notice}
      <div
        ref={setBar}
        data-file-actions
        style={{ bottom: footHeight }}
        className="@container/actions pointer-events-none absolute inset-x-2 z-sticky mb-1 flex justify-center"
      >
        <AnimatePresence initial={false} mode="wait">
          {selected.size > 0 ? (
            <motion.div
              key="selection"
              {...rise}
              className="pointer-events-auto max-w-full @max-2xs/actions:compact-toolbar"
            >
              <SelectionBar
                summary={selection}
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
                {...rise}
                className="glass-bar pointer-events-auto flex max-w-full items-center gap-2 py-2 pr-2.5 pl-4 text-xs @max-2xs/actions:compact-toolbar pointer-coarse:py-1.5"
              >
                {clip.mode === "cut" ? (
                  <ArrowMove className="size-3.5 text-muted-foreground" />
                ) : (
                  <Clipboard className="size-3.5 text-muted-foreground" />
                )}
                <span className="min-w-0 truncate text-muted-foreground">
                  {plural(clip.paths.length, "item")} ready to{" "}
                  {clip.mode === "cut" ? "move" : "copy"}
                </span>
                <span className="flex-1" />
                {canWrite && (
                  <Button size="xs" variant="outline" onClick={() => void paste()}>
                    <Clipboard className="size-3.5" />
                    Paste here
                  </Button>
                )}
                <IconAction
                  label="Forget the clipboard"
                  size="icon-xs"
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
              <span className="rounded-lg bg-popover px-4 py-2 text-body font-medium shadow-md">
                Drop to upload to {truncateMiddle(props.where ?? "/", 40)}
              </span>
            </div>
          )}
          {(listing.loading || path === null) && !listing.data && <LoadingRows className="p-4" />}
          {listing.error &&
            (props.explainError?.(listing.error, listing.refresh) ?? (
              <ErrorState error={listing.error} onRetry={listing.refresh} className="m-4" />
            ))}

          {/* Leave room after the last entry for the actions, one line on a rotated phone.
              Keep it even when clear so selecting never moves the listing. */}
          {listing.data && view === "grid" && (
            <div
              data-file-scroll
              key={path}
              className="min-h-0 flex-1 animate-rise overflow-auto pointer-coarse:pb-4"
            >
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
              {/* When type grows, keep Name and its actions in view. Size moves under
                  the file name and remains a sort option in More. */}
              <Table
                className={cn(
                  "@max-xl:table-fixed @max-xs:compact-toolbar",
                  props.landscape ? "mb-14" : "mb-24",
                )}
                containerClassName={cn("h-full", !props.landscape && "pointer-coarse:pb-4")}
              >
                <TableHeader className={stickyTableHeader}>
                  <TableRow>
                    <TableHead className="w-8 pl-[var(--tool-inset,1rem)] pointer-coarse:h-11 pointer-coarse:w-12">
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
                    <SortHead label="Name" {...sortBy("name")} className="w-full @max-xl:px-2" />
                    <SortHead
                      label="Size"
                      {...sortBy("size")}
                      align="right"
                      className={cn("@max-xl:w-18 @max-xl:px-1", COLUMN.size)}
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
                    <TableHead
                      label="Actions"
                      className="w-px @max-xl:w-24 @max-xl:px-1 @max-xs:w-28"
                    />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {parent && (
                    <TableRow className="select-none" onActivate={() => navigate(parent)}>
                      <TableCell className="py-0" />
                      {/* As tall as a file's row: 28px of mark, or a finger's 44. */}
                      <TableCell
                        colSpan={6}
                        className="py-2.5 pointer-coarse:h-11 pointer-coarse:py-0"
                      >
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

      {/* Whatever stands at the foot of the screen already has its own space.
          Reserve just the docks above it, so a held session cannot take the
          Files shortcuts tap. */}
      <div
        ref={watchFoot}
        className="shrink-0 max-xl:pb-[calc(var(--bottom-stack,0px)-var(--bottom-occupied,0px))]"
      >
        <UploadStrip
          className={
            beside
              ? "absolute inset-y-0 left-full flex w-72 flex-col overflow-hidden border-t-0 border-l"
              : undefined
          }
          items={uploads.items}
          currentDir={path ?? "/"}
          onCancel={uploads.cancel}
          onDismiss={uploads.dismiss}
          onClear={uploads.clear}
          onPause={uploads.pause}
          onResume={uploads.resume}
        />

        <PaneFooter className="relative justify-between gap-3 px-[var(--tool-inset,0.75rem)] text-hint text-muted-foreground pointer-coarse:flex-nowrap">
          {/* Takes the free room, so what follows it stays put while the count is
              read, empty, or gives way to a selection. */}
          <span aria-live="polite" aria-atomic="true" className="numeric mr-auto min-w-0 truncate">
            {selection && <span className="hidden pointer-coarse:inline">{selection}</span>}
            {listing.data && (
              <span className={selection ? "pointer-coarse:hidden" : undefined}>
                {folderSentence(folderCount, fileCount)}
              </span>
            )}
          </span>
          <PlayerLine landscape={props.landscape} />
          <IconAction label="Files shortcuts" size="icon-xs" onClick={props.showShortcuts}>
            <Question />
          </IconAction>
          <DiskRoom path={path} />
        </PaneFooter>
      </div>
    </div>
  )
}
