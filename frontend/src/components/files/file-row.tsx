"use client"

import { memo, useState } from "react"
import { Download, Eye, Pencil } from "@/components/icons"
import { downloadUrl } from "@/lib/api"
import { bytes, relativeTime, timestamp } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { FileEntry } from "@/lib/types"
import { FileSelection } from "@/components/files/file-selection"
import { Button } from "@/components/ui/button"
import { useNearViewport } from "@/hooks/use-near-viewport"
import { IconAction, RowActions } from "@/components/icon-action"
import { TableCell, TableRow } from "@/components/ui/table"
import { Thumbnail } from "@/components/files/thumbnail"
import type { RowCaps } from "@/components/files/file-actions"
import type { EntryHandlers } from "@/components/files/entry-handlers"
import { mediaKind } from "@/components/files/media"
import { useDropTarget } from "@/components/files/dnd"
import { EntryContextPhrase } from "@/components/files/server-context"
import { useLeavesPlace } from "@/components/files/scope-guard"

export { isArchive, type RowCaps } from "@/components/files/file-actions"

/**
 * The columns a narrow listing gives up, in the order it gives them up.
 * Shared with the header row so the two never disagree about which cell is
 * drawn. They answer to the listing's own width (`@container` on its body)
 * rather than the window's: with the sidebar and the inspector open, a
 * 1280px window leaves the listing under 400px, and a viewport breakpoint
 * would still be drawing six columns into it.
 */
export const COLUMN = {
  size: "@max-xs:hidden",
  modified: "hidden @xl:table-cell",
  owner: "hidden @3xl:table-cell",
  mode: "hidden @4xl:table-cell",
} as const

/**
 * One row of the file listing.
 *
 * The click model is the one every desktop file manager uses: **one click
 * looks, two clicks open.** A click makes the row the active one — the
 * inspector beside the list shows what it is — and Ctrl and Shift extend a
 * selection from it, the way they do everywhere. A double click, or Enter,
 * opens it: a folder is entered, text goes to the editor, a picture to the
 * viewer. On a phone a folder opens on one tap outside selection mode.
 *
 * A folder row is also a drop target, for paths dragged from other rows and
 * for files dragged in from the desktop.
 *
 * `memo`, over props that change only when the row does: the entry, four
 * booleans, and the page's `handlers`, which are one object for its life. A
 * click moves `active` on two rows and those two are drawn; the other five
 * hundred of a large folder are not.
 */
/**
 * The row the details are showing wears the fill of a ticked one (`TableRow`),
 * and not its state: what is ticked is what the commands act on.
 */
const OPEN_ROW =
  // eslint-disable-next-line design-system/tokens -- under the cell's own words, inside its `isolate`: not a layer of the page
  "*:relative *:isolate *:before:pointer-events-none *:before:absolute *:before:inset-0 *:before:-z-10 *:before:border-y *:before:border-transparent *:before:bg-accent *:first:before:left-2 *:first:before:rounded-l-lg *:first:before:border-l *:last:before:right-2 *:last:before:rounded-r-lg *:last:before:border-r"

