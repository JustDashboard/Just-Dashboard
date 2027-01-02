"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Toggle as TogglePrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { hitAreaClasses } from "@/components/ui/button"

const toggleVariants = cva(
  // `Button`'s rules: a body-size label, a capsule, and the height as
  // `--control-h` with a coarse step per size, so a caller's own `h-*` still
  // wins at every pointer. The compact size takes the hit area the compact
  // button does. On, it is the chosen fill laid over its own face, as a
  // pressed button is.
  "inline-flex h-(--control-h) min-w-(--control-h) items-center justify-center gap-2 rounded-full text-body font-medium whitespace-nowrap focus-ring transition-[background-color,border-color,color,box-shadow] duration-fast hover:bg-fill active:bg-fill-active disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive data-[state=on]:bg-[linear-gradient(var(--chosen)_0_0)] data-[state=on]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline:
          "border border-transparent bg-fill shadow-rim hover:bg-fill-hover contrast-more:border-border",
      },
      size: {
        default: "px-2 [--control-h:2.25rem] pointer-coarse:[--control-h:2.75rem]",
        sm: `px-1.5 [--control-h:2rem] pointer-coarse:[--control-h:2.5rem] [&_svg:not([class*='size-'])]:size-3.5 ${hitAreaClasses}`,
        lg: "px-2.5 [--control-h:2.5rem] pointer-coarse:[--control-h:3rem]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
)

function Toggle({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof TogglePrimitive.Root> & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Toggle, toggleVariants }
