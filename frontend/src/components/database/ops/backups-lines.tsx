"use client"

import { useId } from "react"
import type { PollState } from "@/hooks/use-poll"
import { scheduledDumps } from "@/components/database/ops/backups-model"
import { useDatabases } from "@/components/database/shell/databases-context"
import { Button } from "@/components/ui/button"
import { TextLink } from "@/components/inline-link"
import { Clock, FolderOpen } from "@/components/icons"
import { bytes, relativeTime, timestamp } from "@/lib/format"
import type { BackupJob } from "@/lib/types"
import { useNow } from "@/hooks/use-now"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { copyTone } from "@/components/database/home/holdings"
import type { DbBackups } from "@/components/database/ops/backups-types"
import { useDatabase } from "@/components/database/shell/database-context"

/** The schedule as one line: its name, when it runs next or that it is paused, and whether it encrypts. */
function scheduleWords(schedule: BackupJob): string {
  const when = schedule.enabled
    ? schedule.nextRun
      ? `Next ${timestamp(schedule.nextRun)}`
      : "Scheduled"
    : "Paused"
  return `${schedule.name} · ${when}${schedule.encrypt ? " · encrypted" : ""}`
}

/**
 * What asks for this database's dumps and where they are kept, as two
 * reading lines over the list: the schedule with the way to change it, and
 * the directory with what it holds and how recent the newest dump is. The
 * list's rows say each dump; these say what no row does.
 *
 * At ordinary text sizes each line holds its height while the dumps and
 * schedule load. Enlarged text can wrap below the name.
 */
export function DumpsLines({
  data,
  scheduled,
}: {
  data?: DbBackups
  scheduled: PollState<BackupJob[]>
}) {
  const { id } = useDatabase()
  const { admin } = useDatabases()
  const prefix = useId()
  const jobs = scheduled.data && scheduledDumps(scheduled.data, id)
  const absent = !scheduled.error && jobs?.length === 0
  const files = data?.files ?? []
  const newest = files[0]
  const dumping = Boolean(data?.job)
  // The newest dump's age is read against a clock that moves, so a page left
  // open overnight does not keep calling yesterday's dump today's.
  const now = useNow(60_000, Boolean(newest))
  const age = copyTone(newest?.takenAt, now)
  const kept = files.reduce((sum, file) => sum + file.size, 0)

  return (
    <ReadingLines reflow data-slot="dumps-lines">
      <ReadingLine
        mark={<ReadingMark glyph={Clock} />}
        name="Schedule"
        hint={absent ? "Dumps are taken by hand" : undefined}
        className="[&_.truncate]:h-auto [&_.truncate]:wrap-anywhere [&_.truncate]:whitespace-normal"
      >
        <span className="grid min-w-0 gap-2">
          {scheduled.error && (
            <span className="flex flex-wrap items-center justify-between gap-2">
              <NoReading>
                {jobs?.length ? "Could not refresh. Last known schedules" : "Could not be read"}
              </NoReading>
              <Button
                size="sm"
                variant="outline"
                onClick={scheduled.refresh}
                pending={scheduled.loading}
              >
                Retry
              </Button>
            </span>
          )}
          {!jobs && !scheduled.error && <NoReading>Reading…</NoReading>}
          {absent && (
            <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <NoReading>No scheduled backup job</NoReading>
              {admin && (
                <TextLink href={`/backups/new?database=${id}`} face="onward">
                  Schedule
                </TextLink>
              )}
            </span>
          )}
          {jobs?.map((job) => (
            <span
              key={job.id}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"
            >
              <span id={`${prefix}-job-${job.id}`} className="min-w-0 wrap-anywhere">
                {scheduleWords(job)}
              </span>
              {admin && !scheduled.error && (
                <TextLink
                  href={`/backups/${job.id}/edit`}
                  face="onward"
                  aria-describedby={`${prefix}-job-${job.id}`}
                >
                  Edit schedule
                </TextLink>
              )}
            </span>
          ))}
        </span>
      </ReadingLine>
      <ReadingLine
        mark={<ReadingMark glyph={FolderOpen} tone={age === "warning" ? "warning" : "default"} />}
        name="Kept in"
        className="[&_.truncate]:h-auto [&_.truncate]:wrap-anywhere [&_.truncate]:whitespace-normal"
        hint={
          dumping ? (
            "writing a dump now"
          ) : newest ? (
            <span title={timestamp(newest.takenAt)}>
              {bytes(kept)} · newest {relativeTime(newest.takenAt)}
            </span>
          ) : data ? (
            "no dump yet"
          ) : undefined
        }
      >
        {/* Mono's taller ascent would grow the line box by 2px as the directory lands:
            set on the line's top, it keeps the line the height it waited at. */}
        {data ? (
          <span className="align-top font-mono">{data.dir}</span>
        ) : (
          <NoReading>Reading…</NoReading>
        )}
      </ReadingLine>
    </ReadingLines>
  )
}
