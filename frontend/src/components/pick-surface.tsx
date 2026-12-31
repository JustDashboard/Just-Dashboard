"use client"

import { Check } from "@/components/icons"
import { useGrouped } from "@/components/panel"
import { cn } from "@/lib/utils"

/**
 * The ground of a row or a card you pick or open.
 *
 * Its own opaque step with its own corner, so a run of them reads as separate
 * things without an edge round each. The pointer steps the ground up, and the
 * chosen one takes the blue edge beside whatever mark it carries. The edge is
 * always there, transparent, so choosing moves nothing, and forced colours,
 * which paint no ground, draw it. The keyboard's ring goes round the whole of
 * it, since that is what the press inside opens.
 *
 * In a group the ground starts one step higher, or the card would be the
 * group's own colour.
 */
export function PickSurface({
  chosen,
  inert,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  chosen?: boolean
  /** It cannot be taken, or has not arrived, so it does not answer the pointer. */
  inert?: boolean
}) {
  const grouped = useGrouped()
  return (
    <div
      data-slot="pick-surface"
      className={cn(
        "relative isolate rounded-choice border border-transparent focus-ring-card transition-colors",
        grouped ? "bg-muted" : "bg-card",
        !inert && (grouped ? "hover:bg-accent" : "hover:bg-muted"),
        chosen && "border-brand bg-accent hover:bg-accent forced-colors:border-[Highlight]",
        className,
      )}
      {...props}
    />
  )
}

/** The tick of a chosen card or row: what says it is chosen where the blue edge is not seen. */
export function ChoiceMark({ className }: { className?: string }) {
  return (
    <Check
      aria-hidden
      data-slot="choice-mark"
      className={cn("size-4 shrink-0 text-brand forced-colors:text-[Highlight]", className)}
    />
  )
}
