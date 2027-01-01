"use client"

import { Button } from "@/components/ui/button"
import { askAgain, useAwaitedReadings } from "@/lib/remembered"

/**
 * "Try again" for a page that stands on what it remembers: asks the server now for everything that
 * waits for it, and says so until each of them has been heard of.
 *
 * It is not `pending`, which disables a button and with that drops the focus that pressed it. Who
 * asked by keyboard may have to ask once more.
 */
export function AskAgain(props: Pick<React.ComponentProps<typeof Button>, "size" | "className">) {
  const asking = useAwaitedReadings()?.asking === true
  return (
    <Button
      type="button"
      variant="outline"
      aria-busy={asking || undefined}
      aria-disabled={asking || undefined}
      onClick={() => {
        if (!asking) askAgain()
      }}
      {...props}
    >
      {asking ? "Asking…" : "Try again"}
    </Button>
  )
}
