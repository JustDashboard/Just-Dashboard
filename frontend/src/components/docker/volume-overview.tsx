"use client"

import Link from "next/link"
import { Box, CloudUpload, Servers, Warning } from "@/components/icons"
import { ApiError, get } from "@/lib/api"
import { bytes, plural, relativeTime, timestamp } from "@/lib/format"
import { backupPaused, coverageReading } from "@/components/backups/coverage-model"
import type { BackupCoverer, BackupJob, FileUsage, VolumeDetail } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { destinations } from "@/components/backups/marks"
import { scheduleLabel, targetLabel } from "@/components/backups/shared"
import { holderHue, holderOf, prunable, standing, type Backup } from "@/components/docker/volumes"
import { FileIcon } from "@/components/file-icon"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { ProductLogo } from "@/components/product-logo"
import { RankList, RankSkeleton } from "@/components/rank-list"
import { Section } from "@/components/section"
import { Status } from "@/components/status-dot"
import { TextShimmer } from "@/components/ui/text-shimmer"
/** The largest entries the Contents list names; Files has the rest. */
const LARGEST = 6

/**
 * What a volume is opened to find out, read top down: whether anything
 * would notice it going (who mounts it, or what a prune would do), what fills
 * it, and what backs it up.
 *
 * It was the Files view's picture until 0.9.22 — the volume drawn between the
 * containers on its left and the backup jobs on its right — with each side
 * named again under its own view (Mounts, Backups). The operator had the
 * pictures taken out on 8 Dec 2026, and both views were two or three lines
 * each, so they are this page's two lists now, with a third block the
 * picture never had: the folders that hold its bytes.
 */
export function VolumeOverview({
  volume,
  productOf,
  stacks,
  coverageFailure,
  backup,
  jobs,
  onFiles,
}: {
  volume: VolumeDetail
  productOf: Map<string, string>
  /** The stacks this dashboard can open, so a stack named here is a link only when it exists. */
  stacks: Set<string>
  coverageFailure?: React.ReactNode
  backup?: Backup
  /** The jobs, for where each one writes; a job not found here is drawn by name alone. */
  jobs?: BackupJob[]
  /** Opens the Files view. */
  onFiles: (entry?: string) => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <Unmounted volume={volume} stacks={stacks} />
      <MountedBy volume={volume} productOf={productOf} />
      {coverageFailure}
      <Backups backup={backup} jobs={jobs} />
      <Contents volume={volume} onFiles={onFiles} />
    </div>
  )
}

/**
 * The one line a volume nothing mounts needs: whether a prune deletes it,
 * and whose it was. The reasoning is on hover; the paragraph it was read once
 * and skipped every visit after. A volume whose containers could not be
 * listed says that, and nothing about a prune.
 */
