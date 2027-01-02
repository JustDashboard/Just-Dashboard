"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { IconAction } from "@/components/icon-action"
import { ArrowLeft } from "@/components/icons"
import { StatusDot } from "@/components/status-dot"
import { trackClasses, useChosenFace } from "@/components/ui/chosen-face"
import { scrollBehavior } from "@/lib/motion"
import { cn } from "@/lib/utils"

/**
 * One pane at a time on a phone.
 *
 * Side by side columns are not smaller columns on a phone: stacked, a
 * workspace was short scrolling boxes inside a scrolling page, none tall
 * enough to use — the Logs page gave its sources a 173px box and started the
 * console four fifths of the way down the screen. So a page with several
 * panels shows one, the whole height that is left, and a switcher under the
 * page's head picks which: the foot of a phone belongs to the product's tabs,
 * and two bars there would be two answers to "where am I". What a row opens is
 * a page of its own, with the switcher out of its way and a back arrow in its
 * head.
 *
 * A page keeps its own state for which pane is shown — Git's is its tabs, the
 * assistant's is three words — and hands the parts three things:
 *
 * - `paneShown(shown, until)` on each pane: out of the way below the break
 *   while it is not the one picked, untouched from the break up, where the
 *   panes sit side by side as they always did.
 * - `PaneBar` beside the panes, hidden from the break up and left out while a
 *   detail page is open.
 * - `PaneBack` in the head of a detail page.
 *
 * The frame that holds them is held to the window below the break (`<Page
 * fill>`), or the pane has no height to be the whole of.
 */

/** A tool beside page navigation measures its own space for two columns. */
export type PaneBreak = "md" | "lg" | "tool" | "editor"

// Whole class names: Tailwind reads the source, and cannot see one assembled
// from a variable.
const BELOW: Record<PaneBreak, string> = {
  md: "max-md:hidden",
  lg: "max-lg:hidden",
  tool: "@max-split/tool:hidden",
  editor: "max-lg:hidden @max-4xl/editor:hidden",
}
const FROM: Record<PaneBreak, string> = {
  md: "md:hidden",
  lg: "lg:hidden",
  tool: "@split/tool:hidden",
  editor: "lg:@4xl/editor:hidden",
}

/** The class of a pane: nothing while it is the one shown, hidden below the break while it is not. */
export function paneShown(shown: boolean, until: PaneBreak = "lg"): string | undefined {
  return shown ? undefined : BELOW[until]
}

export type PaneStop<K extends string> = {
  key: K
  label: string
  /** The glyph before the word, where the switcher has the room. */
  icon: React.ReactNode
  /** How many are waiting there, after the word; nothing at zero. */
  count?: number
  /** The ground of the dot before the count, in the colour of what it counts. */
  countClassName?: string
}

/**
 * A place in the page above the panes, for a switcher a page names after them.
 * The panes are the first child of the same column that takes the height left
 * over, so what stands before them is the page's head. A host of no box of its
 * own keeps the switcher in that place for the eye, the Tab key and a screen
 * reader alike, where `order` would move it for the eye alone.
 */
function useSeatAbovePanes() {
  const drawn = useRef<HTMLElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    // Where the page wrote it: it is drawn there once, and never painted.
    const column = drawn.current?.parentElement
    if (!column) return
    const seat = document.createElement("div")
    seat.style.display = "contents"
    const place = () => {
      const panes = Array.from(column.children).find(
        (child) => child !== seat && Number(getComputedStyle(child).flexGrow) > 0,
      )
      const before = panes ?? column.firstElementChild
      if (before !== seat && seat.nextElementSibling !== before) column.insertBefore(seat, before)
    }
    place()
    setHost(seat)
    // A notice that arrives, or a pane drawn afresh, can land on the wrong side.
    const children = new MutationObserver(place)
    children.observe(column, { childList: true })
    return () => {
      children.disconnect()
      seat.remove()
    }
  }, [])
  return { drawn, host }
}