export const FileRow = memo(function FileRow({
  entry,
  selected,
  active,
  cut,
  dragging,
  caps,
  handlers,
}: {
  entry: FileEntry
  selected: boolean
  /** The row the inspector is currently showing. */
  active?: boolean
  /** Faded because it is on the clipboard waiting to be moved. */
  /** On the clipboard to be moved: its words step back in ink and its mark fades. */
  cut?: boolean
  dragging?: boolean
  caps: RowCaps
  handlers: EntryHandlers
}) {
  const [viewportRef, near] = useNearViewport<HTMLTableRowElement>()
  const [focusedControls, setFocusedControls] = useState<boolean | null>(null)
  // A viewport update must not replace the button the keyboard is on.
  const fullControls = focusedControls ?? (near || active)
  // No download reads through a link out of the place the manager is held
  // in (`scope-guard.ts`). It stays a drop target, so a drop on it is refused
  // in words rather than landing in the folder around it.
  const away = useLeavesPlace()(entry)
  const drop = useDropTarget({
    dir: entry.isDir ? entry.path : null,
    onDropPaths: caps.write ? handlers.onDropPaths : undefined,
    onDropFiles: caps.write ? handlers.onDropFiles : undefined,
  })
  const media = !entry.isDir && mediaKind(entry.name)
  const onOpen = () => handlers.onOpen(entry)
  const onSelect = (event: React.MouseEvent) => handlers.onSelect(entry, event)
  // The row's verbs are made when one is pressed: a set per row per render was
  // five hundred objects of fifteen closures that nobody had asked for yet.
  const onView = () => handlers.actionsFor(entry).onView()
  const onEdit = () => handlers.actionsFor(entry).onEdit()

  const onKeyDown = (e: React.KeyboardEvent<HTMLTableRowElement>) => {
    if (e.target !== e.currentTarget) return
    if (e.key === "Enter") {
      e.preventDefault()
      onOpen()
    }
  }

  return (
    <TableRow
      ref={viewportRef}
      onFocusCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) {
          handlers.onFocusEntry(entry)
          setFocusedControls(!!(near || active))
        }
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setFocusedControls(null)
      }}
      data-entry-path={entry.path}
      data-state={selected ? "selected" : undefined}
      data-dragging={dragging || undefined}
      draggable={caps.write}
      onDragStart={caps.write ? (event) => handlers.onDragStart(entry, event) : undefined}
      {...drop.handlers}
      className={cn(
        "group cursor-pointer focus-ring-inset transition-opacity duration-150 select-none pointer-coarse:h-11",
        cut && "[&>td]:text-faint!",
        dragging && "opacity-40",
        active && OPEN_ROW,
        drop.over && "bg-wash-brand",
      )}
      // A roving tab stop: the active row is the one the keyboard lands on,
      // rather than every row being a stop on the way to the footer.
      tabIndex={active ? 0 : -1}
      onClick={onSelect}
      onKeyDown={onKeyDown}
    >
      <TableCell
        className="w-8 pl-[var(--tool-inset,1rem)] pointer-coarse:w-12 [&>[role=checkbox]]:translate-y-0"
        onClick={(e) => e.stopPropagation()}
      >
        <FileSelection
          checked={selected}
          onCheckedChange={(v) => handlers.onToggle(entry, v === true)}
          aria-label={`Select ${entry.name}`}
        />
      </TableCell>
      <TableCell className="py-1.5 @max-xl:px-2 @max-xs:px-1">
        <div className="flex max-w-[30rem] min-w-0 items-center gap-2.5 @max-xs:gap-1.5">
          {near || active ? (
            <Thumbnail entry={entry} size="row" className={cn(cut && "opacity-50")} />
          ) : (
            <span aria-hidden className="size-7 shrink-0" />
          )}
          <div className="min-w-0">
            <button
              data-file-name
              className={cn(
                "flex max-w-full items-center text-left text-body hover:underline",
                cut && "text-muted-foreground",
              )}
              onClick={(e) => {
                e.stopPropagation()
                onSelect(e)
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  onOpen()
                }
              }}
              title={entry.name}
            >
              <span className="truncate @max-xs:line-clamp-2 @max-xs:wrap-anywhere @max-xs:whitespace-normal">
                {entry.name}
              </span>
            </button>
            {!entry.isDir && !away && (
              <span className="numeric hidden truncate font-id text-micro text-muted-foreground @max-xs:block">
                {bytes(entry.size)}
              </span>
            )}
          </div>
          {entry.isSymlink && <LinkTarget entry={entry} />}
          <EntryContextPhrase path={entry.path} />
        </div>
      </TableCell>
      <TableCell
        className={cn(
          "numeric text-right font-id whitespace-nowrap text-muted-foreground @max-xl:px-1",
          COLUMN.size,
        )}
      >
        {entry.isDir || away ? "—" : bytes(entry.size)}
      </TableCell>
      <TableCell
        className={cn("whitespace-nowrap text-muted-foreground", COLUMN.modified)}
        title={timestamp(entry.modified)}
      >
        {relativeTime(entry.modified)}
      </TableCell>
      <TableCell className={cn("whitespace-nowrap text-muted-foreground", COLUMN.owner)}>
        {entry.owner}:{entry.group}
      </TableCell>
      <TableCell className={cn("font-id text-muted-foreground", COLUMN.mode)}>
        {entry.modeOctal}
      </TableCell>
      {/* No padding of its own: a file's 32px buttons in the cell's 12px
          above and below made it 16px taller than a folder's row, which has
          none. The name cell's mark is what sets every row's height. */}
      <TableCell
        className="py-0 @max-xl:px-1"
        onClick={entry.isDir ? undefined : (e) => e.stopPropagation()}
      >
        <RowActions className="justify-end pointer-coarse:gap-1 pointer-coarse:pr-0.75">
          {!entry.isDir && (
            <>
              {fullControls ? (
                media ? (
                  <IconAction label="View" onClick={onView}>
                    <Eye />
                  </IconAction>
                ) : (
                  <IconAction label={caps.write ? "Edit" : "Open"} onClick={onEdit}>
                    <Pencil />
                  </IconAction>
                )
              ) : (
                <IconAction
                  size="icon-sm"
                  variant="ghost"
                  label={media ? "View" : caps.write ? "Edit" : "Open"}
                  onClick={media ? onView : onEdit}
                >
                  {media ? <Eye className="size-3.5" /> : <Pencil className="size-3.5" />}
                </IconAction>
              )}
              {away ? null : fullControls ? (
                <IconAction label="Download" asChild>
                  <a href={downloadUrl("/files/download", { path: entry.path })} download>
                    <Download />
                  </a>
                </IconAction>
              ) : (
                <Button size="icon-sm" variant="ghost" aria-label="Download" asChild>
                  <a href={downloadUrl("/files/download", { path: entry.path })} download>
                    <Download className="size-3.5" />
                  </a>
                </Button>
              )}
            </>
          )}
        </RowActions>
      </TableCell>
    </TableRow>
  )
})

/**
 * Where a link leads, after its name and in the same line, as the context
 * phrase is (`EntryContextPhrase`): no width of its own, cut before the name
 * is, so a link's row is every other row's height rather than a line taller.
 * A broken link says so however little room is left.
 */
function LinkTarget({ entry }: { entry: FileEntry }) {
  return (
    <span
      data-link-target
      title={entry.linkTarget}
      className="flex w-0 min-w-0 grow items-center gap-1.5 overflow-hidden font-id text-hint leading-none text-muted-foreground"
    >
      <span className="truncate">→ {entry.linkTarget}</span>
      {entry.linkBroken && <span className="shrink-0 font-sans text-destructive">broken</span>}
    </span>
  )
}
