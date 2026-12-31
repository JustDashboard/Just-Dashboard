"use client"

import type { PURPOSES } from "@/lib/sidebar-sections"
import { cn } from "@/lib/utils"
import { ChoiceCard, ChoiceMark } from "@/components/choice-card"
import { ProductLogo } from "@/components/product-logo"

type Purpose = (typeof PURPOSES)[number]

/** The word an experimental purpose opens its line with. Stable is the rule and carries none. */
export function ExperimentalMark() {
  return (
    <>
      <span className="text-warning">Experimental</span>
      <span aria-hidden> · </span>
    </>
  )
}

/**
 * A shortcut for the sidebar sections the purpose uses. Keep the check
 * clear of the words. When the type leaves little room, give both the
 * title and the affected sections the full width under the marks.
 *
 * The one purpose still being tested says so where it is chosen. Every card
 * has the height of a title and two lines, so a grid of them is even.
 */
export function PurposeCard({
  purpose,
  selected,
  onSelect,
  detail,
}: {
  purpose: Purpose
  selected: boolean
  onSelect: () => void
  detail: React.ReactNode
}) {
  const experimental = purpose.stage === "experimental"
  return (
    <ChoiceCard
      selected={selected}
      onClick={onSelect}
      className="@container/purpose min-h-23 justify-center px-2.5 py-3 sm:min-h-21 sm:px-3.5"
    >
      <span className="grid w-full grid-cols-start-main-end items-center gap-3 @max-3xs/purpose:grid-cols-main-end @max-3xs/purpose:gap-y-1.5">
        <span className="flex gap-1 @max-3xs/purpose:compact-toolbar">
          {purpose.products.map((product, index) => (
            <ProductLogo
              key={product}
              id={product}
              size="sm"
              className={cn(index > 0 && "max-sm:hidden @max-xs/purpose:hidden")}
            />
          ))}
        </span>
        <span className="grid min-w-0 gap-1 @max-3xs/purpose:col-span-full @max-3xs/purpose:row-start-2">
          <span className="truncate text-title font-semibold @max-3xs/purpose:wrap-anywhere @max-3xs/purpose:whitespace-normal">
            {purpose.title}
          </span>
          <span
            title={experimental ? "Working, still being tested" : undefined}
            className="line-clamp-2 text-hint text-muted-foreground @max-3xs/purpose:line-clamp-none @max-3xs/purpose:wrap-anywhere"
          >
            {experimental && <ExperimentalMark />}
            {detail}
          </span>
        </span>
        <ChoiceMark className={cn("transition-opacity", !selected && "opacity-0")} />
      </span>
    </ChoiceCard>
  )
}
