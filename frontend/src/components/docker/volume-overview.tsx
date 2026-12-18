"use client"

import Link from "next/link"
import { Box, CloudUpload, Servers, Warning } from "@/components/icons"
import { get } from "@/lib/api"
import { bytes, plural, relativeTime, timestamp } from "@/lib/format"
import { backupPaused, coverageReading } from "@/components/backups/coverage-model"
import type { BackupCoverer, BackupJob, FileUsage, VolumeDetail } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { destinations } from "@/components/backups/marks"
import { scheduleLabel, targetLabel } from "@/components/backups/shared"
import { holderHue, holderOf, prunable, standing, type Backup } from "@/components/docker/volumes"
import { FileIcon } from "@/components/file-icon"
import { LoadingRows } from "@/components/loading"
import { Panel, PanelHeader } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { RankList } from "@/components/rank-list"
import { Section } from "@/components/section"
import { Status, StatusDot } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { TextShimmer } from "@/components/ui/text-shimmer"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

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
 * each, so they are this page's two tables now, with a third block the
 * picture never had: the folders that hold its bytes.
 */
export function VolumeOverview({
  volume,
  productOf,
  stacks,
  coverage,
  backup,
  jobs,
  onFiles,
}: {
  volume: VolumeDetail
  productOf: Map<string, string>
  /** The stacks this dashboard can open, so a stack named here is a link only when it exists. */
  stacks: Set<string>
  /** Whether the Backups page has answered what covers this volume. */
  coverage: "reading" | "unreadable" | "read"
  backup?: Backup
  /** The jobs, for where each one writes; a job not found here is drawn by name alone. */
  jobs?: BackupJob[]
  /** Opens the Files view. */
  onFiles: () => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-10">
      <Unmounted volume={volume} stacks={stacks} />
      <MountedBy volume={volume} productOf={productOf} />
      <Backups coverage={coverage} backup={backup} jobs={jobs} />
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
    <Panel
      // Framed: a table: the frame is the edge of its scroll (§2).
      framed
      className="@container/mounts"
    >
      <PanelHeader
        title="Mounted by"
        actions={
          <span className="numeric text-hint text-muted-foreground">{volume.usedBy.length}</span>
        }
      />
      <Table aria-label="Containers mounting this volume">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Container</TableHead>
            <TableHead className="hidden @xl/mounts:table-cell">Path inside</TableHead>
            <TableHead className="pr-5 text-right @xl/mounts:text-left">State</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {volume.usedBy.map((user) => (
            <TableRow key={`${user.id}-${user.destination}`} data-slot="volume-user">
              <TableCell className="max-w-0 py-2.5 pl-5 @xl/mounts:w-2/5">
                <span className="flex min-w-0 items-center gap-3">
                  <ProductLogo id={productOf.get(user.id)} fallback={Box} size="sm" />
                  <span className="flex min-w-0 flex-col">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <Link
                        href={`/docker/containers/${user.id}`}
                        className="truncate rounded-sm font-medium focus-ring hover:underline"
                        title={user.name}
                      >
                        {user.name}
                      </Link>
                      {user.stack && (
                        <span
                          className="truncate text-hint"
                          style={{ color: holderHue({ kind: "stack", name: user.stack }) }}
                        >
                          {user.stack}
                        </span>
                      )}
                    </span>
                    {/* Narrow, the path is the row's second line, and read-only is
                        kept whole after it rather than cut with the path. One
                        line's height: the code face and the text face on one
                        baseline would make a read-only row half a pixel taller. */}
                    <span className="flex h-[1lh] min-w-0 items-baseline gap-1.5 text-hint text-muted-foreground @xl/mounts:hidden">
                      <span className="truncate font-mono" title={user.destination}>
                        {user.destination}
                      </span>
                      {user.readOnly && <span className="shrink-0">read-only</span>}
                    </span>
                  </span>
                </span>
              </TableCell>
              <TableCell className="hidden w-full max-w-0 py-2.5 @xl/mounts:table-cell">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="truncate font-mono text-muted-foreground"
                    title={user.destination}
                  >
                    {user.destination}
                  </span>
                  {user.readOnly && <Tag>read-only</Tag>}
                </span>
              </TableCell>
              <TableCell className="py-2.5 pr-5 whitespace-nowrap">
                <span className="hidden @xl/mounts:inline-flex">
                  <Status state={user.state} />
                </span>
                {/* Narrow, the state is its dot, so the name keeps the width. */}
                <span className="flex justify-end @xl/mounts:hidden" title={user.state}>
                  <StatusDot state={user.state} />
                  <span className="sr-only">{user.state}</span>
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  )
}

/**
 * The backup jobs that cover it, one row each: where its archives go, when
 * it runs and how its last run went, the job's name the way to it. A volume
 * no job covers has no table: the line above says "not backed up", and Back
 * up is its command.
 */
function Backups({
  coverage,
  backup,
  jobs,
}: {
  coverage: "reading" | "unreadable" | "read"
  backup?: Backup
  jobs?: BackupJob[]
}) {
  const covering = backup?.jobs ?? []
  if (coverage !== "read" || covering.length === 0) return null
  return (
    <Panel framed className="@container/backups">
      <PanelHeader
        title="Backups"
        actions={<span className="numeric text-hint text-muted-foreground">{covering.length}</span>}
      />
      <Table aria-label="Backup jobs covering this volume">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Job</TableHead>
            <TableHead className="hidden @3xl/backups:table-cell">Schedule</TableHead>
            <TableHead className="pr-5 text-right">Last run</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {covering.map((entry) => {
            const job = jobs?.find((j) => j.id === entry.jobId)
            const destination = job ? destinations([job])[0] : undefined
            return (
              <TableRow key={entry.jobId} data-slot="volume-backup">
                <TableCell className="w-full max-w-0 py-2.5 pl-5">
                  <span className="flex min-w-0 items-center gap-3">
                    <ProductLogo
                      id={destination?.product}
                      size="sm"
                      fallback={destination && !destination.offsite ? Servers : CloudUpload}
                    />
                    <span className="flex min-w-0 flex-col">
                      <Link
                        href={`/backups/${entry.jobId}`}
                        className="truncate rounded-sm font-medium focus-ring hover:underline"
                      >
                        {entry.jobName}
                      </Link>
                      {/* A job the list did not name still holds its second line. */}
                      <span
                        className="truncate text-hint text-muted-foreground"
                        title={job ? targetLabel(job) : undefined}
                      >
                        {job ? targetLabel(job) : "Backup job"}
                      </span>
                    </span>
                  </span>
                </TableCell>
                <TableCell className="hidden py-2.5 whitespace-nowrap text-muted-foreground @3xl/backups:table-cell">
                  {job ? scheduleLabel(job.schedule) : "—"}
                </TableCell>
                <TableCell className="py-2.5 pr-5 text-right whitespace-nowrap">
                  <JobStanding entry={entry} job={job} />
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </Panel>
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
function Contents({ volume, onFiles }: { volume: VolumeDetail; onFiles: () => void }) {
  const root = contentsRoot(volume)
  const usage = usePoll(
    (signal) => get<FileUsage>("/files/usage", { path: root ?? "", budgetMs: 8000 }, signal),
    0,
    [root],
    { enabled: Boolean(root) },
  )
  if (!root || usage.error) return null
  const data = usage.data
  if (data && data.files === 0 && data.dirs === 0) return null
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
        <button
          type="button"
          onClick={onFiles}
          className="rounded-md text-hint font-medium text-muted-foreground focus-ring hover:text-foreground"
        >
          Files
        </button>
      }
    >
      {data ? (
        <RankList
          className="-mt-1"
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
            title: entry.path,
            onClick: onFiles,
          }))}
        />
      ) : (
        <LoadingRows rows={4} />
      )}
    </Section>
  )
}