function Unmounted({ volume, stacks }: { volume: VolumeDetail; stacks: Set<string> }) {
  if (volume.usersUnread) {
    return (
      <p
        data-slot="volume-attention"
        className="flex items-center gap-2 text-body text-muted-foreground"
        title="Docker's container listing failed, so whether anything mounts it is not known."
      >
        <Warning aria-hidden className="size-4 shrink-0" />
        Which containers mount it could not be read.
      </p>
    )
  }
  if (volume.usedBy.length > 0) return null
  const s = standing(volume)
  const holder = holderOf(volume)
  if (!prunable(volume)) {
    return (
      <p
        data-slot="volume-attention"
        className="flex items-center gap-2 text-body text-muted-foreground"
        // Only what is certain: what removing it does to the data is the
        // driver's business — a CSI or EBS plugin deletes the disk.
        title={`Docker prunes only local volumes without driver options, and this one ${
          volume.driver === "local"
            ? `is a ${volume.mountType} mount`
            : `is kept by ${volume.driver}`
        }.`}
      >
        Nothing mounts it. A prune leaves it alone.
      </p>
    )
  }
  return (
    <p
      data-slot="volume-attention"
      className="flex items-start gap-2 text-body text-warning"
      // The Volumes list's Reclaim asks for every unused volume; Docker's own
      // `docker volume prune` takes only anonymous ones unless given --all.
      title="Reclaim on the Volumes page, like docker volume prune --all, deletes every local volume no container mounts, running or stopped."
    >
      {/* The mark keeps to the first line, and a wrapped sentence and its
          link run on under the text rather than under the mark. */}
      <span className="flex h-[1lh] shrink-0 items-center">
        <Warning aria-hidden className="size-4" />
      </span>
      <span className="min-w-0">
        {s === "down" ? (
          <>
            <span className="font-medium" style={{ color: holderHue(holder) }}>
              {holder.name}
            </span>{" "}
            was taken down and left it.
          </>
        ) : s === "anonymous" ? (
          "Made for a container that has since been removed."
        ) : (
          "Nothing mounts it."
        )}{" "}
        A prune deletes it{volume.size > 0 ? ` and its ${bytes(volume.size)}` : ""}.
        {s === "down" && stacks.has(holder.name) && (
          <>
            {" "}
            <Link
              href={`/docker/stacks/${encodeURIComponent(holder.name)}`}
              className="ml-1 rounded-sm font-medium whitespace-nowrap text-foreground focus-ring hover:underline"
            >
              Open {holder.name}
            </Link>
          </>
        )}
      </span>
    </p>
  )
}

/**
 * The containers that mount it, one row each: the container as the product
 * it runs with its stack after it, the path it sees the volume at, and its
 * state. Read-only is said where it is; read-write is the expected answer.
 */
function MountedBy({
  volume,
  productOf,
}: {
  volume: VolumeDetail
  productOf: Map<string, string>
}) {
  if (volume.usedBy.length === 0) return null
  return (
    <Section title="Mounted by" count={volume.usedBy.length}>
      <ChoiceList aria-label="Containers mounting this volume">
        {volume.usedBy.map((user) => (
          <ChoiceRow
            key={`${user.id}-${user.destination}`}
            href={`/docker/containers/${user.id}`}
            verb={`Open ${user.name}`}
            leading={<ProductLogo id={productOf.get(user.id)} fallback={Box} size="sm" />}
            title={
              <span title={user.name}>
                {user.name}
                {user.stack && (
                  <span
                    className="ml-2 text-hint"
                    style={{ color: holderHue({ kind: "stack", name: user.stack }) }}
                  >
                    {user.stack}
                  </span>
                )}
              </span>
            }
            description={
              <span className="flex items-center gap-2">
                <span className="truncate font-mono" title={user.destination}>
                  {user.destination}
                </span>
                {user.readOnly && <span className="shrink-0">read-only</span>}
              </span>
            }
            trailing={<Status state={user.state} />}
          />
        ))}
      </ChoiceList>
    </Section>
  )
}

/** Each covering job opens with its destination, schedule and last result. */
function Backups({ backup, jobs }: { backup?: Backup; jobs?: BackupJob[] }) {
  const covering = backup?.jobs ?? []
  if (!covering.length) return null
  return (
    <Section title="Backups" count={covering.length}>
      <ChoiceList aria-label="Backup jobs covering this volume">
        {covering.map((entry) => {
          const job = jobs?.find((j) => j.id === entry.jobId)
          const destination = job ? destinations([job])[0] : undefined
          return (
            <ChoiceRow
              key={entry.jobId}
              href={`/backups/${entry.jobId}`}
              verb={`Open ${entry.jobName}`}
              leading={
                <ProductLogo
                  id={destination?.product}
                  size="sm"
                  fallback={destination && !destination.offsite ? Servers : CloudUpload}
                />
              }
              title={entry.jobName}
              description={
                <span title={job ? targetLabel(job) : undefined}>
                  {job ? targetLabel(job) : "Backup job"}
                </span>
              }
              trailing={
                <span className="flex items-center gap-6 text-xs">
                  {job && (
                    <span className="hidden text-muted-foreground @xl/reading:inline">
                      {scheduleLabel(job.schedule)}
                    </span>
                  )}
                  <JobStanding entry={entry} job={job} />
                </span>
              }
            />
          )
        })}
      </ChoiceList>
    </Section>
  )
}

