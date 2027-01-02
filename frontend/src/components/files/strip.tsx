import { JoinedBar } from "@/components/joined-bar"
import { cn } from "@/lib/utils"

/**
 * A `JoinedBar` among the other controls of a strip, so it keeps their height
 * under a finger too: 40px, with each part's press box making up the rest of
 * the 44. The Files strip and the file editor's toolbar both stand on it.
 */
export function StripGroup({ className, ...props }: React.ComponentProps<typeof JoinedBar>) {
  return (
    <JoinedBar
      className={cn("h-(--control-compact) pointer-coarse:h-(--control-compact)", className)}
      {...props}
    />
  )
}
