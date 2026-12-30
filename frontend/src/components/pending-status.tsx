import { StatusDot } from "@/components/status-dot"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { cn } from "@/lib/utils"

/** One pending action in place of the status in a process or Docker row or header. */
export function PendingStatus({ verb, size = "sm" }: { verb: string; size?: "sm" | "body" }) {
  return (
    <span
      data-slot="pending-status"
      className={cn(
        "inline-flex items-center gap-1.5 font-medium",
        size === "body" ? "text-body" : "text-xs",
      )}
    >
      <StatusDot tone="notice" />
      <TextShimmer>{`${verb}…`}</TextShimmer>
    </span>
  )
}
