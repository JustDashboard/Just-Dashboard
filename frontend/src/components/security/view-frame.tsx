"use client"

import { cn } from "@/lib/utils"
import { LoadingRows } from "@/components/loading"
import { Pane } from "@/components/panel"
import { ViewTabList } from "@/components/tabs"
import { TabsContent } from "@/components/ui/tabs"

/** The page's gutter: 20px on a phone, 32px from `md`. */
export const GUTTER = "px-(--page-inset) [--page-inset:1.25rem] md:[--page-inset:2rem]"

/** The one column the head, the strip and every view stand in. */
export const COLUMN = "mx-auto w-full max-w-[1440px]"

/**
 * The identity line's own rule and room under it go: the strip's hairline is
 * the one line under the head, as wide as everything under it.
 */
export const HEAD_LINE = "border-b-0 pb-0"

/**
 * The frame of a Security page with views (SSH, Intrusion, a jail, Logins):
 * the head, the strip of views, and the open view, all on one column with
 * one gutter, so a view changes what is in the column and never where its
 * edges are.
 *
 * Until 13 Dec 2026 each page wrote this by hand, and a page's three views
 * were three layouts: the Overview on a 1440px column, Settings on a 768px
 * one centred inside it, and the Log on the sheet's edges, with the head and
 * the strip each drawing its own hairline at its own width. The operator,
 * switching between them: "the tabs its 3 totaly diff layouts sizes margins
 * like whyyyyyyyy". A log is a framed pane in the column now, held to the window's
 * height; settings start at the column's left edge with their sections
 * indexed beside them (`ssh-settings.tsx`).
 */
export function ViewHead({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(COLUMN, GUTTER, "flex min-w-0 shrink-0 flex-col gap-4 pt-5 md:pt-6", className)}
    >
      {children}
    </div>
  )
}

/**
 * The strip of views, inside the gutter: its hairline ends where the column's
 * content does, rather than running out into the gutter past the line above.
 */
export function ViewStrip<T extends string>({
  className,
  ...props
}: React.ComponentProps<typeof ViewTabList<T>>) {
  return (
    <div className={cn(COLUMN, GUTTER, "mt-4 shrink-0", className)}>
      <ViewTabList<T> {...props} />
    </div>
  )
}

/** The room every view keeps between the strip and its first block. */
const VIEW_TOP = "pt-6 md:pt-8"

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
      className={cn("min-h-0 flex-1 overflow-y-auto", open && "animate-rise")}
    >
      <div className={cn(COLUMN, GUTTER, VIEW_TOP, "flex min-w-0 flex-col gap-8 pb-10", className)}>
        {children}
      </div>
    </TabsContent>
  )
}

/**
 * A view that is worked in, a log: one framed pane on the column, as tall as
 * the window leaves it, with the gutter's room under it. It does not scroll as
 * a page; the pane scrolls its own lines. On a phone the pane's sides go, as a
 * framed panel's do, so its lines have the screen's whole width.
 */
export function WorkbenchView({ value, children }: { value: string; children: React.ReactNode }) {
  return (
    <TabsContent value={value} className="flex min-h-0 flex-1 flex-col">
      <div
        data-slot="workbench-view"
        className={cn(
          COLUMN,
          GUTTER,
          VIEW_TOP,
          "flex min-h-0 flex-1 flex-col pb-5 md:pb-8",
          "max-sm:px-0 max-sm:pb-0 max-sm:[&_[data-slot=pane]]:rounded-none max-sm:[&_[data-slot=pane]]:border-x-0 max-sm:[&_[data-slot=pane]]:border-b-0",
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
