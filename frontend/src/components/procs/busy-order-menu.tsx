"use client"

import { FilterChip } from "@/components/chips"
import { ChevronDown } from "@/components/icons"
import { BUSY_ORDERS, type BusyOrder } from "@/components/procs/busy-order"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

/**
 * The list's order as a menu in its toolbar, drawn as the Packages page's
 * Software menu: the list's own order first, then heaviest by processor or
 * by memory. One control at every width, because below `xl` the rows are
 * drawn down and have no column head to press.
 */
export function BusyOrderMenu({
  order,
  onOrder,
  usual,
  options = BUSY_ORDERS,
}: {
  order: BusyOrder
  onOrder: (order: BusyOrder) => void
  /** What the list's own order is called, such as "Failing first". */
  usual: string
  /** The orders past the usual one; Services adds what changed lately. */
  options?: { value: BusyOrder; label: string }[]
}) {
  const word = options.find((o) => o.value === order)?.label ?? usual
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip
          selected={options.some((o) => o.value === order)}
          aria-pressed={undefined}
          aria-label={`Order: ${word}`}
        >
          <span className="max-w-40 truncate">{word}</span>
          <ChevronDown aria-hidden className="size-3" />
        </FilterChip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="[--menu-min:--spacing(48)]">
        <DropdownMenuRadioGroup value={order} onValueChange={(v) => onOrder(v as BusyOrder)}>
          <DropdownMenuRadioItem value="">{usual}</DropdownMenuRadioItem>
          {options.map((o) => (
            <DropdownMenuRadioItem key={o.value} value={o.value}>
              {o.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
