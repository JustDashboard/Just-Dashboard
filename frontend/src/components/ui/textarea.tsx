"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { fieldSurface } from "@/components/ui/input"
import { useFieldControl } from "@/components/form"

/**
 * `Input`'s rules for a field of several lines: 16px text under a finger or
 * below `sm`, written on variants after the caller's classes so a
 * `font-mono text-xs` cannot undo the iOS zoom guard. The same surface marks editable text.
 */
function Textarea({ className, ...rest }: React.ComponentProps<"textarea">) {
  // Inside a `Field`: its id, its hint and error ids, and whether it is wrong.
  const props = useFieldControl(rest)
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        fieldSurface,
        "flex field-sizing-content min-h-16 w-full rounded-lg px-3 py-2 text-base text-foreground focus-ring transition-[background-color,border-color,color] duration-fast placeholder:text-faint disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:border-destructive aria-invalid:hover:border-destructive sm:text-body",
        className,
        // The box grows with its text; a finger has no use for the corner.
        "pointer-coarse:resize-none",
        "max-sm:text-base pointer-coarse:text-base",
      )}
      {...props}
    />
  )
}

export { Textarea }
