"use client"

import { useState } from "react"
import { useNow } from "@/hooks/use-now"
import { duration } from "@/lib/format"
import { Spinner } from "@/components/loading"
import { Button } from "@/components/ui/button"

/**
 * A scan in flight: how long it has run, and the way out of it. A scan is
 * allowed a minute, and a spinner with no clock and no way out of it is
 * indistinguishable from a page that has hung.
 */
export function ScanProgress({
  message,
  onCancel,
}: {
  message: string
  onCancel: (seconds: number) => void
}) {
  const [started] = useState(() => Date.now())
  const now = useNow(1000)
  const seconds = Math.max(0, Math.floor((now - started) / 1000))
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <p className="flex min-w-0 items-center gap-2 text-body text-muted-foreground">
        <Spinner className="size-3.5 shrink-0" />
        <span className="min-w-0 wrap-anywhere">
          {message} <span className="numeric">{duration(seconds)}</span>
        </span>
      </p>
      <Button
        type="button"
        className="shrink-0"
        variant="outline"
        size="xs"
        onClick={() => onCancel(seconds)}
      >
        Cancel
      </Button>
    </div>
  )
}
