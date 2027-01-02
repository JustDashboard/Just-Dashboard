"use client"

import { useReactFlow, useStore } from "@xyflow/react"
import {
  Fullscreen,
  FullscreenClose,
  Minus,
  Plus,
  RotateCounterClockwise,
  SidebarRightClose,
  SidebarRightOpen,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import { motionMs } from "@/lib/motion"
import { IconAction } from "@/components/icon-action"
import { Button } from "@/components/ui/button"

/**
 * The zoom bar gets the canvas's one live blur. On a phone, even sideways,
 * the tabs and Search already use both. Secondary tools stay solid everywhere.
 */
export const CANVAS_GLASS =
  "glass-bar phone-screen:before:[box-shadow:var(--glass-rim-inset)] phone-screen:before:[backdrop-filter:none] phone-screen:before:[-webkit-backdrop-filter:none] phone-screen:before:[background:var(--glass-bar-solid)_border-box]"

/**
 * The ground of a control that floats on a canvas: the zoom bar, the
 * inspector and full-screen toggles on the right. A glass capsule, since the
 * picture runs on under it, and what is pressed in it is round.
 * On touch each action needs its own slot. The press boxes of the 28px
 * faces otherwise reach into the next action on both sides.
 */
export const FLOAT = cn(
  CANVAS_GLASS,
  "absolute flex items-center gap-0.5 rounded-full p-1 [&>button]:rounded-full pointer-coarse:[&>button]:size-11",
)

/** The same pair on both maps and a database's diagram. */
export function CanvasViewControls({
  inspecting,
  onInspector,
  full,
  onFullscreen,
  className,
}: {
  inspecting: boolean
  onInspector: () => void
  full: boolean
  onFullscreen: () => void
  className?: string
}) {
  return (
    <div data-glass="solid" className={cn(FLOAT, "top-3 right-3", className)}>
      <IconAction
        label={inspecting ? "Hide the inspector (I)" : "Show the inspector (I)"}
        aria-pressed={inspecting}
        className="size-7"
        onClick={onInspector}
      >
        {inspecting ? <SidebarRightClose /> : <SidebarRightOpen />}
      </IconAction>
      <IconAction
        label={full ? "Leave full screen" : "Full screen"}
        aria-pressed={full}
        className="size-7"
        onClick={onFullscreen}
      >
        {full ? <FullscreenClose /> : <Fullscreen />}
      </IconAction>
    </div>
  )
}

/**
 * A press's zoom: glided, or at once when motion is reduced or paused. Asked
 * at the press, as the zoom keys ask, since a duration handed to the library
 * is not CSS and the root rule cannot reach it.
 */
const zoomStep = () => ({ duration: motionMs(150) })

/**
 * The bar at the foot of a canvas — the server's map, a database's diagram:
 * out, how far in the picture is drawn (pressed, the real size), in, Fit,
 * whatever the canvas adds (`extra`: the map's All), and — while something has
 * been moved — Tidy, putting everything back where the layout would.
 *
 * A whiteboard in this product is zoomed and fitted from this one place, and
 * where the reader is in the picture is said by the percentage rather than
 * by a second, smaller picture (`canvas-move.ts` has how it moves). The two
 * canvases drew it line for line apart; only the diagram named the
 * percentage to a screen reader.
 */
export function CanvasZoom({
  onFit,
  onTidy,
  tidyLabel = "Tidy: lay everything out again",
  extra,
  slot,
  className,
}: {
  onFit: () => void
  /** Only while something has been moved: with nothing to put back it would be noise. */
  onTidy?: () => void
  tidyLabel?: string
  extra?: React.ReactNode
  slot?: string
  className?: string
}) {
  const flow = useReactFlow()
  const percent = useStore((state) => Math.round(state.transform[2] * 100))
  return (
    <div data-slot={slot} className={cn(FLOAT, "bottom-3 left-3", className)}>
      <IconAction label="Zoom out" className="size-7" onClick={() => void flow.zoomOut(zoomStep())}>
        <Minus />
      </IconAction>
      <Button
        size="xs"
        variant="ghost"
        title="Back to the real size (Ctrl 0)"
        aria-label={`Zoom ${percent}%: back to the real size`}
        className="numeric h-7 min-w-12 px-1.5 text-hint"
        onClick={() => void flow.zoomTo(1, zoomStep())}
      >
        {percent}%
      </Button>
      <IconAction label="Zoom in" className="size-7" onClick={() => void flow.zoomIn(zoomStep())}>
        <Plus />
      </IconAction>
      <Button
        size="xs"
        variant="ghost"
        title="Fit the picture to the canvas (F)"
        className="h-7 px-2 text-hint"
        onClick={onFit}
      >
        Fit
      </Button>
      {extra}
      {onTidy && (
        <IconAction label={tidyLabel} className="size-7" onClick={onTidy}>
          <RotateCounterClockwise />
        </IconAction>
      )}
    </div>
  )
}

/** A word on the zoom bar beside Fit: the map's All. */
export function CanvasZoomWord({
  onClick,
  title,
  children,
}: {
  onClick: () => void
  title?: string
  children: React.ReactNode
}) {
  return (
    <Button
      size="xs"
      variant="ghost"
      title={title}
      className="h-7 px-2 text-hint"
      onClick={onClick}
    >
      {children}
    </Button>
  )
}
