"use client"

import { cn } from "@/lib/utils"
import { bytes, percent, rate } from "@/lib/format"
import type { MountStats } from "@/lib/types"
import { Meter, utilisationTone } from "@/components/meter"
import { Tag } from "@/components/tag"
import { filesystemName } from "./filesystems"

/**
 * One disk in the order the question is asked: which one and how much is
 * left, the bar, then what it is and what it is doing. The free space takes
 * the bar's tone, because past the warning line that figure is the finding.
 *
 * The Overview draws these after its readings (`overview/resources.tsx`).
 * Metrics draws its filesystems with this row too, with its scan as the
 * `action` beside the name and the scan's answer as `children` under it.
 *
 * `inLine` is the one disk of a server that has one: it stands in the run of
 * reading lines and keeps their height, so the page does not move when the
 * first frame lands. The line before it says what the disk is doing, so its
 * rates are drawn only where they take no second row.
 */
export function Filesystem({
  mount,
  inLine,
  action,
  children,
}: {
  mount: MountStats
  inLine?: boolean
  action?: React.ReactNode
  children?: React.ReactNode
}) {
  const tone = utilisationTone(mount.usedPercent)
  return (
    <li className="@container/mount min-w-0 space-y-2">
      <div
        className={cn(
          "flex min-w-0 items-baseline justify-between gap-3",
          // The disk in the line keeps one row for as long as its words fit it.
          inLine ? "flex-wrap gap-y-1" : "@max-3xs/mount:flex-col @max-3xs/mount:gap-1",
        )}
      >
        <span
          className={cn(
            "flex min-w-0 items-baseline gap-2",
            inLine ? "max-w-full" : "@max-3xs/mount:max-w-full @max-3xs/mount:flex-wrap",
          )}
        >
          <span className="truncate text-body font-medium">{mount.mountpoint}</span>
          <Tag>{filesystemName(mount.fstype)}</Tag>
          {action}
        </span>
        <span className="numeric shrink-0 text-hint text-muted-foreground">
          <span
            className={cn(
              "text-title font-semibold text-foreground",
              tone === "warning" && "text-warning",
              tone === "danger" && "text-destructive",
            )}
          >
            {bytes(mount.free)}
          </span>{" "}
          free
        </span>
      </div>
      <Meter
        value={mount.usedPercent}
        tone={tone}
        label={`${mount.mountpoint} used`}
        className="h-2"
      />
      <div className="numeric flex min-w-0 justify-between gap-3 text-hint text-muted-foreground @max-sm/mount:flex-col @max-sm/mount:gap-0.5">
        <span className="truncate">
          {percent(mount.usedPercent, 0)} of {bytes(mount.total)} · {mount.device}
        </span>
        {/* A share has no device here to count: two zeros would say it is idle. */}
        {!mount.remote && (
          <span className={cn("shrink-0", inLine && "@max-sm/mount:hidden")}>
            {rate(mount.readRate)} read · {rate(mount.writeRate)} write
          </span>
        )}
      </div>
      {children}
    </li>
  )
}
