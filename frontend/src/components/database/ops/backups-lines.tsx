"use client"

import Link from "next/link"
import { Clock, FolderOpen } from "@/components/icons"
import { bytes, relativeTime, timestamp } from "@/lib/format"
import type { BackupJob } from "@/lib/types"
import { useNow } from "@/hooks/use-now"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { copyTone } from "@/components/database/home/holdings"
import type { DbBackups } from "@/components/database/ops/backups-types"
import { useDatabase } from "@/components/database/shell/database-context"

/** The schedule as one line: its name, when it runs next or that it is paused, and whether it encrypts. */
export function scheduleWords(schedule: BackupJob | undefined): string {
  if (!schedule) return "No scheduled backup job"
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
 * Each line is one height whatever it says, so the list under them does not
 * move when the dumps or the schedule are read.
 */
export function DumpsLines({
  data,
  schedule,
  scheduleRead,
  scheduleFailed,
}: {
  data?: DbBackups
  schedule?: BackupJob
  /** The scheduled jobs have been read: until then, the schedule is not said. */
  scheduleRead: boolean
  /** The jobs could not be read: said, rather than read for ever. */
  scheduleFailed?: boolean
}) {
  const { id } = useDatabase()
  const files = data?.files ?? []
  const newest = files[0]
  const dumping = Boolean(data?.job)
  // The newest dump's age is read against a clock that moves, so a page left
  // open overnight does not keep calling yesterday's dump today's.
  const now = useNow(60_000, Boolean(newest))
  const age = copyTone(newest?.takenAt, now)
  const kept = files.reduce((sum, file) => sum + file.size, 0)

  return (
    <ReadingLines data-slot="dumps-lines">
      <ReadingLine
        mark={<ReadingMark glyph={Clock} />}
        name="Schedule"
        // Only a read that found no job may say dumps are taken by hand: while
        // the jobs are read, or when they could not be, nobody knows.
        hint={scheduleRead && !schedule ? "Dumps are taken by hand" : undefined}
        action={
          <Link
            href={`/backups/new?database=${id}`}
            className="rounded-sm text-hint underline underline-offset-2 focus-ring"
          >
            Manage backup schedule
          </Link>
        }
      >
        {scheduleRead ? (
          <span className={schedule ? undefined : "text-muted-foreground"}>
            {scheduleWords(schedule)}
          </span>
        ) : (
          <NoReading>{scheduleFailed ? "Could not be read" : "Reading…"}</NoReading>
        )}
      </ReadingLine>
      <ReadingLine
        mark={<ReadingMark glyph={FolderOpen} tone={age === "warning" ? "warning" : "default"} />}
        name="Kept in"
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
