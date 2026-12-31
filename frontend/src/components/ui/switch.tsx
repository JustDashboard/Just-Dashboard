"use client"

import * as React from "react"
import { Switch as SwitchPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { useFieldControl } from "@/components/form"
import { hitAreaClasses } from "@/components/ui/button"

/**
 * A switch is a 22px capsule, 14 in its small size, and the finger that
 * presses it is not: the press box around it is 24px under a mouse and 44px
 * under a finger, so a switch standing alone (the Users page's "can sign in",
 * a gateway card's toggle) is as easy to hit as one inside a row that takes
 * the tap.
 *
 * The thumb is an oval and always white: where it stands says on or off, and
 * the track's blue says it again. The off track is a grey that parts from its
 * group by 3:1. The clear edge is what forced colours and a reader who asks
 * for more contrast draw.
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
        "peer group/switch inline-flex shrink-0 items-center rounded-full border border-transparent p-px focus-ring transition-[background-color,border-color] duration-base disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive contrast-more:border-border-strong",
        "data-[size=default]:h-5.5 data-[size=default]:w-10 data-[size=sm]:h-3.5 data-[size=sm]:w-6.5",
        "data-[state=checked]:bg-switch-on data-[state=unchecked]:bg-switch-off",
        "forced-colors:forced-color-adjust-none data-[state=checked]:forced-colors:border-[Highlight] data-[state=checked]:forced-colors:bg-[Highlight] data-[state=unchecked]:forced-colors:border-[ButtonText] data-[state=unchecked]:forced-colors:bg-[Canvas]",
        hitAreaClasses,
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none block rounded-full bg-signal-foreground transition-transform duration-base ease-snappy forced-colors:bg-[ButtonText] data-[state=checked]:forced-colors:bg-[HighlightText]",
          "group-data-[size=default]/switch:h-4.5 group-data-[size=default]/switch:w-6 group-data-[size=sm]/switch:h-2.5 group-data-[size=sm]/switch:w-4",
          "group-data-[size=default]/switch:data-[state=checked]:translate-x-3 group-data-[size=sm]/switch:data-[state=checked]:translate-x-1.5",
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
