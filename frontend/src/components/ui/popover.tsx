"use client"

import * as React from "react"
import { Popover as PopoverPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { keepSearchOpen } from "@/lib/keys"
import { popoverSurfaceClasses } from "@/components/ui/menu-styles"
import { useCollisionPadding, usePortalContainer } from "@/lib/portal-container"

/**
 * Whether a closed popover may hand the focus back to its trigger. Radix does
 * that when the content unmounts, which is after its fade, and unconditionally:
 * Escape on one popover and a press on another within the fade, and the first
 * took the focus back out of the second as it left, which closed the second.
 * The focus goes back only when it has nowhere else to be — on the page's body,
 * because it was inside the content that just left. A reader who has moved on
 * keeps the focus where they put it.
 */
export function keepMovedFocus(event: Event) {
  const active = document.activeElement
  if (active && active !== document.body) event.preventDefault()
}

/**
 * Whether the popover around this content is open, and how many times it has
 * opened, or null outside one of ours.
 */
const OpenContext = React.createContext<{ open: boolean; opens: number } | null>(null)

/**
 * Radix keeps a closed popover's content mounted while it fades out, with its
 * role and its words, so for a moment after Escape the page held two dialogs —
 * the one closing and the one just opened — and anything that asked for "the
 * dialog" found both. The content reads whether it is open from here and
 * leaves the accessibility tree the moment it closes; the fade is only paint.
 */
function Popover({
  open,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  const [own, setOwn] = React.useState(defaultOpen)
  const shown = open ?? own
  // Counted during render, from the previous render's state, so the content
  // takes its new key in the same render that opens it.
  const [seen, setSeen] = React.useState({ shown, opens: shown ? 1 : 0 })
  if (seen.shown !== shown) setSeen({ shown, opens: seen.opens + (shown ? 1 : 0) })
  const state = React.useMemo(() => ({ open: shown, opens: seen.opens }), [shown, seen.opens])
  return (
    <OpenContext.Provider value={state}>
      <PopoverPrimitive.Root
        data-slot="popover"
        open={shown}
        onOpenChange={(next) => {
          if (open === undefined) setOwn(next)
          onOpenChange?.(next)
        }}
        {...props}
      />
    </OpenContext.Provider>
  )
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  className,
  align = "center",
  sideOffset = 4,
  collisionPadding = 8,
  onCloseAutoFocus,
  onEscapeKeyDown,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  const state = React.useContext(OpenContext)
  return (
    <PopoverPrimitive.Portal container={usePortalContainer()}>
      <PopoverPrimitive.Content
        // A fresh content for every opening. Opened again during its fade-out,
        // Radix kept the closing content and did not move the focus into it, so
        // a reader who reopened quickly typed into nothing and Enter chose the
        // row the last search had left active. A new key mounts a new focus
        // scope, which takes the focus as a first opening does.
        key={state?.opens}
        data-slot="popover-content"
        aria-hidden={state?.open === false ? true : undefined}
        onEscapeKeyDown={(event) => {
          onEscapeKeyDown?.(event)
          keepSearchOpen(event)
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event)
          if (!event.defaultPrevented) keepMovedFocus(event)
        }}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={useCollisionPadding(collisionPadding)}
        className={cn(popoverSurfaceClasses, "w-72", className)}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-1 text-sm", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return <div data-slot="popover-title" className={cn("font-medium", className)} {...props} />
}

function PopoverDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverAnchor,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
}