/** How a covering job stands, in the words its row ends on. */
function JobStanding({ entry, job }: { entry: BackupCoverer; job?: BackupJob }) {
  if (backupPaused(entry)) return <span className="text-warning">paused</span>
  if (job?.lastRun?.status === "running") return <TextShimmer>backing up…</TextShimmer>
  if (job?.lastRun?.status === "failed")
    return (
      <span className="text-destructive" title={timestamp(job.lastRun.startedAt)}>
        failed {relativeTime(job.lastRun.startedAt)}
      </span>
    )
  const last = entry.lastBackupAt
  const reading = coverageReading(entry)
  if (!last || reading.tone !== "running") {
    return <Status tone={reading.tone} label={reading.word} title={reading.detail} />
  }
  return (
    <span className="text-success" title={timestamp(last)}>
      {relativeTime(last)}
    </span>
  )
}

/**
 * Where a volume's data is always on this server's own disk: a plain local
 * volume's directory, or the folder a bind volume binds (`dataPath`). A share,
 * memory or another driver's volume is there only while a container uses it,
 * and walking a share to measure it would read it across the network.
 */
export function contentsRoot(volume: VolumeDetail): string | undefined {
  if (volume.dataPath) return volume.dataPath
  // A server older than `dataPath`: a plain local volume's are its mountpoint's.
  if (volume.driver !== "local" || volume.mountType || !volume.mountpoint) return undefined
  return volume.mountpoint
}

/**
 * What fills it: its bytes and files as walked now, and the largest entries
 * at its top, each a press from the Files view. Docker's own size is the
 * daemon's last disk-usage pass; this is the directory as it is.
 */
function Contents({
  volume,
  onFiles,
}: {
  volume: VolumeDetail
  onFiles: (entry?: string) => void
}) {
  const root = contentsRoot(volume)
  const usage = usePoll(
    (signal) => get<FileUsage>("/files/usage", { path: root ?? "", budgetMs: 8000 }, signal),
    0,
    [root],
    { enabled: Boolean(root) },
  )
  if (!root) return null
  if (usage.error) {
    if (usage.error instanceof ApiError && usage.error.status === 403) return null
    return <ErrorState what="volume contents" error={usage.error} onRetry={usage.refresh} />
  }
  const data = usage.data

  const largest = (data?.largest ?? []).slice(0, LARGEST)
  const total = data?.bytes ?? 0
  return (
    <Section
      title="Contents"
      count={
        data ? (
          <span className="numeric" data-slot="volume-contents-total">
            {data.truncated && "at least "}
            {bytes(data.bytes)} in {plural(data.files, "file")}
          </span>
        ) : (
          <TextShimmer>Measuring…</TextShimmer>
        )
      }
      actions={
        <Button size="sm" variant="outline" onClick={() => onFiles()}>
          Files
        </Button>
      }
    >
      {data ? (
        <RankList
          className="-mt-1 pointer-coarse:*:h-11"
          emptyLabel={data.truncated ? "No entries measured yet" : "Empty volume"}
          items={largest.map((entry) => ({
            key: entry.path,
            label: entry.isDir ? `${entry.name}/` : entry.name,
            mark: (
              <FileIcon
                entry={{ name: entry.name, isDir: entry.isDir, isSymlink: false }}
                className="size-3.5"
              />
            ),
            value: bytes(entry.bytes),
            share: total > 0 ? entry.bytes / total : undefined,
            title: `Show ${entry.name} in Files`,
            tip: entry.path,
            onClick: () => onFiles(entry.path),
          }))}
        />
      ) : (
        <RankSkeleton rows={4} className="-mt-1 pointer-coarse:*:h-11" />
      )}
    </Section>
  )
}
