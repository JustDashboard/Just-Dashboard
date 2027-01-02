"use client"

import { useState, type ComponentProps, type ReactElement, type ReactNode } from "react"
import { Cross } from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

/**
 * A small sample or a step's facts belong to the row but must not move the
 * next one. Keep the return control in view while the sample scrolls. The
 * popover handles Escape, focus return and the space left by the keyboard.
 */
export function RowPopover({
  trigger,
  title,
  back,
  wide,
  open,
  onOpenChange,
  onInteractOutside,
  onOpenAutoFocus,
  children,
}: {
  trigger: ReactElement
  title: string
  back: string
  wide?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onInteractOutside?: ComponentProps<typeof PopoverContent>["onInteractOutside"]
  onOpenAutoFocus?: ComponentProps<typeof PopoverContent>["onOpenAutoFocus"]
  children: ReactNode
}) {
  const [own, setOwn] = useState(false)
  const change = (next: boolean) => {
    if (open === undefined) setOwn(next)
    onOpenChange?.(next)
  }
  return (
    <Popover open={open ?? own} onOpenChange={change} phoneTitle={title} phoneBackLabel={back}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={title}
        onInteractOutside={onInteractOutside}
        onOpenAutoFocus={onOpenAutoFocus}
        className={cn(
          "overflow-hidden p-0 data-[screen-content]:overflow-visible",
          wide ? "w-[44rem]" : "w-[28rem]",
        )}
      >
        <div
          data-slot="row-popover"
          className="flex max-h-[min(28rem,calc(var(--radix-popover-content-available-height)-2px))] flex-col in-[[data-screen-content]]:max-h-none"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-hairline py-1 pr-1 pl-3 in-[[data-screen-content]]:hidden">
            <span className="min-w-0 flex-1 truncate text-body font-medium">{title}</span>
            <IconAction
              label={back}
              onClick={() => change(false)}
              className="pointer-coarse:size-[44px]"
            >
              <Cross />
            </IconAction>
          </div>
          <div className="min-h-0 overflow-auto overscroll-contain in-[[data-screen-content]]:overflow-visible">
            {children}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
