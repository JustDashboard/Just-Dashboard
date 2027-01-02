"use client"

import { IconAction } from "@/components/icon-action"
import { Minus, Plus } from "@/components/icons"
import { Input } from "@/components/ui/input"

export function validWorkers(value: string, minimum: 1 | 2) {
  const count = Number(value)
  return Number.isInteger(count) && count >= minimum && count <= 128
}

/** Starting a new cluster requires two workers. An existing cluster may
 * scale down to one. Keep an unfinished number editable in both dialogs. */
export function WorkerCount({
  value,
  onChange,
  minimum,
  disabled,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "value" | "onChange"> & {
  value: string
  onChange: (value: string) => void
  minimum: 1 | 2
}) {
  const count = Number(value)
  const step = (by: number) => {
    onChange(String(Math.max(minimum, Math.min(128, Math.round(count) + by))))
  }
  return (
    <div className="flex compact-toolbar min-w-0 items-center justify-center gap-2">
      <IconAction
        label="One worker fewer"
        size="icon"
        variant="outline"
        disabled={disabled || count <= minimum}
        onClick={() => step(-1)}
      >
        <Minus className="size-4" />
      </IconAction>
      <Input
        type="number"
        min={minimum}
        max={128}
        inputMode="numeric"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="numeric min-w-0 [appearance:textfield] px-1 text-center font-mono [&::-webkit-inner-spin-button]:appearance-none"
        {...props}
      />
      <IconAction
        label="One worker more"
        size="icon"
        variant="outline"
        disabled={disabled || count >= 128}
        onClick={() => step(1)}
      >
        <Plus className="size-4" />
      </IconAction>
    </div>
  )
}
