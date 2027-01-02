import { Slot } from "radix-ui"
import { ArrowLeft } from "@/components/icons"

/** Let each list supply its own native Back control and keyboard model. */
export function DestinationHeader({ title, back }: { title: string; back: React.ReactElement }) {
  return (
    <div className="flex min-h-[52px] shrink-0 items-center gap-1 border-b border-hairline bg-surface-header px-1">
      <Slot.Root aria-label="Back" className="size-11 shrink-0 justify-center p-0">
        <Slot.Slottable>{back}</Slot.Slottable>
        <ArrowLeft aria-hidden className="size-5" />
      </Slot.Root>
      <span
        className="min-w-0 flex-1 truncate pr-3 text-title font-semibold text-foreground"
        title={title}
      >
        {title}
      </span>
    </div>
  )
}
