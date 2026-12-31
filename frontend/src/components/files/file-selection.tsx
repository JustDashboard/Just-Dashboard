"use client"

import { Check } from "@/components/icons"
import { hitAreaClasses } from "@/components/ui/button"
import { cn } from "@/lib/utils"

// File rows have a controlled two-state selection, never a form value or the
// select-all control's mixed state. A native button keeps the same checkbox
// keyboard/accessibility contract without a form-control tree for every file.
export function FileSelection({
  checked,
  onCheckedChange,
  className,
  ...props
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
} & Omit<React.ComponentProps<"button">, "onChange">) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      data-slot="checkbox"
      data-state={checked ? "checked" : "unchecked"}
      className={cn(
        "peer grid size-4 shrink-0 place-content-center rounded-sm border border-border-strong bg-control focus-ring transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-signal data-[state=checked]:bg-signal data-[state=checked]:text-signal-foreground",
        hitAreaClasses,
        className,
      )}
      onClick={() => onCheckedChange(!checked)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.preventDefault()
      }}
      {...props}
    >
      {checked && <Check className="size-3.5" />}
    </button>
  )
}
