"use client"

import * as React from "react"
import { Switch as SwitchPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { useFieldControl } from "@/components/form"
import { hitAreaClasses } from "@/components/ui/button"

/**
 * A switch is an 18px track, and the finger that presses it is not: the
 * press box around it is 24px under a mouse and 44px under a finger, so a
 * switch standing alone (the Users page's "can sign in", a gateway card's
 * toggle) is as easy to hit as one inside a row that takes the tap.
 *
 * No drop shadow; an unchecked switch uses `--control` under
 * `--border-strong` with a muted knob, and a checked switch takes Just Hub's
 * `--signal` track with a dark `--signal-foreground` knob.
 *
 * Inside a `Field` it is the field's control, as an `Input` is: named by the
 * label, described by the hint and the error, and invalid with the error.
 */
function Switch({
  className,
  size = "default",
  ...rest
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default"
}) {
  const props = fieldMember(rest, useFieldControl(rest))
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch inline-flex shrink-0 items-center rounded-full border focus-ring transition-[background-color,border-color] duration-fast disabled:cursor-not-allowed disabled:opacity-50 data-[size=default]:h-[1.15rem] data-[size=default]:w-8 data-[size=sm]:h-3.5 data-[size=sm]:w-6 data-[state=checked]:border-signal data-[state=checked]:bg-signal data-[state=unchecked]:border-border-strong data-[state=unchecked]:bg-control data-[state=unchecked]:hover:bg-control-hover",
        hitAreaClasses,
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none block rounded-full ring-0 transition-[transform,background-color] duration-base ease-arrive group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 data-[state=checked]:translate-x-[calc(100%-2px)] data-[state=checked]:bg-signal-foreground data-[state=unchecked]:translate-x-0 data-[state=unchecked]:bg-muted-foreground",
        )}
      />
    </SwitchPrimitive.Root>
  )
}

/**
 * A switch with a name of its own (`aria-label`, `aria-labelledby`) is
 * beside the field's label rather than named by it — "On" against the
 * question the label asks: it keeps the field's hint and error but not the
 * field's id, so the label is not pointed at a control that names itself.
 */
function fieldMember<P extends { id?: string; "aria-label"?: string; "aria-labelledby"?: string }>(
  own: P,
  wired: P,
): P {
  return own.id === undefined && (own["aria-label"] || own["aria-labelledby"])
    ? { ...wired, id: undefined }
    : wired
}

export { Switch }
