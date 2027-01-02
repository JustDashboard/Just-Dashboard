import { cn } from "@/lib/utils"
import { GROUP } from "@/components/panel"
import { Skeleton } from "@/components/ui/skeleton"

/**
 * A settings page before its configuration, or its project, lands: two
 * sections, each head over three fields. It is the silhouette of the page it
 * stands in for, a group to a section like the page, so the content fills it
 * in rather than replacing it (§11).
 */
export function SettingsSkeleton() {
  return (
    <div className="settings-column space-y-3.5">
      {[0, 1].map((row) => (
        <div key={row} className={cn(GROUP, "min-w-0 space-y-4 p-5")}>
          <div className="space-y-2">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-3 w-44" />
          </div>
          <div className="min-w-0 space-y-3">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  )
}
