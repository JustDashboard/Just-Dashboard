"use client"

import * as React from "react"
import { Check, Minus } from "@/components/icons"
import { Checkbox as CheckboxPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { useFieldControl } from "@/components/form"
import { hitAreaClasses } from "@/components/ui/button"

/**
 * A 16px box with a 24px press box under a mouse and 44px under a finger, so
 * a checkbox in a table's first column is a target rather than a speck. Empty,
 * it is a small field: the same fill and soft edge, which the pointer and the
 * keyboard draw in full. Ticked, it is the command's blue under a white mark.
 *
 * Inside a `Field` it is described by the field's hint and error and is
 * invalid with the error. It never takes the field's id: boxes come in runs —
 * the tables a dump holds, the methods a site allows — each named by its own
 * words, and the field's id on every one of them would be one id on many
 * elements and the field's label pointing at the first. A lone box names
 * itself with its own `id` and label.
 *
 * Mixed (`checked="indeterminate"`, the box over a list that holds some of
 * it chosen) is filled as a checked box is and draws a minus. It drew the
 * same tick as "all chosen" with only the fill missing, so the box that
 * chooses every row said "every row" while three of fourteen were.
 */
function Checkbox({ className, ...rest }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  const props = { ...useFieldControl(rest), id: rest.id }
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer group/checkbox size-4 shrink-0 rounded-check border border-field-edge bg-field focus-ring transition-[background-color,border-color] duration-fast hover:border-field-edge-hover focus-visible:border-field-edge-hover disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive",
        "data-[state=checked]:border-transparent data-[state=checked]:bg-command data-[state=checked]:text-brand-foreground data-[state=checked]:hover:bg-command-hover data-[state=indeterminate]:border-transparent data-[state=indeterminate]:bg-command data-[state=indeterminate]:text-brand-foreground data-[state=indeterminate]:hover:bg-command-hover",
        hitAreaClasses,
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none"
      >
        <Check
          data-mark="check"
          className="size-3.5 group-data-[state=indeterminate]/checkbox:hidden"
        />
        <Minus data-mark="mixed" className="size-3.5 group-data-[state=checked]/checkbox:hidden" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
