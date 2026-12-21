import { WORKBENCH_PANE } from "@/components/detail-frame"
import { cn } from "@/lib/utils"

// Reused tools such as Files bring their own pane and strip backgrounds.
// Keep both on the Docker page surface, including sticky rows while scrolling.
export const DOCKER_TOOL = cn(
  WORKBENCH_PANE,
  "[--card:var(--background)] [--surface-header:var(--background)]",
)

// Keep the toolbar at the panel edges across Settings, Inspect and Focus.
export const CONFIGURATION_HEADER = "flex-wrap gap-x-3 gap-y-2 px-(--focus-inset) pt-0 pb-3"
