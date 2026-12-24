import { cn } from "@/lib/utils"

/**
 * A resource with both reading views and full-height tools. Keep the header
 * and all views in one frame. Focus gives the tool the whole sheet while the
 * header, picker and reading views keep the page inset.
 */
export const DETAIL_FRAME = cn(
  "max-w-[1640px] gap-6 px-(--page-inset) pt-6 [--page-inset:1.25rem] md:[--page-inset:2rem]",
  "[--focus-inset:0px] has-[[data-page-views=focus][data-focused=true]]:[--focus-inset:var(--page-inset)]",
  "has-[[data-page-views=focus][data-focused=true]]:max-w-none has-[[data-page-views=focus][data-focused=true]]:px-0",
  "[&_[data-slot=page-view-controls]]:px-(--focus-inset)",
)

export const DETAIL_HEAD = "flex min-w-0 shrink-0 flex-col gap-4 px-(--focus-inset)"
export const READING = "@container/reading w-full min-w-0 px-(--focus-inset) pb-6 md:pb-8"
export const WORKBENCH_PANE = "@container/tool flex min-h-0 min-w-0 flex-1 flex-col bg-card"
