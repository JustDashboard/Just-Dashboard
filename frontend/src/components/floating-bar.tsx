"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import { CheckCircle } from "@/components/icons"
import { cn } from "@/lib/utils"
import { STACK_EDGE, useBottomStack, useStackOccupant } from "@/components/dock"
import { StatusDot } from "@/components/status-dot"
import { TextShimmer } from "@/components/ui/text-shimmer"

// The content area beside the rail, which a floating bar centres on. It is in
// the document for the whole life of the shell, so it never needs re-reading.
const subscribe = () => () => {}
const contentArea = () => document.querySelector<HTMLElement>('[data-slot="sidebar-inset"]')
const noContentArea = () => null

/** Where a floating bar is drawn: the content area, once in the browser. */
export function useFloatingBarHost() {
  return useSyncExternalStore(subscribe, contentArea, noContentArea)
}

/** The Save shortcut's keycap. Read once a bar is on screen, which is only ever in the browser. */
export const saveShortcut = () => (/Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘S" : "Ctrl S")

/**
 * The keycap at the end of a bar's primary command; hidden on a phone and while
 * it runs. Its weight is what makes it quieter than the command: white is only
 * just readable on the blue face, so it cannot fade.
 */
export function SaveKey({ hidden }: { hidden?: boolean }) {
  return (
    <kbd
      aria-hidden
      className={cn("ml-0.5 font-sans text-hint font-normal max-sm:hidden", hidden && "hidden")}
    >
      {saveShortcut()}
    </kbd>
  )
}

const WIDTHS = { md: "max-w-xl", lg: "max-w-2xl", xl: "max-w-3xl" } as const

/**
 * The bar that floats at the foot of a settings page while there is something
 * to save: what is unsaved, what saving does, and the commands. The glass is
 * solid above a phone's tabs and Search, which use both live blurs. It sits
 * in the bottom stack (`components/dock.tsx`): the docks rise above it, and
 * the page's scroller stops a focused field short of it, where a field near
 * the foot of a long form used to sit under the bar.
 *
 * It arrives by sliding up, never by fading in: an element below full opacity
 * is where its own blur stops looking, so a fading bar shows the form through
 * itself unblurred until the fade is over.
 *
 * The surface was written three times — the settings save bar, a proxy site's
 * bar with its two saves, a grants strip — and the copies had drifted on
 * width, wrapping and how the note was cut. The logic behind each stays its
 * own; this is what they look like.
 *
 * It is also the bar of what is chosen on a list, which is nothing to save:
 * the Containers page's (`docker/container-bulk.tsx`) draws it with
 * `mark={false}`, its verbs as the commands, `onEscape` letting go, and
 * `announce` saying what is chosen and that a run has started rather than
 * every count on the bar each time a box is pressed.
 *
 * `position="viewport"` (the default) floats over the content area, centred on
 * it; `sticky` holds to the foot of the column it is in, for a column that
 * shares the area with something beside it (a section index).
 */
export function FloatingBar({
  headline,
  note,
  noteWraps = false,
  state = "dirty",
  actions,
  width = "md",
  position = "viewport",
  label = "Save changes",
  mark = true,
  onEscape,
  announce,
}: {
  /** What there is to save: "3 unsaved changes". Shimmers while saving. */
  headline: string
  /** What saving does, or why it cannot be done yet, in one line. */
  note?: React.ReactNode
  /**
   * Draws the whole note, on as many lines as it takes, where it says
   * something the commands beside it do not: what they leave out. A save
   * bar's is one line, cut at its end.
   */
  noteWraps?: boolean
  state?: "dirty" | "saving" | "saved"
  actions?: React.ReactNode
  /** `lg` for a bar with three commands, `xl` for more or for a note beside them. */
  width?: keyof typeof WIDTHS
  position?: "viewport" | "sticky"
  /** The region's name. */
  label?: string
  /**
   * The dot before the headline, which says something is unsaved. Off for a
   * bar that is not about saving: what is chosen on a list is nothing pending.
   */
  mark?: boolean
  /**
   * Escape with the keyboard on the bar. The bar is drawn outside the page's
   * own element (in the content area, over the page), so a page's Escape
   * never hears a key pressed here; a bar that can be let go of says how.
   */
  onEscape?: () => void
  /**
   * What a screen reader is told, in place of the headline and note. The
   * status is polite by default, which suits a save bar whose words change
   * when something is saved; a bar whose counts change at every press, or
   * that counts a run through, says only this, when it changes.
   */
  announce?: string
}) {
  const host = useFloatingBarHost()
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  // A live region that arrives already holding its words is often not read:
  // screen readers hear changes to a region they already know. So it is
  // drawn empty, and its words are set a moment after, and on each change.
  const status = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (announce === undefined) return
    const timer = setTimeout(() => {
      if (status.current) status.current.textContent = announce
    }, 100)
    return () => clearTimeout(timer)
  }, [announce])
  const sticky = position === "sticky"
  // Over a phone's tab bar when both are up, never on it.
  const id = useStackOccupant(frame, "bar", { order: 1, nested: sticky })
  const { bars, occupied, nav } = useBottomStack()
  const lift = bars[id] ?? occupied
  if (!sticky && !host) return null

  // Include the inset in the measured box. Changing only a CSS bottom offset
  // would leave the old clearance in place until the next viewport resize.
  // A tab bar underneath already accounts for the indicator, and a page framed
  // to the window already ends above it (`FRAME_FOOT`): a bar inside the page
  // is lifted only by what is left.
  const under = sticky ? `max(0px, ${lift}px - var(--frame-foot, 0px))` : `${lift}px`
  const bottom = `calc(${under} + var(--bar-gap, ${STACK_EDGE}px))`
  const paddingBottom = `max(0px, var(--safe-bottom) - ${lift}px)`
  const bar = (
    <div
      ref={setFrame}
      data-slot="floating-bar"
      data-glass={nav ? "solid" : undefined}
      style={{ bottom, paddingBottom }}
      className={cn(
        "@container/floating pointer-events-none z-float flex justify-center",
        // On a phone it stands on the tab bar's own edges.
        sticky ? "sticky" : "absolute inset-x-0 px-3 max-sm:px-[min(1.25rem,20px)]",
        !sticky && !lift && "md:[--bar-gap:1.5rem]",
      )}
    >
      <div
        role="region"
        aria-label={label}
        onKeyDown={
          onEscape &&
          ((event) => {
            if (event.key !== "Escape" || event.defaultPrevented) return
            event.preventDefault()
            onEscape()
          })
        }
        className={cn(
          "glass-bar pointer-events-auto flex w-full flex-wrap items-center gap-x-3 gap-y-2 py-2.5 pr-2.5 pl-5 transition-[translate] duration-slow ease-snappy motion-safe:starting:translate-y-[calc(100%+2rem)]",
          // Keep the operator's text size. Compact just the spacing and
          // action heights when a wrapped bar would fill a short screen.
          "@max-md/floating:compact-toolbar @max-md/floating:gap-x-2 @max-md/floating:p-2.5 @max-md/floating:pl-4.5",
          WIDTHS[width],
        )}
      >
        {announce !== undefined && <span ref={status} role="status" className="sr-only" />}
        {/* A modal leaves explicit aria-live regions exposed. Keep just the
            message in a stable status so covered actions leave the reading order. */}
        <div
          role={announce === undefined ? "status" : undefined}
          className="min-w-0 flex-[1_1_10rem] @max-md/floating:basis-40"
        >
          <div key={state} className="animate-rise">
            <p className="flex min-w-0 items-center gap-2 text-body leading-snug font-medium">
              {state === "saved" ? (
                <CheckCircle aria-hidden className="size-4 shrink-0 text-success" />
              ) : (
                mark && <StatusDot tone="warning" />
              )}
              {state === "saving" ? (
                <TextShimmer>{headline}</TextShimmer>
              ) : (
                <span className="numeric">{headline}</span>
              )}
            </p>
            {note && (
              <p
                className={cn(
                  "mt-0.5 text-xs text-muted-foreground",
                  !noteWraps && "max-sm:line-clamp-2 sm:truncate",
                  mark && "pl-3",
                )}
              >
                {note}
              </p>
            )}
          </div>
        </div>
        {actions && (
          <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5">
            {actions}
          </div>
        )}
      </div>
    </div>
  )
  return sticky ? bar : createPortal(bar, host!)
}
