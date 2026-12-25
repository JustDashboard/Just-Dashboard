"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { useFieldControl } from "@/components/form"

/**
 * `Input`'s rules for a field of several lines: 16px text under a finger or
 * below `sm`, written on variants after the caller's classes so a
 * `font-mono text-xs` cannot undo the iOS zoom guard; the shared control face,
 * hairline border and lit top catch.
 */
function Textarea({ className, ...rest }: React.ComponentProps<"textarea">) {
  // Inside a `Field`: its id, its hint and error ids, and whether it is wrong.
  const props = useFieldControl(rest)
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-md border border-border bg-control px-3 py-2 text-base shadow-edge focus-ring transition-[background-color,border-color,color] duration-fast placeholder:text-muted-foreground hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/40 aria-invalid:hover:border-destructive sm:text-body",
        className,
        "max-sm:text-base pointer-coarse:text-base",
      )}
      {...props}
    />
  )
}

export { Textarea }
