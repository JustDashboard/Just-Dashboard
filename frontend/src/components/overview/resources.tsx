"use client"

import { HostReadings } from "@/components/metrics/host-readings"
import type { MountStats, Snapshot } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Bone } from "@/components/bone"
import { GROUP } from "@/components/panel"
import { ReadingLine, ReadingLines, readingLineHeight } from "@/components/reading-line"
import { Skeleton } from "@/components/ui/skeleton"
import { pickFilesystems } from "./filesystems"
import { Filesystem } from "./storage"

/**
 * Past this many the rest are on /metrics: a host with a dozen mounts would
 * otherwise push the projects off the first screen.
 */
const SHOWN = 4

/**
 * Live readings in the same colours and words as Metrics. The core bars
 * show a pinned core even when overall use is low. Memory and filesystems
 * show how much of their capacity is in use.
 *
 * The mark takes the reading's tone past the lines every utilisation figure
 * turns at, so a processor at 95% is amber before a word is read. Every line
 * goes to Metrics, which has the rest.
 *
 * The disks close the run: what they are doing is a line like the others, and
 * what they hold is a bar each, because how close a disk is to full is read
 * off a length. One filesystem, the common case, sits beside its line; more
 * take rows of their own, two to a row.
 */
export function ResourceReadings({ snapshot }: { snapshot: Snapshot }) {
  const mounts = snapshot.mounts
  const shown = pickFilesystems(mounts, SHOWN)

  return (
    <div data-slot="resources" className="min-w-0">
      <ReadingLines reflow>
        <HostReadings snapshot={snapshot} href="/metrics" />
        {/* A line's own height, so a server with one disk is six cells of one
            height and the bones that stand for them are too. */}
        {shown.length <= 1 && (
          <Filesystems
            mounts={shown}
            inLine
            className={cn(
              "flex flex-col justify-center px-3 @max-3xs/readings:min-h-36",
              readingLineHeight,
            )}
          />
        )}
      </ReadingLines>
      {shown.length > 1 && (
        <div className="mt-3 space-y-3">
          <Filesystems
            mounts={shown}
            className={cn(GROUP, "px-5 py-4")}
            list="gap-x-10 gap-y-5 lg:grid-cols-2"
          />
          {mounts.length > shown.length && (
            <p className="numeric text-hint text-muted-foreground">
              {mounts.length - shown.length} more on Metrics
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function Filesystems({
  mounts,
  inLine,
  className,
  list,
}: {
  mounts: MountStats[]
  /** One disk among the reading lines, at their height. */
  inLine?: boolean
  className?: string
  /** The list's own grid, where there is more than one bar. */
  list?: string
}) {
  return (
    <div data-slot="storage-band" className={cn("min-w-0", className)}>
      {mounts.length === 0 ? (
        <p className="text-body text-muted-foreground">No filesystems reported</p>
      ) : (
        <ul aria-label="Filesystems" className={cn("grid min-w-0", list)}>
          {mounts.map((mount) => (
            <Filesystem key={mount.mountpoint} mount={mount} inLine={inLine} />
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * The readings before the first frame of the socket: every line in its place
 * and at its height, so what is under them does not move when it lands.
 */
export function ResourceReadingsSkeleton() {
  return (
    <div data-slot="resources" aria-hidden className="min-w-0">
      <ReadingLines reflow>
        {Array.from({ length: 6 }).map((_, index) => (
          <ReadingLine
            key={index}
            mark={<Skeleton className="size-11 rounded-full" />}
            name={<Bone className="w-12" />}
            hint={<Bone className="w-40" />}
          >
            <Bone className="w-24" />
          </ReadingLine>
        ))}
      </ReadingLines>
    </div>
  )
}
