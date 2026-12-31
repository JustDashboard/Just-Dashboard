"use client"

import { useSyncExternalStore } from "react"
import Link from "@/components/link"
import {
  getCrosshair,
  getServerCrosshair,
  subscribeCrosshair,
  pinCrosshair,
  unpinCrosshair,
} from "@/lib/metrics/crosshair"
import { timestamp } from "@/lib/format"
import { ChevronLeft, ChevronRight } from "@/components/icons"
import { Button } from "@/components/ui/button"

/**
 * The pinned instant and what can be done with it, held at the top of the
 * scroll while a moment is pinned — the chart it was pinned from is usually a
 * screen below the page's top. Nothing at all while no moment is: the
 * sentence that stood here ("Click a chart to pin a moment") was a caption on
 * every visit, and how to pin one is in the page's shortcuts.
 */
export function MomentInspector({
  samples,
  release = "Release moment",
}: {
  samples: { ts: number }[]
  /** The words on the press that lets the moment go: "Back to now" where the moment replaced the present. */
  release?: string
}) {
  const moment = useSyncExternalStore(subscribeCrosshair, getCrosshair, getServerCrosshair)
  if (!moment.pinned || moment.ts === null) return null
  const at = samples.reduce(
    (best, row, index) =>
      Math.abs(row.ts - moment.ts!) < Math.abs(samples[best].ts - moment.ts!) ? index : best,
    0,
  )
  const query = new URLSearchParams({
    source: "journal:",
    mode: "search",
    since: new Date(moment.ts - 60000).toISOString(),
    until: new Date(moment.ts + 60000).toISOString(),
  })
  return (
    <div
      data-slot="moment-inspector"
      // It floats over what scrolls under it, so it is the floating bar. A
      // phone's has two rows: the moment with its two steps, then what to do
      // with it.
      className="glass-bar sticky top-2 z-sticky flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl py-1.5 pr-1.5 pl-4 sm:w-fit sm:max-w-full"
    >
      <span className="flex min-w-0 flex-wrap items-center gap-1 max-sm:w-full">
        <span role="status" className="numeric mr-auto text-hint sm:mr-2">
          Pinned {timestamp(new Date(moment.ts).toISOString())}
        </span>
        <Button
          size="xs"
          variant="ghost"
          disabled={at <= 0 || !samples.length}
          onClick={() => pinCrosshair(samples[at - 1].ts)}
        >
          <ChevronLeft aria-hidden className="sm:hidden" />
          <span className="max-sm:sr-only">Previous sample</span>
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={!samples.length || at >= samples.length - 1}
          onClick={() => pinCrosshair(samples[at + 1].ts)}
        >
          <ChevronRight aria-hidden className="sm:hidden" />
          <span className="max-sm:sr-only">Next sample</span>
        </Button>
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1 max-sm:-ml-2 max-sm:w-full max-sm:justify-between">
        <Button size="xs" variant="outline" asChild>
          <Link href={`/logs?${query}`}>Logs around this moment</Link>
        </Button>
        <Button size="xs" variant="ghost" onClick={unpinCrosshair}>
          {release}
        </Button>
      </span>
    </div>
  )
}
