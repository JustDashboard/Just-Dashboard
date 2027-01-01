"use client"

import { createPortal } from "react-dom"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { Cross } from "@/components/icons"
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
  "h-auto min-h-11 max-w-full min-w-11 justify-self-start wrap-anywhere whitespace-normal sm:pointer-fine:min-h-8",
)

// A native scroll ends with pointercancel. Sonner waits for pointerup and
// would leave its swipe target over Save. Only the overflowing message needs
// the gesture. The rest of the toast still swipes away.
function keepMessageScroll(event: React.PointerEvent) {
  if (event.pointerType !== "touch" || !(event.target instanceof Element)) return
  const message = event.target.closest("[data-content]")
  if (message && message.scrollHeight > message.clientHeight) event.stopPropagation()
}

/** One glass face for every result, a menu's. Only its first-line mark carries the state. */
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
        // toastTitle renders these inside the message's first line.
        success: null,
        info: null,
        warning: null,
        error: null,
        loading: null,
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
            // It may arrive over the button a hand is already on its way to. The
            // press was meant for that button, and goes to it. Not on one that is swiped away:
            // Sonner's own animation would take over its wait, and the toast be gone before it moved.
            "data-[swipe-out=false]:animate-arriving",
            "group/toast grid w-full grid-cols-1 grid-rows-1 gap-y-3 glass-menu px-4 py-3 text-body font-normal focus-ring!",
            // A collapsed toast takes the front one's height. Keep its hidden
            // controls from reaching below a shorter one and swallowing Save.
            "data-[front=false]:data-[expanded=false]:overflow-clip data-[front=false]:data-[expanded=false]:*:opacity-0",
          ),
          // The action has its own line below Close. Only the copy needs to
          // leave space for that control, including while scrolling.
          content: cn(
            "row-start-1 min-h-0 min-w-0 touch-pan-y space-y-0.5 overflow-y-auto overscroll-contain wrap-anywhere",
            "group-has-[[data-close-button]]/toast:pr-9 sm:pointer-fine:group-has-[[data-close-button]]/toast:pr-8",
          ),
          title: "font-medium",
          // Sonner's unlayered dark theme sets these colours even when unstyled.
          description: "text-muted-foreground!",
          closeButton: `${OVERLAY_CLOSE} bg-transparent! text-muted-foreground! hover:bg-fill! hover:text-foreground! active:bg-fill-active!`,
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
