"use client"

import { ChoiceCard, ChoiceCardHint, ChoiceCardTitle } from "@/components/choice-card"
import type { Icon } from "@/components/icons"
import { cn } from "@/lib/utils"

/**
 * Database and traffic rules have the same compact starter and radio card.
 * A starter says the default condition in full. In a single-choice grid the
 * hint describes the measure while the fields below carry its actual values.
 */
export function AlertChoice({
  glyph: Glyph,
  label,
  hint,
  selected,
  onClick,
}: {
  glyph: Icon
  label: string
  hint: string
  selected?: boolean
  onClick: () => void
}) {
  return (
    <ChoiceCard selected={selected} onClick={onClick} className="min-h-0 gap-1 p-2.5">
      <span data-slot="alert-choice" className="flex max-w-full min-w-0 items-center gap-2">
        <Glyph
          aria-hidden
          className={cn("size-4 shrink-0", selected ? "text-foreground" : "text-muted-foreground")}
        />
        <ChoiceCardTitle className="min-w-0 wrap-anywhere">{label}</ChoiceCardTitle>
      </span>
      <ChoiceCardHint className={selected !== undefined ? "line-clamp-2" : undefined}>
        {hint}
      </ChoiceCardHint>
    </ChoiceCard>
  )
}
