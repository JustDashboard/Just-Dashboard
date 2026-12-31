"use client"

import { Skeleton } from "@/components/ui/skeleton"
import { ApiError } from "@/lib/api"
import { cn } from "@/lib/utils"

/** The record is there and nothing on the host reads it: said in words, not as a failure. */
export const noRecord = (error: Error | undefined) =>
  error instanceof ApiError && error.code === "login_history_unavailable"

/** How many records a page of History adds. */
export const HISTORY_PAGE = 200

/**
 * The Logins page's three tables share one shape, the Docker lists' (§7, D7):
 * a grid with its heading held to the top of the view as the rows scroll
 * under it, on the sheet's own ground, and rows on hairlines with no frame.
 * The rows step out by their own padding (`-mx-3`), so a row's wash reaches
 * past its words while the words keep the column's left edge.
 */

/**
 * The hairline under a row and under the column names. It starts and stops at
 * the row's text while the row's wash reaches past it. The table's last row has
 * none: a line stands between two rows, and nothing follows that one.
 */
const ROW_LINE = "row-line rounded-lg"

/** A row of a table: one height, set by the caller, in every state. */
// A cell reads at the size every other table on the section does (`text-body`):
// without it a row took the page's own size, a step larger than its neighbours'.
export const TABLE_ROW = cn("grid items-center gap-x-4 px-3 text-body", ROW_LINE)

export function LoginTable({
  label,
  columns,
  heading,
  busy,
  className,
  children,
}: {
  label: string
  /** The grid's columns, the same string for the heading and every row. */
  columns: string
  heading: { label: string; right?: boolean; hidden?: boolean }[]
  busy?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      role="table"
      aria-label={label}
      aria-busy={busy || undefined}
      data-slot="login-table"
      className={cn("-mx-3 min-w-0 [&>:last-child>:last-child]:after:hidden", className)}
    >
      <div role="rowgroup" className="sticky top-0 z-raised bg-background">
        <div
          role="row"
          className={cn(TABLE_ROW, "h-9 text-hint font-medium text-muted-foreground", columns)}
        >
          {heading.map((head) => (
            <div
              key={head.label}
              role="columnheader"
              className={cn("min-w-0 truncate", head.right && "text-right")}
            >
              {head.hidden ? <span className="sr-only">{head.label}</span> : head.label}
            </div>
          ))}
        </div>
      </div>
      {children}
    </div>
  )
}

/** Rows in the shape the read will take, at the rows' own height, while it is out (D11). */
export function WaitingRows({
  rows,
  height,
  columns,
  cells,
}: {
  rows: number
  height: string
  columns: string
  cells: number
}) {
  return (
    <div role="rowgroup" aria-hidden data-slot="ghost-rows">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className={cn(TABLE_ROW, height, columns)}>
          {Array.from({ length: cells }).map((_, j) => (
            <Skeleton
              key={j}
              className="h-3.5 rounded-sm"
              style={{ width: `${j === 0 ? 55 + ((i * 13) % 30) : 40 + ((i * 7 + j * 11) % 40)}%` }}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

/** A table with nothing to list: one line, at the height of the row that would stand there. */
export function NothingRow({
  height,
  children,
  action,
}: {
  height: string
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div role="rowgroup">
      <div
        role="row"
        data-slot="nothing-row"
        className={cn(
          "flex items-center gap-3 px-3 text-body text-muted-foreground",
          ROW_LINE,
          height,
        )}
      >
        <span role="cell" className="min-w-0 flex-1 truncate">
          {children}
        </span>
        {action}
      </div>
    </div>
  )
}

/** A narrow column's list: each row two lines, one height in every state. */
export function LoginList({
  label,
  className,
  children,
}: {
  label: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <ul
      aria-label={label}
      data-slot="login-list"
      className={cn("@container/logins min-w-0", className)}
    >
      {children}
    </ul>
  )
}

export const LIST_ROW = "flex min-w-0 items-center gap-3 border-b border-hairline last:border-b-0"

/**
 * Once the words are twice their size a phone's line has no room for four facts,
 * so they take lines of their own and the row grows with them.
 */
export const LARGE_ROW = "@max-3xs/logins:h-auto @max-3xs/logins:py-2.5"

/** The narrow list's rows while the read is out. */
export function WaitingItems({ rows, height }: { rows: number; height: string }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, i) => (
        <li key={i} aria-hidden data-slot="ghost-rows" className={cn(LIST_ROW, height)}>
          <Skeleton className="size-6 shrink-0 rounded-md" />
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 rounded-sm" style={{ width: `${35 + ((i * 13) % 30)}%` }} />
            <Skeleton className="h-3 rounded-sm" style={{ width: `${55 + ((i * 7) % 30)}%` }} />
          </span>
        </li>
      ))}
    </>
  )
}
