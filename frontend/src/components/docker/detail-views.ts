import { WORKBENCH_PANE } from "@/components/detail-frame"
import { cn } from "@/lib/utils"

// A phone's page inset stops at 20px as text grows. Take exactly that space
// for edge-to-edge panels or the scrolling view extends past the sheet.
export const DOCKER_SCROLL =
  "-mx-(--bleed) min-h-0 flex-1 overflow-y-auto px-(--bleed) [--bleed:var(--page-inset)] in-data-[focused=true]:[--bleed:0px]"

// Reading rows also need a little room for their hover background on a desk.
export const READING_SCROLL = `${DOCKER_SCROLL} sm:[--bleed:0.5rem]`

// Reused tools such as Files bring their own pane and strip backgrounds.
// Keep both on the Docker page surface, including sticky rows while scrolling.
export const DOCKER_TOOL = cn(
  WORKBENCH_PANE,
  "[--card:var(--background)] [--surface-header:var(--background)]",
)

// Keep the toolbar at the panel edges across Settings, Inspect and Focus.
export const CONFIGURATION_HEADER = "flex-wrap gap-x-3 gap-y-2 px-(--focus-inset) pt-0 pb-3"
