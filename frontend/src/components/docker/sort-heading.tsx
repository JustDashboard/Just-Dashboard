import { Checkbox } from "@/components/ui/checkbox"
import { SortButton, sortState } from "@/components/ui/table"
import { cn } from "@/lib/utils"

// When moving up the list, focus stops just below the sticky heading.
export const INVENTORY_FOCUS =
  "[&_:is(a,button)]:scroll-mt-10 pointer-coarse:[&_:is(a,button)]:scroll-mt-13"

/** One selection control for the eligible rows in the current view. */
export function InventoryHeading({
  columns,
  label,
  ids,
  chosen,
  onChoose,
  children,
}: {
  columns: string
  label: string
  ids: string[]
  chosen?: Set<string>
  onChoose?: (ids: string[], on: boolean) => void
  children: React.ReactNode
}) {
  const picked = chosen ? ids.filter((id) => chosen.has(id)).length : 0
  return (
    <div
      role="rowgroup"
      data-slot="inventory-heading"
      className="sticky top-0 z-raised -mx-3 bg-background"
    >
      <div
        role="row"
        className={cn(
          "grid h-9 items-center gap-x-3 border-b border-hairline px-3 text-hint font-medium text-muted-foreground pointer-coarse:h-12",
          columns,
        )}
      >
        {chosen && (
          <div role="columnheader" className="flex items-center">
            <Checkbox
              aria-label={label}
              disabled={ids.length === 0}
              checked={picked === 0 ? false : picked === ids.length ? true : "indeterminate"}
              onCheckedChange={() => onChoose?.(ids, picked < ids.length)}
            />
          </div>
        )}
        {children}
        <div role="columnheader">
          <span className="sr-only">Actions</span>
        </div>
      </div>
    </div>
  )
}

/** Docker's inventories are grids, so their sort buttons need a column header in place of a th. */
export function SortHeading({
  className,
  ...sort
}: React.ComponentProps<typeof SortButton> & { className?: string }) {
  return (
    <div
      role="columnheader"
      aria-sort={sortState(sort.active, sort.descending)}
      className={cn(
        // A short heading's hit-area must not grow left over Select all.
        "min-w-0 [&>button]:hit-area pointer-coarse:[&>button]:min-w-11",
        sort.align === "right" && "text-right",
        className,
      )}
    >
      <SortButton {...sort} />
    </div>
  )
}
