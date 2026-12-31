"use client"

import { Check } from "@/components/icons"
import type { PURPOSES } from "@/lib/sidebar-sections"
import { cn } from "@/lib/utils"
import { ChoiceCard } from "@/components/choice-card"
import { ProductLogo } from "@/components/product-logo"
import { Tag } from "@/components/tag"

type Purpose = (typeof PURPOSES)[number]

/**
 * What an experimental purpose says on its card. Stable is the rule and
 * carries no mark; the one purpose still being tested is the exception, so
 * it is flagged where it is chosen rather than on a shelf of its own. The
 * sentence gives way before the tag does.
 *
 * The line is held at the sentence's 16px. The tag's own line is 16.5px at
 * its 11px size, and set on a shared baseline the two made a line of 17.5:
 * the experimental card stood a pixel and a half over the others in
 * Workspace's grid, whose cards are one height.
 */
export function ExperimentalMark({ className }: { className?: string }) {
  return (
    <span className={cn("@container/stage flex h-4 min-w-0 items-baseline gap-2", className)}>
      <Tag tone="warning" className="shrink-0">
        Experimental
      </Tag>
      <span className="truncate text-hint text-muted-foreground @max-3xs/stage:hidden">
        Working, still being tested
      </span>
    </span>
  )
}

/**
 * A shortcut for the sidebar sections the purpose uses. Keep the check
 * clear of the words. When the type leaves little room, give both the
 * title and the affected sections the full width under the marks.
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
      className="@container/purpose min-h-20 justify-center px-2.5 py-3 sm:px-3.5"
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
          <span className="truncate text-title leading-tight font-semibold @max-3xs/purpose:wrap-anywhere @max-3xs/purpose:whitespace-normal">
            {purpose.title}
          </span>
          <span className="grid min-w-0">
            {experimental && <ExperimentalMark />}
            <span
              className={cn(
                "text-hint text-muted-foreground @max-3xs/purpose:line-clamp-none @max-3xs/purpose:wrap-anywhere",
                experimental ? "line-clamp-1" : "line-clamp-2",
              )}
            >
              {detail}
            </span>
          </span>
        </span>
        <Check
          aria-hidden
          className={cn(
            "size-4 text-brand transition-opacity",
            selected ? "opacity-100" : "opacity-0",
          )}
        />
      </span>
    </ChoiceCard>
  )
}
