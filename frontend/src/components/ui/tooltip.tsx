"use client"

import * as React from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { useCollisionPadding, usePortalContainer } from "@/lib/portal-container"

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

/**
 * The trigger a tooltip's own focus last landed on, and when: what `Tooltip`
 * needs to tell a scroll the focus caused from one the reader made.
 */
type Focused = { trigger: Element; at: number }
const FocusedContext = React.createContext<((trigger: Element) => void) | null>(null)

/** How long after a focus a scroll is still the page bringing the trigger into view. */
const FOCUS_SCROLL_MS = 800

/**
 * When anything last scrolled. One listener for every tooltip, in the capture
 * phase and registered when the first tooltip mounts, so it has run before
 * Radix's own listener for the same event (which a tooltip registers only
 * while it is open).
 */
let scrolledAt = -Infinity
let watching = false
function watchScrolls() {
  if (watching || typeof window === "undefined") return
  watching = true
  window.addEventListener("scroll", () => (scrolledAt = performance.now()), {
    capture: true,
    passive: true,
  })
}

/**
 * The name of an icon control, for a pointer that rests on it and a keyboard
 * that lands on it: "Copy", "Remove the route to 10.0.0.0/8". Nothing more.
 *
 * A tooltip cannot be opened on a touch screen — a tap closes it — so it never
 * carries anything a reader needs: an explanation, a reason, a definition is an
 * `Explain` (`components/explain.tsx`), which opens on a press too. Its content
 * is hoverable, as Radix has it by default: this wrapper used to turn that
 * off, so a pointer moving onto the bubble to read it closed it (WCAG 1.4.13).
 *
 * Radix closes a tooltip when anything around its trigger scrolls, since a
 * tooltip a pointer opened is then no longer under the pointer. A keyboard is
 * another matter: tabbing to a trigger below the fold opens its tooltip and
 * scrolls the page to it, and that scroll closed the tooltip a frame after it
 * opened, so a reader who tabbed to an info mark never read it. A close that
 * comes with a scroll, while the trigger still holds the focus that opened
 * it a moment ago, is that scroll and is not followed. Escape, a blur, a
 * pointer leaving and a scroll the reader makes later close it as before.
 *
 * Hoverable only while it is open. Radix keeps a closing bubble mounted for
 * its fade, and a hoverable one still listens for the pointer leaving its
 * trigger: a press closed the tip, the pointer moved straight on to the next
 * control, and the bubble that was fading out marked the pointer as on its way
 * to it, so the next control's own tip did not open until the pointer moved
 * again. A closed tip has nothing to move onto, so it keeps no grace area.
 */
function Tooltip({
  open,
  defaultOpen = false,
  onOpenChange,
  disableHoverableContent,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const focused = React.useRef<Focused | null>(null)
  const noteFocus = React.useCallback((trigger: Element) => {
    focused.current = { trigger, at: performance.now() }
  }, [])
  const [shown, setShown] = React.useState(defaultOpen)
  React.useEffect(watchScrolls, [])
  const change = (next: boolean) => {
    if (!next) {
      const now = performance.now()
      const held = focused.current
      const byScroll = now - scrolledAt < 16
      if (
        byScroll &&
        held &&
        held.trigger === document.activeElement &&
        now - held.at < FOCUS_SCROLL_MS
      )
        return
    }
    if (open === undefined) setShown(next)
    onOpenChange?.(next)
  }
  return (
    <FocusedContext.Provider value={noteFocus}>
      <TooltipPrimitive.Root
        data-slot="tooltip"
        open={open ?? shown}
        onOpenChange={change}
        disableHoverableContent={disableHoverableContent || !(open ?? shown)}
        {...props}
      />
    </FocusedContext.Provider>
  )
}

function TooltipTrigger({
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  const noteFocus = React.useContext(FocusedContext)
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      onFocus={(event) => {
        onFocus?.(event)
        // WebKit can focus a tapped button after pointerup. Opening the bubble
        // then can put it under the finger in time to take the button's click.
        // Keep focus on the button and let only visible focus open the tip.
        if (!event.currentTarget.matches(":focus-visible")) {
          event.preventDefault()
          return
        }
        noteFocus?.(event.currentTarget)
      }}
      {...props}
    />
  )
}

function TooltipContent({
  className,
  collisionPadding = 0,
  // Leave the trigger's extra touch area clear when the keyboard opens the tip.
  // A 32px icon receives presses up to 6px outside each edge.
  sideOffset = 8,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal container={usePortalContainer()}>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        collisionPadding={useCollisionPadding(collisionPadding)}
        sideOffset={sideOffset}
        className={cn(
          "z-tooltip w-fit origin-(--radix-tooltip-content-transform-origin) animate-in rounded-md bg-foreground px-3 py-1.5 text-xs text-balance text-background fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className,
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="z-tooltip size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-xs bg-foreground fill-foreground" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
