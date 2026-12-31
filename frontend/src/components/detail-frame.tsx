"use client"

import { useShortTouch } from "@/lib/breakpoints"
import { FRAME_FOOT, Page, PAGE_FOOT, PageContext, type Back } from "@/components/page"
import { WorkspaceHelp } from "@/components/workspace/workspace"
import { cn } from "@/lib/utils"

/**
 * A resource with both reading views and full-height tools. Keep the header
 * and all views in one frame. Focus gives the tool the whole window while the
 * header, picker and reading views keep the page inset.
 */
export function DetailFrame({ children }: { children: React.ReactNode }) {
  const short = useShortTouch()
  return (
    <Page
      fill="workspace"
      under
      className={cn(
        "max-w-[1640px] gap-6 px-(--page-inset) pt-6 page-inset",
        "[--focus-inset:0px] has-[[data-page-views=focus][data-focused=true]]:[--focus-inset:var(--page-inset)]",
        "has-[[data-page-views=focus][data-focused=true]]:max-w-none has-[[data-page-views=focus][data-focused=true]]:px-0",
        "[&_[data-slot=page-view-controls]]:px-(--focus-inset)",
        // A draft from another view can outlive its form. Let the identity
        // scroll away before the picker, toolbar and first rows lose their room.
        "has-[[data-reserve-stack]]:scroll-pb-(--stack-clearance) has-[[data-reserve-stack]]:overflow-y-auto",
        "[&>[data-reserve-stack]]:min-h-[calc(14rem+var(--bottom-stack,0px))]",
        // In landscape the first 24px line needs 10px above it for a 44px
        // press area. The final 16px line needs 14px clear of the picker.
        // Below the picker, a shell keeps three whole lines between its toolbar
        // and its keys; the frame scrolls past them rather than cutting one.
        short &&
          "gap-4 overflow-y-auto pt-2 sm:pt-2.5 [&>[data-page-views]]:gap-2 [&>[data-page-views]:not([data-reserve-stack])]:min-h-[calc(15rem+var(--bottom-stack,0px))]",
      )}
    >
      {children}
    </Page>
  )
}

export function DetailHead({
  back,
  title,
  children,
}: {
  back: Back
  title: React.ReactNode
  children: React.ReactNode
}) {
  const short = useShortTouch()
  return (
    <div
      className={cn(
        "flex min-w-0 shrink-0 px-(--focus-inset)",
        short ? "items-start gap-2" : "flex-col gap-4",
      )}
    >
      <PageContext
        back={back}
        title={title}
        className={
          short
            ? "w-11 shrink-0 flex-col flex-nowrap gap-0 [&_a]:size-11 [&_a]:justify-center [&_a>span]:sr-only [&_a>svg]:size-4"
            : undefined
        }
        actions={
          <span className="flex items-center max-sm:hidden">
            <WorkspaceHelp />
          </span>
        }
      />
      <div className={short ? "flex min-w-0 flex-1 flex-col gap-4" : "contents"}>{children}</div>
    </div>
  )
}

// Focus gives the gutter to the inner reading. On phones the page inset
// stops growing at 20px even when the reader doubles the text size.
export const DETAIL_SCROLL =
  "relative -mx-(--bleed) min-h-0 flex-1 overflow-y-auto px-(--bleed) [--bleed:var(--page-inset)] in-data-[focused=true]:[--bleed:0px]"

// Leave room for a plain panel's ROW_BLEED without creating a horizontal scrollbar.
export const READING_SCROLL = `${DETAIL_SCROLL} sm:[--bleed:min(0.75rem,var(--page-inset))]`
export const READING = `@container/reading w-full min-w-0 px-(--focus-inset) ${PAGE_FOOT}`
// A tool does not scroll as a whole, so it ends above a phone's tabs.
export const WORKBENCH_PANE = `@container/tool flex min-h-0 min-w-0 flex-1 flex-col bg-card ${FRAME_FOOT}`

/** In Focus the page has no inset left: the tool runs to the window's edges and is no group. */
const WORKBENCH_FOCUS =
  "max-md:in-data-[focused=true]:mx-0 md:in-data-[focused=true]:mb-0 md:in-data-[focused=true]:rounded-none"

/**
 * A tool that stands on the page in a fill of its own: one group from a tablet
 * up, as the Logs workbench is, 24px above the page's foot. On a phone the one
 * pane shown runs to both sides of the screen.
 */
export const WORKBENCH_GROUP = `${WORKBENCH_PANE} max-md:-mx-(--page-inset) md:mb-6 md:overflow-hidden md:rounded-group ${WORKBENCH_FOCUS}`
