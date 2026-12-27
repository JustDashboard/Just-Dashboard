import { cn } from "@/lib/utils"

// Joined buttons have no gap to share. Give each finger its own full width.
export const STRIP_SEGMENT =
  "h-full min-w-8 rounded-none px-0 focus-ring-inset pointer-coarse:min-w-11"

/**
 * Controls that are one idea, inside one edge — the same shape as the Git
 * workspace's fetch, pull and push. Each segment is a ghost the full height of
 * the box, and the hairline between two is the group's, never the segment's.
 *
 * The Files strip drew it first; the file editor's toolbar is on it too, so a
 * file opened from the listing is worked on under the same faces it was found
 * under.
 */
export function StripGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      role="group"
      className={cn(
        // Round the ends without clipping the compact buttons' 44px hit areas.
        "flex h-(--control-compact) shrink-0 items-stretch rounded-lg border border-border bg-control shadow-edge [&>*+*]:border-l [&>*+*]:border-hairline [&>:first-child]:rounded-l-md [&>:last-child]:rounded-r-md",
        className,
      )}
      {...props}
    />
  )
}
