"use client"

import { createPortal } from "react-dom"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import {
  CheckCircle,
  Cross,
  CrossCircle,
  Information,
  LoaderCircle,
  Warning,
} from "@/components/icons"
import { buttonVariants } from "@/components/ui/button"
import { OVERLAY_CLOSE } from "@/components/ui/overlay-styles"
import { usePortalContainer } from "@/lib/portal-container"
import { cn } from "@/lib/utils"

/**
 * A failure stays until dismissed. Leave Save clear to press again, even
 * when the bar wraps. The measured stack already includes the home indicator,
 * so only Sonner's own edge needs the inset.
 */
const ABOVE_THE_STACK = {
  right: "calc(24px + env(safe-area-inset-right, 0px))",
  bottom:
    "max(calc(24px + env(safe-area-inset-bottom, 0px)), calc(var(--bottom-stack, 0px) + 12px))",
}
// Sonner subtracts twice its left gutter from the toast's width on a phone.
const PHONE_GUTTER =
  "calc(16px + max(env(safe-area-inset-left, 0px), env(safe-area-inset-right, 0px)))"
const ABOVE_THE_STACK_ON_A_PHONE = {
  left: PHONE_GUTTER,
  right: PHONE_GUTTER,
  bottom:
    "max(calc(16px + env(safe-area-inset-bottom, 0px)), calc(var(--bottom-stack, 0px) + 12px))",
}

// A long action like “Show nginx output” gets its own line so the failure
// still has room to wrap, with a full button even on a landscape phone.
const toastAction = cn(
  buttonVariants({ variant: "outline", size: "sm" }),
  "col-start-2 h-auto min-h-11 max-w-full min-w-11 justify-self-start whitespace-normal sm:pointer-fine:min-h-8",
)

// A native scroll ends with pointercancel. Sonner waits for pointerup and
// would leave its swipe target over Save. Only the overflowing message needs
// the gesture. The rest of the toast still swipes away.
function keepMessageScroll(event: React.PointerEvent) {
  if (event.pointerType !== "touch" || !(event.target instanceof Element)) return
  const message = event.target.closest("[data-content]")
  if (message && message.scrollHeight > message.clientHeight) event.stopPropagation()
}

/** One neutral popover for every result. Only its first-line mark carries the state. */
const Toaster = ({ ...props }: ToasterProps) => {
  // The browser paints only the fullscreen element and its descendants.
  const fullscreen = usePortalContainer()

  const toaster = (
    <Sonner
      theme="dark"
      className="toaster group font-sans!"
      offset={ABOVE_THE_STACK}
      mobileOffset={ABOVE_THE_STACK_ON_A_PHONE}
      icons={{
        close: <Cross className="size-4" />,
        success: <CheckCircle className="size-4 text-success" />,
        info: <Information className="size-4 text-muted-foreground" />,
        warning: <Warning className="size-4 text-warning" />,
        error: <CrossCircle className="size-4 text-destructive" />,
        loading: <LoaderCircle className="size-4 animate-spin text-muted-foreground" />,
      }}
      toastOptions={{
        // Keep Sonner's stack, keyboard handling and live region. Its styled
        // layout fixes the type and puts a 20px close button outside the box.
        unstyled: true,
        style: {
          // Use the larger edge for the height limit at either width. Only
          // the words scroll, keeping both buttons inside the safe area.
          maxHeight: "calc(100svh - var(--offset-bottom) - env(safe-area-inset-top, 0px) - 1rem)",
        },
        classNames: {
          toast: cn(
            "grid w-full grid-cols-start-main grid-rows-1 gap-x-2.5 gap-y-3 rounded-xl border bg-popover px-4 py-3 text-body font-normal text-popover-foreground shadow-float focus-ring!",
            "has-[[data-close-button]]:pr-13 sm:pointer-fine:has-[[data-close-button]]:pr-12",
            // A collapsed toast takes the front one's height. Keep its hidden
            // controls from reaching below a shorter one and swallowing Save.
            "data-[front=false]:data-[expanded=false]:overflow-clip data-[front=false]:data-[expanded=false]:*:opacity-0",
          ),
          icon: "relative mt-0.5 size-4",
          content:
            "col-start-2 row-start-1 min-h-0 min-w-0 touch-pan-y space-y-0.5 overflow-y-auto overscroll-contain",
          title: "font-medium",
          // Sonner's unlayered dark theme sets these colours even when unstyled.
          description: "text-muted-foreground!",
          closeButton: `${OVERLAY_CLOSE} bg-transparent! text-muted-foreground! hover:bg-accent! hover:text-foreground! active:bg-menu-hover!`,
          actionButton: toastAction,
          cancelButton: toastAction,
        },
      }}
      style={{
        // Sonner's own transform transition, and the docks' for the bottom.
        transition: "transform 400ms ease, bottom var(--duration-base) var(--ease-arrive)",
      }}
      {...props}
    />
  )

  const stack = (
    <div className="contents" onPointerDownCapture={keepMessageScroll}>
      {toaster}
    </div>
  )
  return fullscreen ? createPortal(stack, fullscreen) : stack
}

export { Toaster }
