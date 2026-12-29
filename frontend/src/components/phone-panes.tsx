"use client"

import { useState } from "react"
import { IconAction } from "@/components/icon-action"
import { ArrowLeft } from "@/components/icons"
import { useStackOccupant } from "@/components/dock"
import { useShortTouch } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"

/**
 * One pane at a time on a phone.
 *
 * Side by side columns are not smaller columns on a phone: stacked, a
 * workspace was short scrolling boxes inside a scrolling page, none tall
 * enough to use — the Logs page gave its sources a 173px box and started the
 * console four fifths of the way down the screen. So a page with several
 * panels shows one, the whole height of the screen, and a bar along the foot
 * picks which, the way a phone app's does. What a row opens is a page of its
 * own, with the bar out of its way and a back arrow in its head.
 *
 * The Git workspace drew this first and the assistant copied it; both are on
 * these parts now, and so are Logs and the network tools. A page keeps its
 * own state for which pane is shown — Git's is its tabs, the assistant's is
 * three words — and hands the parts three things:
 *
 * - `paneShown(shown, until)` on each pane: out of the way below the break
 *   while it is not the one picked, untouched from the break up, where the
 *   panes sit side by side as they always did.
 * - `PaneBar` at the foot of the frame, hidden from the break up and left
 *   out while a detail page is open.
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
  /** The glyph over the word, drawn at 20px. */
  icon: React.ReactNode
  /** How many are waiting there, on the glyph's shoulder; nothing at zero. */
  count?: number
  /** The count's ground, in the colour of what it counts. */
  countClassName?: string
}

/**
 * Each stop is normally 56px tall. On a short touch screen, let the
 * glyph sit beside the word from 512px. The breakpoint follows the
 * screen, so enlarged text cannot turn the bar into two 56px rows.
 * It keeps clear of the home indicator and hides from the break up.
 *
 * It is a `nav` of buttons, and the stop on screen is `aria-current="page"`:
 * on a phone each pane is a page of its own, the way an app's bottom bar
 * moves between them. It used to claim to be a tab list without behaving as
 * one — no arrow keys, no panels it named — so a screen reader announced a
 * widget that did not answer the keys it promised. Each stop is a Tab stop,
 * as a bar of buttons is.
 *
 * It is a bar in the bottom stack (`components/dock.tsx`), measured as it
 * draws: a dock — the held remote sessions, the assistant's conversations —
 * rises above the stops at either height, and so do toasts and
 * the shell's scroll padding. From the break up it is not drawn, measures
 * nothing, and the stack is as it was.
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
  const [element, setElement] = useState<HTMLElement | null>(null)
  const short = useShortTouch()
  useStackOccupant(element, "bar")
  return (
    <nav
      ref={setElement}
      aria-label={label}
      data-slot="pane-bar"
      className={cn(
        "@container/panes shrink-0 border-t border-hairline bg-surface-header pb-[env(safe-area-inset-bottom)]",
        until !== "measured" && FROM[until],
        className,
      )}
    >
      <div
        className={cn(
          "grid @max-2xs/panes:compact-toolbar",
          short && "@pane-row/panes:compact-toolbar",
        )}
        style={{ gridTemplateColumns: `repeat(${stops.length}, minmax(0, 1fr))` }}
      >
        {stops.map((stop) => {
          const selected = stop.key === active
          const count = stop.count ?? 0
          return (
            <button
              key={stop.key}
              type="button"
              aria-current={selected ? "page" : undefined}
              // The count is beside the name, not in it: a stop is found by
              // its word whether or not anything is waiting there.
              aria-description={count > 0 ? `${count}` : undefined}
              onClick={() => onPick(stop.key)}
              className={cn(
                "flex h-14 min-w-0 flex-col items-center justify-center gap-1 focus-ring-inset transition-colors active:bg-menu-hover active:duration-0 @max-2xs/panes:h-auto @max-2xs/panes:min-h-14 @max-2xs/panes:py-1.5",
                short &&
                  "@pane-row/panes:h-[max(44px,1.5rem)]! @pane-row/panes:min-h-[44px]! @pane-row/panes:flex-row @pane-row/panes:py-0!",
                selected ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "relative flex shrink-0 [&_svg]:size-5",
                  short && count > 0 && "@pane-row/panes:mr-2",
                  selected && "text-brand",
                )}
              >
                {stop.icon}
                {count > 0 && (
                  <span
                    className={cn(
                      "numeric absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-sm px-1 text-micro font-semibold text-background",
                      short &&
                        "@pane-row/panes:h-auto @pane-row/panes:min-h-4 @pane-row/panes:leading-none",
                      stop.countClassName,
                    )}
                  >
                    {count > 99 ? "99+" : count}
                  </span>
                )}
              </span>
              <span className="max-w-full truncate px-1 text-hint font-medium @max-2xs/panes:px-0.5">
                {stop.label}
              </span>
            </button>
          )
        })}
      </div>
    </nav>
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