/**
 * The switcher: one capsule track the width of the page, and the pane on screen
 * as the lighter part of it. Words, with the glyph beside them once every stop
 * has the room; stops that do not fit scroll inside the track, and the one
 * picked is brought into it.
 *
 * It is a `nav` of buttons, and the stop on screen is `aria-current="page"`:
 * on a phone each pane is a page of its own. Each stop is a Tab stop, as a bar
 * of buttons is; nothing here claims to be a tab list, whose arrow keys and
 * named panels it does not have.
 */
export function PaneBar<K extends string>({
  label,
  stops,
  active,
  onPick,
  until = "lg",
  className,
}: {
  /** What the bar moves between, for whoever cannot see it: "Repository". */
  label: string
  stops: PaneStop<K>[]
  /** The stop whose pane is shown; none while a page outside the bar is. */
  active: K | undefined
  onPick: (key: K) => void
  /** A measured workbench only mounts the bar when its columns no longer fit. */
  until?: PaneBreak | "measured"
  className?: string
}) {
  const { drawn, host } = useSeatAbovePanes()
  const bar = (
    <nav
      ref={host ? undefined : drawn}
      aria-label={label}
      data-slot="pane-bar"
      className={cn(
        // A phone on its side keeps the rows of the pane, not the air over them.
        "@container/panes shrink-0 px-[var(--page-inset,min(1.25rem,20px))] py-1.5 [@media(height<30rem)]:py-0",
        until !== "measured" && FROM[until],
        className,
      )}
    >
      <PaneTrack stops={stops} active={active} onPick={onPick} />
    </nav>
  )
  return host ? createPortal(bar, host) : bar
}

function centre(stop: HTMLElement) {
  const track = stop.parentElement
  const left = stop.offsetLeft - ((track?.clientWidth ?? 0) - stop.offsetWidth) / 2
  track?.scrollTo({ left, behavior: scrollBehavior() })
}

function PaneTrack<K extends string>({
  stops,
  active,
  onPick,
}: {
  stops: PaneStop<K>[]
  active: K | undefined
  onPick: (key: K) => void
}) {
  const track = useRef<HTMLDivElement>(null)
  const face = useChosenFace(track, "[aria-current]", { onMeasure: centre })
  return (
    <div
      ref={track}
      className={cn(trackClasses, "flex h-11 [scrollbar-width:none] overflow-x-auto p-0.5")}
    >
      {face}
      {stops.map((stop) => {
        const count = stop.count ?? 0
        return (
          <button
            key={stop.key}
            type="button"
            aria-current={stop.key === active ? "page" : undefined}
            // The count is beside the name, not in it: a stop is found by
            // its word whether or not anything is waiting there.
            aria-description={count > 0 ? `${count}` : undefined}
            onClick={() => onPick(stop.key)}
            className="relative flex min-w-max flex-1 items-center justify-center gap-1.5 rounded-full px-[min(0.75rem,12px)] text-body font-medium text-muted-foreground focus-ring-inset transition-colors after:absolute after:inset-x-0 after:-inset-y-0.5 active:opacity-60 aria-[current]:text-foreground forced-colors:aria-[current]:text-[HighlightText] forced-colors:aria-[current]:forced-color-adjust-none forced-colors:aria-[current]:[--ring:HighlightText]"
          >
            <span aria-hidden className="hidden @pane-row/panes:flex [&_svg]:size-4">
              {stop.icon}
            </span>
            {stop.label}
            {count > 0 && (
              <span aria-hidden className="numeric flex items-center gap-1 text-hint">
                <StatusDot className={stop.countClassName ?? "bg-current"} />
                {count > 99 ? "99+" : count}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

/**
 * The way out of a page a row opened: an arrow in its head, where a phone's
 * back is. From the break up the same page is a column with a close button
 * of its own, and this is not drawn.
 */
export function PaneBack({
  ref,
  label = "Back to the list",
  onClick,
  until = "lg",
  className,
}: {
  ref?: React.Ref<HTMLButtonElement>
  label?: string
  onClick: () => void
  until?: PaneBreak
  className?: string
}) {
  return (
    <IconAction
      ref={ref}
      size="icon-sm"
      variant="ghost"
      className={cn(
        "-ml-1 shrink-0 text-muted-foreground hover:text-foreground",
        FROM[until],
        className,
      )}
      label={label}
      onClick={onClick}
    >
      <ArrowLeft className="size-4" />
    </IconAction>
  )
}
