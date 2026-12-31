import { WORKBENCH_PANE } from "@/components/detail-frame"
import { cn } from "@/lib/utils"

/** A view made of groups, which stand on the page's own ground. */
export const DOCKER_SECTIONS = cn(WORKBENCH_PANE, "bg-transparent")

/**
 * A view that is one tool: files, a log, a shell, a list with its detail. The
 * tool is the page there, so its panes and their sticky heads take the page's
 * ground in place of a group's.
 */
export const TOOL_GROUND = "[--card:var(--background)] [--surface-header:var(--background)]"
export const DOCKER_TOOL = cn(DOCKER_SECTIONS, TOOL_GROUND)

// Keep the toolbar at the panel edges across Settings, Inspect and Focus.
export const CONFIGURATION_HEADER = "flex-wrap gap-x-3 gap-y-2 px-(--focus-inset) pt-0 pb-3"
