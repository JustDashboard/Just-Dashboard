"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { OverlayClose } from "@/components/ui/overlay-close"
import { OVERLAY_GROUND, overlaySurface } from "@/components/ui/overlay-styles"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { usePortalContainer } from "@/lib/portal-container"

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return (
    <DialogPrimitive.Portal data-slot="dialog-portal" container={usePortalContainer()} {...props} />
  )
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(OVERLAY_GROUND, className)}
      {...props}
    />
  )
}

/**
 * The dialog is `fixed` and centred, so content taller than the window hangs
 * off both ends with no way to reach it — the page behind cannot scroll a
 * fixed box into view. That is not cosmetic here: the typed-confirmation
 * dialog is how every irreversible action is performed, and on a short window
 * a long description pushed its Confirm and Cancel buttons past the bottom
 * edge. Capping at the viewport and scrolling inside keeps the controls
 * reachable at any window height.
 */
function DialogContent({
  className,
  children,
  showCloseButton = true,
  screen,
  solid = false,
  onBack,
  backLabel,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  screen?: "task" | "search"
  /** It covers the whole window, so there is nothing for glass to show. */
  solid?: boolean
  onBack?: () => void
  backLabel?: string
}) {
  const phone = usePhoneScreen()
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-phone-screen={screen}
        className={cn(
          overlaySurface(solid || (phone && Boolean(screen))),
          "fixed top-[50%] left-[50%] z-overlay grid max-h-[calc(100svh-2rem)] w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto p-6 focus-ring duration-slow ease-snappy data-[state=closed]:animate-out data-[state=closed]:duration-fast data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 sm:max-w-lg",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <OverlayClose
            slot="dialog-close"
            task={Boolean(screen)}
            onBack={onBack}
            backLabel={backLabel}
          />
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

/**
 * The content element with none of the centred box's face: for `StageModal`,
 * a viewer that takes the whole window on its own ground. It keeps the
 * dialog's semantics — focus held inside, Escape, the accessible title — and
 * leaves every visual to the caller.
 */
function DialogBareContent({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Content
      data-slot="dialog-content"
      className={cn("fixed inset-0 z-overlay outline-none", className)}
      {...props}
    />
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-title leading-tight font-semibold", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogBareContent,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
