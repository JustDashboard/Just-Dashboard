"use client"

import {
  ChevronLeft,
  ChevronRight,
  Link as LinkIcon,
  MagnifyingGlassMinus,
} from "@/components/icons"
import { clockAt, dayAt, minuteAt } from "@/lib/format"
import { copyText } from "@/lib/clipboard"
import { notify } from "@/lib/toast"
import { RANGES, windowLabel, type MetricsWindow, type RangeSpec } from "@/lib/metrics/range"
import type { WindowControls } from "@/hooks/use-metrics-window"
import { IconAction } from "@/components/icon-action"
import { WindowPicker } from "@/components/window-picker"

/**
 * Chooses the window the charts cover.
 *
 * "Live" is kept as an option rather than made the only one: at two seconds a
 * sample it shows detail no stored series can, and it is the right view when
 * you are watching something happen right now. It is simply the wrong default
 * for a page you open to find out what happened while you were not here.
 *
 * The pan and zoom-out controls appear only once a window has been dragged.
 * A named range is anchored to the present and panning it would silently turn
 * "1h" into a fixed hour that no longer follows the clock.
 */
export function RangePicker({
  controls,
  ranges = RANGES,
  fill,
}: {
  controls: WindowControls
  fill?: boolean
  /** Narrower list for charts with no live feed to offer. */
  ranges?: RangeSpec[]
}) {
  const { window: win, zoomed, setRange, zoomOut, pan } = controls

  return (
    <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1.5">
      {zoomed && (
        <>
          <span className="numeric rounded-full bg-chosen px-2.5 py-1 text-hint font-medium text-foreground">
            {windowLabel(win)} window
          </span>
          <IconAction
            size="icon-sm"
            variant="ghost"
            label="Earlier"
            className="text-muted-foreground"
            onClick={() => pan(-0.5)}
          >
            <ChevronLeft className="size-4" />
          </IconAction>
          <IconAction
            size="icon-sm"
            variant="ghost"
            label="Later"
            className="text-muted-foreground"
            onClick={() => pan(0.5)}
          >
            <ChevronRight className="size-4" />
          </IconAction>
          <IconAction
            label="Zoom out"
            tooltip="Back to the previous window"
            className="text-muted-foreground"
            onClick={zoomOut}
          >
            <MagnifyingGlassMinus className="size-4" />
          </IconAction>
          {/* The span is already in the address bar (see `useMetricsWindow`);
              this is the affordance that says so. */}
          <IconAction
            label="Copy link to this window"
            tooltip="Copy a link to exactly this span"
            className="text-muted-foreground"
            onClick={() => copyWindowLink()}
          >
            <LinkIcon className="size-4" />
          </IconAction>
        </>
      )}
      <WindowPicker
        label="Chart time range"
        fill={fill}
        value={zoomed ? "" : win.key}
        windows={ranges.map(({ key, label }) => ({ value: key, label }))}
        onChange={setRange}
        onReselect={setRange}
      />
    </div>
  )
}

async function copyWindowLink() {
  if (await copyText(globalThis.location.href))
    notify.success("Link copied", { description: "It opens the charts on this exact span." })
}

/**
 * The span on screen, for the caption under a zoomed set of charts, on the
 * charts' own clock. A day named once is not named again, and the seconds are
 * there while the span is short enough for them to tell its ends apart.
 */
export function windowSpanNote(win: MetricsWindow): string | null {
  if (win.from === undefined || win.to === undefined) return null
  const [from, to] = [new Date(win.from), new Date(win.to)]
  const at = win.to - win.from < 5 * 60_000 ? clockAt : minuteAt
  const sameDay = from.toDateString() === to.toDateString()
  return `${dayAt(from)}, ${at(from)} → ${sameDay ? "" : `${dayAt(to)}, `}${at(to)}`
}

/** A zoomed window names both ends beside the duration in the picker. */
export function windowPhrase(win: MetricsWindow, live: boolean): string {
  const zoomed = windowSpanNote(win)
  if (!live && zoomed) return zoomed
  return live
    ? "Last 5 minutes"
    : {
        live: "Last 5 minutes",
        "1h": "Last hour",
        "6h": "Last 6 hours",
        "24h": "Last 24 hours",
        "7d": "Last 7 days",
      }[win.key]
}
