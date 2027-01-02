"use client"

import { Button } from "@/components/ui/button"
import { useClock } from "@/hooks/use-now"
import { clockAt, duration } from "@/lib/format"
import { askAgain, useAwaitedReadings } from "@/lib/remembered"

/**
 * "Try again" for a page that stands on what it remembers: asks the server now for everything that
 * waits for it, and says so until each of them has been heard of. Where the server has told all of
 * them how long to wait, a press would ask for nothing, so the button counts that down instead.
 *
 * It is not `pending`, which disables a button and with that drops the focus that pressed it. Who
 * asked by keyboard may have to ask once more.
 */
export function AskAgain(props: Pick<React.ComponentProps<typeof Button>, "size" | "className">) {
  const { asking = false, againAt = 0 } = useAwaitedReadings() ?? {}
  const left = useClock((now) => Math.max(0, Math.ceil((againAt - now) / 1000)), 1000, againAt > 0)
  const idle = asking || left > 0
  return (
    <Button
      type="button"
      variant="outline"
      aria-busy={asking || undefined}
      aria-disabled={idle || undefined}
      onClick={() => {
        if (!idle) askAgain()
      }}
      {...props}
    >
      {asking ? "Asking…" : left === 0 ? "Try again" : <Later at={againAt} seconds={left} />}
    </Button>
  )
}

/** It stands in a notice that is announced, so the count is drawn and the moment is said. */
function Later({ at, seconds }: { at: number; seconds: number }) {
  return (
    <>
      <span className="sr-only">Try again at {clockAt(at)}</span>
      <span aria-hidden className="tabular-nums">
        Try again in {duration(seconds)}
      </span>
    </>
  )
}
