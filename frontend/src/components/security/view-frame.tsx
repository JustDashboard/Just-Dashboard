"use client"

import { cn } from "@/lib/utils"
import { useShortTouch } from "@/lib/breakpoints"
import { LoadingRows } from "@/components/loading"
import { FRAME_FOOT, PAGE_FOOT } from "@/components/page"
import { Pane } from "@/components/panel"
import { TabsContent } from "@/components/ui/tabs"

/** The page's gutter: 20px on a phone, 32px from `md`. */
const GUTTER = "px-(--page-inset) page-inset"

/**
 * A view's box, which scrolls what is under the head and keeps the
 * scrollbar's gutter whether or not it scrolls now. Every band of the frame
 * keeps the same gutter (`BAND`), so where a desktop draws a scrollbar that
 * takes room (Windows, or a Linux or macOS set to always show them) the views
 * that scroll and the head that does not still stand on one column:
 * the column centres on what is left of the width, and with a gutter only
 * where a view scrolled, its left edge moved half a scrollbar between views.
 * A state that stands in for the views (no admin, no server, a failed read)
 * scrolls in the same box, so a tall one on a short window is reached.
 *
 * From `md`: a phone's scrollbars take no room, and a gutter held there
 * (Chromium holds one even for a scrollbar it hides) took a log's last
 * pixels of the screen's width. A desktop window narrower than `md` with
 * scrollbars that take room keeps the half-scrollbar shift; a width is all
 * there is to tell a phone from it by, and a phone losing 15px of its log
 * costs more.
 *
 * It runs to the foot of the window, so on a phone what it holds goes on
 * beneath the tabs, as any page's does (`Page under`), and it clears them at
 * its end. As in the shell, a field reached by Tab clears the docks and bars.
 * The stack already includes a sticky save bar in sshd's Settings.
 */
export const VIEW_SCROLL =
  "min-h-0 flex-1 overflow-y-auto md:[scrollbar-gutter:stable] scroll-pb-(--focus-scroll-padding)"

/**
 * The fixed head of the frame, its
 * scrollbar's gutter held as `VIEW_SCROLL` holds it, from `md`. Holding it
 * needs an overflow, which clips: the 4px a focus ring stands out from its
 * control is kept inside it by the head's own room (`pb-1`).
 */
const BAND = "w-full shrink-0 md:overflow-hidden md:[scrollbar-gutter:stable]"

/** Leave the same reading width beside the 176px list and its 24px gap. */
const WIDE = "mx-auto w-full max-w-[1640px]"

export function ViewHead({ children }: { children: React.ReactNode }) {
  const short = useShortTouch()
  return (
    <div className={cn(BAND, WIDE, "pb-1")}>
      <div className={cn(GUTTER, "flex min-w-0 flex-col gap-4", short ? "pt-2" : "pt-6")}>
        {children}
      </div>
    </div>
  )
}

/**
 * Keep the picker or list beside the panel that owns the scroll. The top gap
 * accounts for the 4px of room the head already holds for its focus rings.
 */
export function ViewBody({ children }: { children: React.ReactNode }) {
  const short = useShortTouch()
  return (
    <div
      className={cn(WIDE, GUTTER, "flex min-h-0 min-w-0 flex-1 flex-col", short ? "mt-1" : "mt-5")}
    >
      {children}
    </div>
  )
}

// Let focus rings and a reserved scrollbar use the outer page gutter. The
// content itself still starts at the edge shared by each of the views.
export const PANEL_INSET = "-mr-(--page-inset) -ml-2 pr-(--page-inset) pl-2"

/**
 * A view that is read: it scrolls in its own box under the head that stays
 * put, its blocks on the column 32px apart.
 */
export function ReadingView({
  value,
  open,
  className,
  children,
}: {
  value: string
  /** It is the view on screen: it rises once as it opens. */
  open: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <TabsContent
      value={value}
      className={cn(
        VIEW_SCROLL,
        PANEL_INSET,
        // Keep absolutely positioned form controls inside this scrolling view
        // after the opening animation releases its containing block.
        "relative has-[[data-slot=settings-index]]:scroll-pt-10",
        open && "animate-rise",
      )}
    >
      <div className={cn("flex min-w-0 flex-col gap-8", PAGE_FOOT, className)}>{children}</div>
    </TabsContent>
  )
}

/**
 * A view that is worked in, a log: one framed pane on the column, as tall as
 * the window leaves it, with the gutter's room under it. The pane scrolls its
 * own lines; the view scrolls as a page only when the window is too short for
 * the pane's floor (`LOG_PANE_SIZE.fill`, 320px), so its foot is reached
 * rather than cut off. The column's floor is that one and the room around
 * it, written out, so above it the lines still scroll inside the pane.
 *
 * On a phone the pane's sides go, as a framed panel's do, so its lines have
 * the screen's whole width. The picker stays above the pane.
 */
export function WorkbenchView({ value, children }: { value: string; children: React.ReactNode }) {
  return (
    <TabsContent
      value={value}
      className={cn(
        VIEW_SCROLL,
        "flex flex-col",
        PANEL_INSET,
        // The lines scroll inside the pane, so the pane ends above a phone's tabs.
        FRAME_FOOT,
        "max-sm:-ml-(--page-inset) max-sm:px-0",
      )}
    >
      <div
        data-slot="workbench-view"
        className={cn(
          "flex flex-1 flex-col pb-5 md:pb-8",
          "min-h-[calc(20rem+1.25rem)] md:min-h-[calc(20rem+2rem)]",
          "max-sm:min-h-80 max-sm:px-0 max-sm:pb-0 max-sm:has-[[data-slot=pane]]:pt-0 max-sm:[&_[data-slot=pane]]:rounded-none max-sm:[&_[data-slot=pane]]:border-0",
        )}
      >
        {children}
      </div>
    </TabsContent>
  )
}

/**
 * A log view while its source is still being found: the pane it will be,
 * framed and as tall, with its head row empty, so when the log lands only the
 * lines change and no frame appears around them (`ServiceLogs`' own waiting
 * pane, before it has a source to name).
 */
export function LogPaneWaiting({ label }: { label: string }) {
  return (
    <Pane data-slot="pane" className="min-h-80 flex-1">
      <div className="flex min-h-10 shrink-0 items-center border-b border-hairline px-2" />
      <LoadingRows rows={6} className="p-3" label={label} />
    </Pane>
  )
}

/**
 * A state standing in for the views (no admin, nothing installed, a failed
 * read, a jail that is gone), on the views' column and scrolled as a view is:
 * the install card and its command on a phone turned sideways were cut off in
 * a page that does not scroll.
 */
export function ViewInstead({ children }: { children: React.ReactNode }) {
  return (
    <div className={cn(WIDE, VIEW_SCROLL)}>
      <div className={cn(GUTTER, "pt-5", PAGE_FOOT)}>{children}</div>
    </div>
  )
}
