import { WORKBENCH_GROUP } from "@/components/detail-frame"
import { cn } from "@/lib/utils"

/**
 * A view made of groups. It stands on the page's own ground and scrolls as a
 * whole, under a phone's tabs, so its column keeps the page's foot.
 */
export const DOCKER_SECTIONS = "@container/tool flex min-h-0 min-w-0 flex-1 flex-col"

/**
 * What a tool's bands, its switcher and its rows start and end on: a group's
 * inset, or on a phone the page's own, so they stand under the page's picker.
 */
const TOOL_INSET = "[--tool-inset:1rem] max-md:[--tool-inset:var(--page-inset)]"

/** In Focus the page has no inset left: the tool runs to the window's edges and is no group. */
const TOOL_FOCUS =
  "max-md:in-data-[focused=true]:mx-0 md:in-data-[focused=true]:mb-0 md:in-data-[focused=true]:rounded-none"

/**
 * A view that is one tool: files, a log, a shell, a list with its detail. One
 * group on the page, and both sides of the screen on a phone.
 */
export const DOCKER_TOOL = cn(WORKBENCH_GROUP, TOOL_INSET, TOOL_FOCUS)

/** The first band of a tool that has one of its own: a way back, a filter, a count. */
export const TOOL_HEADER = "flex-wrap gap-x-3 gap-y-2 px-(--tool-inset) py-3"
