"use client"

import { Dialog as DialogPrimitive } from "radix-ui"
import { ArrowLeft, Cross } from "@/components/icons"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { OVERLAY_CLOSE } from "@/components/ui/overlay-styles"

/** Keeping the same button across rotation also keeps keyboard focus.
 * A step may handle Back itself. Closing the task still goes through
 * Radix and its owner's discard or one-time-result guard. */
export function OverlayClose({
  slot,
  task,
  onBack,
  backLabel,
}: {
  slot: "dialog-close" | "sheet-close"
  task: boolean
  onBack?: () => void
  backLabel?: string
}) {
  const phone = usePhoneScreen()
  const screen = task && phone
  return (
    <DialogPrimitive.Close
      data-slot={slot}
      data-screen-close=""
      className={OVERLAY_CLOSE}
      onClick={(event) => {
        if (screen && onBack) {
          event.preventDefault()
          onBack()
        }
      }}
    >
      {screen ? <ArrowLeft className="size-5" /> : <Cross />}
      <span className="sr-only">
        {screen ? (backLabel ?? (onBack ? "Back" : "Close")) : "Close"}
      </span>
    </DialogPrimitive.Close>
  )
}
