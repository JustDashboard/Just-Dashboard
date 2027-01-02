"use client"

import { useGrace } from "@/lib/waiting-since"
import { cn } from "@/lib/utils"

/** Unseen for the page's first moment of waiting, in the place it holds (`lib/waiting-since.ts`). */
function Skeleton({ className, style, ...props }: React.ComponentProps<"div">) {
  const grace = useGrace()
  return (
    <div
      data-slot="skeleton"
      className={cn("animate-bone rounded-md bg-muted", className)}
      style={{ ...grace, ...style }}
      {...props}
    />
  )
}

export { Skeleton }
