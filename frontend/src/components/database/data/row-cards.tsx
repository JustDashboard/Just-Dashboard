"use client"

import { useCallback, useMemo, useRef } from "react"
import { Fact, FactLine } from "@/components/fact-line"
import { cn } from "@/lib/utils"
import { PaneFooter, PaneHeader } from "@/components/panel"
import { ErrorState } from "@/components/state"
import { Skeleton } from "@/components/ui/skeleton"
import { Tag } from "@/components/tag"
import { CHANGE_STATE, isDefault, type EditValue } from "@/components/database/grid"
import { ValueText } from "@/components/database/kit/value-text"
import {
  drawnRows,
  inspectRow,
  type InspectedCell,
  type InspectedRow,
  type RowSource,
} from "@/components/database/data/rows"
import { grouped } from "@/lib/format"

/** How many of a row's first columns make its title. */
const TITLE_COLUMNS = 2

/**
 * A table's rows on a phone: one card a row, the full row a tap away.
 *
 * A grid on a phone is two columns and a sideways scroll — the columns that
 * say which row this is and the ones that were asked about are never on
 * screen together. So below the width a grid can be read at, a row is read
 * the way Schema reads a column there: its first columns as the name, the
 * rest on one mono line under it, and the row panel — every column with room
 * for its whole value, and an editor for its kind — one tap away.
 *
 * It is a third view of the same page and the same staged set as the grid
 * and the panel, not a list with a state of its own: a row edited in the
 * panel is "edited" here, in the hue it has there, and the filters, the
 * change bar and the pager around it are the grid's own. Every card is one
 * height whatever its row holds — a refusal takes the place of the second
 * line rather than a third.
 */
