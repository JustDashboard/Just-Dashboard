"use client"

import * as React from "react"
import { HoverCard as HoverCardPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { menuSurfaceClasses } from "@/components/ui/menu-styles"
import { usePortalContainer } from "@/lib/portal-container"

/**
 * A decorative preview a mouse can rest on: the larger picture of a logo, a
 * commit's message beside its hash. Only that.
 *
 * Radix opens a hover card on a fine pointer's hover and on focus, and does
 * nothing for a finger, so whatever it holds must also be on the page or one
 * press away. An explanation — what a term means, why a row stays, what a
 * figure is made of — is an `Explain` (`components/explain.tsx`), which a tap
 * opens; Docker's and git's glossaries move onto it.
 */
function HoverCard({ ...props }: React.ComponentProps<typeof HoverCardPrimitive.Root>) {
  return <HoverCardPrimitive.Root data-slot="hover-card" {...props} />
}

function HoverCardTrigger({ ...props }: React.ComponentProps<typeof HoverCardPrimitive.Trigger>) {
  return <HoverCardPrimitive.Trigger data-slot="hover-card-trigger" {...props} />
}

function HoverCardContent({
  className,
  align = "center",
  sideOffset = 4,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Content>) {
  return (
    <HoverCardPrimitive.Portal data-slot="hover-card-portal" container={usePortalContainer()}>
      <HoverCardPrimitive.Content
        data-slot="hover-card-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(menuSurfaceClasses, "w-64 p-4", className)}
        {...props}
      />
    </HoverCardPrimitive.Portal>
  )
}

export { HoverCard, HoverCardTrigger, HoverCardContent }
