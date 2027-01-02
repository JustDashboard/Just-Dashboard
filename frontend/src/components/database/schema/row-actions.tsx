"use client"

import { ArrowDown, ArrowUp, Trash } from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import type { Verb } from "@/components/verbs"
import { cn } from "@/lib/utils"

// Let each control own its full press area. The compact buttons' invisible
// hit areas would otherwise overlap the next column action or the next row.
export const TOUCH_ACTIONS =
  "pointer-coarse:gap-0 pointer-coarse:[&>button]:min-h-11 pointer-coarse:[&>button]:min-w-11"

export const ROW_ACTIONS = `justify-end [&>button]:size-6 ${TOUCH_ACTIONS}`

/** The row names its menu. The following confirmation names the object and its dependencies. */
export function dropVerb(run: () => void): Verb {
  return { key: "drop", label: "Drop…", icon: Trash, danger: true, run }
}

// Both forms reserve the same last column as their heading. Three regular
// targets must fit beside the fields even on a tablet with the desktop grid.
export const REORDER_GRID =
  "[--reorder-width:4.75rem] pointer-coarse:[--reorder-width:calc(3*var(--control-regular))]"

/** Table columns and routine parameters keep their keys as they change places. */
export function ReorderActions<T>({
  rows,
  index,
  label,
  onChange,
}: {
  rows: readonly T[]
  index: number
  label: string
  onChange: (rows: T[]) => void
}) {
  const move = (by: -1 | 1) => {
    const next = [...rows]
    const [row] = next.splice(index, 1)
    next.splice(index + by, 0, row)
    onChange(next)
  }

  return (
    <div
      data-slot="reorder-actions"
      className={cn("flex items-center max-sm:col-span-2", ROW_ACTIONS)}
    >
      <IconAction label={`Move ${label} up`} disabled={index === 0} onClick={() => move(-1)}>
        <ArrowUp />
      </IconAction>
      <IconAction
        label={`Move ${label} down`}
        disabled={index === rows.length - 1}
        onClick={() => move(1)}
      >
        <ArrowDown />
      </IconAction>
      <IconAction
        label={`Remove ${label}`}
        onClick={() => onChange(rows.filter((_, at) => at !== index))}
      >
        <Trash />
      </IconAction>
    </div>
  )
}
