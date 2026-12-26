import { SortButton, sortState } from "@/components/ui/table"
import { cn } from "@/lib/utils"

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
        "min-w-0 [&>button]:hit-area",
        sort.align === "right" && "text-right",
        className,
      )}
    >
      <SortButton {...sort} />
    </div>
  )
}