export function RowCards({
  ref,
  label,
  compact,
  source,
  position: { offset, criteria },
  active,
  readOnlyReason,
  rowErrors,
  loading,
  error,
  onRetry,
  onOpenRow,
  toolbar,
  banner,
  empty,
  footer,
}: {
  ref?: React.Ref<HTMLDivElement>
  /** What the list is, for a screen reader: "items rows". */
  label: string
  compact?: boolean
  source: RowSource
  /** The page's first offset and the browse criteria shared by its sibling pages. */
  position: { offset: number; criteria: string }
  /** The row the panel last showed, marked so the reader finds their place again. */
  active: number
  readOnlyReason?: React.ReactNode
  rowErrors: Readonly<Record<string, string>>
  loading: boolean
  error: Error | null
  onRetry: () => void
  onOpenRow: (index: number) => void
  toolbar: React.ReactNode
  banner?: React.ReactNode
  empty: React.ReactNode
  footer?: React.ReactNode
}) {
  const count = drawnRows(source)
  const rows = useMemo(
    () =>
      Array.from({ length: count }, (_, index) => inspectRow(source, index)).filter(
        (row): row is InspectedRow => row !== null,
      ),
    [source, count],
  )
  const settled = !loading || count > 0
  // Offset zero after a sort is a different first page. Only restore a
  // position when returning to a page of the same results.
  const positions = useRef({ criteria, pages: new Map<number, number>() })
  const place = useCallback(
    (list: HTMLDivElement | null) => {
      if (!list) return
      if (positions.current.criteria !== criteria)
        positions.current = { criteria, pages: new Map() }
      const { pages } = positions.current
      list.scrollTop = pages.get(offset) ?? 0
      return () => {
        pages.set(offset, list.scrollTop)
      }
    },
    [criteria, offset],
  )
  return (
    <div
      ref={ref}
      data-slot="row-cards"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col @max-2xs/db:overflow-y-auto",
        compact && "overflow-y-auto",
      )}
    >
      <PaneHeader className="flex-wrap px-3 @max-2xs/db:compact-toolbar">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{toolbar}</div>
      </PaneHeader>
      {readOnlyReason && (
        <div className="flex shrink-0 items-center gap-2 border-b border-hairline px-3 py-1 text-hint text-muted-foreground">
          <Tag>Read-only</Tag>
          <span className="min-w-0 truncate">{readOnlyReason}</span>
        </div>
      )}
      {banner}
      {/* As in the grid, keep two rows together when the controls have to scroll. */}
      <div
        key={offset}
        ref={place}
        className={cn(
          "flex-1 overflow-y-auto @max-2xs/db:min-h-26",
          compact ? "min-h-26" : "min-h-0",
        )}
      >
        {error && count === 0 ? (
          <div className="p-4">
            <ErrorState error={error} onRetry={onRetry} />
          </div>
        ) : !settled ? (
          <div role="status" aria-label="Loading the rows">
            {Array.from({ length: 12 }, (_, index) => (
              <div
                key={index}
                aria-hidden
                className="flex h-13 flex-col justify-center gap-2 border-b border-hairline px-3"
              >
                <Skeleton className="h-3 w-32" />
                <Skeleton className="h-2.5 w-52" />
              </div>
            ))}
          </div>
        ) : count === 0 ? (
          <div className="flex justify-center p-6">{empty}</div>
        ) : (
          <ul aria-label={label}>
            {rows.map((row) => (
              <li key={row.id}>
                <RowCard
                  row={row}
                  number={row.state === "inserted" ? null : offset + row.index + 1}
                  active={row.index === active}
                  refusal={rowErrors[row.id]}
                  onOpen={() => onOpenRow(row.index)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      {footer && (
        <PaneFooter
          data-slot="row-cards-foot"
          className="gap-x-4 gap-y-1 @max-2xs/db:compact-toolbar"
        >
          <div className="ml-auto flex min-w-0 items-center gap-2">{footer}</div>
        </PaneFooter>
      )}
    </div>
  )
}

function RowCard({
  row,
  number,
  active,
  refusal,
  onOpen,
}: {
  row: InspectedRow
  /** The row's number in the table; none for one that is only staged. */
  number: number | null
  active: boolean
  /** Why the server refused this row's change. */
  refusal: string | undefined
  onOpen: () => void
}) {
  // A table of one or two columns has nothing left for the second line, so
  // its title is the first column alone and the line under it the other.
  const titled = row.cells.length > TITLE_COLUMNS ? TITLE_COLUMNS : 1
  const title = row.cells.slice(0, titled)
  const rest = row.cells.slice(titled)
  return (
    <button
      type="button"
      data-slot="row-card"
      data-state={row.state}
      aria-label={number !== null ? `Row ${grouped(number)}` : "New row"}
      aria-current={active || undefined}
      onClick={onOpen}
      className={cn(
        // One height in every state, and off-screen cards cost nothing: a
        // page can be a thousand of them.
        "flex h-13 w-full items-center gap-2 border-b border-hairline px-3 text-left focus-ring-inset [contain-intrinsic-size:auto_3.25rem] [content-visibility:auto] hover:bg-row-hover",
        active && "bg-row-hover",
      )}
    >
      <span className="min-w-0 flex-1">
        <FactLine
          nowrap
          className={cn(
            "text-body",
            row.state === "deleted" && "line-through decoration-git-deleted",
          )}
        >
          {title.map((cell, index) => (
            <Fact key={cell.column.key}>
              <CardValue
                cell={cell}
                className={cn(
                  "truncate text-body",
                  index === 0 ? "shrink-0 font-medium" : "min-w-0",
                )}
              />
            </Fact>
          ))}
        </FactLine>
        {refusal ? (
          <span role="alert" className="block truncate text-hint text-destructive" title={refusal}>
            {refusal}
          </span>
        ) : (
          <FactLine nowrap className="font-id text-hint text-muted-foreground">
            {rest.length === 0 ? (
              <span>{number !== null ? `row ${grouped(number)}` : "not yet stored"}</span>
            ) : (
              rest.map((cell) => (
                <Fact key={cell.column.key}>
                  <span className="inline-flex max-w-full min-w-0 items-center gap-x-1.5 align-top">
                    <span className="shrink-0">{cell.column.name}</span>
                    <CardValue cell={cell} className="shrink-0 text-hint" />
                  </span>
                </Fact>
              ))
            )}
          </FactLine>
        )}
      </span>
      {row.state !== "clean" && (
        <span className={cn("shrink-0 font-id text-hint", CHANGE_STATE[row.state].hue)}>
          {CHANGE_STATE[row.state].short}
        </span>
      )}
    </button>
  )
}

/** One value on a card: the grid's own typed text, and the two words for a value that is not one yet. */
function CardValue({ cell, className }: { cell: InspectedCell; className?: string }) {
  const value: EditValue | undefined = cell.value
  if (value === undefined || isDefault(value)) {
    return <span className={cn("font-id text-faint italic", className)}>default</span>
  }
  return (
    <ValueText
      value={value}
      type={cell.column.typeName}
      clamp={48}
      className={cn(cell.edited && "text-git-modified", className)}
    />
  )
}
